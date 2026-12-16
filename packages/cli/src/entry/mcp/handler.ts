/**
 * MCP 薄层：纯函数式的 JSON-RPC 分发。
 *
 * 刻意**不**在这里碰 `stdout`：本模块只返回对象，由 `serve.ts` 负责写帧。
 * 这样"绝不污染 stdio"就是可单测的性质，而不是靠纪律。
 *
 * 工具七个（schema 在 `tools.ts`）：
 * - `report_change` / `get_architecture_state` / `export_mermaid`
 * - `open_workspace` / `propose_changes` / `clear_proposal`（实现拆到 `tool-actions.ts`）
 *
 * 之所以改成 `async`：`open_workspace` 要真的建会话（扫盘），必须 await；
 * 其它工具借此也可以等到"切仓完成后再读状态"，而不是读到半截旧世界。
 */

import { MERMAID_DEFAULTS } from '@code-scada/core';

import { pushJournalToPrimaryLiveServer } from '../../session/live-bridge.js';
import { silentLogger } from '../../shared/log.js';
import { summarizeState } from '../../session/state-summary.js';
import { WorkspaceManager } from '../../session/workspace-manager.js';
import type { WorkspaceRuntime } from '../../session/workspace-session.js';
import { isRecord, typedArg } from './args.js';
import {
  clearProposalTool,
  openWorkspaceTool,
  proposeChangesTool,
  reportActivityTool,
} from './tool-actions.js';
import { MCP_TOOLS, TOOL_NAMES } from './tools.js';

export { MCP_TOOLS, summarizeState };

export const MCP_PROTOCOL_VERSION = '2024-11-05';
export const MCP_SERVER_INFO = { name: 'code-scada', version: '0.2.0' } as const;

/** 空态时除 `open_workspace` 外的工具统一回这句，Agent 一眼知道下一步做什么。 */
const NO_WORKSPACE = '尚未打开工作区，请先调用 open_workspace 传入项目目录 root';

function ok(id: unknown, result: unknown): Record<string, unknown> {
  return { jsonrpc: '2.0', id, result };
}

