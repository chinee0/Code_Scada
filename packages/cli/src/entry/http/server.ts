/**
 * 本地 HTTP / WS 服务壳。
 *
 * 只做生命周期与推送广播：路由在 `routes.ts`，业务在 `session/`。
 * 用原生 `node:http` + `ws`，不引框架：路由一共十条，框架的价值抵不过它带进来的依赖面。
 */

import { createServer } from 'node:http';
import type { IncomingMessage, Server, ServerResponse } from 'node:http';

import { WebSocketServer } from 'ws';

import type { WorkspaceRuntime } from '../../session/workspace-session.js';
import type { Logger } from '../../shared/log.js';
import { handleRequest } from './routes.js';

export interface ServerOptions {
  readonly runtime: WorkspaceRuntime;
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

export async function startServer(options: ServerOptions): Promise<ServerHandle> {
  const { runtime, logger } = options;
  const host = options.host ?? '127.0.0.1';
  const context = { runtime, logger, host };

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
    socket.send(JSON.stringify({ type: 'state', state: runtime.state }));
  });

  const unsubscribe = runtime.onChange((state) => {
    broadcast({ type: 'state', state });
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
