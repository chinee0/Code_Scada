/**
 * `@code-scada/core` 对外公共端口。
 *
 * 内部按**单向四层**组织，本文件是唯一允许"跨层抓取"的地方（Facade）：
 *
 * ```
 * model/   契约类型、规范化、配置、身份键      ← 零上游依赖
 * extract/ 单文件抽取 + 增量快照               ← 只依赖 model
 * analyze/ 归层投影 + 环检测 + 告警判定        ← 只依赖 model（**不认识 extract / delta**）
 * delta/   语义异变 + 事件 + 摘要              ← 只依赖 model（**不认识 analyze**）
 * ```
 *
 * `extract / analyze / delta` 三者之间**没有任何依赖边**——它们只通过 `model` 里的数据契约
 * 与身份键通信。这正是把 `alertKey` 下沉到 `model/keys.ts` 换来的：在此之前
 * `delta` 为了复用 8 行字符串拼接不得不 import `analyze`，那条横连会让分层名存实亡。
 *
 * 本文件的导出面保持与 v0.2 **完全一致**：cli / web / MCP 不需要改任何一行。
 */

export const CORE_VERSION = '0.2.0';

import { evaluateAlerts } from './analyze/alert.js';
import { projectLayers } from './analyze/projector.js';
import { diffSnapshots } from './delta/diff.js';
import { applyProposal } from './delta/proposal.js';
import type { MermaidProposalOverlay } from './model/mermaid.js';
import type { ArchitectureProposal, ProposalEvaluation } from './model/proposal.js';
import type { Alert, DisplayTreeOptions, LayerProjection, ResolvedConfig, Snapshot, StructuralDelta } from './model/types.js';

/* ---- 契约类型（model） ---- */
export type {
  Alert,
  AlertRule,
  AlertSeverity,
  Confidence,
  CycleChange,
  DeclChange,
  DeclKind,
  DisplayConfigInput,
  DisplayGroupInput,
  DisplayNode,
  DisplayTree,
  DisplayTreeOptions,
  EdgeChange,
  EdgeType,
  FileChanges,
  LayerEdgeAggregate,
  LayerProjection,
  LocSurge,
  PathMapping,
  ProjectedLayer,
  PythonResolveOptions,
  RefLabel,
  ResolvedDisplayConfig,
  ResolvedDisplayGroup,
  ResolvedConfig,
  ScadaConfigInput,
  Snapshot,
  SnapshotEdge,
  SnapshotFile,
  StructuralDelta,
  StructuralEvent,
  TargetKind,
  TopLevelDecl,
} from './model/types.js';
export { SCHEMA_VERSION } from './model/types.js';

/* ---- 规范化（model） ---- */
export {
  PathContractError,
  canonicalizeSnapshot,
  compareStrings,
  dirnamePosix,
  joinPosix,
  serializeSnapshot,
  toPosixRelPath,
} from './model/canonical.js';

/* ---- 配置（model） ---- */
export { ConfigError, ZERO_CONFIG, resolveConfig } from './model/config.js';

/* ---- 身份键（model）：唯一真相 ---- */
export { alertKey, cycleKey, declKey, edgeKey } from './model/keys.js';

/* ---- 抽取（extract） ---- */
export type {
  LanguageAdapter,
  ParsedFileFacts,
  RawImport,
  ResolveContext,
} from './extract/language-adapter.js';
export { parseTsFile, typescriptAdapter } from './extract/typescript-adapter.js';
export { createPythonAdapter, parsePythonTree } from './extract/python-adapter.js';
export type { PyParseTreeFn, PySyntaxNode, PySyntaxTree } from './extract/python-adapter.js';
export { PYTHON_EXTENSIONS, resolvePythonImport } from './extract/resolve-python.js';
export { resolveModuleSpecifier } from './extract/resolve-module.js';
export type { ResolveResult } from './extract/resolve-module.js';
export { assembleSnapshot } from './extract/assemble.js';
export type { AssembleOptions } from './extract/assemble.js';
export { SnapshotBuilder, buildSnapshot } from './extract/builder.js';
export type { SnapshotOptions, UpdateResult } from './extract/builder.js';

/* ---- 分析（analyze） ---- */
export { ROOT_LAYER, UNLAYERED, projectLayers } from './analyze/projector.js';
export { buildDisplayTree } from './analyze/display-tree.js';
export { detectCycles, findStronglyConnectedComponents } from './analyze/cycles.js';
export type { DetectedCycle, RuntimeEdge, CycleInput } from './analyze/cycles.js';
export { alertsOfRule, evaluateAlerts, redAlerts } from './analyze/alert.js';
export type { AlertInput } from './analyze/alert.js';