function fail(id: unknown, code: number, message: string): Record<string, unknown> {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

function textResult(text: string): Record<string, unknown> {
  return { content: [{ type: 'text', text }] };
}

function errorResult(text: string): Record<string, unknown> {
  return { content: [{ type: 'text', text }], isError: true };
}

/**
 * 兼容旧签名：直接传 `WorkspaceRuntime` 时自动包一层 `WorkspaceManager`。
 * 用 WeakMap 缓存，保证"同一 runtime 的切仓结果跨多次调用保留"；
 * MCP 侧固定 `recordRecent:false`（会话隔离，防污染共享 recent-workspaces.json）。
 */
const wrapped = new WeakMap<WorkspaceRuntime, WorkspaceManager>();

function managerFor(target: WorkspaceRuntime | WorkspaceManager): WorkspaceManager {
  if (target instanceof WorkspaceManager) return target;
  const cached = wrapped.get(target);
  if (cached !== undefined) return cached;
  const manager = WorkspaceManager.create({
    logger: silentLogger,
    initialRuntime: target,
    recordRecent: false,
  });
  wrapped.set(target, manager);
  return manager;
}

/** 处理一条 JSON-RPC 消息。返回要写回的对象；通知（无 id）返回 `null`。 */
export async function handleMcpRequest(
  message: unknown,
  target: WorkspaceRuntime | WorkspaceManager,
): Promise<Record<string, unknown> | null> {
  if (!isRecord(message)) return fail(null, -32600, 'Invalid Request');

  const id = message['id'];
  const method = message['method'];
  const isNotification = id === undefined || id === null;

  if (typeof method !== 'string') {
    return isNotification ? null : fail(id, -32600, 'Invalid Request');
  }

  switch (method) {
    case 'initialize':
      return ok(id, {
        protocolVersion: MCP_PROTOCOL_VERSION,
        capabilities: { tools: {} },
        serverInfo: MCP_SERVER_INFO,
      });

    case 'notifications/initialized':
    case 'initialized':
      return null;

    case 'ping':
      return ok(id, {});

    case 'tools/list':
      return ok(id, { tools: MCP_TOOLS });

    case 'tools/call':
      return handleToolCall(id, message['params'], managerFor(target));

    default:
      return isNotification ? null : fail(id, -32601, `未知方法: ${method}`);
  }
}

async function handleToolCall(
  id: unknown,
  params: unknown,
  manager: WorkspaceManager,
): Promise<Record<string, unknown>> {
  if (!isRecord(params)) return fail(id, -32602, 'params 必须是对象');
  const name = params['name'];
  const rawArgs = params['arguments'];
  const args = isRecord(rawArgs) ? rawArgs : {};
  const toolName = typeof name === 'string' ? name : '';

  if (!TOOL_NAMES.has(toolName)) {
    return fail(id, -32602, `未知工具: ${String(name)}`);
  }

  try {
    // 切仓是唯一允许在空态下调用的工具：先建会话，再切，旧仓在新会话建好前不动。
    if (toolName === 'open_workspace') {
      return ok(id, textResult(await openWorkspaceTool(manager, args)));
    }

    const runtime = manager.current;
    if (runtime === null) return ok(id, errorResult(NO_WORKSPACE));

    if (toolName === 'report_activity') {
      return ok(id, textResult(await reportActivityTool(runtime, manager, args)));
    }

    // MCP 是**长驻**进程，但外面既没有 Watcher 也没有别的东西替它对齐磁盘。
    // 不 refresh，Agent 改完代码再问结构，拿到的永远是启动那一刻的快照——
    // 而且它不会报错，只会安静地给出过时答案，这是最坏的一种错。
    runtime.refresh();

    if (toolName === 'report_change') {
      // 先推给同仓库的运行中服务（桌面端 / dev）：命中就由它绑定并落盘，**绝不再本地
      // reportIntent**——否则同一份 journal.jsonl 会被写两遍。未命中才回退本地落盘。
      const remote = await pushJournalToPrimaryLiveServer(runtime.root, args);
      const entry = remote === null ? runtime.reportIntent(args) : remote.entry;
      const pushedTo = remote === null ? [] : [remote.url];
      return ok(
        id,
        textResult(
          JSON.stringify(
            {
              ok: true,
              at: entry.at,
              feature: entry.feature,
              summary: entry.delta.summary,
              alertsRaised: entry.delta.alertsRaised.length,
              filesAdded: entry.delta.files.added,
              edgesAdded: entry.delta.edgesAdded.length,
              pushedTo,
            },
            null,
            2,
          ),
        ),
      );
    }

    if (toolName === 'get_architecture_state') {
      return ok(id, textResult(JSON.stringify(summarizeState(runtime.state), null, 2)));
    }

    if (toolName === 'export_mermaid') {
      const level = (typedArg(args, 'level', 'string') as string | undefined) ?? MERMAID_DEFAULTS.level;
      const layer = typedArg(args, 'layer', 'string') as string | undefined;
      const direction =
        (typedArg(args, 'direction', 'string') as string | undefined) ?? MERMAID_DEFAULTS.direction;
      const includeTypeOnly = typedArg(args, 'includeTypeOnly', 'boolean') as boolean | undefined;
      const includeExternal = typedArg(args, 'includeExternal', 'boolean') as boolean | undefined;
      const includeHeader = typedArg(args, 'includeHeader', 'boolean') as boolean | undefined;
      const maxNodes = typedArg(args, 'maxNodes', 'number') as number | undefined;
      const proposal = (typedArg(args, 'proposal', 'string') as string | undefined) ?? 'active';

      const exported = runtime.exportMermaid({
        level: level as never,
        layer: layer ?? null,
        direction: direction as 'LR' | 'TB',
        includeTypeOnly: includeTypeOnly === true,
        includeExternal: includeExternal === true,
        includeHeader: includeHeader !== false,
        maxNodes: maxNodes ?? MERMAID_DEFAULTS.maxNodes,
        proposal,
      });
      return ok(id, textResult(exported.result.code));
    }

    if (toolName === 'propose_changes') {
      return ok(id, textResult(await proposeChangesTool(runtime, manager, args)));
    }

    return ok(id, textResult(await clearProposalTool(runtime, args)));
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return ok(id, errorResult(`失败: ${message}`));
  }
}
