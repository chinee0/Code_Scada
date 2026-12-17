/**
 * 实时编辑活动租约内核（v0.9-A，纯内存、零磁盘）。
 *
 * 每个 sessionId 只持有唯一一条主光标租约；所有变更只派发独立活动快照，
 * 绝不触发 WorkspaceRuntime.emit() 或 ManagerEvent { kind: 'state' }。
 *
 * 性能护栏：按需单定时器（无租约 → 0 定时器）、100ms 尾沿合批、32 会话上限、
 * 单批 >5 文件的风暴抑制与 3s 短期归属窗。所有快捷键/上限都在本文件集中维护。
 */

import { isAbsolute, relative, resolve } from 'node:path';

export type ActivityKind = 'agent' | 'human' | 'local';
export type ActivityPhase = 'editing' | 'saved' | 'idle';

/** 跨 worktree 影子租约的来源（仅投影到兄弟标签时携带）。 */
export interface ActivityWorktreeOrigin {
  readonly name: string; readonly branch: string | null; readonly worktreeRoot: string; readonly mappedRoot: string;
}

export interface ActivityInput {
  readonly sessionId: string;
  readonly actor: string;
  readonly kind: ActivityKind;
  /** 相对仓库根的 POSIX 路径（或绝对路径，Tracker 按 root 归一；越出仓库根则拒绝）。 */
  readonly file: string;
  readonly phase: ActivityPhase;
  readonly tool?: string | null;
  /** 租约有效时长（ms）；editing 默认 25000，saved 默认 6000，上限 60000。 */
  readonly ttlMs?: number;
  readonly worktree?: ActivityWorktreeOrigin | null;
}

export interface ActivityLease {
  readonly sessionId: string;
  readonly actor: string;
  readonly kind: ActivityKind;
  readonly file: string;
  readonly layer: string | null;
  readonly phase: 'editing' | 'saved';
  readonly tool: string | null;
  readonly updatedAtMs: number;
  readonly expiresAtMs: number;
  readonly worktree?: ActivityWorktreeOrigin | null;
}

export interface ActivityConflict {
  readonly file: string;
  readonly layer: string | null;
  readonly sessionIds: readonly string[];
  readonly actors: readonly string[];
  readonly crossWorktree?: boolean;
}

export interface ActivityEvent {
  readonly atMs: number;
  readonly sessionId: string;
  readonly actor: string;
  readonly kind: ActivityKind;
  readonly file: string;
  readonly phase: ActivityPhase;
}

export interface ActivitySnapshot {
  readonly leases: readonly ActivityLease[];
  readonly conflicts: readonly ActivityConflict[];
  readonly recent: readonly ActivityEvent[];
}

export interface ActivityTrackerOptions {
  readonly root: string;
  /** 由投影 fileLayer 提供的归层函数；未归层/新文件返回 null。 */
  readonly layerOf?: (file: string) => string | null;
  /** 快照尾沿合批窗口（默认 100ms；测试可注入 0 观察即时合并）。 */
  readonly coalesceMs?: number;
}

/** ponytail: 会话上限固定 32；超限淘汰非冲突最早会话。真要放宽改这里加 LRU 即可。 */
export const MAX_SESSIONS = 32;
export const ATTRIBUTION_WINDOW_MS = 3000;
export const DEFAULT_EDITING_TTL_MS = 25000;
export const DEFAULT_SAVED_TTL_MS = 6000;
export const MAX_TTL_MS = 60000;
export const LOCAL_LEASE_TTL_MS = 8000;
export const RECENT_EVENT_LIMIT = 20;
export const LOCAL_SESSION_ID = 'local-edit';
export const LOCAL_ACTOR = '本地/人工';

const DEFAULT_COALESCE_MS = 100;
const UNLAYERED = '_unlayered';

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function isPhase(value: string): value is ActivityPhase {
  return value === 'editing' || value === 'saved' || value === 'idle';
}

function isKind(value: string): value is ActivityKind {
  return value === 'agent' || value === 'human' || value === 'local';
}

