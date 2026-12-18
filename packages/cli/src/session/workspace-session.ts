/**
 * 运行时编排器：内存态 + 增量更新 + 监听协调。
 *
 * 只做三件事：持有唯一一份真相（当前/基线快照 + 投影 + 告警 + 异变）、
 * 把"文件/配置/HEAD 变了"翻译成重算、向 entry 暴露窄端口。
 *
 * 实现在别处：基线策略 → `baseline-sync`；扫描/投影/对比 → `snapshot-loader`；
 * 变更流水线 → `change-pipeline`；监听接线 → `watch-coordinator`；上报导出 → `report-client`。
 */
import { SnapshotBuilder, diffSnapshots } from '@code-scada/core';
import type { Alert, LanguageAdapter, LayerProjection, PathMapping, ProposalEvaluation, PythonResolveOptions, RefLabel, ResolvedConfig, Snapshot, StructuralDelta } from '@code-scada/core';
import { detectGit } from '../drivers/git/repo.js';
import type { GitStatus } from '../drivers/git/repo.js';
import { readRefsInfo } from '../drivers/git/refs-info.js';
import type { RefsInfo } from '../drivers/git/refs-info.js';
import { readJournalEntries } from '../drivers/store/journal.js';
import type { JournalEntry } from '../drivers/store/journal.js';
import { scadaDirLivesInRepo, warnIfScadaNotIgnored } from '../drivers/store/scada-dir.js';
import { loadConfig, loadPathMapping } from '../shared/config-load.js';
import type { LoadedConfig } from '../shared/config-load.js';
import type { LanguageId } from '../shared/language-detect.js';
import type { Logger } from '../shared/log.js';
import { loadPythonOptions } from '../shared/python-config.js';
import { samplingFingerprint } from '../shared/sampling.js';
import type { SamplingOptions, SamplingStats } from '../shared/sampling.js';
import { initialBaseline, readGitToken, syncGitBaseline } from './baseline-sync.js';
import type { GitBaseline } from './baseline-sync.js';
import { applyChangesTo, refreshTarget, resetBaselineTarget } from './change-pipeline.js';
import type { ChangeTarget } from './change-pipeline.js';
import { appendIntent, exportMermaidFor, exportReportFor } from './report-client.js';
import type {
  ExportedMermaid,
  ExportedReport,
  MermaidExportOptions,
  ReportExportOptions,
  ReportSource,
} from './report-client.js';
import { exportSourceFor } from './export-port.js';
import { ProposalSession } from './proposal-session.js';
import { analyzeSnapshot, computeDiffFor, detectAliasDiagnostics, detectPythonDiagnostics, scanWorkspace } from './snapshot-loader.js';
import type { RefDiff } from './snapshot-loader.js';
import type { BaselineInfo, SessionOptions, SessionState, StateListener } from './session-contracts.js';
import { createWatchCoordinator } from './watch-coordinator.js';
import type { WatchCoordinator } from './watch-coordinator.js';
/** 兼容旧名字：v0.2 的调用方与测试都按 `RuntimeOptions` 传参。 */
export type RuntimeOptions = SessionOptions;
export type RuntimeState = SessionState;
export type { BaselineInfo };
export type GitRefsInfo = RefsInfo;
export type { ExportedReport };
export class WorkspaceRuntime {
  readonly root: string;
  readonly proposals: ProposalSession;
  private readonly logger: Logger;
  private readonly editorScheme: string;
  private readonly includeTestsOverride: boolean | null;
  private readonly configPath: string | null;
  private readonly scope: readonly string[];
  private readonly tsconfigPath: string | null;
  private readonly languages: readonly LanguageId[];
  private readonly adapterRegistry: readonly LanguageAdapter[] | undefined;
  private python: PythonResolveOptions | null;
  private readonly pythonPathList: readonly string[];
  private config!: LoadedConfig;
  private mapping: PathMapping | null = null;
  private sampling!: SamplingOptions;
  private fingerprint = '';
  private gitStatus!: GitStatus;
  private builder: SnapshotBuilder;
  private current!: Snapshot;
  private projection!: LayerProjection;
  private alerts: readonly Alert[] = [];
  private baselineSnapshot!: Snapshot;
  private baselineProjection!: LayerProjection;
  private baselineAlerts: readonly Alert[] = [];
  private baselineLabel!: RefLabel;
  private baselineSha: string | null = null;
  private baselineFingerprint = '';
  private delta!: StructuralDelta;
  private diagnostics: readonly string[] = [];
  private samplingStats: SamplingStats | null = null;
  /** `.git/HEAD` + 目标 ref 的内容指纹。用它零成本判断"要不要真去问 git"。 */
  private lastGitToken: string | null = null;
  private watcher: WatchCoordinator | null = null;
  private readonly listeners = new Set<StateListener>();
  private readonly diskChangeListeners = new Set<(paths: readonly string[]) => void>();
  private constructor(options: SessionOptions) {
    this.root = options.root;
    this.logger = options.logger;
    this.editorScheme = options.editorScheme ?? 'vscode';
    this.includeTestsOverride = options.includeTests ?? null;
    this.configPath = options.configPath ?? null;
    this.scope = options.scope ?? [];
    this.tsconfigPath = options.tsconfigPath ?? null;
    this.languages = options.languages ?? ['ts'];
    this.adapterRegistry = options.adapters;
    this.python = options.pythonOptions ?? null;
    this.pythonPathList = options.pythonPaths ?? [];
    this.builder = new SnapshotBuilder();
    // 预演只读内存态：闭包延迟取值，构造期 current/delta 还没就绪也无妨。
    this.proposals = new ProposalSession({
      root: options.root,
      logger: options.logger,
      snapshot: () => this.current,
      config: () => this.config.resolved,
      delta: () => this.delta,
      samplingInclude: () => this.sampling.include,
      onChanged: () => this.emit(),
    });
  }
  static create(options: SessionOptions): WorkspaceRuntime {
    const runtime = new WorkspaceRuntime(options);
    runtime.bootstrap();
    return runtime;
  }
  /* ---------------------------------------------------------------- */
  /* 初始化                                                            */
  /* ---------------------------------------------------------------- */
  private bootstrap(): void {
    this.gitStatus = detectGit(this.root);
    this.lastGitToken = readGitToken(this.root);
    this.loadConfiguration();
    this.rescanWorkspace();
    this.initBaseline();
    this.computeDelta();
    // 默认状态目录在用户缓存里（仓外）；只有真的落在仓库内才提 .gitignore。
    if (scadaDirLivesInRepo(this.root)) warnIfScadaNotIgnored(this.root, this.logger);
  }
  private loadConfiguration(): void {
    this.config = loadConfig(this.root, this.configPath);
    // 路径映射按"向上找 + 显式指定"加载；子树模式下它会带回 stripPrefix 做重基。
    this.mapping = loadPathMapping(this.root, this.tsconfigPath);
    const pythonPaths = [...new Set([...this.pythonPathList, ...this.config.pythonSourceRoots])];
    this.sampling = {
      includeTests: this.includeTestsOverride ?? this.config.sampling.includeTests,
      exclude: this.config.sampling.exclude,
      // CLI 的 --scope 与配置的 sampling.include 取并集（CLI 是显式覆盖，优先保留）。
      include: [...new Set([...(this.config.sampling.include ?? []), ...this.scope])],
      languages: this.languages,
      ...(pythonPaths.length === 0 ? {} : { pythonPaths }),
    };
    if (this.languages.includes('python')) {
      this.python = loadPythonOptions(this.root, this.pythonPathList, this.config.pythonSourceRoots);
    }
    this.fingerprint = samplingFingerprint(this.sampling);
  }
  private applyBaseline(baseline: GitBaseline): void {
    this.baselineSnapshot = baseline.snapshot;
    this.baselineLabel = baseline.label;
    this.baselineSha = baseline.sha;
    this.baselineFingerprint = this.fingerprint;
    this.baselineProjection = baseline.projection;
    this.baselineAlerts = baseline.alerts;
  }
  private initBaseline(): void {
    const baseline = initialBaseline({
      root: this.root,
      git: this.gitStatus,
      sampling: this.sampling,
      logger: this.logger,
      derive: (snapshot) => this.derive(snapshot),
      adapters: this.adapterRegistry,
    });
    if (baseline !== null) {
      this.applyBaseline(baseline);
      return;
    }
    this.baselineSnapshot = this.current;
    this.baselineLabel = { kind: 'workspace' };
    this.baselineSha = null;
    this.baselineFingerprint = this.fingerprint;
    this.baselineProjection = this.projection;
    this.baselineAlerts = this.alerts;
    if (!this.gitStatus.isRepository) {
      this.logger.info('未检测到 Git 仓库：基线取启动时刻的快照（版本轴不可用，实时监听不受影响）');
    }
  }
  /** @returns 基线是否因 HEAD 变化而被切换。 */
  private syncGitHead(): boolean {
    const result = syncGitBaseline({
      root: this.root,
      previousToken: this.lastGitToken,
      previousGit: this.gitStatus,
      baselineKind: this.baselineLabel.kind,
      sampling: this.sampling,
      logger: this.logger,
      derive: (snapshot) => this.derive(snapshot),
      adapters: this.adapterRegistry,
    });
    this.lastGitToken = result.token;
    this.gitStatus = result.git;
    if (result.baseline === null) return false;
    this.applyBaseline(result.baseline);
    return true;
  }
  /** 外部（Watcher 的 `.git` 事件）可以主动叫一次。 */
  checkGitHead(): RuntimeState {
    if (this.syncGitHead()) {
      // 基线换了，当前快照也必须重新对齐磁盘：否则会算成"相对新基线，旧文件全被删了"。
      this.rebuildFromDisk();
      this.computeDelta();
      this.emit();
    }
    return this.state;
  }
  /** 全量重扫磁盘（配置/别名可能变，所以连同配置一起重载）。 */
  private rebuildFromDisk(): void {
    this.loadConfiguration();
    this.rescanWorkspace();
  }
  /** 全量重扫并接管 builder（增量更新要基于它）。 */
  private rescanWorkspace(): void {
    const scan = scanWorkspace({
      root: this.root,
      sampling: this.sampling,
      mapping: this.mapping,
      adapters: this.adapterRegistry,
      python: this.python,
    });
    this.builder = scan.builder;
    this.samplingStats = scan.samplingStats;
    this.applySnapshot(scan.snapshot);
  }
  /** 用新快照替换当前态，并重算投影/告警。 */
  private applySnapshot(snapshot: Snapshot): void {
    this.current = snapshot;
    const derived = analyzeSnapshot(snapshot, this.config.resolved, { samplingInclude: this.sampling.include });
    this.projection = derived.projection;
    this.alerts = derived.alerts;
    this.diagnostics = [
      ...detectAliasDiagnostics({ snapshot, mapping: this.mapping, tsconfigExplicit: this.tsconfigPath !== null }),
      ...detectPythonDiagnostics({ snapshot, languages: this.languages }),
    ];
  }
  private derive(snapshot: Snapshot): { projection: LayerProjection; alerts: readonly Alert[] } {
    return analyzeSnapshot(snapshot, this.config.resolved, { samplingInclude: this.sampling.include });
  }
  private computeDelta(): void {
    this.delta = diffSnapshots(this.baselineSnapshot, this.current, {
      base: this.baselineLabel,
      head: { kind: 'workspace' },
      baseAlerts: this.baselineAlerts,
      headAlerts: this.alerts,
      baseProjection: this.baselineProjection,
      headProjection: this.projection,
    });
  }
  private changeTarget(): ChangeTarget {
    return {
      root: this.root,
      sampling: this.sampling,
      logger: this.logger,
      builder: this.builder,
      state: () => this.state,
      syncGitHead: () => this.syncGitHead(),
      rebuildFromDisk: () => this.rebuildFromDisk(),
      applySnapshot: (snapshot) => this.applySnapshot(snapshot),
      computeDelta: () => this.computeDelta(),
      emit: () => this.emit(),
      resetBaseline: () => {
        this.baselineSnapshot = this.current;
        this.baselineProjection = this.projection;
        this.baselineAlerts = this.alerts;
        this.baselineLabel = { kind: 'workspace' };
        this.baselineSha = null;
        this.baselineFingerprint = this.fingerprint;
      },
      reloadConfig: () => this.loadConfiguration(),
      fingerprint: () => this.fingerprint,
      baselineFingerprint: () => this.baselineFingerprint,
      initBaseline: () => this.initBaseline(),
    };
  }
  applyChanges(changes: ReadonlyMap<string, string | null>): RuntimeState {
    const state = applyChangesTo(this.changeTarget(), changes);
    const written = [...changes.entries()].filter(([, content]) => content !== null).map(([path]) => path);
    if (written.length > 0) for (const listener of this.diskChangeListeners) { try { listener(written); } catch {} }
    return state;
  }
  refresh(): RuntimeState {
    return refreshTarget(this.changeTarget());
  }
  resetBaseline(): RuntimeState {
    return resetBaselineTarget(this.changeTarget());
  }
  startWatching(): void {
    if (this.watcher !== null) return;
    this.watcher = createWatchCoordinator({
      root: this.root,
      sampling: this.sampling,
      logger: this.logger,
      configPath: this.configPath, onConfigChange: () => { this.refresh(); },
      onChanges: (changes) => {
        const state = this.applyChanges(changes);
        this.logger.info(`[watch] ${state.delta.summary}`);
      },
      onGitChange: () => {
        const state = this.checkGitHead();
        const baseline =
          state.baseline.label.kind === 'git' ? state.baseline.label.ref.slice(0, 7) : 'workspace';
        this.logger.info(`[git] 基线 ${baseline}，异变：${state.delta.summary}`);
      },
    });
    this.watcher.start();
  }
  stopWatching(): void {
    this.watcher?.stop();
    this.watcher = null;
  }
  /** 收一条主观意图，把**当刻**的客观异变绑在一起落盘。 */
  reportIntent(input: unknown): JournalEntry {
    // 先对齐 HEAD：上报的 base 必须是"现在"的基线，不是启动时的。
    if (this.syncGitHead()) {
      this.rebuildFromDisk();
      this.computeDelta();
    }
    return appendIntent({ root: this.root, raw: input, base: this.baselineLabel, delta: this.delta });
  }
  readJournal(): JournalEntry[] {
    return readJournalEntries(this.root);
  }
  gitRefs(): GitRefsInfo {
    return readRefsInfo(this.root);
  }
  computeDiff(options: { readonly baseRef: string; readonly headRef: string; readonly includeGraph?: boolean }): RefDiff {
    return computeDiffFor(this, { ...options, logger: this.logger });
  }
  /** 快照 + 投影 + 告警 + 异变的只读视图：报告与 Mermaid 两条导出共用。 */
  private exportSource(evaluation: ProposalEvaluation | null): ReportSource {
    return exportSourceFor({
      state: this.state,
      evaluation,
      readJournal: () => this.readJournal(),
      computeDiff: (input) => this.computeDiff(input),
    });
  }
  exportReport(options: ReportExportOptions): ExportedReport {
    return exportReportFor(this.exportSource(null), options);
  }
  /** 极薄委托：`proposal` 决定用真实世界还是预演世界（渲染全在 core）。 */
  exportMermaid(options: MermaidExportOptions): ExportedMermaid {
    return exportMermaidFor(this.exportSource(this.proposals.resolve(options.proposal)), options);
  }
  /* ---------------------------------------------------------------- */
  /* 读状态                                                            */
  /* ---------------------------------------------------------------- */
  get state(): RuntimeState {
    return {
      localRoot: this.root,
      editorScheme: this.editorScheme,
      observedAtMs: Date.now(),
      git: this.gitStatus,
      configSource: this.config.source,
      sampling: this.sampling,
      snapshot: this.current,
      projection: this.projection,
      alerts: this.alerts,
      delta: this.delta,
      baseline: { label: this.baselineLabel, sha: this.baselineSha },
      diagnostics: this.diagnostics,
      samplingStats: this.samplingStats,
      proposals: this.proposals.list(),
      activeProposal: this.proposals.activeEvaluation(),
    };
  }
  get git(): GitStatus { return this.gitStatus; }
  get adapters(): readonly LanguageAdapter[] | undefined { return this.adapterRegistry; }
  get samplingOptions(): SamplingOptions { return this.sampling; }
  get resolvedConfig(): ResolvedConfig { return this.config.resolved; }
  /** 给任意快照算投影与告警（`diff` 命令与 `/api/diff` 都要用）。 */
  deriveFor(snapshot: Snapshot): { projection: LayerProjection; alerts: readonly Alert[] } { return this.derive(snapshot); }
  onChange(listener: StateListener): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }
  onDiskChanges(listener: (paths: readonly string[]) => void): () => void {
    this.diskChangeListeners.add(listener);
    return () => { this.diskChangeListeners.delete(listener); };
  }

  private emit(): void {
    // 磁盘源码可能刚变：激活方案的预演与进度必须跟着重算，否则进度条会永远停在旧数字。
    this.proposals.refresh();
    const state = this.state;
    for (const listener of this.listeners) {
      try {
        listener(state);
      } catch (error) {
        this.logger.warn(`状态订阅者抛错（已忽略）: ${String(error)}`);
      }
    }
  }
}
