/**
 * 快照加载与版本对比。
 *
 * 两件事放在一起是因为它们共享同一个"以 ref 为中心"的语义：
 * - `loadSnapshotForRef`：把某个 Git ref 变成快照（带 `.scada/cache/` 缓存）；
 * - `computeRefDiff`：把两个 ref（或 ref 与工作区）变成一份结构异变。
 *
 * 刻意**不** import `workspace-session`：只声明一个结构化的 `DiffRuntime` 端口，
 * 会话对象天然满足它。这样"会话 → 快照加载"永远是单向的，不会绕回去。
 */

import {
  SnapshotBuilder,
  buildSnapshot,
  diffSnapshots,
  evaluateAlerts,
  projectLayers,
} from '@code-scada/core';
import type {
  Alert,
  DisplayTreeOptions,
  LanguageAdapter,
  LayerProjection,
  PathMapping,
  PythonResolveOptions,
  RefLabel,
  ResolvedConfig,
  Snapshot,
  StructuralDelta,
} from '@code-scada/core';

import { readCachedSnapshot, writeCachedSnapshot } from '../drivers/store/snapshot-cache.js';
import { GitAccessError, resolveRef } from '../drivers/git/repo.js';
import { parseTsconfigText } from '../shared/config-load.js';
import { pythonOptionsFromCommit } from '../shared/python-config.js';
import type { LanguageId } from '../shared/language-detect.js';
import type { Logger } from '../shared/log.js';
import { collectWorkspaceFilesWithStats, samplingFingerprint } from '../shared/sampling.js';
import type { SamplingOptions, SamplingStats } from '../shared/sampling.js';
import { readCommitContent } from '../drivers/git/reader.js';
import type { SessionState } from './session-contracts.js';

/* ------------------------------------------------------------------ */
/* 单 ref 快照                                                         */
/* ------------------------------------------------------------------ */

/**
 * "这个 ref 读不出来"的会话层错误。
 *
 * 存在的理由：HTTP 层需要把"ref 不存在"映射成 400 而不是 500，但它**不该 import
 * `drivers/git`** 去 catch `GitAccessError`。会话层把驱动错误翻译成自己的错误类型，
 * entry 只认这个。
 */
export class UnknownRefError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'UnknownRefError';
  }
}

export interface RefSnapshot {
  readonly sha: string;
  readonly snapshot: Snapshot;
  readonly fromCache: boolean;
  readonly skipped: number;
}

export function loadSnapshotForRef(
  root: string,
  ref: string,
  sampling: SamplingOptions,
  logger: Logger,
  options: {
    readonly adapters?: readonly LanguageAdapter[] | undefined;
    readonly pythonPaths?: readonly string[] | undefined;
  } = {},
): RefSnapshot {
  const sha = resolveRef(root, ref);
  if (sha === null) {
    throw new GitAccessError(`无法解析 Git 版本: ${ref}`);
  }

  const fingerprint = samplingFingerprint(sampling);
  const cached = readCachedSnapshot(root, sha, fingerprint);
  if (cached !== null) {
    return { sha, snapshot: cached, fromCache: true, skipped: 0 };
  }

  const content = readCommitContent(root, ref, sampling);
  // 用**该版本**的 tsconfig / Python 配置，而不是当前工作区的（用户 Step 2 契约 #3）。
  const mapping = content.tsconfigText === null ? null : parseTsconfigText(content.tsconfigText);
  const pythonPaths = [...new Set([...(sampling.pythonPaths ?? []), ...(options.pythonPaths ?? [])])];
  const python = pythonOptionsFromCommit(
    { pyprojectText: content.pyprojectText, pyrightText: content.pyrightText },
    [...content.files.keys()],
    pythonPaths,
  );
  const snapshot = buildSnapshot(content.files, {
    mapping,
    ...(options.adapters === undefined ? {} : { adapters: options.adapters }),
    python,
  });
  writeCachedSnapshot(root, sha, snapshot, fingerprint);

  if (content.skipped > 0) {
    logger.warn(`读取 ${ref} 时有 ${content.skipped} 个文件失败并被跳过`);
  }
  return { sha, snapshot, fromCache: false, skipped: content.skipped };
}

/* ------------------------------------------------------------------ */
/* 版本对比                                                            */
/* ------------------------------------------------------------------ */

