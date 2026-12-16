/**
 * 多标签 HTTP 端点：`/api/tabs` 集合、`/api/tabs/:tabId` 关闭、`/api/tabs/:tabId/focus` 聚焦。
 * 以及所有路由共用的只读守卫与 `?tab=` 解析。
 *
 * 错误口径与 proposals 一致：非法输入 → 400，未知标签 → 404，绝不 500 冒泡。
 * 单独成文件只为不让 routes.ts 越过 400 行红线。
 */

import type { IncomingMessage, ServerResponse } from 'node:http';

import { ProposalError } from '@code-scada/core';

import { ConfigFileError } from '../../shared/config-load.js';
import type { WorkspaceManager } from '../../session/workspace-manager.js';
import { TabNotFoundError, WorkspaceSwitchError } from '../../session/workspace-manager.js';
import type { WorkspaceOpenInput } from '../../session/workspace-manager.js';
import type { WorkspaceRuntime } from '../../session/workspace-session.js';
import { readJsonBody, sendJson } from './respond.js';

const PREFIX = '/api/tabs';

export interface TabRouteContext {
  readonly manager: WorkspaceManager;
  readonly baseUrl: string;
  readonly readonly?: boolean;
  readonly onOpenWindow?: (url: string, tabId: string) => boolean | Promise<boolean>;
}

export type TabRuntimeResolution =
  | { readonly ok: true; readonly tabId: string | null; readonly runtime: WorkspaceRuntime | null }
  | { readonly ok: false };

/** 只读判定：服务端只读实例，或请求显式带 `?readonly=1` / `x-scada-readonly: 1`。 */
export function isReadonlyRequest(
  request: IncomingMessage,
  url: URL,
  serverReadonly: boolean,
): boolean {
  if (serverReadonly) return true;
  const header = request.headers['x-scada-readonly'];
  const headerValue = Array.isArray(header) ? header[0] : header;
  return headerValue === '1' || url.searchParams.get('readonly') === '1';
}

/** 只读请求的非 GET/HEAD 一律 403；返回 true 表示已拒绝并写完响应。 */
export function rejectIfReadonly(
  request: IncomingMessage,
  url: URL,
  response: ServerResponse,
  serverReadonly: boolean,
): boolean {
  if (!isReadonlyRequest(request, url, serverReadonly)) return false;
  const method = request.method ?? 'GET';
  if (method === 'GET' || method === 'HEAD') return false;
  sendJson(response, 403, { error: '只读观察模式禁止修改操作' });
  return true;
}

/** 解析 `?tab=<id>`：省略时取当前焦点标签；未知标签写 404 并返回 `{ ok: false }`。 */
export function resolveTabRuntime(
  manager: WorkspaceManager,
  url: URL,
  response: ServerResponse,
): TabRuntimeResolution {
  const tabParam = url.searchParams.get('tab');
  if (tabParam === null || tabParam === '') {
    return { ok: true, tabId: manager.activeTabId, runtime: manager.current };
  }
  const runtime = manager.runtimeFor(tabParam);
  if (runtime === null) {
    sendJson(response, 404, { error: `标签不存在: ${tabParam}` });
    return { ok: false };
  }
  return { ok: true, tabId: tabParam, runtime };
}

function failOpen(response: ServerResponse, error: unknown): boolean {
  if (
    error instanceof WorkspaceSwitchError ||
    error instanceof ConfigFileError ||
    error instanceof ProposalError
  ) {
    sendJson(response, 400, { error: error.message });
    return true;
  }
  throw error;
}

function decodeTabId(segment: string): string | null {
  try {
    return decodeURIComponent(segment);
  } catch {
    return null;
  }
}

/**
 * 返回 `true` 表示这条请求归本模块处理；`false` 表示不是 `/api/tabs*`，交回主路由。
 */
