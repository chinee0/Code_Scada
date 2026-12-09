/**
 * 报告渲染（Markdown / JSON / 纯文本）。
 *
 * 三条口径：
 * 1. **依赖按 `(from, to)` 聚合**——同一对文件的 value + type 只打一行，
 *    否则"一次 import"会被说成"两次依赖"；
 * 2. **默认不标注合法跨层**——跨层本身不是警报，真违规的跨层由告警段落直接凸显；
 *    需要时用 `verbose` 打开；
 * 3. 头部带上**采样边界**与**触及层分布**：报告要能回答"这份结论覆盖了什么"。
 */

import { aggregateEdgeChanges } from '@code-scada/core';
import type { AggregatedEdgeRef, StructuralDelta } from '@code-scada/core';

import {
  edgeCrossSuffix,
  edgeKindTag,
  renderSamplingLine,
  renderTouchedLayersLine,
} from '../../shared/render-meta.js';
import type { RenderMeta } from '../../shared/render-meta.js';
import type { JournalEntry } from './journal.js';

export type { RenderMeta };

const SEVERITY_LABEL: Readonly<Record<string, string>> = { red: '红灯', amber: '提示' };

/** 一条告警的 Markdown 行（journal 与 current 共用，避免两套措辞漂移）。 */
export function alertLine(alert: {
  readonly severity: string;
  readonly rule: string;
  readonly from: string;
  readonly line: number | null;
  readonly message: string;
}): string {
  const where = alert.line === null ? alert.from : `${alert.from}:${alert.line}`;
  return `- [${SEVERITY_LABEL[alert.severity] ?? alert.severity}] \`${alert.rule}\` ${where} — ${alert.message}`;
}

function renderEdgeSection(
  lines: string[],
  title: string,
  edges: StructuralDelta['edgesAdded'],
  verbose: boolean,
): void {
  if (edges.length === 0) return;
  lines.push(`## ${title}`, '');
  for (const ref of aggregateEdgeChanges(edges)) {
    lines.push(
      `- \`${ref.from}\` → \`${ref.to}\` ${edgeKindTag(ref)}${edgeCrossSuffix(ref, verbose)}`,
    );
  }
  lines.push('');
}

/** 导出 journal 存档。Markdown 面向人读，JSON 面向再加工。 */
export function renderJournal(
  entries: readonly JournalEntry[],
  format: 'md' | 'json',
  meta: RenderMeta = {},
): string {
  if (format === 'json') return `${JSON.stringify(entries, null, 2)}\n`;

  const verbose = meta.verbose === true;
  const lines: string[] = ['# Code SCADA · 意图与结构异变记录', ''];
  if (entries.length === 0) {
    lines.push('_（还没有任何上报）_', '');
    return `${lines.join('\n')}\n`;
  }
  lines.push(`共 ${entries.length} 条。`, '');
  const sampling = renderSamplingLine(meta);
  if (sampling !== null) lines.push(sampling, '');

  for (const entry of entries) {
    lines.push(`## ${entry.feature}`, '');
    lines.push(`- 时间：${entry.at}`);
    lines.push(`- 主体：${entry.actor ?? '（未署名）'}`);
    lines.push(`- 声称改动：${entry.measures}`);
    if (entry.notes !== null) lines.push(`- 备注：${entry.notes}`);
    lines.push('');
    lines.push('**系统抓到的结构异变**', '');
    lines.push(entry.delta.summary);
    lines.push('');
    if (entry.delta.alertsRaised.length > 0) {
      lines.push('新增告警：', '');
      for (const alert of entry.delta.alertsRaised) lines.push(alertLine(alert));
      lines.push('');
    }
    const touched = renderTouchedLayersLine(entry.delta, meta.projection);
    if (touched !== null) lines.push(touched, '');
    renderEdgeSection(lines, '新增依赖', entry.delta.edgesAdded, verbose);
  }
  return `${lines.join('\n')}\n`;
}

/**
 * 导出"当前相对基线的异变"（不是 journal 存档）。
 *
 * 与 `renderJournal` 共用 `alertLine` / `edgeRefLine`，保证「命令行导出的」和
 * 「`GET /api/export` 导出的」是同一份措辞——两套渲染器迟早会漂移。
 */
export function renderCurrentDelta(
  delta: StructuralDelta,
  format: 'md' | 'json',
  meta: RenderMeta = {},
): string {
  if (format === 'json') return `${JSON.stringify(delta, null, 2)}\n`;

  const verbose = meta.verbose === true;
  const lines: string[] = ['# Code SCADA · 当前结构异变', ''];
  lines.push(`- 基线：${delta.base.kind === 'git' ? `Git ${delta.base.ref ?? ''} → 当前工作区` : '启动时刻快照 → 当前工作区'}`);
  lines.push(`- 汇总：${delta.summary}`);
  const sampling = renderSamplingLine(meta);
  if (sampling !== null) lines.push(sampling);
  const touched = renderTouchedLayersLine(delta, meta.projection, meta.baseProjection);
  if (touched !== null) lines.push(touched);
  lines.push('');

  if (delta.files.added.length > 0) {
    lines.push('## 新增文件', '');
    for (const path of delta.files.added) lines.push(`- \`${path}\``);
    lines.push('');
  }
  if (delta.files.removed.length > 0) {
    lines.push('## 删除文件', '');
    for (const path of delta.files.removed) lines.push(`- \`${path}\``);
    lines.push('');
  }
  if (delta.files.changed.length > 0) {
    lines.push('## 修改文件', '');
    for (const path of delta.files.changed) lines.push(`- \`${path}\``);
    lines.push('');
  }
  if (delta.files.locSurges.length > 0) {
    lines.push('## 行数暴涨', '');
    for (const surge of delta.files.locSurges) {
      lines.push(`- \`${surge.path}\`：${surge.from} → ${surge.to}（+${surge.delta}）`);
    }
    lines.push('');
  }
  renderEdgeSection(lines, '新增依赖', delta.edgesAdded, verbose);
  if (delta.alertsRaised.length > 0) {
    lines.push('## 新增告警', '');
    for (const alert of delta.alertsRaised) lines.push(alertLine(alert));
    lines.push('');
  }

  return `${lines.join('\n')}\n`;
}
