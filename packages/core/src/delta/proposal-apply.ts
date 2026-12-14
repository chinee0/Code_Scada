/**
 * 预演本体：把方案套在真实快照上，产出**虚拟快照** + 渲染标注 + 幻觉警告。
 *
 * 三条不可让步的性质：
 * 1. **零污染**：绝不修改入参 `snapshot`——先深拷贝文件表与边表，再在副本上增删改。
 * 2. **顺序固定**：move → remove → add → modify → removeEdges → addEdges。
 *    顺序换了语义就换（先删后加 ≠ 先加后删），所以写死在代码里，不由调用方决定。
 * 3. **幻觉不静默**：方案提到现实不存在的路径/边，一律产出中文 `warnings`——
 *    Agent 需要的是"你写的第三条其实不存在"，不是 500，也不是假装成功。
 *
 * 确定性：所有中间结构最后都交给 `canonicalizeSnapshot` 排序归一，
 * 所以同一 `(snapshot, proposal)` 永远得到逐字节相同的虚拟快照。
 */

import { canonicalizeSnapshot } from '../model/canonical.js';
import type { ProposalEdgeStatus, ProposalNodeStatus } from '../model/mermaid.js';
import type {
  ArchitectureProposal,
  ProposalAnnotations,
  ProposalDeclInput,
} from '../model/proposal.js';
import type {
  Snapshot,
  SnapshotEdge,
  SnapshotFile,
  TargetKind,
  TopLevelDecl,
} from '../model/types.js';

function edgeKeyOf(from: string, to: string): string {
  return `${from}\u0000${to}`;
}

function cloneFile(file: SnapshotFile): SnapshotFile {
  return {
    path: file.path,
    loc: file.loc,
    topLevelDecls: file.topLevelDecls.map((decl) => ({ ...decl })),
  };
}

/** 把一条拟增声明接到文件末尾，行号按顺序续编（方案里不写行号，避免"行号幻觉"）。 */
function appendDecls(
  decls: readonly TopLevelDecl[],
  added: readonly ProposalDeclInput[],
): readonly TopLevelDecl[] {
  const out: TopLevelDecl[] = decls.map((decl) => ({ ...decl }));
  for (const decl of added) {
    out.push({
      kind: decl.kind,
      name: decl.name,
      line: out.length + 1,
      exported: decl.exported === true,
    });
  }
  return out;
}

export interface ApplyProposalResult {
  readonly snapshot: Snapshot;
  readonly annotations: ProposalAnnotations;
  readonly warnings: readonly string[];
}

