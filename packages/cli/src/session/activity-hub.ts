/**
 * 多标签活动枢纽（v0.9-A）：按 tabId 持有 ActivityTracker，并跟随 WorkspaceManager
 * 的标签生命周期接线/释放。纯内存、零磁盘；活动快照与 ManagerEvent state 完全分离。
 */

import { isAbsolute } from 'node:path';

import { ActivityTracker } from './activity-tracker.js';
import type { ActivityInput, ActivitySnapshot } from './activity-tracker.js';
import { normalizeRoot } from './server-discovery.js';
import type { WorkspaceManager } from './workspace-manager.js';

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

interface TabEntry {
  readonly tracker: ActivityTracker;
  readonly rootKey: string;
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
  private detachTabs: () => void = () => {};

  constructor(manager: WorkspaceManager, options: ActivityHubOptions = {}) {
    this.manager = manager;
    this.coalesceMs = options.coalesceMs;
    this.syncTabs();
    this.detachTabs = manager.onTabEvent((event) => {
      if (event.kind === 'tabs') this.syncTabs();
      else if (event.kind === 'empty') this.disposeTabs();
    });
  }

  report(input: ActivityReportRequest): ActivityHubReportResult {
    const tabIds = this.targetTabIds(input);
    const snapshots: Record<string, ActivitySnapshot> = {};
    for (const tabId of tabIds) {
      const entry = this.entries.get(tabId);
      if (entry === undefined) continue;
      const payload: ActivityInput = {
        sessionId: input.sessionId,
        actor: input.actor,
        kind: input.kind,
        file: input.file,
        phase: input.phase,
        ...(input.tool === undefined ? {} : { tool: input.tool }),
        ...(input.ttlMs === undefined ? {} : { ttlMs: input.ttlMs }),
      };
      snapshots[tabId] = entry.tracker.report(payload);
    }
    return { tabIds, snapshots };
  }

  snapshotFor(tabId: string | null): ActivitySnapshot {
    if (tabId === null) return emptySnapshot();
    return this.entries.get(tabId)?.tracker.snapshot() ?? emptySnapshot();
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
  }

  private targetTabIds(input: ActivityReportRequest): string[] {
    if (typeof input.tabId === 'string' && input.tabId !== '') {
      return this.entries.has(input.tabId) ? [input.tabId] : [];
    }
    const fileKey =
      typeof input.file === 'string' && input.file.trim() !== '' && isAbsolute(input.file)
        ? normalizeRoot(input.file)
        : null;
    const rootKey =
      typeof input.root === 'string' && input.root.trim() !== '' ? normalizeRoot(input.root) : null;
    const hits: string[] = [];
    for (const [tabId, entry] of this.entries) {
      const byFile = fileKey !== null && containsPath(entry.rootKey, fileKey);
      const byRoot = rootKey !== null && entry.rootKey === rootKey;
      if (byFile || byRoot) hits.push(tabId);
    }
    return hits;
  }

  private syncTabs(): void {
    const openIds = new Set(this.manager.tabs().map((tab) => tab.tabId));
    for (const [tabId, entry] of [...this.entries]) {
      if (!openIds.has(tabId)) this.removeTab(tabId, entry);
    }
    for (const tabId of openIds) {
      if (!this.entries.has(tabId)) this.attachTab(tabId);
    }
  }

  private attachTab(tabId: string): void {
    const runtime = this.manager.runtimeFor(tabId);
    if (runtime === null) return;
    const tracker = new ActivityTracker({
      root: runtime.root,
      layerOf: (file) => {
        const layer = runtime.state.projection.fileLayer[file];
        return layer === undefined || layer === '_unlayered' ? null : layer;
      },
      ...(this.coalesceMs === undefined ? {} : { coalesceMs: this.coalesceMs }),
    });
    const detachRuntime = runtime.onDiskChanges((paths) => {
      tracker.recordDiskChanges(paths);
    });
    const detachTracker = tracker.onSnapshot((snapshot) => {
      this.emit(tabId, snapshot);
    });
    this.entries.set(tabId, {
      tracker,
      rootKey: normalizeRoot(runtime.root),
      detachRuntime,
      detachTracker,
    });
  }

  private removeTab(tabId: string, entry: TabEntry): void {
    this.entries.delete(tabId);
    entry.detachRuntime();
    entry.detachTracker();
    entry.tracker.dispose();
  }

  private disposeTabs(): void {
    for (const [tabId, entry] of [...this.entries]) this.removeTab(tabId, entry);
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
