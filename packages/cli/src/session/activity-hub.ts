/**
 * 多标签活动枢纽（v0.10-A）：按 tabId 持有 ActivityTracker，并跟随 WorkspaceManager
 * 的标签生命周期接线/释放。纯内存、零磁盘；活动快照与 ManagerEvent state 完全分离。
 * 同仓库兄弟 worktree 的上报按 commonDir 映射投影到已开标签，子项目 subpath 严格隔离。
 */

import { isAbsolute, relative, resolve } from 'node:path';

import { inspectGitWorktree, mapSubpathToWorktree } from '../drivers/git/worktrees.js';
import { ActivityTracker } from './activity-tracker.js';
import type { ActivityInput, ActivitySnapshot } from './activity-tracker.js';
import { normalizeRoot } from './server-discovery.js';
import type { WorkspaceManager } from './workspace-manager.js';
import { inferLayerForFile } from './worktree-service.js';

export interface ActivityReportRequest extends ActivityInput {
  /** 精准路由到某标签；优先于 root / 文件前缀匹配。 */
  readonly tabId?: string | null;
  /** 可选项目根：相对 file 用它匹配同根标签。 */
  readonly root?: string | null;
}

export interface ActivityHubOptions {
  readonly coalesceMs?: number;
}

export interface ActivityHubEvent {
  readonly tabId: string;
  readonly snapshot: ActivitySnapshot;
}

export interface ActivityHubReportResult {
  readonly tabIds: readonly string[];
  readonly snapshots: Readonly<Record<string, ActivitySnapshot>>;
}

export interface TabActivitySummary {
  readonly leases: number;
  readonly localLeases: number;
  readonly crossWorktreeLeases: number;
  readonly conflicts: number;
  readonly localConflicts: number;
  readonly crossWorktreeConflicts: number;
}

interface TabEntry {
  readonly tracker: ActivityTracker;
  readonly rootKey: string;
  readonly worktreeRootKey: string | null;
  readonly commonDirKey: string | null;
  readonly subpath: string;
  readonly detachRuntime: () => void;
  readonly detachTracker: () => void;
}

function emptySnapshot(): ActivitySnapshot {
  return { leases: [], conflicts: [], recent: [] };
}

function containsPath(rootKey: string, fileKey: string): boolean {
  return fileKey === rootKey || fileKey.startsWith(`${rootKey}/`);
}

export class ActivityHub {
  private readonly manager: WorkspaceManager;
  private readonly coalesceMs: number | undefined;
  private readonly entries = new Map<string, TabEntry>();
  private readonly listeners = new Set<(event: ActivityHubEvent) => void>();
  private readonly summaryListeners = new Set<(tabs: Record<string, TabActivitySummary>) => void>();
  private lastSummaryJson = '{}';
  private detachTabs: () => void = () => {};

  constructor(manager: WorkspaceManager, options: ActivityHubOptions = {}) {
    this.manager = manager;
    this.coalesceMs = options.coalesceMs;
    this.syncTabs();
    this.lastSummaryJson = JSON.stringify(this.tabSummaries());
    this.detachTabs = manager.onTabEvent((event) => {
      if (event.kind === 'tabs') this.syncTabs();
      else if (event.kind === 'empty') this.disposeTabs();
    });
  }

  report(input: ActivityReportRequest): ActivityHubReportResult {
    const tabIds: string[] = [];
    const snapshots: Record<string, ActivitySnapshot> = {};
    const explicitTabId = typeof input.tabId === 'string' && input.tabId !== '' ? input.tabId : null;
    const rootKey =
      typeof input.root === 'string' && input.root.trim() !== '' ? normalizeRoot(input.root) : null;
    const absFile = isAbsolute(input.file)
      ? resolve(input.file)
      : typeof input.root === 'string' && input.root.trim() !== ''
        ? resolve(input.root, input.file)
        : null;
    const fileKey = absFile === null ? null : normalizeRoot(absFile);
    const directIds = new Set<string>();
    if (explicitTabId !== null) {
      if (this.entries.has(explicitTabId)) directIds.add(explicitTabId);
    } else {
      for (const [tabId, entry] of this.entries) {
        const byFile = fileKey !== null && containsPath(entry.rootKey, fileKey);
        const byRoot = rootKey !== null && rootKey === entry.rootKey;
        if (byFile || byRoot) directIds.add(tabId);
      }
    }
    for (const tabId of directIds) {
      const entry = this.entries.get(tabId);
      if (entry === undefined) continue;
      snapshots[tabId] = entry.tracker.report(this.payloadOf(input, input.file));
      tabIds.push(tabId);
    }

    if (explicitTabId === null && absFile !== null) {
      const srcInfo = inspectGitWorktree(absFile);
      if (srcInfo !== null) {
        const srcCommonKey = normalizeRoot(srcInfo.commonDir);
        const srcWorktreeKey = normalizeRoot(srcInfo.worktreeRoot);
        const rel = relative(srcInfo.worktreeRoot, absFile);
        const fileRel = rel === '' ? '' : rel.replace(/\\/g, '/');
        const inside = fileRel !== '' && fileRel !== '..' && !fileRel.startsWith('../') && !isAbsolute(fileRel);
        if (inside) {
          for (const [tabId, entry] of this.entries) {
            if (directIds.has(tabId)) continue;
            if (entry.commonDirKey === null || entry.commonDirKey !== srcCommonKey) continue;
            if (entry.worktreeRootKey === srcWorktreeKey) continue;
            if (entry.subpath !== '' && !fileRel.startsWith(`${entry.subpath}/`)) continue;
            const mappedRel = entry.subpath === '' ? fileRel : fileRel.slice(entry.subpath.length + 1);
            const mappedRoot =
              entry.subpath === '' ? srcInfo.worktreeRoot : resolve(srcInfo.worktreeRoot, entry.subpath);
            const payload: ActivityInput = {
              ...this.payloadOf(input, mappedRel),
              worktree: {
                name: srcInfo.name,
                branch: srcInfo.branch,
                worktreeRoot: srcInfo.worktreeRoot,
                mappedRoot,
              },
            };
            snapshots[tabId] = entry.tracker.report(payload);
            tabIds.push(tabId);
          }
        }
      }
    }
    return { tabIds, snapshots };
  }

