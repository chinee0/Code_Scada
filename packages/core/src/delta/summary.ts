/**
 * 确定性结构事件与人话摘要。
 *
 * 从 `diff.ts` 拆出来的理由：
 * 1. 摘要模板是一套"文案规则"，与"集合差怎么算"是两件事，混在一起改文案得读四百行；
 * 2. 摘要里每个数字都必须能在 delta 的数组里数出来（红线 1：零 LLM，不做推断），
 *    单独成文件后这条约束更容易守住，也更容易被测试盯住。
 *
 * 只依赖 `model/`——不认识 `extract/`、也不认识 `analyze/`。
 */

import type {
  Alert,
  CycleChange,
  DeclChange,
  DeclKind,
  EdgeChange,
  LocSurge,
  StructuralEvent,
} from '../model/types.js';

const KIND_LABEL: Readonly<Record<DeclKind, string>> = {
  const: '常量',
  function: '函数',
  class: '类',
  interface: '接口',
  type: '类型',
};

const KIND_ORDER: readonly DeclKind[] = ['function', 'class', 'interface', 'type', 'const'];

function kindBreakdown(decls: readonly DeclChange[]): string {
  const counts = new Map<DeclKind, number>();
  for (const decl of decls) counts.set(decl.kind, (counts.get(decl.kind) ?? 0) + 1);
  return KIND_ORDER.filter((kind) => (counts.get(kind) ?? 0) > 0)
    .map((kind) => `${KIND_LABEL[kind]} ${counts.get(kind) ?? 0}`)
    .join('、');
}

/**
 * 摘要由事件计数渲染，**不做任何推断**（红线 1）。
 * 每一句里的数字都能在 `StructuralDelta` 的对应数组里数出来。
 */
export function renderSummary(input: {
  readonly filesAdded: number;
  readonly filesRemoved: number;
  readonly sursges: readonly LocSurge[];
  readonly declsAdded: readonly DeclChange[];
  readonly declsRemoved: readonly DeclChange[];
  readonly edgesAdded: readonly EdgeChange[];
  readonly edgesRemoved: readonly EdgeChange[];
  readonly alertsRaised: readonly Alert[];
  readonly alertsCleared: readonly Alert[];
  readonly cyclesAdded: readonly CycleChange[];
}): string {
  const parts: string[] = [];

  if (input.filesAdded > 0) parts.push(`新增 ${input.filesAdded} 个文件`);
  if (input.filesRemoved > 0) parts.push(`删除 ${input.filesRemoved} 个文件`);

  if (input.declsAdded.length > 0) {
    parts.push(`新增 ${input.declsAdded.length} 个顶层声明（${kindBreakdown(input.declsAdded)}）`);
  }
  if (input.declsRemoved.length > 0) {
    parts.push(`删除 ${input.declsRemoved.length} 个顶层声明`);
  }

  if (input.edgesAdded.length > 0) {
    const cross = input.edgesAdded.filter(
      (edge) => edge.fromLayer !== null && edge.toLayer !== null && edge.fromLayer !== edge.toLayer,
    );
    const runtime = input.edgesAdded.filter((edge) => !edge.typeOnly).length;
    const detail: string[] = [];
    if (cross.length > 0) detail.push(`其中 ${cross.length} 条跨层`);
    if (runtime !== input.edgesAdded.length) {
      detail.push(`${input.edgesAdded.length - runtime} 条 type-only`);
    }
    parts.push(
      detail.length === 0
        ? `新增 ${input.edgesAdded.length} 条依赖`
        : `新增 ${input.edgesAdded.length} 条依赖（${detail.join('，')}）`,
    );
  }
  if (input.edgesRemoved.length > 0) parts.push(`移除 ${input.edgesRemoved.length} 条依赖`);

  if (input.cyclesAdded.length > 0) parts.push(`新增 ${input.cyclesAdded.length} 个运行时环`);

  if (input.alertsRaised.length > 0) {
    const red = input.alertsRaised.filter((alert) => alert.severity === 'red').length;
    const amber = input.alertsRaised.length - red;
    const detail: string[] = [];
    if (red > 0) detail.push(`${red} 条红灯`);
    if (amber > 0) detail.push(`${amber} 条提示`);
    parts.push(`新增告警 ${input.alertsRaised.length} 条（${detail.join('，')}）`);
  }
  if (input.alertsCleared.length > 0) parts.push(`消除告警 ${input.alertsCleared.length} 条`);

  if (input.sursges.length > 0) {
    const max = input.sursges.reduce((acc, surge) => Math.max(acc, surge.delta), 0);
    parts.push(`${input.sursges.length} 个文件行数暴涨（最大 +${max}）`);
  }

  return parts.length === 0 ? '无结构变化' : parts.join('；');
}