/** `computeRefDiff` 需要的最小会话能力（结构化端口，避免反向依赖）。 */
export interface DiffRuntime {
  readonly root: string;
  readonly samplingOptions: SamplingOptions;
  readonly state: SessionState;
  readonly adapters?: readonly LanguageAdapter[] | undefined;
  deriveFor(snapshot: Snapshot): { projection: LayerProjection; alerts: readonly Alert[] };
}

export interface RefSide {
  readonly ref: string;
  /** 解析后的 commit sha；`workspace` 侧为当前 HEAD（可能为 null）。 */
  readonly sha: string | null;
  readonly label: RefLabel;
  /** `includeGraph` 时附带，供前端在画布上直接渲染该版本拓扑。 */
  readonly snapshot?: Snapshot;
  readonly projection?: LayerProjection;
  readonly alerts?: readonly Alert[];
}

export interface RefDiff {
  readonly base: RefSide;
  readonly head: RefSide;
  readonly delta: StructuralDelta;
}

export interface RefDiffOptions {
  readonly runtime: DiffRuntime;
  readonly baseRef: string;
  readonly headRef: string;
  readonly logger: Logger;
  /**
   * 是否在 `head` 侧附带快照 / 投影 / 告警。
   *
   * 默认关：整张快照可能几百 KB，只有版本轴需要"真的把那个版本画出来"时才传。
   */
  readonly includeGraph?: boolean;
}

export function computeRefDiff(options: RefDiffOptions): RefDiff {  const { runtime, baseRef, headRef, logger } = options;
  const sampling = runtime.samplingOptions;

  const base = loadSnapshotForRef(runtime.root, baseRef, sampling, logger, {
    adapters: runtime.adapters,
  });
  const baseDerived = runtime.deriveFor(base.snapshot);
  const baseSide: RefSide = {
    ref: baseRef,
    sha: base.sha,
    label: { kind: 'git', ref: baseRef },
  };

  if (headRef === 'workspace') {
    const state = runtime.state;
    const headSide: RefSide = {
      ref: 'workspace',
      sha: state.git.head,
      label: { kind: 'workspace' },
      ...(options.includeGraph === true
        ? { snapshot: state.snapshot, projection: state.projection, alerts: state.alerts }
        : {}),
    };
    return {
      base: baseSide,
      head: headSide,
      delta: diffSnapshots(base.snapshot, state.snapshot, {
        base: baseSide.label,
        head: { kind: 'workspace' },
        baseAlerts: baseDerived.alerts,
        headAlerts: state.alerts,
        baseProjection: baseDerived.projection,
        headProjection: state.projection,
      }),
    };
  }

  const head = loadSnapshotForRef(runtime.root, headRef, sampling, logger, {
    adapters: runtime.adapters,
  });
  const headDerived = runtime.deriveFor(head.snapshot);
  const headSide: RefSide = {
    ref: headRef,
    sha: head.sha,
    label: { kind: 'git', ref: headRef },
    ...(options.includeGraph === true
      ? { snapshot: head.snapshot, projection: headDerived.projection, alerts: headDerived.alerts }
      : {}),
  };

  return {
    base: baseSide,
    head: headSide,
    delta: diffSnapshots(base.snapshot, head.snapshot, {
      base: baseSide.label,
      head: headSide.label,
      baseAlerts: baseDerived.alerts,
      headAlerts: headDerived.alerts,
      baseProjection: baseDerived.projection,
      headProjection: headDerived.projection,
    }),
  };
}

/**
 * entry 层要的对比端口。
 *
 * "驱动错误 → 会话错误"的翻译收在这里：entry 不必 import `drivers/git` 去 catch
 * `GitAccessError`，编排器也不必再写一层 try/catch。
 */
export function computeDiffFor(
  runtime: DiffRuntime,
  options: {
    readonly baseRef: string;
    readonly headRef: string;
    readonly includeGraph?: boolean;
    readonly logger: Logger;
  },
): RefDiff {
  try {
    return computeRefDiff({
      runtime,
      baseRef: options.baseRef,
      headRef: options.headRef,
      logger: options.logger,
      ...(options.includeGraph === true ? { includeGraph: true } : {}),
    });
  } catch (error) {
    if (error instanceof GitAccessError) throw new UnknownRefError(error.message);
    throw error;
  }
}

/* ------------------------------------------------------------------ */
/* 工作区快照（与 ref 快照对称的另一半）                                */
/* ------------------------------------------------------------------ */

