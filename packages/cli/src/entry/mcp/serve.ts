/**
 * MCP stdio 服务循环。
 *
 * **stdout 只写 JSON-RPC 帧**，一个字都不多。所有诊断走 `stderr`（见 `log.ts`）。
 * 这不是约定而是本文件唯一做的事：读一行、分发、写一行。
 *
 * 两种入参形态（二选一）：
 * - `manager`：推荐。支持 `open_workspace` 动态切仓，也支持空态启动（多项目/多 worktree 共享一个实例）；
 * - `runtime`：旧签名，直接给一个已经打开的会话（单测与脚本用）。
 */

import { createInterface } from 'node:readline';

import type { WorkspaceManager } from '../../session/workspace-manager.js';
import type { WorkspaceRuntime } from '../../session/workspace-session.js';
import type { Logger } from '../../shared/log.js';
import { handleMcpRequest } from './handler.js';

export interface McpServeOptions {
  /** 与 `runtime` 二选一；同时给时 `manager` 优先。 */
  readonly manager?: WorkspaceManager;
  readonly runtime?: WorkspaceRuntime;
  readonly logger: Logger;
  readonly input?: NodeJS.ReadableStream;
  readonly output?: NodeJS.WritableStream;
}

export async function serveMcp(options: McpServeOptions): Promise<void> {
  const target = options.manager ?? options.runtime;
  if (target === undefined) {
    throw new Error('serveMcp 需要 manager 或 runtime 之一');
  }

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
      // `open_workspace` 要真的扫盘，所以分发是异步的；stdio 循环天然串行，无需并发控制。
      response = await handleMcpRequest(message, target);
    } catch (error) {
      const message_ = error instanceof Error ? error.message : String(error);
      options.logger.error(`MCP 分发异常: ${message_}`);
      response = { jsonrpc: '2.0', id: null, error: { code: -32603, message: message_ } };
    }

    if (response !== null) output.write(`${JSON.stringify(response)}\n`);
  }
}