/* ------------------------------------------------------------------ */
/* 主流程                                                              */
/* ------------------------------------------------------------------ */

export function buildEvents(input: {
  readonly addedFiles: readonly string[];
  readonly removedFiles: readonly string[];
  readonly declsAdded: readonly DeclChange[];
  readonly declsRemoved: readonly DeclChange[];
  readonly edgesAdded: readonly EdgeChange[];
  readonly edgesRemoved: readonly EdgeChange[];
  readonly alertsRaised: readonly Alert[];
  readonly alertsCleared: readonly Alert[];
  readonly cyclesAdded: readonly CycleChange[];
  readonly cyclesRemoved: readonly CycleChange[];
  readonly locSurges: readonly LocSurge[];
}): StructuralEvent[] {
  const events: StructuralEvent[] = [];
  const push = (code: string, args: StructuralEvent['args']): void => {
    events.push({ code, args });
  };

  for (const path of input.addedFiles) push('FILE_ADDED', { path });
  for (const path of input.removedFiles) push('FILE_REMOVED', { path });

  for (const decl of input.declsAdded) {
    push('DECL_ADDED', { path: decl.path, kind: decl.kind, name: decl.name, line: decl.line ?? 0 });
  }
  for (const decl of input.declsRemoved) {
    push('DECL_REMOVED', {
      path: decl.path,
      kind: decl.kind,
      name: decl.name,
      line: decl.line ?? 0,
    });
  }

  for (const edge of input.edgesAdded) {
    push('EDGE_ADDED', { from: edge.from, to: edge.to, typeOnly: edge.typeOnly });
    if (edge.fromLayer !== null && edge.toLayer !== null && edge.fromLayer !== edge.toLayer) {
      push('EDGE_CROSS_LAYER_ADDED', {
        from: edge.from,
        to: edge.to,
        fromLayer: edge.fromLayer,
        toLayer: edge.toLayer,
        typeOnly: edge.typeOnly,
      });
    }
  }
  for (const edge of input.edgesRemoved) {
    push('EDGE_REMOVED', { from: edge.from, to: edge.to, typeOnly: edge.typeOnly });
    if (edge.fromLayer !== null && edge.toLayer !== null && edge.fromLayer !== edge.toLayer) {
      push('EDGE_CROSS_LAYER_REMOVED', {
        from: edge.from,
        to: edge.to,
        fromLayer: edge.fromLayer,
        toLayer: edge.toLayer,
        typeOnly: edge.typeOnly,
      });
    }
  }

  for (const alert of input.alertsRaised) {
    push('ALERT_RAISED', { rule: alert.rule, severity: alert.severity, from: alert.from });
  }
  for (const alert of input.alertsCleared) {
    push('ALERT_CLEARED', { rule: alert.rule, severity: alert.severity, from: alert.from });
  }

  for (const cycle of input.cyclesAdded) {
    push('CYCLE_ADDED', { scope: cycle.scope, members: cycle.members.join(',') });
  }
  for (const cycle of input.cyclesRemoved) {
    push('CYCLE_REMOVED', { scope: cycle.scope, members: cycle.members.join(',') });
  }

  for (const surge of input.locSurges) {
    push('LOC_SURGE', { path: surge.path, from: surge.from, to: surge.to, delta: surge.delta });
  }

  return events;
}
