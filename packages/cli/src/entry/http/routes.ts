/**
 * `/api/*` 路由与静态托管。
 *
 * 本文件**只认 session 的窄端口**：工作区热切换、状态、版本轴、对比、导出、意图、
 * 基线重置。不出现任何 `drivers/` 的 import——Git 读取、journal 读写、最近项目
 * 都在 session 背后完成。唯一的例外是 `UnknownRefError`：它由 session 翻译后的
 * 错误类型，属于会话层契约。
 */

import type { IncomingMessage, ServerResponse } from 'node:http';

import { ProposalError } from '@code-scada/core';

import type { ActivityHub } from '../../session/activity-hub.js';
import { WorkspaceSwitchError } from '../../session/workspace-manager.js';
import type { WorkspaceManager, WorkspaceOpenInput } from '../../session/workspace-manager.js';
import { UnknownRefError } from '../../session/snapshot-loader.js';
import { collectProposalInbox } from '../../session/proposal-inbox.js';
import { listWorktreesForTab } from '../../session/worktree-service.js';
import { ConfigFileError } from '../../shared/config-load.js';
import type { Logger } from '../../shared/log.js';
import { handleActivityRequest } from './activity-routes.js';
import { handleMermaidExport } from './mermaid-export.js';
import { handleProposalRequest } from './proposal-routes.js';
import { readJsonBody, sendJson } from './respond.js';
import { resolveWebDist, serveStaticFile } from './static.js';
import { handleTabRequest, rejectIfReadonly, resolveTabRuntime } from './tab-routes.js';

const EMPTY_REFS = {
  isRepository: false,
  head: null,
  branch: null,
  reason: '尚未打开工作区',
  refs: [],
  commits: [],
  githubUrl: null,
} as const;

const EMPTY_WORKTREES = {
  isRepository: false,
  currentWorktreeRoot: null,
  subpath: '',
  worktrees: [],
} as const;

export interface RouteContext {
  readonly manager: WorkspaceManager;
  readonly logger: Logger;
  readonly host: string;
  /** 带端口的服务基址（`http://127.0.0.1:<port>`），用于拼 `?tab=` 深链。 */
  readonly baseUrl: string;
  readonly readonly?: boolean;
  readonly onOpenWindow?: (url: string, tabId: string) => boolean | Promise<boolean>;
  /** 只向绑定到该标签的 WS 客户端推送（`/api/journal` 写入后的 `journal` 帧）。 */
  readonly broadcastToTab?: (tabId: string, payload: unknown) => void;
  readonly activityHub: ActivityHub;
}

/** web 产物位置只解析一次：每次请求都去 stat 三个目录没必要。 */
let webDistResolved = false;
let webDistDir: string | null = null;

function webDist(): string | null {
  if (!webDistResolved) {
    webDistResolved = true;
    webDistDir = resolveWebDist()?.dir ?? null;
  }
  return webDistDir;
}

function noWorkspace(response: ServerResponse): void {
  sendJson(response, 400, { error: '尚未打开工作区' });
}

