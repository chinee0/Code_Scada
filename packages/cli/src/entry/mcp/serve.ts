/**
 * MCP stdio 服务循环。
 *
 * **stdout 只写 JSON-RPC 帧**，一个字都不多。所有诊断走 `stderr`（见 `log.ts`）。
 * 这不是约定而是本文件唯一做的事：读一行、分发、写一行。
 */

import { createInterface } from 'node:readline';

import type { Logger } from '../../shared/log.js';
import type { WorkspaceRuntime } from '../../session/workspace-session.js';
import { handleMcpRequest } from './handler.js';

export interface McpServeOptions {
  readonly runtime: WorkspaceRuntime;
  readonly logger: Logger;
  readonly input?: NodeJS.ReadableStream;
  readonly output?: NodeJS.WritableStream;
}

export async function serveMcp(options: McpServeOptions): Promise<void> {
  const input = options.input ?? process.stdin;
  const output = options.output ?? process.stdout;

  const lines = createInterface({ input, crlfDelay: Infinity });

  for await (const line of lines) {
    const trimmed = line.trim();
    if (trimmed === '') continue;

    let message: unknown;
    try {
      message = JSON.parse(trimmed);
    } catch {
      output.write(`${JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } })}\n`);
      continue;
    }

    let response: Record<string, unknown> | null;
    try {
      response = handleMcpRequest(message, options.runtime);
    } catch (error) {
      const message_ = error instanceof Error ? error.message : String(error);
      options.logger.error(`MCP 分发异常: ${message_}`);
      response = { jsonrpc: '2.0', id: null, error: { code: -32603, message: message_ } };
    }

    if (response !== null) output.write(`${JSON.stringify(response)}\n`);
  }
}
