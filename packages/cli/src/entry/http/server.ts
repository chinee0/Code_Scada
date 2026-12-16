/**
 * 本地 HTTP / WS 服务壳。
 *
 * 只做生命周期与推送广播：路由在 `routes.ts`，业务在 `session/`。
 * 用原生 `node:http` + `ws`，不引框架：路由一共十条，框架的价值抵不过它带进来的依赖面。
 *
 * 服务注册（`register: 'dev' | 'desktop'`）：监听成功后把真实端口与当前 `localRoot`
 * 写进用户级注册表，CLI / MCP 据此发现并热推；`localRoot` 真正变化时才更新注册表
 * （普通源码保存会触发大量状态重算，绝不能每次都写盘）。关闭时同步注销，不留残留。
 */

import { randomUUID } from 'node:crypto';
import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';

import { WebSocketServer } from 'ws';

import {
  normalizeRootKey,
  registerServerInstance,
  unregisterServerInstance,
} from '../../session/live-bridge.js';
import type { ActiveServerKind, ActiveServerRecord } from '../../session/live-bridge.js';
import { WorkspaceManager } from '../../session/workspace-manager.js';
import type { RuntimeState, WorkspaceRuntime } from '../../session/workspace-session.js';
import type { Logger } from '../../shared/log.js';
import { handleRequest } from './routes.js';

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
}

export interface ServerHandle {
  readonly port: number;
  readonly url: string;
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

export async function startServer(options: ServerOptions): Promise<ServerHandle> {
  const { logger } = options;
  const manager = resolveManager(options);
  const host = options.host ?? '127.0.0.1';

  const server: Server = createServer((request, response) => {
    void handleRequest(request, response, context).catch((error: unknown) => {
      const message = error instanceof Error ? error.message : String(error);
      logger.error(`请求处理失败 ${request.method ?? '?'} ${request.url ?? '?'}: ${message}`);
      if (!response.headersSent) sendJson(response, 500, { error: message });
      else response.end();
    });
  });

  const wss = new WebSocketServer({ server, path: '/ws' });
  const broadcast = (payload: unknown): void => {
    const text = JSON.stringify(payload);
    for (const client of wss.clients) {
      if (client.readyState === client.OPEN) client.send(text);
    }
  };
  const context = { manager, logger, host, broadcast };

  wss.on('connection', (socket) => {
    const state = manager.state;
    socket.send(JSON.stringify(state === null ? { type: 'empty' } : { type: 'state', state }));
  });

  const unsubscribe = manager.onChange((state) => {
    broadcast(state === null ? { type: 'empty' } : { type: 'state', state });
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
  const url = `http://${host}:${port}`;

  // ---- 服务注册（默认关闭；只有 dev / desktop 入口打开）----
  let cleanupRegistration: (() => void) | null = null;
  if (options.register === 'dev' || options.register === 'desktop') {
    const kind: ActiveServerKind = options.register;
    const id = `${process.pid}-${port}-${randomUUID().slice(0, 8)}`;
    const startedAt = new Date().toISOString();
    const recordFor = (state: RuntimeState | null): ActiveServerRecord => ({
      id,
      pid: process.pid,
      url,
      port,
      host,
      kind,
      localRoot: state?.localRoot ?? null,
      startedAt,
      updatedAt: new Date().toISOString(),
    });

    let lastRootKey = normalizeRootKey(manager.state?.localRoot ?? null);
    registerServerInstance(recordFor(manager.state), logger);

    const unsubscribeRegistration = manager.onChange((state) => {
      const nextRootKey = normalizeRootKey(state?.localRoot ?? null);
      // 只有"换了仓库"才写注册表：源码保存引发的频繁重算不该刷新 updatedAt。
      if (nextRootKey === lastRootKey) return;
      lastRootKey = nextRootKey;
      registerServerInstance(recordFor(state), logger);
    });

    const onExit = (): void => {
      unregisterServerInstance(id, logger);
    };
    process.once('exit', onExit);

    cleanupRegistration = () => {
      unsubscribeRegistration();
      process.off('exit', onExit);
      unregisterServerInstance(id, logger);
    };
  }

  return {
    port,
    url,
    async close(): Promise<void> {
      unsubscribe();
      if (cleanupRegistration !== null) {
        cleanupRegistration();
        cleanupRegistration = null;
      }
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
