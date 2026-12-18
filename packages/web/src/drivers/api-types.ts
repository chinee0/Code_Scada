/**
 * `/api/state` 等接口的**结构性**类型（只描述前端用到的字段）。
 *
 * 刻意不从 `@code-scada/cli` import 类型：那会让 web 反向依赖 cli，
 * 构建顺序与发包边界都会变复杂。这里是一份显式的、可读的契约副本；
 * 一旦后端改字段，`tsc` 不会替我们报错——所以每个字段只用一次，别扩散。
 */

import type {
  ApiActiveProposal,
  ApiProposalCounts,
  ApiProposalOverlay,
  ApiProposalProgress,
  ApiProposalSummary,
} from './proposal-types';

export type Signal = 'red' | 'added' | 'changed' | 'amber' | 'normal';
/** 工作区项目类型：仅用于展示与后续适配器路由；当前扫描器按 sampling.languages 决定实际语言。 */
export type ProjectType = 'auto' | 'ts' | 'python' | 'mixed';

/** 标签持久化视图：L1 层间 / 指定层的 L2 / 全景。 */
export interface ApiWorkspaceView {
  readonly view: 'L1' | 'L2' | 'all';
  readonly layer: string | null;
}

export interface ApiWorkspaceSpec {
  readonly root: string;
  readonly projectType: ProjectType;
  readonly scope: readonly string[];
  readonly configPath: string | null;
  readonly tsconfigPath: string | null;
  readonly includeTests: boolean | null;
  readonly pythonPaths?: readonly string[];
}

export interface ApiRecentWorkspace extends ApiWorkspaceSpec {
  readonly name: string;
  readonly openedAt: string;
  readonly branch?: string | null;
}

/** 服务端多标签宿主中的一个标签（`GET /api/tabs`、`/api/workspace`）。 */
export interface ApiTabSummary {
  readonly tabId: string;
  readonly label: string;
  readonly root: string;
  readonly branch: string | null;
  readonly configSource: string | null;
  readonly activeProposalId: string | null;
  /** 服务端当前焦点标签（多窗口共享）。 */
  readonly active: boolean;
  readonly configPath: string | null;
  readonly scope: readonly string[];
  /** 标签持久化视图（服务端恢复 / 复制深链用）。 */
  readonly view?: ApiWorkspaceView | null;
}

/** 全局方案收件箱条目（`GET /api/inbox`）。 */
export interface ApiInboxItem {
  readonly workspaceId: string;
  readonly root: string;
  readonly label: string;
  readonly branch: string | null;
  readonly configPath: string | null;
  readonly scope: readonly string[];
  readonly projectType: ProjectType;
  readonly tsconfigPath: string | null;
  readonly includeTests: boolean | null;
  readonly pythonPaths: readonly string[];
  readonly proposalId: string;
  readonly title: string;
  readonly actor: string | null;
  readonly updatedAt: string;
  readonly counts: ApiProposalCounts;
  readonly status: 'active' | 'saved';
  readonly openTabId: string | null;
  readonly progress: ApiProposalProgress | null;
}

export interface ApiInboxResponse {
  readonly items: readonly ApiInboxItem[];
  readonly workspaceCount: number;
}

export interface ApiWorkspaceInfo {
  readonly active: ApiWorkspaceSpec | null;
  readonly recent: readonly ApiRecentWorkspace[];
  readonly activeTabId?: string | null;
  readonly tabs?: readonly ApiTabSummary[];
  readonly readonly?: boolean;
}

/** 节点角色：层包裹块 / 子目录包裹块 / 文件。 */
export type NodeKind = 'layer' | 'dir' | 'file';

export interface ApiDecl {
  readonly kind: string;
  readonly name: string;
  readonly line: number;
  readonly exported: boolean;
}

export interface ApiFile {
  readonly path: string;
  readonly loc: number;
  readonly topLevelDecls: readonly ApiDecl[];
}

export interface ApiEdge {
  readonly from: string;
  readonly to: string;
  readonly type: string;
  readonly typeOnly: boolean;
  readonly line: number;
  readonly targetKind: 'internal' | 'external';
  readonly confidence: 'certain' | 'maybe';
  /** Python 函数/方法体内的延迟 import。 */
  readonly deferred?: boolean;
}

export interface ApiSnapshot {
  readonly schemaVersion: number;
  readonly root: string;
  readonly files: readonly ApiFile[];
  readonly edges: readonly ApiEdge[];
}

export interface ApiLayer {
  readonly name: string;
  readonly files: readonly string[];
  readonly loc: number;
  readonly declCount: number;
  readonly edgeOut: number;
  readonly edgeIn: number;
}

