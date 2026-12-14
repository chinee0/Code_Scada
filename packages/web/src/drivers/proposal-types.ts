/**
 * 拟修改的 Web 侧契约（`/api/proposals*` 与 `/api/state` 的拟修改字段）。
 *
 * 与 `api-types.ts` 同样的取舍：**不从 `@code-scada/cli` import 类型**，
 * 否则 web 会反向依赖 cli，构建顺序与发包边界都会变复杂。这里是一份显式副本；
 * 字段只用一次，别扩散。
 *
 * 注意：本文件与 `api-types.ts` 之间是**纯类型**互相引用（`import type` 会被完全擦除），
 * 因此不存在运行期循环依赖。
 */

import type { ApiAlert, ApiDelta, ApiProjection, ApiSnapshot } from './api-types';

/** 文件级拟修改状态。 */
export type ProposalNodeStatus = 'plan-add' | 'plan-modify' | 'plan-move' | 'plan-remove';
/** 边级拟修改状态。 */
export type ProposalEdgeStatus = 'plan-add' | 'plan-remove';

export interface ApiProposalCounts {
  readonly addFiles: number;
  readonly removeFiles: number;
  readonly moveFiles: number;
  readonly modifyFiles: number;
  readonly addEdges: number;
  readonly removeEdges: number;
}

export interface ApiProposalSummary {
  readonly id: string;
  readonly title: string;
  readonly actor: string | null;
  readonly updatedAt: string | null;
  readonly counts: ApiProposalCounts;
  readonly active: boolean;
}

export interface ApiProposalDecl {
  readonly kind: string;
  readonly name: string;
  readonly exported?: boolean;
}

export interface ApiProposalOps {
  readonly addFiles?: readonly {
    readonly path: string;
    readonly decls?: readonly ApiProposalDecl[];
    readonly loc?: number;
    readonly note?: string;
  }[];
  readonly removeFiles?: readonly string[];
  readonly moveFiles?: readonly {
    readonly from: string;
    readonly to: string;
    readonly note?: string;
  }[];
  readonly modifyFiles?: readonly {
    readonly path: string;
    readonly addDecls?: readonly ApiProposalDecl[];
    readonly removeDecls?: readonly string[];
    readonly locDelta?: number;
    readonly note?: string;
  }[];
  readonly addEdges?: readonly {
    readonly from: string;
    readonly to: string;
    readonly typeOnly?: boolean;
    readonly deferred?: boolean;
    readonly targetKind?: 'internal' | 'external';
    readonly note?: string;
  }[];
  readonly removeEdges?: readonly {
    readonly from: string;
    readonly to: string;
    readonly typeOnly?: boolean;
  }[];
}

export interface ApiProposal {
  readonly id: string;
  readonly title: string;
  readonly actor?: string;
  readonly summary?: string;
  readonly createdAt?: string;
  readonly updatedAt?: string;
  readonly ops: ApiProposalOps;
}

/** 渲染叠加态：哪些节点/边是"拟"的，以及被删/被移的原位信息。 */
export interface ApiProposalOverlay {
  readonly id: string;
  readonly title: string;
  readonly actor?: string;
  readonly summary?: string;
  readonly fileStatus: Readonly<Record<string, ProposalNodeStatus>>;
  readonly edgeStatus?: Readonly<Record<string, ProposalEdgeStatus>>;
  /** 拟删文件的原层（虚拟快照里已经查不到，只能靠它归组）。 */
  readonly removedFileLayers?: Readonly<Record<string, string>>;
  /** 新路径 → 原路径。 */
  readonly movedFrom?: Readonly<Record<string, string>>;
}

export interface ApiProposalAnnotations {
  readonly fileStatus: Readonly<Record<string, ProposalNodeStatus>>;
  readonly edgeStatus: Readonly<Record<string, ProposalEdgeStatus>>;
  readonly movedFrom: Readonly<Record<string, string>>;
  readonly removedFileLayers?: Readonly<Record<string, string>>;
}

export interface ApiProposalEvaluation {
  readonly proposal: ApiProposal;
  readonly virtualSnapshot: ApiSnapshot;
  readonly virtualProjection: ApiProjection;
  readonly virtualAlerts: readonly ApiAlert[];
  readonly delta: ApiDelta;
  readonly annotations: ApiProposalAnnotations;
  readonly warnings: readonly string[];
  readonly overlay: ApiProposalOverlay;
}

export type ProposalProgressKind =
  | 'add-file'
  | 'remove-file'
  | 'move-file'
  | 'add-edge'
  | 'remove-edge';

export interface ApiProposalProgressItem {
  readonly kind: ProposalProgressKind;
  readonly label: string;
  readonly landed: boolean;
}

export interface ApiProposalProgress {
  readonly proposalId: string;
  readonly total: number;
  readonly landed: number;
  readonly pending: number;
  readonly ratio: number;
  readonly items: readonly ApiProposalProgressItem[];
  readonly unplanned: readonly string[];
}

/** 激活态的完整预演（`/api/state.activeProposal`）。 */
export interface ApiActiveProposal {
  readonly proposal: ApiProposal;
  readonly evaluation: ApiProposalEvaluation;
  readonly progress: ApiProposalProgress;
}

/** 画布 / 面板共用的短标签。 */
export const PLAN_STATUS_LABEL: Readonly<Record<ProposalNodeStatus, string>> = {
  'plan-add': '拟增',
  'plan-modify': '拟改',
  'plan-move': '拟移',
  'plan-remove': '拟删',
};

export const PLAN_STATUS_MARK: Readonly<Record<ProposalNodeStatus, string>> = {
  'plan-add': '+',
  'plan-modify': '~',
  'plan-move': '↦',
  'plan-remove': '✕',
};
