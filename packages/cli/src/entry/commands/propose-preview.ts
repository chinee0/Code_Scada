/**
 * `propose` 的输出渲染与结果类型（从 propose.ts 拆出，控制单文件行数）。
 * 文本口径不变；v0.8-A 新增"纯 modifyFiles"提示与投送结果行。
 */

import type { ArchitectureProposal, ProposalEvaluation, ProposalProgress } from '@code-scada/core';

import type { DeliveryResult } from '../../session/proposal-delivery.js';
import { summarizeProposal } from '../../session/proposal-summary.js';
import type { ProposeContext } from '../../session/state-summary.js';

/** 本模块只关心这三块；在线/离线两条路的响应形状相同。 */
export interface PreviewPayload {
  readonly proposal: ArchitectureProposal;
  readonly evaluation: ProposalEvaluation;
  readonly progress: ProposalProgress;
}

export interface FullPreview extends PreviewPayload {
  readonly context: ProposeContext | null;
  readonly delivery: DeliveryResult;
}

export interface PreviewPrintOptions {
  readonly json: boolean;
  readonly activate: boolean;
  /** 仅 --json 生效：显式 opt-in 才输出旧版完整 {proposal,evaluation,progress,context,delivery}。 */
  readonly full?: boolean | undefined;
}

export function printPreview(payload: FullPreview, options: PreviewPrintOptions): void {
  if (options.json) {
    const output =
      options.full === true
        ? payload
        : { ...summarizeProposal(payload), context: payload.context, delivery: payload.delivery };
    process.stdout.write(`${JSON.stringify(output, null, 2)}\n`);
    return;
  }

  const ops = payload.proposal.ops;
  const delta = payload.evaluation.delta;
  const progress = payload.progress;
  const lines: string[] = [];
  lines.push(
    `方案 ${payload.proposal.id}「${payload.proposal.title}」已保存${options.activate ? '（已激活预览）' : ''}`,
  );
  lines.push(
    `  操作: 新增文件 ${ops.addFiles?.length ?? 0} / 删除 ${ops.removeFiles?.length ?? 0} / 移动 ${
      ops.moveFiles?.length ?? 0
    } / 修改 ${ops.modifyFiles?.length ?? 0} / 增边 ${ops.addEdges?.length ?? 0} / 删边 ${
      ops.removeEdges?.length ?? 0
    }`,
  );
  lines.push(`  预演: ${delta.summary}`);

  const reds = delta.alertsRaised.filter((alert) => alert.severity === 'red');
  const ambers = delta.alertsRaised.filter((alert) => alert.severity === 'amber');
  lines.push(`  预演新增红灯 ${reds.length}${reds.length === 0 ? '' : ':'}`);
  for (const alert of reds) {
    const target = alert.to === null ? '' : ` → ${alert.to}`;
    const layers =
      alert.layerFrom === null || alert.layerTo === null
        ? ''
        : `（${alert.layerFrom} → ${alert.layerTo}）`;
    lines.push(`    - ${alert.rule}: ${alert.from}${target}${layers}`);
  }
  lines.push(`  预演新增提示 ${ambers.length}`);
  if (delta.alertsCleared.length > 0) {
    lines.push(`  预演消除既有告警 ${delta.alertsCleared.length}`);
  }
  if (delta.cyclesAdded.length > 0) {
    lines.push(`  预演新环 ${delta.cyclesAdded.length}:`);
    for (const cycle of delta.cyclesAdded) {
      lines.push(`    - ${cycle.scope}: ${cycle.members.join(' → ')}`);
    }
  }
  if (payload.evaluation.warnings.length > 0) {
    lines.push(`  自检警告 ${payload.evaluation.warnings.length}:`);
    for (const warning of payload.evaluation.warnings) lines.push(`    - ${warning}`);
  }
  lines.push(
    `  落地进度: ${progress.landed} / ${progress.total} 已落地（${Math.round(progress.ratio * 100)}%）`,
  );
  const pureModifies = ops.modifyFiles?.length ?? 0;
  if (progress.total === 0 && pureModifies > 0) {
    lines.push(`  （纯 modifyFiles ${pureModifies} 个；结构性进度仅追踪新增/删除/移动文件与依赖边）`);
  }
  if (progress.unplanned.length > 0) {
    // 只列前 8 条：真仓里"计划外改动"可能几十个，全铺出来会淹没上面的红灯。
    const head = progress.unplanned.slice(0, 8);
    const more = progress.unplanned.length - head.length;
    lines.push(
      `  计划外改动 ${progress.unplanned.length}: ${head.join(', ')}${more > 0 ? ` …另有 ${more} 个` : ''}`,
    );
  }
  if (payload.delivery.target !== 'url') {
    if (payload.delivery.delivered && payload.delivery.url !== null) {
      lines.push(`  已投送: ${payload.delivery.url}`);
      if (payload.delivery.readonlyUrl !== null) {
        lines.push(`  只读链接  ${payload.delivery.readonlyUrl}`);
      }
    } else if (payload.delivery.reason !== undefined) {
      lines.push(`  未投送: ${payload.delivery.reason}`);
    }
  }
  process.stdout.write(`${lines.join('\n')}\n`);
}
