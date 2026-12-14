/**
 * 本地 HTTP / WS 服务壳。
 *
 * 只做生命周期与推送广播：路由在 `routes.ts`，业务在 `session/`。
 * 用原生 `node:http` + `ws`，不引框架：路由一共十条，框架的价值抵不过它带进来的依赖面。
 */

import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';

import { WebSocketServer } from 'ws';

import { WorkspaceManager } from '../../session/workspace-manager.js';
import type { WorkspaceRuntime } from '../../session/workspace-session.js';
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
  const context = { manager, logger, host };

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

  return {
    port,
    url: `http://${host}:${port}`,
    async close(): Promise<void> {
      unsubscribe();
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
