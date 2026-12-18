/**
 * 本地 HTTP / WS 服务壳（v0.8-A：多标签 + 只读观察 + 按标签隔离的 WS 推送）。
 *
 * 只做生命周期与推送广播：路由在 `routes.ts`，业务在 `session/`。
 * 用原生 `node:http` + `ws`，不引框架。
 *
 * WS 绑定规则：连接可用 `/ws?tab=<tabId>` 绑定某标签；收到 `state` / `journal` 帧
 * 仅当 `boundTabId === 事件标签`，未绑定标签的连接只收当前焦点标签的帧。
 * 注册表函数在 `server-registry.ts`（按指纹节流写盘）。
 */

import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';

import { WebSocketServer } from 'ws';
import type { WebSocket } from 'ws';

import { ActivityHub } from '../../session/activity-hub.js';
import type { ActiveServerKind } from '../../session/live-bridge.js';
import { WorkspaceManager } from '../../session/workspace-manager.js';
import type { WorkspaceRuntime } from '../../session/workspace-session.js';
import type { Logger } from '../../shared/log.js';
import { handleRequest } from './routes.js';
import type { RouteContext } from './routes.js';
import { attachServerRegistration } from './server-registry.js';

export interface ServerOptions {
  /** 桌面端热切换入口；与 `runtime` 二选一。 */
  readonly manager?: WorkspaceManager;
  /** 旧 CLI 入口；内部自动包一层 manager，现有调用零改动。 */
  readonly runtime?: WorkspaceRuntime;
  readonly port: number;
  readonly host?: string;
  readonly logger: Logger;
  /** 写入运行中服务注册表的身份；**默认 `false`**（直接调 startServer 的单测不落盘）。 */
  readonly register?: ActiveServerKind | false;
  /** 只读观察实例：所有非 GET/HEAD 请求一律 403。 */
  readonly readonly?: boolean;
  /** 多窗口预留：`target="new_window"` 时由壳层打开新窗口；返回是否已打开。 */
  readonly onOpenWindow?: (url: string, tabId: string) => boolean | Promise<boolean>;
}

export interface ServerHandle {
  readonly port: number;
  readonly url: string;
  readonly activityHub: ActivityHub;
  close(): Promise<void>;
}

function sendJson(response: ServerResponse, status: number, payload: unknown): void {
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  response.end(`${JSON.stringify(payload, null, 2)}\n`);
}

function resolveManager(options: ServerOptions): WorkspaceManager {
  if (options.manager !== undefined) return options.manager;
  if (options.runtime !== undefined) {
    return WorkspaceManager.create({
      initialRuntime: options.runtime,
      logger: options.logger,
      watch: false,
    });
  }
  throw new Error('startServer 需要 manager 或 runtime');
}

function sendTo(socket: WebSocket, payload: unknown): void {
  if (socket.readyState === socket.OPEN) socket.send(JSON.stringify(payload));
}