export async function handleRequest(
  request: IncomingMessage,
  response: ServerResponse,
  context: RouteContext,
): Promise<void> {
  const { manager, logger } = context;
  const url = new URL(request.url ?? '/', `http://${context.host}`);
  const path = url.pathname;
  const method = request.method ?? 'GET';

  // 只读观察：非 GET/HEAD 一律 403（`?readonly=1` 或 `x-scada-readonly: 1` 同样生效）。
  if (rejectIfReadonly(request, url, response, context.readonly === true)) return;

  // 多标签端点（集合/关闭/聚焦）与只读解析工具。
  if (path === '/api/tabs' || path.startsWith('/api/tabs/')) {
    const handled = await handleTabRequest(request, response, {
      manager,
      baseUrl: context.baseUrl,
      ...(context.readonly === undefined ? {} : { readonly: context.readonly }),
      ...(context.onOpenWindow === undefined ? {} : { onOpenWindow: context.onOpenWindow }),
    });
    if (handled) return;
  }

  // 拟修改方案自有 7 个端点，全部在独立模块里；这里只做前缀分发（2 行）。
  if (path === '/api/proposals' || path.startsWith('/api/proposals/')) {
    if (await handleProposalRequest(request, response, { manager })) return;
  }

  if (path === '/api/activity') {
    if (await handleActivityRequest(request, response, { manager, activityHub: context.activityHub })) return;
  }

  if (method === 'GET' && path === '/api/workspace') {
    sendJson(response, 200, {
      active: manager.active,
      activeTabId: manager.activeTabId,
      tabs: manager.tabs(),
      recent: manager.recent(),
      readonly: context.readonly === true,
    });
    return;
  }

  if (method === 'DELETE' && path === '/api/workspace/recent') {
    if (url.searchParams.get('all') === '1') {
      sendJson(response, 200, { recent: manager.clearRecent() });
      return;
    }
    const root = url.searchParams.get('root');
    if (root === null || root.trim() === '') {
      sendJson(response, 400, { error: '缺少 root 或 all=1 参数' });
      return;
    }
    sendJson(response, 200, { recent: manager.removeRecent(root) });
    return;
  }

  if (method === 'GET' && path === '/api/inbox') {
    sendJson(response, 200, collectProposalInbox(manager));
    return;
  }

  if (method === 'POST' && path === '/api/workspace/open') {
    let body: unknown;
    try {
      body = await readJsonBody(request);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      sendJson(response, 400, { error: `请求体不是合法 JSON：${message}` });
      return;
    }
    if (body === null || typeof body !== 'object' || Array.isArray(body)) {
      sendJson(response, 400, { error: '请求体必须是对象' });
      return;
    }
    const payload = body as Record<string, unknown>;
    if (typeof payload['root'] !== 'string' || payload['root'].trim() === '') {
      sendJson(response, 400, { error: '缺少项目目录：请选择一个本地文件夹' });
      return;
    }
    try {
      const input = {
        ...(payload as unknown as WorkspaceOpenInput),
        root: payload['root'],
        target: payload['target'] === 'new_tab' ? 'new_tab' : 'current',
      } as WorkspaceOpenInput;
      const state = await manager.open(input);
      const activeTabId = manager.activeTabId;
      const tab = manager.tabs().find((item) => item.tabId === activeTabId) ?? null;
      sendJson(response, 200, {
        active: manager.active,
        activeTabId,
        tab,
        tabs: manager.tabs(),
        recent: manager.recent(),
        state,
      });
    } catch (error) {
      // 目录/类型/配置文件错误都是用户输入问题，不是服务器故障。
      if (
        error instanceof WorkspaceSwitchError ||
        error instanceof ConfigFileError ||
        error instanceof ProposalError
      ) {
        sendJson(response, 400, { error: error.message });
        return;
      }
      throw error;
    }
    return;
  }

  if (method === 'GET' && path === '/api/state') {
    const resolved = resolveTabRuntime(manager, url, response);
    if (!resolved.ok) return;
    if (resolved.runtime === null) {
      sendJson(response, 200, { empty: true });
      return;
    }
    sendJson(response, 200, resolved.runtime.state);
    return;
  }

  if (method === 'GET' && path === '/api/git/refs') {
    // 非 Git 目录不是错误：明确告诉前端"版本轴不可用"，让它把面板降级而不是崩掉。
    const resolved = resolveTabRuntime(manager, url, response);
    if (!resolved.ok) return;
    if (resolved.runtime === null) {
      sendJson(response, 200, EMPTY_REFS);
      return;
    }
    sendJson(response, 200, resolved.runtime.gitRefs());
    return;
  }

  if (method === 'GET' && path === '/api/git/worktrees') {
    const resolved = resolveTabRuntime(manager, url, response);
    if (!resolved.ok) return;
    if (resolved.runtime === null || resolved.tabId === null) {
      sendJson(response, 200, EMPTY_WORKTREES);
      return;
    }
    sendJson(response, 200, listWorktreesForTab(manager, context.activityHub, resolved.tabId));
    return;
  }

  if (method === 'GET' && path === '/api/diff') {
    const resolved = resolveTabRuntime(manager, url, response);
    if (!resolved.ok) return;
    const runtime = resolved.runtime;
    if (runtime === null) {
      noWorkspace(response);
      return;
    }
    const base = url.searchParams.get('base');
    const head = url.searchParams.get('head') ?? 'workspace';
    if (base === null || base === '') {
      sendJson(response, 400, { error: '缺少 base 参数' });
      return;
    }
    try {
      const result = runtime.computeDiff({
        baseRef: base,
        headRef: head,
        includeGraph: url.searchParams.get('includeGraph') === '1',
      });
      sendJson(response, 200, result);
    } catch (error) {
      // ref 不存在 / 不是 Git 仓库：这是**用户输入问题**，不是服务器故障 → 400。
      if (error instanceof UnknownRefError) {
        sendJson(response, 400, { error: error.message });
        return;
      }
      throw error;
    }
    return;
  }

  if (method === 'GET' && path === '/api/journal') {
    const resolved = resolveTabRuntime(manager, url, response);
    if (!resolved.ok) return;
    const runtime = resolved.runtime;
    sendJson(response, 200, { entries: runtime === null ? [] : runtime.readJournal() });
    return;
  }

  if (method === 'GET' && path === '/api/export') {
    const resolved = resolveTabRuntime(manager, url, response);
    if (!resolved.ok) return;
    const runtime = resolved.runtime;
    if (runtime === null) {
      noWorkspace(response);
      return;
    }
    const rawFormat = url.searchParams.get('format');
    const format = rawFormat === 'json' ? 'json' : rawFormat === 'mmd' ? 'mmd' : 'md';
    if (format === 'mmd') {
      handleMermaidExport(runtime, url.searchParams, response);
      return;
    }
    const scope = url.searchParams.get('scope') === 'current' ? 'current' : 'journal';
    const baseRef = url.searchParams.get('base');

    try {
      const report = runtime.exportReport({ format, scope, baseRef });
      response.writeHead(200, {
        'content-type': report.contentType,
        // 前端是一个 <a download>，所以直接给附件头，浏览器就会落到下载目录。
        'content-disposition': `attachment; filename="${report.filename}"`,
        'cache-control': 'no-store',
      });
      response.end(report.body);
    } catch (error) {
      if (error instanceof UnknownRefError) {
        sendJson(response, 400, { error: error.message });
        return;
      }
      throw error;
    }
    return;
  }

  if (method === 'POST' && path === '/api/journal') {
    let body: unknown;
    try {
      body = await readJsonBody(request);
    } catch (error) {
      // 非法 JSON 是调用方的问题，不是 500。
      const message = error instanceof Error ? error.message : String(error);
      sendJson(response, 400, { error: `请求体不是合法 JSON：${message}` });
      return;
    }
    const resolved = resolveTabRuntime(manager, url, response);
    if (!resolved.ok) return;
    const runtime = resolved.runtime;
    if (runtime === null) {
      noWorkspace(response);
      return;
    }
    try {
      const entry = runtime.reportIntent(body);
      if (resolved.tabId !== null) {
        context.broadcastToTab?.(resolved.tabId, {
          type: 'journal',
          tabId: resolved.tabId,
          entry,
        });
      }
      sendJson(response, 201, entry);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      sendJson(response, 400, { error: message });
    }
    return;
  }

  if (method === 'POST' && path === '/api/baseline/reset') {
    const resolved = resolveTabRuntime(manager, url, response);
    if (!resolved.ok) return;
    const runtime = resolved.runtime;
    if (runtime === null) {
      noWorkspace(response);
      return;
    }
    const state = runtime.resetBaseline();
    sendJson(response, 200, { baseline: state.baseline, summary: state.delta.summary });
    return;
  }

  if (method === 'GET' && path === '/api/health') {
    sendJson(response, 200, {
      ok: true,
      readonly: context.readonly === true,
      tabCount: manager.tabs().length,
    });
    return;
  }

  // 静态资源（web 产物与 Web Worker 都在这里），挂在同一个端口上。
  if (method === 'GET' || method === 'HEAD') {
    const dir = webDist();
    if (dir !== null) {
      const served = await serveStaticFile(dir, path, response);
      if (served) return;
    }
  }

  sendJson(response, 404, {
    error: 'not_found',
    hint:
      webDist() === null
        ? 'web 产物尚未构建：先跑 `pnpm build`（会执行 vite build 并复制进 packages/cli/dist/web）'
        : '路径不存在；接口列表见 SPEC §3.2',
    path,
  });
  void logger;
}