export interface ApiLayerEdge {
  readonly from: string;
  readonly to: string;
  readonly total: number;
  readonly runtime: number;
  readonly typeOnly: number;
}

export interface ApiDisplayNode {
  readonly id: string;
  readonly label: string;
  readonly path: string;
  readonly parent: string | null;
  readonly children: readonly string[];
}

export interface ApiDisplayTree {
  readonly root: string | null;
  readonly nodes: readonly ApiDisplayNode[];
  readonly fileParent: Readonly<Record<string, string>>;
  readonly layerAnchor: Readonly<Record<string, string>>;
}

export interface ApiProjection {
  readonly names: readonly string[];
  readonly fileLayer: Readonly<Record<string, string>>;
  readonly layers: readonly ApiLayer[];
  readonly layerEdges: readonly ApiLayerEdge[];
  readonly display: ApiDisplayTree;
}

export interface ApiAlert {
  readonly rule: string;
  readonly severity: 'red' | 'amber';
  readonly from: string;
  readonly to: string | null;
  readonly line: number | null;
  readonly layerFrom: string | null;
  readonly layerTo: string | null;
  readonly message: string;
  readonly members?: readonly string[];
  readonly declKind?: string;
  readonly declName?: string;
}

export interface ApiEdgeChange {
  readonly from: string;
  readonly to: string;
  readonly typeOnly: boolean;
  readonly line: number | null;
  readonly fromLayer: string | null;
  readonly toLayer: string | null;
}

export interface ApiDelta {
  readonly base: { readonly kind: string; readonly ref?: string };
  readonly head: { readonly kind: string };
  readonly summary: string;
  readonly files: {
    readonly added: readonly string[];
    readonly removed: readonly string[];
    readonly changed: readonly string[];
    readonly locSurges: readonly { path: string; from: number; to: number; delta: number }[];
  };
  readonly declsAdded: readonly { path: string; kind: string; name: string; line: number | null }[];
  readonly edgesAdded: readonly ApiEdgeChange[];
  readonly alertsRaised: readonly ApiAlert[];
  /** 预演/历史对比里"被消除的告警"（真实基线对比通常为空）。 */
  readonly alertsCleared?: readonly ApiAlert[];
  readonly cyclesAdded?: readonly { readonly scope: string; readonly members: readonly string[] }[];
}

export interface ApiGitStatus {
  readonly isRepository: boolean;
  readonly head: string | null;
  readonly branch: string | null;
  readonly remote: string | null;
  readonly reason: string | null;
}

export interface ApiState {
  readonly localRoot: string;
  readonly editorScheme: string;
  readonly observedAtMs: number;
  readonly git: ApiGitStatus;
  readonly configSource: string | null;
  readonly sampling: {
    readonly includeTests: boolean;
    readonly exclude: readonly string[];
    /** 子树聚焦前缀（`--scope` / `sampling.include`）。 */
    readonly include?: readonly string[];
    /** 实际采样语言。 */
    readonly languages?: readonly ('ts' | 'python')[];
  };
  readonly snapshot: ApiSnapshot;
  readonly projection: ApiProjection;
  readonly alerts: readonly ApiAlert[];
  readonly delta: ApiDelta;
  readonly baseline: { readonly label: { kind: string; ref?: string }; readonly sha: string | null };
  /** 采样/解析层面的可操作提示（如"疑似路径别名未加载"）。 */
  readonly diagnostics?: readonly string[];
  /** 已保存的拟修改方案摘要（顶栏 `拟修改 · N` 用）。 */
  readonly proposals?: readonly ApiProposalSummary[];
  /** 激活态的完整预演；未激活时为 null。 */
  readonly activeProposal?: ApiActiveProposal | null;
  /**
   * 仅"预演生效态"带：图构建器直接读它决定节点/边的 `plan-*` 标注。
   * 真实态没有这个字段，所以画布代码不需要关心"现在是不是预演"。
   */
  readonly proposalOverlay?: ApiProposalOverlay | null;
}

export interface ApiRefEntry {
  readonly name: string;
  readonly sha: string;
  readonly kind: 'branch' | 'tag';
}

export interface ApiCommit {
  readonly sha: string;
  readonly shortSha: string;
  readonly subject: string;
  readonly date: string;
}

export interface ApiRefs {
  readonly isRepository: boolean;
  readonly head: string | null;
  readonly branch: string | null;
  readonly reason: string | null;
  readonly refs: readonly ApiRefEntry[];
  readonly commits: readonly ApiCommit[];
  readonly githubUrl: string | null;
}

export interface ApiJournalEntry {
  readonly at: string;
  readonly actor: string | null;
  readonly feature: string;
  readonly measures: string;
  readonly notes: string | null;
  readonly delta: ApiDelta;
}