export async function startServer(options: ServerOptions): Promise<ServerHandle> {
  const { logger } = options;
  const manager = resolveManager(options);
  const activityHub = new ActivityHub(manager);
  const host = options.host ?? '127.0.0.1';
  const serverReadonly = options.readonly === true;
  let baseUrl = '';
  let lastActiveTabId = manager.activeTabId;

  const server: Server = createServer((request, response) => {
    void handleRequest(request, response, makeContext()).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      logger.error(`请求处理失败 ${request.method ?? '?'} ${request.url ?? '?'}: ${message}`);
      if (!response.headersSent) sendJson(response, 500, { error: message });
      else response.end();
    });
  });

  const wss = new WebSocketServer({ server, path: '/ws' });
  /** 每个 socket 绑定的标签 id；`null` = 只跟当前焦点标签。 */
  const bindings = new Map<WebSocket, string | null>();
  const broadcast = (payload: unknown): void => {
    for (const client of wss.clients) sendTo(client, payload);
  };
  const broadcastToTab = (tabId: string, payload: unknown): void => {
    for (const [socket, bound] of bindings) {
      if (bound === tabId || (bound === null && tabId === manager.activeTabId)) {
        sendTo(socket, payload);
      }
    }
  };
  const unsubscribeSummary = activityHub.onSummary((tabs) => {
    broadcast({ type: 'activity-summary', tabs });
  });
  const makeContext = (): RouteContext => ({
    manager,
    logger,
    host,
    baseUrl,
    readonly: serverReadonly,
    activityHub,
    ...(options.onOpenWindow === undefined ? {} : { onOpenWindow: options.onOpenWindow }),
    broadcastToTab,
  });

  wss.on('connection', (socket, request) => {
    const raw = new URL(request.url ?? '/ws', 'http://localhost').searchParams.get('tab');
    const bound = raw === null || raw === '' ? null : raw;
    bindings.set(socket, bound);
    socket.on('close', () => {
      bindings.delete(socket);
    });

    const activeId = manager.activeTabId;
    sendTo(socket, {
      type: 'tabs',
      activeTabId: activeId,
      tabs: manager.tabs(),
      readonly: serverReadonly,
    });
    const runtime = bound === null ? manager.current : manager.runtimeFor(bound);
    if (runtime === null) sendTo(socket, { type: 'empty' });
    else sendTo(socket, { type: 'state', tabId: bound ?? activeId, state: runtime.state });
    const targetTab = bound ?? manager.activeTabId;
    if (targetTab !== null && manager.runtimeFor(targetTab) !== null) {
      const snapshot = activityHub.snapshotFor(targetTab);
      if (snapshot.leases.length > 0 || snapshot.recent.length > 0 || (snapshot.work?.length ?? 0) > 0) {
        sendTo(socket, { type: 'activity', tabId: targetTab, ...snapshot });
      }
    }
    const summaries = activityHub.tabSummaries();
    if (Object.values(summaries).some((summary) => summary.leases > 0)) {
      sendTo(socket, { type: 'activity-summary', tabs: summaries });
    }
  });

  const unsubscribe = manager.onTabEvent((event) => {
    if (event.kind === 'tabs') {
      broadcast({ type: 'tabs', activeTabId: event.activeTabId, tabs: event.tabs, readonly: serverReadonly });
      if (event.activeTabId !== lastActiveTabId) {
        lastActiveTabId = event.activeTabId;
        if (event.activeTabId !== null) {
          const snapshot = activityHub.snapshotFor(event.activeTabId);
          if (snapshot.leases.length > 0 || snapshot.recent.length > 0 || (snapshot.work?.length ?? 0) > 0) {
            const frame = { type: 'activity', tabId: event.activeTabId, ...snapshot };
            for (const [socket, bound] of bindings) if (bound === null) sendTo(socket, frame);
          }
        }
      }
      return;
    }
    if (event.kind === 'empty') {
      broadcast({ type: 'empty' });
      return;
    }
    // 只有绑定该标签的连接，或"未绑定且该标签就是当前焦点"的连接才收 state。
    const frame = { type: 'state', tabId: event.tabId, state: event.state };
    for (const [socket, bound] of bindings) {
      if (bound === event.tabId || (bound === null && event.tabId === manager.activeTabId)) {
        sendTo(socket, frame);
      }
    }
  });
  const unsubscribeActivity = activityHub.onActivity(({ tabId, snapshot }) => {
    broadcastToTab(tabId, { type: 'activity', tabId, ...snapshot });
  });

  await new Promise<void>((resolvePromise, reject) => {
    const onError = (error: Error): void => {
      reject(error);
    };
    server.once('error', onError);
    server.listen(options.port, host, () => {
      server.removeListener('error', onError);
      resolvePromise();
    });
  });

  const address = server.address();
  const port = typeof address === 'object' && address !== null ? address.port : options.port;
  baseUrl = `http://${host}:${port}`;

  // ---- 服务注册（默认关闭；只有 dev / desktop / standalone 入口打开）----
  let cleanupRegistration: (() => void) | null = null;
  if (options.register !== undefined && options.register !== false) {
    cleanupRegistration = attachServerRegistration({
      manager,
      kind: options.register,
      readonly: serverReadonly,
      pid: process.pid,
      port,
      host,
      url: baseUrl,
      logger,
    });
  }

  return {
    port,
    url: baseUrl,
    activityHub,
    async close(): Promise<void> {
      unsubscribe();
      unsubscribeActivity();
      unsubscribeSummary();
      activityHub.dispose();
      if (cleanupRegistration !== null) {
        cleanupRegistration();
        cleanupRegistration = null;
      }
      bindings.clear();
      for (const client of wss.clients) client.terminate();
      await new Promise<void>((resolvePromise) => {
        wss.close(() => resolvePromise());
      });
      await new Promise<void>((resolvePromise) => {
        server.close(() => resolvePromise());
      });
    },
  };
}

export type { IncomingMessage };
