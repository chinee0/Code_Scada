/**
 * 拟修改引擎的公开入口（`core` 内部按职责拆成三块，这里只做统一出口）。
 *
 * - `proposal-validate.ts`：外部 JSON → `ArchitectureProposal`（结构/路径/种类校验）；
 * - `proposal-apply.ts`：方案套在真实快照上 → 虚拟快照 + 渲染标注 + 幻觉警告；
 * - `proposal-progress.ts`：方案 vs 真实快照 → 落地对账 + 计划外改动；
 * - 本文件：`mergeProposalOps`（PATCH 增量微调）与统一 re-export。
 *
 * 全部纯函数、零 I/O，且只依赖 `../model/*`（`core-delta → core-model` 单向规则）。
 */

import type { ProposalFileModify, ProposalOps } from '../model/proposal.js';

export { validateProposalInput } from './proposal-validate.js';
export { applyProposal } from './proposal-apply.js';
export type { ApplyProposalResult } from './proposal-apply.js';
export { computeProposalProgress } from './proposal-progress.js';

function edgeKeyOf(from: string, to: string): string {
  return `${from}\u0000${to}`;
}

/** 按键去重合并：后者覆盖前者，保留首次出现的顺序。 */
function mergeByKey<T>(
  base: readonly T[] | undefined,
  patch: readonly T[] | undefined,
  keyOf: (item: T) => string,
): readonly T[] | undefined {
  if (base === undefined && patch === undefined) return undefined;
  const merged = new Map<string, T>();
  for (const item of base ?? []) merged.set(keyOf(item), item);
  for (const item of patch ?? []) merged.set(keyOf(item), item);
  return [...merged.values()];
}

/**
 * 合并两份 ops（PATCH 增量微调用）：同键后者覆盖、异键保序追加，返回**新对象**。
 *
 * `modifyFiles` 走字段级合并（补丁提供了哪个字段才覆盖哪个），其余按"路径/边键"整体替换——
 * "再加一条声明"和"把整条 addFiles 条目重写"是两件事，前者更常用。
 */
export function mergeProposalOps(base: ProposalOps, patch: ProposalOps): ProposalOps {
  const mergedModify = ((): readonly ProposalFileModify[] | undefined => {
    if (base.modifyFiles === undefined && patch.modifyFiles === undefined) return undefined;
    const map = new Map<string, ProposalFileModify>();
    for (const item of base.modifyFiles ?? []) map.set(item.path, item);
    for (const item of patch.modifyFiles ?? []) {
      const previous = map.get(item.path);
      map.set(item.path, previous === undefined ? item : { ...previous, ...item });
    }
    return [...map.values()];
  })();

  const addFiles = mergeByKey(base.addFiles, patch.addFiles, (item) => item.path);
  const removeFiles = mergeByKey(base.removeFiles, patch.removeFiles, (item) => item);
  const moveFiles = mergeByKey(base.moveFiles, patch.moveFiles, (item) => item.from);
  const addEdges = mergeByKey(base.addEdges, patch.addEdges, (item) => edgeKeyOf(item.from, item.to));
  const removeEdges = mergeByKey(
    base.removeEdges,
    patch.removeEdges,
    (item) => edgeKeyOf(item.from, item.to),
  );

  return {
    ...(addFiles === undefined ? {} : { addFiles }),
    ...(removeFiles === undefined ? {} : { removeFiles }),
    ...(moveFiles === undefined ? {} : { moveFiles }),
    ...(mergedModify === undefined ? {} : { modifyFiles: mergedModify }),
    ...(addEdges === undefined ? {} : { addEdges }),
    ...(removeEdges === undefined ? {} : { removeEdges }),
  };
}