export async function handleTabRequest(
  request: IncomingMessage,
  response: ServerResponse,
  context: TabRouteContext,
): Promise<boolean> {
  const url = new URL(request.url ?? '/', 'http://localhost');
  const path = url.pathname;
  if (path !== PREFIX && !path.startsWith(`${PREFIX}/`)) return false;

  const manager = context.manager;
  const method = request.method ?? 'GET';
  const segments = path
    .slice(PREFIX.length)
    .split('/')
    .filter((part) => part !== '');

  // ---- 集合端点 ----
  if (segments.length === 0) {
    if (method === 'GET') {
      sendJson(response, 200, {
        activeTabId: manager.activeTabId,
        tabs: manager.tabs(),
        readonly: context.readonly === true,
      });
      return true;
    }
    if (method === 'POST') {
      let body: unknown;
      try {
        body = await readJsonBody(request);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        sendJson(response, 400, { error: `请求体不是合法 JSON：${message}` });
        return true;
      }
      if (body === null || typeof body !== 'object' || Array.isArray(body)) {
        sendJson(response, 400, { error: '请求体必须是对象' });
        return true;
      }
      const payload = body as Record<string, unknown>;
      const input = {
        ...payload,
        target: 'new_tab',
        activateTab: payload['activateTab'] === true,
        recordRecent: payload['recordRecent'] === true,
      } as unknown as WorkspaceOpenInput;
      try {
        const opened = await manager.openTab(input);
        const tabId = opened.tab.tabId;
        const tabUrl = `${context.baseUrl}/?tab=${encodeURIComponent(tabId)}`;
        let windowOpened = false;
        if (payload['openWindow'] === true && context.onOpenWindow !== undefined) {
          try {
            windowOpened = (await context.onOpenWindow(tabUrl, tabId)) === true;
          } catch {
            windowOpened = false;
          }
        }
        sendJson(response, 201, {
          tab: opened.tab,
          tabs: manager.tabs(),
          activeTabId: manager.activeTabId,
          state: opened.state,
          url: tabUrl,
          readonlyUrl: `${tabUrl}&readonly=1`,
          windowOpened,
        });
      } catch (error) {
        failOpen(response, error);
      }
      return true;
    }
    return false;
  }

  // ---- 单标签端点 ----
  const rawId = segments[0] ?? '';
  const tabId = decodeTabId(rawId);
  if (tabId === null) {
    sendJson(response, 400, { error: `标签 id 不是合法的 URL 编码: ${rawId}` });
    return true;
  }
  if (segments.length === 1) {
    if (method === 'DELETE') {
      try {
        const closed = manager.closeTab(tabId);
        sendJson(response, 200, { ...closed, tabs: manager.tabs() });
      } catch (error) {
        if (error instanceof TabNotFoundError) {
          sendJson(response, 404, { error: error.message });
          return true;
        }
        throw error;
      }
      return true;
    }
    return false;
  }
  if (segments.length === 2 && segments[1] === 'focus' && method === 'POST') {
    try {
      const tab = manager.focusTab(tabId);
      sendJson(response, 200, { activeTabId: manager.activeTabId, tab, tabs: manager.tabs() });
    } catch (error) {
      if (error instanceof TabNotFoundError) {
        sendJson(response, 404, { error: error.message });
        return true;
      }
      throw error;
    }
    return true;
  }
  if (segments.length === 2 && segments[1] === 'view' && method === 'POST') {
    let body: unknown;
    try {
      body = await readJsonBody(request);
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      sendJson(response, 400, { error: `请求体不是合法 JSON：${message}` });
      return true;
    }
    const payload =
      body !== null && typeof body === 'object' && !Array.isArray(body)
        ? (body as Record<string, unknown>)
        : null;
    const view = payload === null ? undefined : payload['view'];
    const layer = payload === null ? undefined : (payload['layer'] ?? null);
    if (view !== 'L1' && view !== 'L2' && view !== 'all') {
      sendJson(response, 400, { error: 'view 必须是 L1 / L2 / all' });
      return true;
    }
    if (layer !== null && typeof layer !== 'string') {
      sendJson(response, 400, { error: 'layer 必须是字符串或 null' });
      return true;
    }
    if (view === 'L2' && (typeof layer !== 'string' || layer.trim() === '')) {
      sendJson(response, 400, { error: 'L2 视图必须指定 layer' });
      return true;
    }
    try {
      const tab = manager.setTabView(tabId, { view, layer: view === 'L2' ? layer : null });
      sendJson(response, 200, { tab, tabs: manager.tabs() });
    } catch (error) {
      if (error instanceof TabNotFoundError) {
        sendJson(response, 404, { error: error.message });
        return true;
      }
      if (error instanceof WorkspaceSwitchError) {
        sendJson(response, 400, { error: error.message });
        return true;
      }
      throw error;
    }
    return true;
  }
  return false;
}
