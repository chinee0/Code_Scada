/**
 * 文件级依赖边：抽取与合并。
 *
 * 合并的原因很实际：同一对文件之间往往有多条 import（值、类型、re-export），
 * 逐条画出来就是一团线，合并成一条再用宽度/颜色表达总量。
 */

import type { ApiState, Signal } from '../drivers/api-types';

import { compareIds, signalFor } from './grouping';
import type { GraphEdge } from './model';
import { edgePlanStatusOf } from './proposal-overlay';

/* ------------------------------------------------------------------ */
/* 文件级（L2 / ALL）                                                  */
/* ------------------------------------------------------------------ */

export interface FileEdgeDraft {
  readonly id: string;
  readonly source: string;
  readonly target: string;
  readonly from: string;
  readonly to: string;
  readonly signal: Signal;
  readonly label: string;
  readonly total: number;
  readonly runtime: number;
  readonly typeOnly: number;
  readonly planStatus?: 'plan-add' | 'plan-remove';
}

export function fileEdgeDrafts(
  state: ApiState,
  allowed: ReadonlySet<string>,
  includeTypeOnly: boolean,
): FileEdgeDraft[] {
  const drafts: FileEdgeDraft[] = [];
  for (const edge of state.snapshot.edges) {
    if (edge.targetKind !== 'internal' || edge.confidence !== 'certain') continue;
    if (!allowed.has(edge.from) || !allowed.has(edge.to)) continue;

    let red = 0;
    let amber = 0;
    for (const alert of state.alerts) {
      if (alert.from !== edge.from || alert.to !== edge.to) continue;
      if (alert.severity === 'red') red += 1;
      else amber += 1;
    }
    const isChanged = state.delta.edgesAdded.some(
      (item) => item.from === edge.from && item.to === edge.to,
    );
    const planStatus = edgePlanStatusOf(state, edge.from, edge.to);
    drafts.push({
      id: `edge:${edge.from}->${edge.to}`,
      source: `file:${edge.from}`,
      target: `file:${edge.to}`,
      from: edge.from,
      to: edge.to,
      signal: signalFor({ red, added: false, changed: isChanged, amber }),
      label: red > 0 ? `红${red}` : '',
      total: 1,
      runtime: edge.typeOnly ? 0 : 1,
      typeOnly: edge.typeOnly ? 1 : 0,
      ...(planStatus === null ? {} : { planStatus }),
    });
  }
  void includeTypeOnly;
  return drafts;
}

/** 把同一对文件的多条 import 合并成一条边，避免视觉噪声。 */
export function mergeFileEdges(
  drafts: readonly FileEdgeDraft[],
  includeTypeOnly: boolean,
): readonly GraphEdge[] {
  const merged = new Map<string, FileEdgeDraft>();
  for (const draft of drafts) {
    const key = `${draft.from}->${draft.to}`;
    const existing = merged.get(key);
    if (existing === undefined) {
      merged.set(key, draft);
      continue;
    }
    const redCount = (existing.signal === 'red' ? 1 : 0) + (draft.signal === 'red' ? 1 : 0);
    const amberCount = (existing.signal === 'amber' ? 1 : 0) + (draft.signal === 'amber' ? 1 : 0);
    const isChanged = existing.signal === 'changed' || draft.signal === 'changed';
    merged.set(key, {
      ...existing,
      signal: signalFor({ red: redCount, added: false, changed: isChanged, amber: amberCount }),
      label: redCount > 0 ? `红${redCount}` : existing.label,
      total: existing.total + draft.total,
      runtime: existing.runtime + draft.runtime,
      typeOnly: existing.typeOnly + draft.typeOnly,
      // 合并后仍保留任一侧的拟修改标记（同一条边不会既拟增又拟删）。
      ...(existing.planStatus !== undefined
        ? {}
        : draft.planStatus === undefined
          ? {}
          : { planStatus: draft.planStatus }),
    });
  }

  return [...merged.values()]
    // 纯 type-only 的边默认隐藏：它们数量大、几乎总是指向 types.ts，会把运行主干淹掉。
    .filter((edge) => includeTypeOnly || edge.runtime > 0)
    .sort(compareIds);
}
