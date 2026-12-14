/**
 * HTTP 响应/请求体的最小公共件。
 *
 * 抽出来是被行数红线逼的，但也是对的：`routes.ts` 与 `proposal-routes.ts` 都要
 * "发 JSON、读 JSON 体、给 400"，复制两份就会在两处漂移（一处允许 1MB、一处允许 10MB 那种）。
 */

import type { IncomingMessage, ServerResponse } from 'node:http';

export const MAX_BODY_BYTES = 1_000_000;

export function sendJson(response: ServerResponse, status: number, payload: unknown): void {
  const body = `${JSON.stringify(payload, null, 2)}\n`;
  response.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  response.end(body);
}

export async function readJsonBody(request: IncomingMessage): Promise<unknown> {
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

/** 读 JSON 体并把两类失败都翻译成人话（供各路由复用）。 */
export async function readJsonOrError(
  request: IncomingMessage,
): Promise<{ readonly ok: true; readonly body: unknown } | { readonly ok: false; readonly error: string }> {
  try {
    return { ok: true, body: await readJsonBody(request) };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, error: `请求体不是合法 JSON：${message}` };
  }
}
