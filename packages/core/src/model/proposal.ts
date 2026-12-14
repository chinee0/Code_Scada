/**
 * 拟修改（Architecture Proposal）的纯类型契约 + 错误类型。
 *
 * 设计要点：**方案只是一份"意图数据"，不是补丁程序**。它描述"我打算新增/删除/移动哪些文件与边"，
 * 由 core 的纯函数 `applyProposal` 把它套在真实快照上算出"预演世界"，再与真实世界做 diff。
 * 这样"事前预演"与"落地对账"用的是同一份数据、同一套语义，不存在两套真相。
 *
 * 为什么放 `model/`：`delta/proposal` 只允许依赖 `model`（`core-delta → core-model`），
 * 而 `core-port` 的 `evaluateProposal` 需要同时看到这些类型。
 */

import type {
  MermaidProposalOverlay,
  ProposalEdgeStatus,
  ProposalNodeStatus,
} from './mermaid.js';
import type { Alert, DeclKind, LayerProjection, Snapshot, StructuralDelta, TargetKind } from './types.js';

/** 方案里声明的一条顶层声明（行号由 core 按顺序生成，方案里不需要写）。 */
export interface ProposalDeclInput {
  readonly kind: DeclKind;
  readonly name: string;
  readonly exported?: boolean;
}

export interface ProposalFileAdd {
  readonly path: string;
  readonly decls?: readonly ProposalDeclInput[];
  readonly loc?: number;
  readonly note?: string;
}

export interface ProposalFileMove {
  readonly from: string;
  readonly to: string;
  readonly note?: string;
}

export interface ProposalFileModify {
  readonly path: string;
  readonly addDecls?: readonly ProposalDeclInput[];
  readonly removeDecls?: readonly string[];
  readonly locDelta?: number;
  readonly note?: string;
}

export interface ProposalEdgeAdd {
  readonly from: string;
  readonly to: string;
  readonly typeOnly?: boolean;
  readonly deferred?: boolean;
  /** 省略时由 core 判定：`to` 在合并文件集内 → internal，否则 external。 */
  readonly targetKind?: TargetKind;
  readonly note?: string;
}

export interface ProposalEdgeRemove {
  readonly from: string;
  readonly to: string;
  readonly typeOnly?: boolean;
}

/** 六类原子操作。全部可省略，但至少得有一类（校验会拦空方案）。 */
export interface ProposalOps {
  readonly addFiles?: readonly ProposalFileAdd[];
  readonly removeFiles?: readonly string[];
  readonly moveFiles?: readonly ProposalFileMove[];
  readonly modifyFiles?: readonly ProposalFileModify[];
  readonly addEdges?: readonly ProposalEdgeAdd[];
  readonly removeEdges?: readonly ProposalEdgeRemove[];
}

export interface ArchitectureProposal {
  readonly id: string;
  readonly title: string;
  readonly actor?: string;
  readonly summary?: string;
  readonly createdAt?: string;
  readonly updatedAt?: string;
  readonly ops: ProposalOps;
}

/** 渲染标注：哪些节点/边是"拟"的，以及被移动/被删除的原位信息。 */
export interface ProposalAnnotations {
  readonly fileStatus: Record<string, ProposalNodeStatus>;
  readonly edgeStatus: Record<string, ProposalEdgeStatus>;
  /** 新路径 → 原路径。 */
  readonly movedFrom: Record<string, string>;
  /** 被拟删文件的原层（真实投影里查，供 Mermaid 分组）。 */
  readonly removedFileLayers?: Record<string, string>;
}

/** 一次完整预演：虚拟世界 + 与真实世界的差异 + 渲染标注。 */
export interface ProposalEvaluation {
  readonly proposal: ArchitectureProposal;
  readonly virtualSnapshot: Snapshot;
  readonly virtualProjection: LayerProjection;
  readonly virtualAlerts: readonly Alert[];
  readonly delta: StructuralDelta;
  readonly annotations: ProposalAnnotations;
  /** 幻觉自检：方案里提到但现实不存在的路径/边，逐条中文说明。 */
  readonly warnings: readonly string[];
  /** 可直接喂给 `renderMermaid` 的叠加态。 */
  readonly overlay: MermaidProposalOverlay;
}

export type ProposalProgressKind =
  | 'add-file'
  | 'remove-file'
  | 'move-file'
  | 'add-edge'
  | 'remove-edge';

/** 落地对账的一条：`landed` 表示真实快照里已经做到。 */
export interface ProposalProgressItem {
  readonly kind: ProposalProgressKind;
  readonly label: string;
  readonly landed: boolean;
}

export interface ProposalProgress {
  readonly proposalId: string;
  readonly total: number;
  readonly landed: number;
  readonly pending: number;
  readonly ratio: number;
  readonly items: readonly ProposalProgressItem[];
  /** 真实异变里出现了、但方案没提的路径（"计划外改动"）。 */
  readonly unplanned: readonly string[];
}

/** 方案数据非法（结构、路径、声明种类）。宿主翻成 400 / 退出码 2。 */
export class ProposalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ProposalError';
  }
}
