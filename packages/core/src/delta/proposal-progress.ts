/**
 * 落地对账：方案 vs 真实快照，逐条判定"已经做到 / 还没做到"，并揪出计划外改动。
 *
 * 只对账五类**可观测**操作：新增/删除/移动文件、新增/删除依赖。
 * `modifyFiles` 不参与——"改了几行声明"在文件级快照里没有稳定判据，
 * 硬判会天天误报（改一个函数体内部不会改变任何顶层声明）。
 */

import { compareStrings } from '../model/canonical.js';
import type {
  ArchitectureProposal,
  ProposalProgress,
  ProposalProgressItem,
} from '../model/proposal.js';
import type { Snapshot, StructuralDelta } from '../model/types.js';

function hasEdge(snapshot: Snapshot, from: string, to: string): boolean {
  return snapshot.edges.some((edge) => edge.from === from && edge.to === to);
}

export function computeProposalProgress(
  realSnapshot: Snapshot,
  proposal: ArchitectureProposal,
  realDelta?: StructuralDelta | null,
): ProposalProgress {
  const ops = proposal.ops;
  const paths = new Set(realSnapshot.files.map((file) => file.path));
  const items: ProposalProgressItem[] = [];

  for (const add of ops.addFiles ?? []) {
    items.push({ kind: 'add-file', label: `新增 ${add.path}`, landed: paths.has(add.path) });
  }
  for (const path of ops.removeFiles ?? []) {
    items.push({ kind: 'remove-file', label: `删除 ${path}`, landed: !paths.has(path) });
  }
  for (const move of ops.moveFiles ?? []) {
    items.push({
      kind: 'move-file',
      label: `移动 ${move.from} → ${move.to}`,
      landed: paths.has(move.to) && !paths.has(move.from),
    });
  }
  for (const add of ops.addEdges ?? []) {
    items.push({
      kind: 'add-edge',
      label: `新增依赖 ${add.from} → ${add.to}`,
      landed: hasEdge(realSnapshot, add.from, add.to),
    });
  }
  for (const remove of ops.removeEdges ?? []) {
    items.push({
      kind: 'remove-edge',
      label: `删除依赖 ${remove.from} → ${remove.to}`,
      landed: !hasEdge(realSnapshot, remove.from, remove.to),
    });
  }

  const total = items.length;
  const landed = items.filter((item) => item.landed).length;

  const planned = new Set<string>();
  for (const add of ops.addFiles ?? []) planned.add(add.path);
  for (const path of ops.removeFiles ?? []) planned.add(path);
  for (const move of ops.moveFiles ?? []) {
    planned.add(move.from);
    planned.add(move.to);
  }
  for (const modify of ops.modifyFiles ?? []) planned.add(modify.path);

  const unplanned: string[] = [];
  if (realDelta !== undefined && realDelta !== null) {
    const touched = new Set<string>([
      ...realDelta.files.added,
      ...realDelta.files.changed,
      ...realDelta.files.removed,
    ]);
    for (const path of [...touched].sort(compareStrings)) {
      if (!planned.has(path)) unplanned.push(path);
    }
  }

  return {
    proposalId: proposal.id,
    total,
    landed,
    pending: total - landed,
    ratio: total === 0 ? 0 : landed / total,
    items,
    unplanned,
  };
}
