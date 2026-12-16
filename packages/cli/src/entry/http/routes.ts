/**
 * `/api/*` 路由与静态托管。
 *
 * 本文件**只认 session 的窄端口**：工作区热切换、状态、版本轴、对比、导出、意图、
 * 基线重置。不出现任何 `drivers/` 的 import——Git 读取、journal 读写、最近项目
 * 都在 session 背后完成。唯一的例外是 `UnknownRefError`：它由 session 翻译后的
 * 错误类型，属于会话层契约。
 */

import type { IncomingMessage, ServerResponse } from 'node:http';

import {
  MERMAID_DEFAULTS,
  MERMAID_DIRECTIONS,
  MERMAID_LEVELS,
  MermaidError,
  ProposalError,
} from '@code-scada/core';
import type { MermaidLevel } from '@code-scada/core';

import { WorkspaceSwitchError } from '../../session/workspace-manager.js';
import type { WorkspaceManager, WorkspaceSpec } from '../../session/workspace-manager.js';
import type { WorkspaceRuntime } from '../../session/workspace-session.js';
import { UnknownRefError } from '../../session/snapshot-loader.js';
import { ConfigFileError } from '../../shared/config-load.js';
import type { Logger } from '../../shared/log.js';
import { handleProposalRequest } from './proposal-routes.js';
import { readJsonBody, sendJson } from './respond.js';
import { resolveWebDist, serveStaticFile } from './static.js';

const EMPTY_REFS = {
  isRepository: false,
  head: null,
  branch: null,
  reason: '尚未打开工作区',
  refs: [],
  commits: [],
  githubUrl: null,
} as const;