/** 把方案套在真实快照上，产出虚拟快照 + 渲染标注 + 幻觉警告。 */
export function applyProposal(snapshot: Snapshot, proposal: ArchitectureProposal): ApplyProposalResult {
  const warnings: string[] = [];
  const files = new Map<string, SnapshotFile>();
  for (const file of snapshot.files) files.set(file.path, cloneFile(file));
  let edges: SnapshotEdge[] = snapshot.edges.map((edge) => ({ ...edge }));

  const fileStatus: Record<string, ProposalNodeStatus> = {};
  const edgeStatus: Record<string, ProposalEdgeStatus> = {};
  const movedFrom: Record<string, string> = {};
  const ops = proposal.ops;

  // ① 移动：入边与出边一起改写，否则旧路径会变成幽灵依赖。
  for (const move of ops.moveFiles ?? []) {
    const source = files.get(move.from);
    if (source === undefined) {
      warnings.push(`拟移动的源文件不存在：${move.from}（已跳过）`);
      continue;
    }
    if (files.has(move.to)) {
      warnings.push(`拟移动的目标已存在：${move.to}（已跳过，避免覆盖）`);
      continue;
    }
    files.delete(move.from);
    files.set(move.to, { path: move.to, loc: source.loc, topLevelDecls: source.topLevelDecls });
    edges = edges.map((edge) => {
      if (edge.from !== move.from && edge.to !== move.from) return edge;
      return {
        ...edge,
        from: edge.from === move.from ? move.to : edge.from,
        to: edge.to === move.from ? move.to : edge.to,
      };
    });
    fileStatus[move.to] = 'plan-move';
    movedFrom[move.to] = move.from;
  }

  // ② 删除文件：连带清掉所有相关边。
  for (const path of ops.removeFiles ?? []) {
    if (!files.has(path)) {
      warnings.push(`拟删文件不存在：${path}（已跳过）`);
      continue;
    }
    files.delete(path);
    edges = edges.filter((edge) => edge.from !== path && edge.to !== path);
    fileStatus[path] = 'plan-remove';
  }

  // ③ 新增文件。
  for (const add of ops.addFiles ?? []) {
    if (files.has(add.path)) {
      warnings.push(`拟增文件已存在：${add.path}（已跳过）`);
      continue;
    }
    const decls = appendDecls([], add.decls ?? []);
    files.set(add.path, {
      path: add.path,
      loc: add.loc ?? Math.max(1, decls.length),
      topLevelDecls: decls,
    });
    fileStatus[add.path] = 'plan-add';
  }

  // ④ 修改文件：声明增删 + 行数增量。
  for (const modify of ops.modifyFiles ?? []) {
    const current = files.get(modify.path);
    if (current === undefined) {
      warnings.push(`拟改文件不存在：${modify.path}（已跳过）`);
      continue;
    }
    const removed = new Set(modify.removeDecls ?? []);
    const kept = current.topLevelDecls.filter((decl) => !removed.has(decl.name));
    files.set(modify.path, {
      path: modify.path,
      loc: Math.max(1, current.loc + (modify.locDelta ?? 0)),
      topLevelDecls: appendDecls(kept, modify.addDecls ?? []),
    });
    // 同一文件既被移动又被修改时，`plan-move` 是更准确的身份（"它从哪儿搬来的"）；
    // 后写的 `plan-modify` 不能把它覆盖掉，否则画布上会丢掉"拟移"这一步。
    if (fileStatus[modify.path] === undefined) fileStatus[modify.path] = 'plan-modify';
  }

  // ⑤ 删除依赖。
  for (const remove of ops.removeEdges ?? []) {
    const before = edges.length;
    edges = edges.filter(
      (edge) =>
        !(
          edge.from === remove.from &&
          edge.to === remove.to &&
          (remove.typeOnly === undefined || edge.typeOnly === remove.typeOnly)
        ),
    );
    if (edges.length === before) {
      warnings.push(`拟删依赖不存在：${remove.from} → ${remove.to}（已跳过）`);
      continue;
    }
    edgeStatus[edgeKeyOf(remove.from, remove.to)] = 'plan-remove';
  }

  // ⑥ 新增依赖：`to` 在合并文件集内就是 internal，否则 external。
  for (const add of ops.addEdges ?? []) {
    if (!files.has(add.from)) {
      warnings.push(`拟增依赖的来源文件不存在：${add.from}（已跳过）`);
      continue;
    }
    const typeOnly = add.typeOnly === true;
    const duplicated = edges.some(
      (edge) => edge.from === add.from && edge.to === add.to && edge.typeOnly === typeOnly,
    );
    if (duplicated) {
      warnings.push(`拟增依赖已存在：${add.from} → ${add.to}（未重复添加）`);
      continue;
    }
    const targetKind: TargetKind = add.targetKind ?? (files.has(add.to) ? 'internal' : 'external');
    edges.push({
      from: add.from,
      to: add.to,
      type: 'imports',
      typeOnly,
      line: 1,
      targetKind,
      confidence: 'certain',
      ...(add.deferred === true ? { deferred: true } : {}),
    });
    edgeStatus[edgeKeyOf(add.from, add.to)] = 'plan-add';
  }

  const virtual = canonicalizeSnapshot({
    schemaVersion: snapshot.schemaVersion,
    root: snapshot.root,
    files: [...files.values()],
    edges,
  });

  return {
    snapshot: virtual,
    annotations: { fileStatus, edgeStatus, movedFrom },
    warnings,
  };
}
