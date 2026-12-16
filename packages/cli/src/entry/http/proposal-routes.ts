/**
 * `/api/proposals*` 路由：拟修改方案的 CRUD + 激活预览 + 落地进度。
 *
 * 单独成文件的理由：`routes.ts` 已经 366 行，而这一组接口有 7 个端点、
 * 还要处理"非法 JSON / 非法方案 / 不存在的 id"三类错误。塞回主路由必然破 400 行红线。
 *
 * 错误口径（与 `/api/diff`、`/api/export` 一致，绝不 500 冒泡）：
 * - 非法 JSON、结构/路径非法、空 ops → **400**；
 * - 方案 id 不存在 → **404**；
 * - 尚未打开工作区 → **400**。
 */

import type { IncomingMessage, ServerResponse } from 'node:http';

import { ProposalError } from '@code-scada/core';
import type { ActiveProposalState } from '../../session/proposal-session.js';
import { buildProposeContext } from '../../session/state-summary.js';
import type { WorkspaceManager } from '../../session/workspace-manager.js';
import { readJsonOrError, sendJson } from './respond.js';
import { resolveTabRuntime } from './tab-routes.js';

const PREFIX = '/api/proposals';

export interface ProposalRouteContext {
  readonly manager: WorkspaceManager;
}

function view(active: ActiveProposalState): Record<string, unknown> {
  return { proposal: active.proposal, evaluation: active.evaluation, progress: active.progress };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** 支持两种请求体：`{proposal, activate}` 与"方案本体 + 顶层 activate"。 */
function unwrapProposal(body: unknown): { readonly raw: unknown; readonly activate: boolean } {
  if (!isRecord(body)) return { raw: body, activate: true };
  const activate = body['activate'] === undefined ? true : body['activate'] === true;
  if (body['proposal'] !== undefined) return { raw: body['proposal'], activate };
  const { activate: _ignored, ...rest } = body;
  return { raw: rest, activate };
}

function fail(response: ServerResponse, error: unknown): void {
  if (error instanceof ProposalError) {
    sendJson(response, 400, { error: error.message });
    return;
  }
  throw error;
}

/**
 * 返回 `true` 表示这条请求归本模块处理；`false` 表示不是 `/api/proposals*`，交回主路由。
 */
export async function handleProposalRequest(
  request: IncomingMessage,
  response: ServerResponse,
  context: ProposalRouteContext,
): Promise<boolean> {
  const url = new URL(request.url ?? '/', 'http://localhost');
  const path = url.pathname;
  if (path !== PREFIX && !path.startsWith(`${PREFIX}/`)) return false;

  const resolved = resolveTabRuntime(context.manager, url, response);
  if (!resolved.ok) return true;
  const runtime = resolved.runtime;
  if (runtime === null) {
    sendJson(response, 400, { error: '尚未打开工作区' });
    return true;
  }
  const session = runtime.proposals;
  const method = request.method ?? 'GET';
  const segments = path
    .slice(PREFIX.length)
    .split('/')
    .filter((part) => part !== '');

  // ---- 集合端点 ----
  if (segments.length === 0) {
    if (method === 'GET') {
      sendJson(response, 200, { activeId: session.activeIdOf(), proposals: session.list() });
      return true;
    }
    if (method === 'POST') {
      const read = await readJsonOrError(request);
      if (!read.ok) {
        sendJson(response, 400, { error: read.error });
        return true;
      }
      const { raw, activate } = unwrapProposal(read.body);
      try {
        const created = session.upsert(raw, { activate });
        sendJson(response, 201, { ...view(created), context: buildProposeContext(runtime.state) });
      } catch (error) {
        fail(response, error);
      }
      return true;
    }
    return false;
  }

  // ---- 退出预览（注意：必须排在 `:id` 之前，否则 "deactivate" 会被当成 id）----
  if (segments.length === 1 && segments[0] === 'deactivate' && method === 'POST') {
    session.deactivate();
    sendJson(response, 200, { activeId: null });
    return true;
  }

  // 畸形百分号编码（`/api/proposals/%E0%A4%A`）会让 decodeURIComponent 抛 URIError：
  // 那是请求方的输入问题 → 400，绝不能让它冒成 500。
  let id = '';
  try {
    id = decodeURIComponent(segments[0] ?? '');
  } catch {
    sendJson(response, 400, { error: `方案 id 不是合法的 URL 编码: ${segments[0] ?? ''}` });
    return true;
  }
  if (id === '') return false;

  const exists = session.get(id) !== null;
  const notFound = (): void => {
    sendJson(response, 404, { error: `方案不存在: ${id}` });
  };

  // ---- 单方案端点 ----
  if (segments.length === 1) {
    if (method === 'GET') {
      if (!exists) {
        notFound();
        return true;
      }
      sendJson(response, 200, {
        proposal: session.get(id),
        evaluation: session.evaluate(id),
        progress: session.progress(id),
      });
      return true;
    }
    if (method === 'PATCH') {
      if (!exists) {
        notFound();
        return true;
      }
      const read = await readJsonOrError(request);
      if (!read.ok) {
        sendJson(response, 400, { error: read.error });
        return true;
      }
      const activate = isRecord(read.body) ? read.body['activate'] === true : false;
      try {
        const patched = session.patch(id, read.body, { activate });
        sendJson(response, 200, { ...view(patched), context: buildProposeContext(runtime.state) });
      } catch (error) {
        fail(response, error);
      }
      return true;
    }
    if (method === 'DELETE') {
      if (!exists) {
        notFound();
        return true;
      }
      sendJson(response, 200, session.remove(id));
      return true;
    }
    return false;
  }

  // ---- 子资源端点 ----
  if (segments.length === 2 && segments[1] === 'activate' && method === 'POST') {
    if (!exists) {
      notFound();
      return true;
    }
    try {
      const active = session.activate(id);
      sendJson(response, 200, { activeId: id, evaluation: active.evaluation, progress: active.progress });
    } catch (error) {
      fail(response, error);
    }
    return true;
  }

  if (segments.length === 2 && segments[1] === 'progress' && method === 'GET') {
    if (!exists) {
      notFound();
      return true;
    }
    try {
      sendJson(response, 200, session.progress(id));
    } catch (error) {
      fail(response, error);
    }
    return true;
  }

  return false;
}
