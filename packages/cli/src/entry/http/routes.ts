/**
 * `/api/*` 路由与静态托管。
 *
 * 本文件**只认 session 的窄端口**：状态、版本轴、对比、导出、意图、基线重置。
 * 不出现任何 `drivers/` 的 import——Git 读取、journal 读写、报告渲染都在 session 背后完成。
 * 唯一的例外是 `UnknownRefError`：它由 session 翻译后的错误类型，属于会话层契约。
 */

import type { IncomingMessage, ServerResponse } from 'node:http';

import { UnknownRefError } from '../../session/snapshot-loader.js';
import type { WorkspaceRuntime } from '../../session/workspace-session.js';
import type { Logger } from '../../shared/log.js';
import { resolveWebDist, serveStaticFile } from './static.js';

const MAX_BODY_BYTES = 1_000_000;

export interface RouteContext {
  readonly runtime: WorkspaceRuntime;
  readonly logger: Logger;
  readonly host: string;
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

function sendJson(response: ServerResponse, status: number, payload: unknown): void {
  const body = `${JSON.stringify(payload, null, 2)}\n`;
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  response.end(body);
}

async function readJsonBody(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of request) {
    const buffer = chunk as Buffer;
    size += buffer.length;
    if (size > MAX_BODY_BYTES) {
      throw new Error(`请求体超过 ${MAX_BODY_BYTES} 字节`);
    }
    chunks.push(buffer);
  }
  if (size === 0) return null;
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}

export async function handleRequest(
  request: IncomingMessage,
  response: ServerResponse,
  context: RouteContext,
): Promise<void> {
  const { runtime, logger } = context;
  const url = new URL(request.url ?? '/', `http://${context.host}`);
  const path = url.pathname;
  const method = request.method ?? 'GET';

  if (method === 'GET' && path === '/api/state') {
    sendJson(response, 200, runtime.state);
    return;
  }

  if (method === 'GET' && path === '/api/git/refs') {
    // 非 Git 目录不是错误：明确告诉前端"版本轴不可用"，让它把面板降级而不是崩掉。
    sendJson(response, 200, runtime.gitRefs());
    return;
  }

  if (method === 'GET' && path === '/api/diff') {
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
    sendJson(response, 200, { entries: runtime.readJournal() });
    return;
  }

  if (method === 'GET' && path === '/api/export') {
    const format = url.searchParams.get('format') === 'json' ? 'json' : 'md';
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
    try {
      const entry = runtime.reportIntent(body);
      sendJson(response, 201, entry);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      sendJson(response, 400, { error: message });
    }
    return;
  }

  if (method === 'POST' && path === '/api/baseline/reset') {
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
