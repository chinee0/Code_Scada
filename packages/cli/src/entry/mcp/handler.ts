/**
 * MCP 薄层：纯函数式的 JSON-RPC 分发。
 *
 * 刻意**不**在这里碰 `stdout`：本模块只返回对象，由 `serve.ts` 负责写帧。
 * 这样"绝不污染 stdio"就是可单测的性质，而不是靠纪律。
 *
 * 工具只有两个，且都直接复用 core + journal 的既有逻辑，零重复业务代码：
 * - `report_change`：上报意图并自动绑定当刻结构异变
 * - `get_architecture_state`：取当前层态势 / 告警 / 相对基线异变
 */

import type { RuntimeState, WorkspaceRuntime } from '../../session/workspace-session.js';

export const MCP_PROTOCOL_VERSION = '2024-11-05';
export const MCP_SERVER_INFO = { name: 'code-scada', version: '0.2.0' } as const;

export const MCP_TOOLS = [
  {
    name: 'report_change',
    description:
      '上报一次改动意图（你打算/刚做了什么）。服务端会自动抓取当刻的结构异变并绑定成一条记录，写入 .scada/journal.jsonl。',
    inputSchema: {
      type: 'object',
      properties: {
        feature: { type: 'string', description: '这次改动的功能名（人话）' },
        measures: { type: 'string', description: '具体动了什么（文件/函数级别）' },
        notes: { type: 'string', description: '可选备注' },
        actor: { type: 'string', description: '可选署名（哪个 agent / 谁）' },
      },
      required: ['feature', 'measures'],
      additionalProperties: false,
    },
  },
  {
    name: 'get_architecture_state',
    description:
      '取当前代码结构状态：层态势、告警（只亮灯不阻断）、相对基线的结构异变。返回紧凑 JSON。',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
  },
] as const;

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function ok(id: unknown, result: unknown): Record<string, unknown> {
  return { jsonrpc: '2.0', id, result };
}

function fail(id: unknown, code: number, message: string): Record<string, unknown> {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

/** 给 MCP 客户端的状态摘要。刻意小：MCP 的上下文很贵，别塞整张快照。 */
export function summarizeState(state: RuntimeState): Record<string, unknown> {
  return {
    root: state.localRoot,
    git: {
      isRepository: state.git.isRepository,
      head: state.git.head,
      branch: state.git.branch,
      reason: state.git.reason,
    },
    baseline: state.baseline,
    configSource: state.configSource,
    sampling: state.sampling,
    counts: {
      files: state.snapshot.files.length,
      edges: state.snapshot.edges.length,
      layers: state.projection.names.length,
      alertsRed: state.alerts.filter((alert) => alert.severity === 'red').length,
      alertsAmber: state.alerts.filter((alert) => alert.severity === 'amber').length,
    },
    layers: state.projection.layers.map((layer) => ({
      name: layer.name,
      files: layer.files.length,
      loc: layer.loc,
      decls: layer.declCount,
      out: layer.edgeOut,
      in: layer.edgeIn,
    })),
    alerts: state.alerts.map((alert) => ({
      rule: alert.rule,
      severity: alert.severity,
      from: alert.from,
      to: alert.to,
      line: alert.line,
      message: alert.message,
    })),
    delta: {
      summary: state.delta.summary,
      filesAdded: state.delta.files.added,
      filesRemoved: state.delta.files.removed,
      filesChanged: state.delta.files.changed,
      declsAdded: state.delta.declsAdded,
      edgesAdded: state.delta.edgesAdded,
      alertsRaised: state.delta.alertsRaised.map((alert) => `${alert.rule}@${alert.from}`),
    },
  };
}

/**
 * 处理一条 JSON-RPC 消息。返回要写回的对象；通知（无 id）返回 `null`。
 * 不抛错：任何内部失败都变成 JSON-RPC error 或 `isError` 的工具结果。
 */
export function handleMcpRequest(
  message: unknown,
  runtime: WorkspaceRuntime,
): Record<string, unknown> | null {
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
      return handleToolCall(id, message['params'], runtime);

    default:
      return isNotification ? null : fail(id, -32601, `未知方法: ${method}`);
  }
}

function handleToolCall(
  id: unknown,
  params: unknown,
  runtime: WorkspaceRuntime,
): Record<string, unknown> {
  if (!isRecord(params)) return fail(id, -32602, 'params 必须是对象');
  const name = params['name'];
  const rawArgs = params['arguments'];
  const args = isRecord(rawArgs) ? rawArgs : {};

  try {
    if (name !== 'report_change' && name !== 'get_architecture_state') {
      return fail(id, -32602, `未知工具: ${String(name)}`);
    }

    // MCP 是**长驻**进程，但外面既没有 Watcher 也没有别的东西替它对齐磁盘。
    // 不做这一步，Agent 改完代码再问结构，拿到的永远是启动那一刻的快照——
    // 而且它不会报错，只会安静地给出过时答案，这是最坏的一种错。
    // refresh() 内部还会顺带检查 Git HEAD（用户可能刚 commit 过）。
    runtime.refresh();

    if (name === 'report_change') {
      const entry = runtime.reportIntent(args);
      return ok(id, {
        content: [
          {
            type: 'text',
            text: JSON.stringify(
              {
                ok: true,
                at: entry.at,
                feature: entry.feature,
                summary: entry.delta.summary,
                alertsRaised: entry.delta.alertsRaised.length,
                filesAdded: entry.delta.files.added,
                edgesAdded: entry.delta.edgesAdded.length,
              },
              null,
              2,
            ),
          },
        ],
      });
    }

    if (name === 'get_architecture_state') {
      return ok(id, {
        content: [
          {
            type: 'text',
            text: JSON.stringify(summarizeState(runtime.state), null, 2),
          },
        ],
      });
    }

    return fail(id, -32602, `未知工具: ${String(name)}`);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return ok(id, { content: [{ type: 'text', text: `失败: ${message}` }], isError: true });
  }
}