function normalizeKey(path: string): string {
  const normalized = resolve(path).replace(/\\/g, '/').replace(/\/+$/, '');
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

export class ActivityTracker {
  private readonly root: string;
  private readonly layerOf: ((file: string) => string | null) | undefined;
  private readonly coalesceMs: number;
  private readonly leases = new Map<string, ActivityLease>();
  private readonly recentlyClaimed = new Map<string, number>();
  private readonly recent: ActivityEvent[] = [];
  private readonly listeners = new Set<(snapshot: ActivitySnapshot) => void>();
  private expiryTimer: ReturnType<typeof setTimeout> | null = null;
  private notifyTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  constructor(options: ActivityTrackerOptions) {
    this.root = resolve(options.root);
    this.layerOf = options.layerOf;
    const coalesce = options.coalesceMs ?? DEFAULT_COALESCE_MS;
    this.coalesceMs = Number.isFinite(coalesce) ? Math.max(0, coalesce) : DEFAULT_COALESCE_MS;
  }

  /** 写入一条活动：editing/saved 更新该会话唯一主光标；idle 立即清除并留近期事件。 */
  report(input: ActivityInput): ActivitySnapshot {
    if (this.disposed) return this.snapshot();
    if (input.sessionId.trim() === '') throw new Error('sessionId 不能为空');
    if (input.actor.trim() === '') throw new Error('actor 不能为空');
    if (!isPhase(input.phase)) throw new Error(`非法 phase: ${String(input.phase)}`);
    if (!isKind(input.kind)) throw new Error(`非法 kind: ${String(input.kind)}`);
    const file = this.relativize(input.file);
    if (file === null) throw new Error(`路径越出仓库根: ${input.file}`);
    const worktree = input.worktree ?? null;

    const nowMs = Date.now();
    this.pruneExpired(nowMs);
    const eventPhase = input.phase;
    this.pushRecent({
      atMs: nowMs,
      sessionId: input.sessionId,
      actor: input.actor,
      kind: input.kind,
      file,
      phase: eventPhase,
    });
    if (!worktree && input.kind !== 'local') this.recentlyClaimed.set(file, nowMs);

    if (input.phase === 'idle') {
      const existing = this.leases.get(input.sessionId);
      if (worktree === null || (existing?.worktree != null && normalizeKey(existing.worktree.worktreeRoot) === normalizeKey(worktree.worktreeRoot))) this.leases.delete(input.sessionId);
    } else {
      const ttlMs = this.ttlFor(input);
      this.leases.set(input.sessionId, {
        sessionId: input.sessionId,
        actor: input.actor,
        kind: input.kind,
        file,
        layer: this.layerOfFile(file),
        phase: input.phase,
        tool: input.tool ?? null,
        updatedAtMs: nowMs,
        expiresAtMs: nowMs + ttlMs,
        ...(worktree === null ? {} : { worktree }),
      });
      this.enforceSessionLimit();
    }
    this.scheduleExpiry(nowMs);
    this.scheduleNotify();
    return this.snapshot();
  }

  /**
   * Watcher 补集归因：仅在文件未被 Agent/Human 认领时记 local 光标。
   * 单批 >5 文件按批量风暴（git checkout / 批量格式化）整体忽略。
   */
  recordDiskChanges(relPaths: readonly string[], nowMs: number = Date.now()): void {
    if (this.disposed) return;
    if (relPaths.length > 5) return;
    let dirty = this.pruneExpired(nowMs);
    for (const rawPath of relPaths) {
      const file = this.relativize(rawPath);
      if (file === null) continue;
      let claimed = false;
      for (const lease of this.leases.values()) {
        if (lease.kind !== 'local' && !lease.worktree && lease.file === file) {
          claimed = true;
          break;
        }
      }
      if (claimed) continue;
      const claimedAt = this.recentlyClaimed.get(file);
      if (claimedAt !== undefined && nowMs - claimedAt <= ATTRIBUTION_WINDOW_MS) continue;

      this.leases.set(LOCAL_SESSION_ID, {
        sessionId: LOCAL_SESSION_ID,
        actor: LOCAL_ACTOR,
        kind: 'local',
        file,
        layer: this.layerOfFile(file),
        phase: 'saved',
        tool: null,
        updatedAtMs: nowMs,
        expiresAtMs: nowMs + LOCAL_LEASE_TTL_MS,
      });
      this.pushRecent({
        atMs: nowMs,
        sessionId: LOCAL_SESSION_ID,
        actor: LOCAL_ACTOR,
        kind: 'local',
        file,
        phase: 'saved',
      });
      dirty = true;
    }
    this.enforceSessionLimit();
    this.scheduleExpiry(nowMs);
    if (dirty) this.scheduleNotify();
  }

  snapshot(): ActivitySnapshot {
    const leases = [...this.leases.values()]
      .map((lease) => ({ ...lease }))
      .sort((a, b) => compareText(a.file, b.file) || compareText(a.sessionId, b.sessionId));
    const byFile = new Map<string, ActivityLease[]>();
    for (const lease of leases) {
      const bucket = byFile.get(lease.file);
      if (bucket === undefined) byFile.set(lease.file, [lease]);
      else bucket.push(lease);
    }
    const conflicts: ActivityConflict[] = [];
    for (const [file, group] of byFile) {
      const sessionIds = [...new Set(group.map((lease) => lease.sessionId))].sort(compareText);
      if (sessionIds.length < 2) continue;
      const actors = [...new Set(group.map((lease) => lease.actor))].sort(compareText);
      const workspaceCount = new Set(group.map((lease) => (lease.worktree ? normalizeKey(lease.worktree.worktreeRoot) : '__local__'))).size;
      conflicts.push({ file, layer: group[0]?.layer ?? null, sessionIds, actors, ...(workspaceCount >= 2 ? { crossWorktree: true } : {}) });
    }
    conflicts.sort((a, b) => compareText(a.file, b.file));
    return {
      leases,
      conflicts,
      recent: this.recent.slice(0, RECENT_EVENT_LIMIT).map((event) => ({ ...event })),
    };
  }

  onSnapshot(listener: (snapshot: ActivitySnapshot) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** 空闲/清空态恒为 false：只统计租约到期定时器，不把合批定时器混进来。 */
  hasActiveTimer(): boolean {
    return this.expiryTimer !== null;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.expiryTimer !== null) clearTimeout(this.expiryTimer);
    if (this.notifyTimer !== null) clearTimeout(this.notifyTimer);
    this.expiryTimer = null;
    this.notifyTimer = null;
    this.listeners.clear();
    this.leases.clear();
    this.recentlyClaimed.clear();
    this.recent.length = 0;
  }

  private relativize(input: string): string | null {
    if (input.trim() === '') return null;
    const absolute = isAbsolute(input) ? resolve(input) : resolve(this.root, input);
    const rel = relative(this.root, absolute);
    if (rel === '' || isAbsolute(rel)) return null;
    const posix = rel.replace(/\\/g, '/');
    if (posix === '..' || posix.startsWith('../')) return null;
    return posix;
  }

  private layerOfFile(file: string): string | null {
    try {
      const layer = this.layerOf?.(file) ?? null;
      return layer === '' || layer === UNLAYERED ? null : layer;
    } catch {
      return null;
    }
  }

  private ttlFor(input: ActivityInput): number {
    const fallback = input.phase === 'saved' ? DEFAULT_SAVED_TTL_MS : DEFAULT_EDITING_TTL_MS;
    if (input.ttlMs === undefined || !Number.isFinite(input.ttlMs) || input.ttlMs <= 0) {
      return fallback;
    }
    return Math.min(Math.floor(input.ttlMs), MAX_TTL_MS);
  }

  private pushRecent(event: ActivityEvent): void {
    this.recent.unshift(event);
    if (this.recent.length > RECENT_EVENT_LIMIT) this.recent.length = RECENT_EVENT_LIMIT;
  }

  /** 清除过期租约与过期归属窗；返回租约集合是否变化。 */
  private pruneExpired(nowMs: number): boolean {
    let leasesChanged = false;
    for (const [sessionId, lease] of this.leases) {
      if (lease.expiresAtMs <= nowMs) {
        this.leases.delete(sessionId);
        leasesChanged = true;
      }
    }
    for (const [file, claimedAt] of this.recentlyClaimed) {
      if (nowMs - claimedAt > ATTRIBUTION_WINDOW_MS) this.recentlyClaimed.delete(file);
    }
    return leasesChanged;
  }

  private enforceSessionLimit(): void {
    if (this.leases.size <= MAX_SESSIONS) return;
    const counts = new Map<string, number>();
    for (const lease of this.leases.values()) {
      counts.set(lease.file, (counts.get(lease.file) ?? 0) + 1);
    }
    const conflicted = new Set<string>();
    for (const lease of this.leases.values()) {
      if ((counts.get(lease.file) ?? 0) >= 2) conflicted.add(lease.sessionId);
    }
    const ordered = [...this.leases.values()].sort(
      (a, b) => a.updatedAtMs - b.updatedAtMs || compareText(a.sessionId, b.sessionId),
    );
    let excess = this.leases.size - MAX_SESSIONS;
    for (const lease of ordered) {
      if (excess <= 0) break;
      if (conflicted.has(lease.sessionId)) continue;
      this.leases.delete(lease.sessionId);
      excess -= 1;
    }
    // ponytail: 极端情况下所有会话都在冲突中，仍按最旧更新淘汰以守住内存上限。
    for (const lease of ordered) {
      if (excess <= 0) break;
      if (!this.leases.has(lease.sessionId)) continue;
      this.leases.delete(lease.sessionId);
      excess -= 1;
    }
  }

  private scheduleExpiry(nowMs: number): void {
    if (this.expiryTimer !== null) {
      clearTimeout(this.expiryTimer);
      this.expiryTimer = null;
    }
    if (this.disposed || this.leases.size === 0) return;
    let earliest = Number.POSITIVE_INFINITY;
    for (const lease of this.leases.values()) {
      if (lease.expiresAtMs < earliest) earliest = lease.expiresAtMs;
    }
    const delay = Math.max(0, earliest - nowMs);
    const timer = setTimeout(() => {
      this.expiryTimer = null;
      if (this.disposed) return;
      const now = Date.now();
      const changed = this.pruneExpired(now);
      this.scheduleExpiry(now);
      if (changed) this.scheduleNotify();
    }, delay);
    timer.unref?.();
    this.expiryTimer = timer;
  }

  private scheduleNotify(): void {
    if (this.disposed || this.notifyTimer !== null) return;
    const timer = setTimeout(() => {
      this.notifyTimer = null;
      if (this.disposed) return;
      const snapshot = this.snapshot();
      for (const listener of [...this.listeners]) {
        try {
          listener(snapshot);
        } catch {
          // 活动订阅者异常静默吞掉，绝不影响编辑主流程。
        }
      }
    }, this.coalesceMs);
    timer.unref?.();
    this.notifyTimer = timer;
  }
}