  snapshotFor(tabId: string | null): ActivitySnapshot {
    if (tabId === null) return emptySnapshot();
    return this.entries.get(tabId)?.tracker.snapshot() ?? emptySnapshot();
  }

  tabSummaries(): Record<string, TabActivitySummary> {
    const result: Record<string, TabActivitySummary> = {};
    for (const [tabId, entry] of this.entries) {
      const snapshot = entry.tracker.snapshot();
      let localLeases = 0;
      let crossWorktreeLeases = 0;
      let localConflicts = 0;
      let crossWorktreeConflicts = 0;
      for (const lease of snapshot.leases) {
        if (lease.worktree === undefined || lease.worktree === null) localLeases += 1;
        else crossWorktreeLeases += 1;
      }
      for (const conflict of snapshot.conflicts) {
        if (conflict.crossWorktree === true) crossWorktreeConflicts += 1;
        else localConflicts += 1;
      }
      result[tabId] = {
        leases: snapshot.leases.length,
        localLeases,
        crossWorktreeLeases,
        conflicts: snapshot.conflicts.length,
        localConflicts,
        crossWorktreeConflicts,
      };
    }
    return result;
  }

  onSummary(listener: (tabs: Record<string, TabActivitySummary>) => void): () => void {
    this.summaryListeners.add(listener);
    return () => {
      this.summaryListeners.delete(listener);
    };
  }

  onActivity(listener: (event: ActivityHubEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  activeTimerCount(): number {
    let count = 0;
    for (const entry of this.entries.values()) {
      if (entry.tracker.hasActiveTimer()) count += 1;
    }
    return count;
  }

  dispose(): void {
    this.detachTabs();
    this.detachTabs = () => {};
    this.disposeTabs();
    this.listeners.clear();
    this.summaryListeners.clear();
  }

  private payloadOf(input: ActivityInput, file: string): ActivityInput {
    return {
      sessionId: input.sessionId,
      actor: input.actor,
      kind: input.kind,
      file,
      phase: input.phase,
      ...(input.tool === undefined ? {} : { tool: input.tool }),
      ...(input.ttlMs === undefined ? {} : { ttlMs: input.ttlMs }),
    };
  }

  private syncTabs(): void {
    const openIds = new Set(this.manager.tabs().map((tab) => tab.tabId));
    for (const [tabId, entry] of [...this.entries]) {
      if (!openIds.has(tabId)) this.removeTab(tabId, entry);
    }
    for (const tabId of openIds) {
      if (!this.entries.has(tabId)) this.attachTab(tabId);
    }
    this.publishSummaries();
  }

  private attachTab(tabId: string): void {
    const runtime = this.manager.runtimeFor(tabId);
    if (runtime === null) return;
    const info = inspectGitWorktree(runtime.root);
    const subpath =
      info === null ? '' : mapSubpathToWorktree(runtime.root, info.worktreeRoot, info.worktreeRoot).subpath;
    const tracker = new ActivityTracker({
      root: runtime.root,
      layerOf: (file) => inferLayerForFile(file, runtime),
      ...(this.coalesceMs === undefined ? {} : { coalesceMs: this.coalesceMs }),
    });
    const detachRuntime = runtime.onDiskChanges((paths) => {
      tracker.recordDiskChanges(paths);
    });
    const detachTracker = tracker.onSnapshot((snapshot) => {
      this.emit(tabId, snapshot);
      this.publishSummaries();
    });
    this.entries.set(tabId, {
      tracker,
      rootKey: normalizeRoot(runtime.root),
      worktreeRootKey: info === null ? null : normalizeRoot(info.worktreeRoot),
      commonDirKey: info === null ? null : normalizeRoot(info.commonDir),
      subpath,
      detachRuntime,
      detachTracker,
    });
  }

  private removeTab(tabId: string, entry: TabEntry): void {
    this.entries.delete(tabId);
    entry.detachRuntime();
    entry.detachTracker();
    entry.tracker.dispose();
    this.publishSummaries();
  }

  private disposeTabs(): void {
    for (const [tabId, entry] of [...this.entries]) this.removeTab(tabId, entry);
    this.publishSummaries();
  }

  private publishSummaries(): void {
    const tabs = this.tabSummaries();
    const json = JSON.stringify(tabs);
    if (json === this.lastSummaryJson) return;
    this.lastSummaryJson = json;
    for (const listener of [...this.summaryListeners]) {
      try {
        listener(tabs);
      } catch {
        // 摘要订阅者异常静默吞掉，不影响其它订阅者。
      }
    }
  }

  private emit(tabId: string, snapshot: ActivitySnapshot): void {
    for (const listener of [...this.listeners]) {
      try {
        listener({ tabId, snapshot });
      } catch {
        // 活动订阅者异常静默吞掉，不影响其它订阅者。
      }
    }
  }
}
