/**
 * propose / MCP propose_changes 的 summary-first 返回契约（CLI 与 MCP 同源）。
 *
 * 默认不回传 `evaluation.virtualSnapshot` / `virtualProjection` / `overlay` 等原始大对象；
 * 完整预演只在显式 opt-in（CLI `--full` / `--include-raw`，MCP `includeRaw:true`）返回。
 * 这里只做纯投影，不改评估、告警、环计算或落盘语义。
 */

import type {
  Alert,
  ArchitectureProposal,
  ProposalEvaluation,
  ProposalProgress,
  StructuralDelta,
} from '@code-scada/core';

export interface ProposalSummaryView {
  readonly proposal: ArchitectureProposal;
  readonly evaluation: ProposalEvaluation;
  readonly progress: ProposalProgress;
}

export interface ProposalDeltaSummary {
  readonly summary: string;
  readonly alertsRaised: readonly Alert[];
  readonly alertsCleared: readonly Alert[];
  readonly cyclesAdded: StructuralDelta['cyclesAdded'];
  readonly cyclesRemoved: StructuralDelta['cyclesRemoved'];
}

export interface ProposalSummary {
  /** 兼容 v0.8 MCP 的顶层 id/title/summary 别名。 */
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  /** 仅方案输入（含 ops），不含任何预演虚拟世界对象。 */
  readonly proposal: ArchitectureProposal;
  readonly ops: ArchitectureProposal['ops'];
  readonly progress: ProposalProgress;
  readonly warnings: readonly string[];
  /** 虚拟世界全部告警按 rule 分项计数（键升序）；完整数组走 includeRaw。 */
  readonly virtualAlertsByRule: Readonly<Record<string, number>>;
  readonly virtualAlertsTotal: number;
  readonly delta: ProposalDeltaSummary;
  readonly annotations: ProposalEvaluation['annotations'];
}

export function virtualAlertsByRule(alerts: readonly Alert[]): Record<string, number> {
  const counts = new Map<string, number>();
  for (const alert of alerts) counts.set(alert.rule, (counts.get(alert.rule) ?? 0) + 1);
  const out: Record<string, number> = {};
  for (const rule of [...counts.keys()].sort()) out[rule] = counts.get(rule) ?? 0;
  return out;
}

export function summarizeProposal(view: ProposalSummaryView): ProposalSummary {
  const { proposal, evaluation, progress } = view;
  return {
    id: proposal.id,
    title: proposal.title,
    summary: evaluation.delta.summary,
    proposal,
    ops: proposal.ops,
    progress,
    warnings: evaluation.warnings,
    virtualAlertsByRule: virtualAlertsByRule(evaluation.virtualAlerts),
    virtualAlertsTotal: evaluation.virtualAlerts.length,
    delta: {
      summary: evaluation.delta.summary,
      alertsRaised: evaluation.delta.alertsRaised,
      alertsCleared: evaluation.delta.alertsCleared,
      cyclesAdded: evaluation.delta.cyclesAdded,
      cyclesRemoved: evaluation.delta.cyclesRemoved,
    },
    annotations: evaluation.annotations,
  };
}