export interface RouteContext {
  readonly manager: WorkspaceManager;
  readonly logger: Logger;
  readonly host: string;
  /** 向所有 WS 客户端广播一帧（`/api/journal` 写入后推 `journal` 帧，大屏实时追加）。 */
  readonly broadcast?: (payload: unknown) => void;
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

/**
 * `GET /api/export?format=mmd`：Web 浮层与外部脚本共用。
 *
 * - `meta=1` → `200 application/json`，给浮层做实时预览与指标条；
 * - 默认 → `200 text/plain` + `content-disposition`，浏览器直接落 `.mmd` 文件。
 *
 * 参数一律先校验再渲染：非法 `level` / `L2` 缺 `layer` / 非法 `maxNodes` 都返回 400，
 * 而不是让 core 抛到 500。
 */
function handleMermaidExport(
  runtime: WorkspaceRuntime,
  params: URLSearchParams,
  response: ServerResponse,
): void {
  const rawLevel = params.get('level');
  const level = (rawLevel ?? MERMAID_DEFAULTS.level) as MermaidLevel;
  if (!MERMAID_LEVELS.includes(level)) {
    sendJson(response, 400, {
      error: `非法 level: ${rawLevel ?? ''}（可选 ${MERMAID_LEVELS.join(' / ')}）`,
    });
    return;
  }

  const rawDirection = params.get('direction');
  const direction = (rawDirection ?? MERMAID_DEFAULTS.direction) as 'LR' | 'TB';
  if (!MERMAID_DIRECTIONS.includes(direction)) {
    sendJson(response, 400, { error: `非法 direction: ${rawDirection ?? ''}（可选 LR / TB）` });
    return;
  }

  const layer = params.get('layer');
  if (level === 'L2' && (layer === null || layer.trim() === '')) {
    sendJson(response, 400, { error: 'level=L2 需要 layer 参数（层名，如 core-delta）' });
    return;
  }

  const rawMax = params.get('maxNodes');
  const maxNodes = rawMax === null ? MERMAID_DEFAULTS.maxNodes : Number(rawMax);
  if (!Number.isInteger(maxNodes) || maxNodes < 1) {
    sendJson(response, 400, { error: `非法 maxNodes: ${rawMax ?? ''}（必须是正整数）` });
    return;
  }

  try {
    const exported = runtime.exportMermaid({
      level,
      layer,
      direction,
      includeTypeOnly: params.get('includeTypeOnly') === '1',
      includeExternal: params.get('includeExternal') === '1',
      includeHeader: params.get('includeHeader') !== '0',
      maxNodes,
      proposal: params.get('proposal') ?? 'active',
    });

    if (params.get('meta') === '1') {
      const result = exported.result;
      sendJson(response, 200, {
        code: result.code,
        nodeCount: result.nodeCount,
        edgeCount: result.edgeCount,
        lineCount: result.lineCount,
        estimatedTokens: result.estimatedTokens,
        truncated: result.truncated,
        omittedNodes: result.omittedNodes,
        filename: exported.filename,
      });
      return;
    }

    response.writeHead(200, {
      'content-type': 'text/plain; charset=utf-8',
      'content-disposition': `attachment; filename="${exported.filename}"`,
      'cache-control': 'no-store',
    });
    response.end(exported.result.code);
  } catch (error) {
    // 层名/方案 id 写错都是用户输入问题 → 400，与 /api/diff 的未知 ref 同一口径。
    if (error instanceof MermaidError || error instanceof ProposalError) {
      sendJson(response, 400, { error: error.message });
      return;
    }
    throw error;
  }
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

  // 拟修改方案自有 7 个端点，全部在独立模块里；这里只做前缀分发（2 行）。
  if (path === '/api/proposals' || path.startsWith('/api/proposals/')) {
    if (await handleProposalRequest(request, response, { manager })) return;
  }

  if (method === 'GET' && path === '/api/workspace') {
    sendJson(response, 200, { active: manager.active, recent: manager.recent() });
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
    const payload = body as Partial<WorkspaceSpec> & { readonly root?: unknown };
    if (typeof payload.root !== 'string' || payload.root.trim() === '') {
      sendJson(response, 400, { error: '缺少项目目录：请选择一个本地文件夹' });
      return;
    }
    try {
      const state = await manager.open(payload as Partial<WorkspaceSpec> & { root: string });
      sendJson(response, 200, {
        active: manager.active,
        recent: manager.recent(),
        state,
      });
    } catch (error) {
      // 目录/类型/配置文件错误都是用户输入问题，不是服务器故障。
      if (error instanceof WorkspaceSwitchError || error instanceof ConfigFileError) {
        sendJson(response, 400, { error: error.message });
        return;
      }
      throw error;
    }
    return;
  }

  if (method === 'GET' && path === '/api/state') {
    const state = manager.state;
    if (state === null) {
      sendJson(response, 200, { empty: true });
      return;
    }
    sendJson(response, 200, state);
    return;
  }

  if (method === 'GET' && path === '/api/git/refs') {
    // 非 Git 目录不是错误：明确告诉前端"版本轴不可用"，让它把面板降级而不是崩掉。
    const runtime = manager.current;
    if (runtime === null) {
      sendJson(response, 200, EMPTY_REFS);
      return;
    }
    sendJson(response, 200, runtime.gitRefs());
    return;
  }

  if (method === 'GET' && path === '/api/diff') {
    const runtime = manager.current;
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
    const runtime = manager.current;
    sendJson(response, 200, { entries: runtime === null ? [] : runtime.readJournal() });
    return;
  }

  if (method === 'GET' && path === '/api/export') {
    const runtime = manager.current;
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
    const runtime = manager.current;
    if (runtime === null) {
      noWorkspace(response);
      return;
    }
    try {
      const entry = runtime.reportIntent(body);
      context.broadcast?.({ type: 'journal', entry });
      sendJson(response, 201, entry);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      sendJson(response, 400, { error: message });
    }
    return;
  }

  if (method === 'POST' && path === '/api/baseline/reset') {
    const runtime = manager.current;
    if (runtime === null) {
      noWorkspace(response);
      return;
    }
    const state = runtime.resetBaseline();
    sendJson(response, 200, { baseline: state.baseline, summary: state.delta.summary });
    return;
  }

  if (method === 'GET' && path === '/api/health') {
    sendJson(response, 200, { ok: true });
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