/* ---- 异变（delta） ---- */
export { diffSnapshots } from './delta/diff.js';
export { aggregateEdgeChanges } from './delta/summary.js';
export type { AggregatedEdgeRef, EdgeRefKind } from './delta/summary.js';
export type { DiffOptions, LocSurgePolicy } from './delta/diff.js';

/* ---- Mermaid 导出：契约在 model，渲染在 delta（纯函数、逐字节确定） ---- */
export type {
  MermaidDirection,
  MermaidInput,
  MermaidLevel,
  MermaidOptions,
  MermaidProposalOverlay,
  MermaidResult,
  ProposalEdgeStatus,
  ProposalNodeStatus,
} from './model/mermaid.js';
export {
  MERMAID_DEFAULTS,
  MERMAID_DIRECTIONS,
  MERMAID_LEVELS,
  MermaidError,
} from './model/mermaid.js';
export { renderMermaid, resolveMermaidOptions } from './delta/mermaid.js';

/* ---- 拟修改：契约在 model，引擎在 delta，组合函数在本 Facade ---- */
export type {
  ArchitectureProposal,
  ProposalAnnotations,
  ProposalDeclInput,
  ProposalEdgeAdd,
  ProposalEdgeRemove,
  ProposalEvaluation,
  ProposalFileAdd,
  ProposalFileModify,
  ProposalFileMove,
  ProposalOps,
  ProposalProgress,
  ProposalProgressItem,
  ProposalProgressKind,
} from './model/proposal.js';
export { ProposalError } from './model/proposal.js';
export {
  applyProposal,
  computeProposalProgress,
  mergeProposalOps,
  validateProposalInput,
} from './delta/proposal.js';

/**
 * 事前预演：真实世界 → 虚拟世界 → 两者的语义差异。
 *
 * 放在 Facade（`core-port`）而不是 `delta/`，因为它是**跨模块组合**：
 * 需要 `delta`（applyProposal + diff）、`analyze`（projectLayers + evaluateAlerts）、`model`。
 * 让 `delta` 去 import `analyze` 会直接把 `core-delta → core-analyze` 这条禁区边画出来。
 */
export function evaluateProposal(
  snapshot: Snapshot,
  config: ResolvedConfig,
  proposal: ArchitectureProposal,
  projectionOptions: DisplayTreeOptions = {},
): ProposalEvaluation {
  const realProjection: LayerProjection = projectLayers(snapshot, config, projectionOptions);
  const realAlerts: readonly Alert[] = evaluateAlerts({
    snapshot,
    projection: realProjection,
    config,
  });

  const applied = applyProposal(snapshot, proposal);
  const virtualProjection = projectLayers(applied.snapshot, config, projectionOptions);
  const virtualAlerts = evaluateAlerts({
    snapshot: applied.snapshot,
    projection: virtualProjection,
    config,
  });

  const delta: StructuralDelta = diffSnapshots(snapshot, applied.snapshot, {
    base: { kind: 'workspace' },
    head: { kind: 'baseline', name: proposal.id },
    baseAlerts: realAlerts,
    headAlerts: virtualAlerts,
    baseProjection: realProjection,
    headProjection: virtualProjection,
  });

  // 被拟删的文件在虚拟快照里已经消失，只有真实投影还能告诉渲染器"它原本属于哪层"。
  const removedFileLayers: Record<string, string> = {};
  for (const [path, status] of Object.entries(applied.annotations.fileStatus)) {
    if (status !== 'plan-remove') continue;
    const layer = realProjection.fileLayer[path];
    if (layer !== undefined) removedFileLayers[path] = layer;
  }

  const overlay: MermaidProposalOverlay = {
    id: proposal.id,
    title: proposal.title,
    ...(proposal.actor === undefined ? {} : { actor: proposal.actor }),
    ...(proposal.summary === undefined ? {} : { summary: proposal.summary }),
    fileStatus: applied.annotations.fileStatus,
    ...(Object.keys(applied.annotations.edgeStatus).length === 0
      ? {}
      : { edgeStatus: applied.annotations.edgeStatus }),
    ...(Object.keys(applied.annotations.movedFrom).length === 0
      ? {}
      : { movedFrom: applied.annotations.movedFrom }),
    ...(Object.keys(removedFileLayers).length === 0 ? {} : { removedFileLayers }),
  };

  return {
    proposal,
    virtualSnapshot: applied.snapshot,
    virtualProjection,
    virtualAlerts,
    delta,
    annotations: { ...applied.annotations, removedFileLayers },
    warnings: applied.warnings,
    overlay,
  };
}
