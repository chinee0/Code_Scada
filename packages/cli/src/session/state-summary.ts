/**
 * 全量态摘要：CLI `state` 与 MCP `get_architecture_state` 的**同一份**输出形状。
 *
 * 放在 `session/` 而不是 `entry/mcp/`：它描述的是"会话此刻长什么样"，
 * 与传输层无关；两个入口共用一份，才不会出现"CLI 说有诊断、MCP 却看不到"的漂移。
 *
 * 三条曾经踩过的坑，现在写死在这里：
 * 1. **`diagnostics` 必须出门**：tsconfig 别名没加载时，依赖会被记成 external，
 *    Agent 看到"0 违规"会以为架构很干净——实际是根本没解析。
 * 2. **`alertsByRule` 必须按规则分项**：只有总数时，`fileCycle: 3` 与 `largeFile: 3` 长得一样。
 * 3. **`alertsRaised` 不等于 `alerts`**：前者是"本次异变新增"，后者是"存量全部"。
 *    只看 delta 会把一个本来就有 40 条红灯的仓误判成干净仓库。
 */

import type { RuntimeState } from './workspace-session.js';

/** 按 `alert.rule` 分项计数，键按字典序稳定排序（空表就是 `{}`）。 */
export function alertsByRule(state: RuntimeState): Record<string, number> {
  const counts = new Map<string, number>();
  for (const alert of state.alerts) {
    counts.set(alert.rule, (counts.get(alert.rule) ?? 0) + 1);
  }
  const out: Record<string, number> = {};
  for (const rule of [...counts.keys()].sort()) out[rule] = counts.get(rule) ?? 0;
  return out;
}

/** 计数块：`summarizeState` 与 `buildProposeContext` 共用同一份算法（零重复逻辑）。 */
function summaryCounts(state: RuntimeState): {
  readonly files: number;
  readonly edges: number;
  readonly layers: number;
  readonly alertsRed: number;
  readonly alertsAmber: number;
  readonly alertsByRule: Record<string, number>;
} {
  const alertsRed = state.alerts.filter((alert) => alert.severity === 'red').length;
  return {
    files: state.snapshot.files.length,
    edges: state.snapshot.edges.length,
    layers: state.projection.names.length,
    alertsRed,
    alertsAmber: state.alerts.length - alertsRed,
    alertsByRule: alertsByRule(state),
  };
}

/** `propose --json` / `POST /api/proposals` 的自包含上下文：大屏与审阅 Agent 不必再取整张快照。 */
export interface ProposeContext {
  readonly root: string;
  readonly configSource: string | null;
  readonly sampling: RuntimeState['sampling'];
  readonly counts: ReturnType<typeof summaryCounts>;
  readonly diagnostics: readonly string[];
}

export function buildProposeContext(state: RuntimeState): ProposeContext {
  return {
    root: state.localRoot,
    configSource: state.configSource,
    sampling: state.sampling,
    counts: summaryCounts(state),
    diagnostics: state.diagnostics,
  };
}

/** 给 CLI/MCP 的紧凑状态摘要。刻意小：MCP 的上下文很贵，别塞整张快照。 */
export function summarizeState(state: RuntimeState): Record<string, unknown> {
  const active = state.activeProposal;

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
    counts: summaryCounts(state),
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
      layerFrom: alert.layerFrom,
      layerTo: alert.layerTo,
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
    /** 采样/解析层面的可操作提示（别名失配、Python 源码根等）。空数组 = 一切正常。 */
    diagnostics: state.diagnostics,
    proposalCount: state.proposals.length,
    activeProposalId: active === null ? null : active.proposal.id,
    activeProposal:
      active === null
        ? null
        : {
            title: active.proposal.title,
            summary: active.evaluation.delta.summary,
            progress: {
              total: active.progress.total,
              landed: active.progress.landed,
              pending: active.progress.pending,
            },
          },
  };
}