export interface WorkspaceScanInput {
  readonly root: string;
  readonly sampling: SamplingOptions;
  readonly mapping: PathMapping | null;
  readonly adapters?: readonly LanguageAdapter[] | undefined;
  readonly python?: PythonResolveOptions | null;
}

export interface WorkspaceScan {
  /** **必须**把 builder 交回去：增量更新依赖它已经装了全量文件（否则首次 update 只剩被改的那个）。 */
  readonly builder: SnapshotBuilder;
  readonly snapshot: Snapshot;
  /** 采样边界统计（scope 剪枝、测试文件、规则排除），用于报告头部。 */
  readonly samplingStats: SamplingStats;
}

/** 全量扫描工作区，产出快照、可继续做增量的 builder，以及采样统计。 */
export function scanWorkspace(input: WorkspaceScanInput): WorkspaceScan {
  const scanned = collectWorkspaceFilesWithStats(input.root, input.sampling);
  const builder = new SnapshotBuilder({
    mapping: input.mapping,
    ...(input.adapters === undefined ? {} : { adapters: input.adapters }),
    ...(input.python === undefined ? {} : { python: input.python }),
  });
  builder.update(scanned.files);
  return { builder, snapshot: builder.snapshot(), samplingStats: scanned.stats };
}

/** 投影 + 告警：所有"拿到新快照之后"的重算都走这里。 */
export function analyzeSnapshot(
  snapshot: Snapshot,
  config: ResolvedConfig,
  options: DisplayTreeOptions = {},
): { projection: LayerProjection; alerts: readonly Alert[] } {
  const projection = projectLayers(snapshot, config, options);
  return { projection, alerts: evaluateAlerts({ snapshot, projection, config }) };
}

/**
 * 采样/解析层面的可操作提示。
 *
 * 最典型的一种：没有加载到 tsconfig 的 `paths`，而仓库里到处是 `@/...`。
 * 此时这些边会被算成"外部包"，面板上"外部包 468 / 未解析 0"看着一片祥和，
 * 实际整棵依赖树都断了——必须把这层误解明确说出来。
 */
export function detectAliasDiagnostics(input: {
  readonly snapshot: Snapshot;
  readonly mapping: PathMapping | null;
  readonly tsconfigExplicit: boolean;
}): readonly string[] {
  const hasPaths =
    input.mapping !== null && Object.keys(input.mapping.paths).length > 0;
  if (hasPaths) return [];

  const aliasLike = input.snapshot.edges.filter(
    (edge) => edge.targetKind === 'external' && /^(@\/|~\/|#\/)/.test(edge.to),
  ).length;
  if (aliasLike === 0) return [];

  const hint = input.tsconfigExplicit
    ? '建议检查 --tsconfig 指向的文件是否含 paths'
    : '建议把 --root 指向项目根，或使用 --tsconfig';
  return [
    `未加载到 tsconfig 的 paths，检测到 ${aliasLike} 条 @/... 导入被按外部包处理（可能是路径别名；${hint}）`,
  ];
}

/**
 * Python 源码根提示：仓库里明明有 `backend/foo/__init__.py`，但 `import foo.bar`
 * 被算成 external。多数情况是源码根没配（不是真的第三方包）。
 */
export function detectPythonDiagnostics(input: {
  readonly snapshot: Snapshot;
  readonly languages?: readonly LanguageId[];
}): readonly string[] {
  if (!(input.languages ?? ['ts']).includes('python')) return [];
  const packages = new Set<string>();
  for (const edge of input.snapshot.edges) {
    if (!edge.from.endsWith('.py') && !edge.from.endsWith('.pyi')) continue;
    if (edge.targetKind !== 'external') continue;
    if (edge.to.startsWith('.')) continue;
    const top = edge.to.split('.')[0];
    if (top === undefined || top === '') continue;
    const found = input.snapshot.files.some((file) => {
      if (file.path.startsWith(`${top}/`)) return false;
      return (
        file.path.includes(`/${top}/`) ||
        file.path.endsWith(`/${top}.py`) ||
        file.path.endsWith(`/${top}.pyi`)
      );
    });
    if (found) packages.add(top);
  }
  if (packages.size === 0) return [];
  const names = [...packages].sort().join(', ');
  return [
    `检测到 Python 顶层包 ${names} 被按外部依赖处理，但仓内存在同名源码；建议加 --python-path <源码根> 或在 scada.yaml 配置 python.sourceRoots`,
  ];
}
