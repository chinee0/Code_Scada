/**
 * 报告渲染（Markdown / JSON）。
 *
 * 从 `journal.ts` 拆出来的理由：**读写的归读写，措辞的归措辞**。
 * `journal.ts` 只该关心"一行一条、坏了跳过"这种 I/O 细节；
 * 报告长什么样是另一件事，而且它同时被 CLI `export` 与 `GET /api/export` 复用。
 */

import type { Alert, StructuralDelta } from '@code-scada/core';

import type { JournalEntry } from './journal.js';

const SEVERITY_LABEL: Readonly<Record<string, string>> = { red: '红灯', amber: '提示' };

function alertLine(alert: Alert): string {
  const where = alert.line === null ? alert.from : `${alert.from}:${alert.line}`;
  return `- [${SEVERITY_LABEL[alert.severity] ?? alert.severity}] \`${alert.rule}\` ${where} — ${alert.message}`;
}

/** 导出报告。Markdown 面向人读，JSON 面向再加工。 */export function renderJournal(entries: readonly JournalEntry[], format: 'md' | 'json'): string {
  if (format === 'json') return `${JSON.stringify(entries, null, 2)}\n`;

  const lines: string[] = ['# Code SCADA · 意图与结构异变记录', ''];
  if (entries.length === 0) {
    lines.push('_（还没有任何上报）_', '');
    return `${lines.join('\n')}\n`;
  }
  lines.push(`共 ${entries.length} 条。`, '');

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
    if (entry.delta.edgesAdded.length > 0) {
      lines.push('新增依赖：', '');
      for (const edge of entry.delta.edgesAdded) {
        const kind = edge.typeOnly ? 'type-only' : '运行时';
        const cross =
          edge.fromLayer !== null && edge.toLayer !== null && edge.fromLayer !== edge.toLayer
            ? `（跨层 ${edge.fromLayer} → ${edge.toLayer}）`
            : '';
        lines.push(`- \`${edge.from}\` → \`${edge.to}\` ${kind}${cross}`);
      }
      lines.push('');
    }
  }
  return `${lines.join('\n')}\n`;
}

/**
 * 导出"当前相对基线的异变"（不是 journal 存档）。
 *
 * 与 `renderJournal` 共用 `alertLine`，保证「命令行导出的」和「`GET /api/export` 导出的」
 * 是同一份措辞——两套渲染器迟早会漂移。
 */
export function renderCurrentDelta(delta: StructuralDelta, format: 'md' | 'json'): string {
  if (format === 'json') return `${JSON.stringify(delta, null, 2)}\n`;

  const lines: string[] = ['# Code SCADA · 当前结构异变', ''];
  lines.push(`- 基线：${delta.base.kind === 'git' ? `Git ${delta.base.ref ?? ''}` : '启动时刻快照'}`);
  lines.push(`- 汇总：${delta.summary}`);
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
  if (delta.files.locSurges.length > 0) {
    lines.push('## 行数暴涨', '');
    for (const surge of delta.files.locSurges) {
      lines.push(`- \`${surge.path}\`：${surge.from} → ${surge.to}（+${surge.delta}）`);
    }
    lines.push('');
  }
  if (delta.edgesAdded.length > 0) {
    lines.push('## 新增依赖', '');
    for (const edge of delta.edgesAdded) {
      const cross =
        edge.fromLayer !== null && edge.toLayer !== null && edge.fromLayer !== edge.toLayer
          ? `（跨层 ${edge.fromLayer} → ${edge.toLayer}）`
          : '';
      lines.push(`- \`${edge.from}\` → \`${edge.to}\`${edge.typeOnly ? ' type-only' : ''}${cross}`);
    }
    lines.push('');
  }
  if (delta.alertsRaised.length > 0) {
    lines.push('## 新增告警', '');
    for (const alert of delta.alertsRaised) lines.push(alertLine(alert));
    lines.push('');
  }

  return `${lines.join('\n')}\n`;
}
