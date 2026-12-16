/**
 * MCP 薄层：纯函数式的 JSON-RPC 分发。
 *
 * 刻意**不**在这里碰 `stdout`：本模块只返回对象，由 `serve.ts` 负责写帧。
 * 这样"绝不污染 stdio"就是可单测的性质，而不是靠纪律。
 *
 * 工具六个（schema 在 `tools.ts`）：
 * - `report_change` / `get_architecture_state` / `export_mermaid`
 * - `propose_changes` / `clear_proposal`（拟修改预演）
 * - `open_workspace`（动态切仓：一个 MCP 实例服务多个项目与 git worktree）
 *
 * 之所以改成 `async`：`open_workspace` 要真的建会话（扫盘），必须 await；
 * 其它工具借此也可以等到"切仓完成后再读状态"，而不是读到半截旧世界。
 */

import { MERMAID_DEFAULTS } from '@code-scada/core';

import type { ActiveProposalState, ProposalSession } from '../../session/proposal-session.js';
import {
  clearProposalOnLiveServers,
  pushJournalToPrimaryLiveServer,
  pushProposalToLiveServers,
} from '../../session/live-bridge.js';
import { silentLogger } from '../../shared/log.js';
import { WorkspaceManager } from '../../session/workspace-manager.js';
import type { WorkspaceOpenInput } from '../../session/workspace-manager.js';
import { summarizeState } from '../../session/state-summary.js';
import type { WorkspaceRuntime } from '../../session/workspace-session.js';
import { MCP_TOOLS, TOOL_NAMES } from './tools.js';

export { MCP_TOOLS, summarizeState };

export const MCP_PROTOCOL_VERSION = '2024-11-05';
export const MCP_SERVER_INFO = { name: 'code-scada', version: '0.2.0' } as const;

/** 空态时除 `open_workspace` 外的工具统一回这句，Agent 一眼知道下一步做什么。 */
const NO_WORKSPACE = '尚未打开工作区，请先调用 open_workspace 传入项目目录 root';

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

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

/** 参数类型校验：客户端传错类型时给 `isError`，而不是静默退回默认值。 */
function typedArg(
  args: Record<string, unknown>,
  key: string,
  type: 'string' | 'boolean' | 'number',
): unknown {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== type) throw new Error(`${key} 必须是 ${type}，收到 ${typeof value}`);
  return value;
}

/**
 * 兼容旧签名：直接传 `WorkspaceRuntime` 时自动包一层 `WorkspaceManager`。
 * 用 WeakMap 缓存，保证"同一 runtime 的切仓结果跨多次调用保留"。
 */
const wrapped = new WeakMap<WorkspaceRuntime, WorkspaceManager>();

function managerFor(target: WorkspaceRuntime | WorkspaceManager): WorkspaceManager {
  if (target instanceof WorkspaceManager) return target;
  const cached = wrapped.get(target);
  if (cached !== undefined) return cached;
  const manager = WorkspaceManager.create({ logger: silentLogger, initialRuntime: target });
  wrapped.set(target, manager);
  return manager;
}

/** 预演结果的紧凑摘要：Agent 落码前要看的就这几项（`pushedTo` = 已热推的运行中服务）。 */
function describeProposal(active: ActiveProposalState, pushedTo: readonly string[]): string {
  const delta = active.evaluation.delta;
  const alertLine = (alert: { severity: string; rule: string; from: string; to: string | null }): string =>
    `${alert.severity} ${alert.rule}: ${alert.from}${alert.to === null ? '' : ` → ${alert.to}`}`;
  return JSON.stringify(
    {
      id: active.proposal.id,
      title: active.proposal.title,
      summary: delta.summary,
      alertsRaised: delta.alertsRaised.map(alertLine),
      alertsCleared: delta.alertsCleared.map(alertLine),
      cyclesAdded: delta.cyclesAdded.map((cycle) => `${cycle.scope}: ${cycle.members.join(' → ')}`),
      warnings: active.evaluation.warnings,
      progress: active.progress,
      pushedTo,
    },
    null,
    2,
  );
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
      const root = typedArg(args, 'root', 'string') as string | undefined;
      if (root === undefined || root.trim() === '') {
        throw new Error('open_workspace 需要 root（项目目录绝对路径）');
      }
      const { root: _ignored, ...rest } = args;
      // 其余字段交给 WorkspaceManager 逐项收窄（类型错会得到中文报错）。
      const state = await manager.open({ ...rest, root } as unknown as WorkspaceOpenInput);
      return ok(id, textResult(JSON.stringify(summarizeState(state), null, 2)));
    }

    const runtime = manager.current;
    if (runtime === null) return ok(id, errorResult(NO_WORKSPACE));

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
      const title = typedArg(args, 'title', 'string') as string | undefined;
      const ops = args['ops'];
      const idArg = typedArg(args, 'id', 'string') as string | undefined;
      const actor = typedArg(args, 'actor', 'string') as string | undefined;
      const summary = typedArg(args, 'summary', 'string') as string | undefined;
      const mode = typedArg(args, 'mode', 'string') as string | undefined;
      const activate = typedArg(args, 'activate', 'boolean') as boolean | undefined;

      if (title === undefined) throw new Error('propose_changes 需要 title');
      if (ops === undefined) throw new Error('propose_changes 需要 ops');

      const payload: Record<string, unknown> = { title, ops };
      if (idArg !== undefined) payload['id'] = idArg;
      if (actor !== undefined) payload['actor'] = actor;
      if (summary !== undefined) payload['summary'] = summary;

      const session: ProposalSession = runtime.proposals;
      let active: ActiveProposalState;
      if (mode === 'merge') {
        if (idArg === undefined) throw new Error('mode=merge 需要 id（合并到哪份方案）');
        active = session.patch(idArg, payload, { activate: activate !== false });
      } else {
        active = session.upsert(payload, { activate: activate !== false });
      }
      // 本地先落定（离线可用 + 同会话 export_mermaid 一致），再热推同仓库的运行中服务。
      const pushedTo = await pushProposalToLiveServers(runtime.root, active.proposal, activate !== false);
      return ok(id, textResult(describeProposal(active, pushedTo)));
    }

    // clear_proposal
    const clearId = typedArg(args, 'id', 'string') as string | undefined;
    const shouldDelete = typedArg(args, 'delete', 'boolean') === true;
    const session = runtime.proposals;
    if (clearId === undefined) {
      session.deactivate();
      const pushedTo = await clearProposalOnLiveServers(runtime.root, { delete: shouldDelete });
      return ok(id, textResult(JSON.stringify({ activeId: null, pushedTo }, null, 2)));
    }
    if (shouldDelete) {
      const removed = session.remove(clearId);
      const pushedTo = await clearProposalOnLiveServers(runtime.root, { id: clearId, delete: true });
      return ok(id, textResult(JSON.stringify({ ...removed, pushedTo }, null, 2)));
    }
    const wasActive = session.activeIdOf() === clearId;
    if (wasActive) session.deactivate();
    const pushedTo = await clearProposalOnLiveServers(runtime.root, { id: clearId, delete: false });
    return ok(
      id,
      textResult(
        JSON.stringify(
          { activeId: session.activeIdOf(), deactivated: wasActive, pushedTo },
          null,
          2,
        ),
      ),
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return ok(id, errorResult(`失败: ${message}`));
  }
}
