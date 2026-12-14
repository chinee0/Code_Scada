/**
 * 导出端口：把会话内存态折成 `ReportSource`（md/json 报告与 Mermaid 导出共用）。
 *
 * 抽出来的原因很具体：`workspace-session.ts` 已逼近 400 行硬线，
 * 而"状态 → 导出数据形状"这一段是纯映射、没有时序逻辑，最适合搬出去。
 * 搬走之后，编排器里只剩三行委托。
 */

import type { ProposalEvaluation, StructuralDelta } from '@code-scada/core';

import type { ReportSource } from './report-client.js';
import type { SessionState } from './session-contracts.js';

/** 仓库名（只进报告/Mermaid 头注释）：取路径最后一段，兼容 `\` 与尾斜杠。 */
export function repoNameOf(root: string): string {
  const normalized = root.replace(/\\/g, '/').replace(/\/+$/, '');
  return normalized.slice(normalized.lastIndexOf('/') + 1);
}

export interface ExportSourceInput {
  readonly state: SessionState;
  /** 需要预演态时传入；`null` 表示只导真实代码。 */
  readonly evaluation: ProposalEvaluation | null;
  readJournal(): readonly unknown[];
  computeDiff(options: {
    readonly baseRef: string;
    readonly headRef: string;
  }): { readonly delta: StructuralDelta };
}

export function exportSourceFor(input: ExportSourceInput): ReportSource {
  return {
    delta: input.state.delta,
    baselineLabel: input.state.baseline.label,
    snapshot: input.state.snapshot,
    alerts: input.state.alerts,
    repoName: repoNameOf(input.state.localRoot),
    samplingStats: input.state.samplingStats,
    samplingInclude: input.state.sampling.include ?? [],
    languages: input.state.sampling.languages,
    projection: input.state.projection,
    evaluation: input.evaluation,
    readJournal: input.readJournal,
    computeDiff: input.computeDiff,
  };
}
