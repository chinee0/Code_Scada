/**
 * Agent 实时工作状态（纯内存、零磁盘、独立于编辑租约）。
 * 面向长耗时阶段：思考/规划/读代码/写实现/写测试/跑测试/验证/阻塞。
 * 与 ActivityTracker 的 file lease / conflict 语义分离；只经既有 activity 帧增量推送。
 */

import { isAbsolute, relative, resolve } from 'node:path';

import {
  ACTION_RUNNING_STALE_MS,
  MAX_ACTIONS_PER_SESSION,
  isTerminalAction,
} from './agent-action.js';
import type { AgentActionEvent, AgentActionRecord } from './agent-action.js';
import type { ActivityKind, ActivitySnapshot, ActivityWorktreeOrigin } from './activity-tracker.js';

export const AGENT_WORK_STAGES = [
  'thinking',
  'planning',
  'reading',
  'coding',
  'running',
  'writing-test',
  'running-test',
  'verifying',
  'blocked',
  'done',
] as const;
export type AgentWorkStage = (typeof AGENT_WORK_STAGES)[number];
export type AgentWorkVisibleStage = Exclude<AgentWorkStage, 'done'>;
export type AgentTestStatus = 'running' | 'passed' | 'failed';

export interface AgentTestProgress {
  readonly status: AgentTestStatus;
  readonly passed?: number;
  readonly failed?: number;
  readonly total?: number;
}

export interface AgentWorkInput {
  readonly sessionId: string;
  readonly actor: string;
  readonly kind?: ActivityKind;
  readonly stage: AgentWorkStage;
  readonly summary?: string | null;
  /** 可选路径（如正在写的测试文件）；仅用于展示/路由，不要求已采样为图节点。 */
  readonly file?: string | null;
  readonly targets?: readonly string[] | null;
  readonly test?: AgentTestProgress | null;
  readonly proposalId?: string | null;
  readonly action?: AgentActionEvent | null;
  readonly ttlMs?: number;
  readonly worktree?: ActivityWorktreeOrigin | null;
}

export interface AgentWorkState {
  readonly sessionId: string;
  readonly actor: string;
  readonly kind: ActivityKind;
  readonly stage: AgentWorkVisibleStage;
  readonly summary: string | null;
  readonly file: string | null;
  readonly targets: readonly string[];
  readonly test: AgentTestProgress | null;
  readonly proposalId: string | null;
  readonly actions: readonly AgentActionRecord[];
  readonly updatedAtMs: number;
  readonly expiresAtMs: number;
  readonly worktree?: ActivityWorktreeOrigin | null;
}

export interface ActivitySnapshotWithWork extends ActivitySnapshot {
  readonly work?: readonly AgentWorkState[];
}

export const DEFAULT_WORK_TTL_MS = 300000;
export const MAX_WORK_TTL_MS = 600000;
export const MAX_WORK_TARGETS = 8;
export const MAX_WORK_SESSIONS = 32;
export const MAX_SUMMARY_LENGTH = 160;

const DEFAULT_COALESCE_MS = 100;
const TEST_STATUSES: readonly AgentTestStatus[] = ['running', 'passed', 'failed'];
const KINDS: readonly ActivityKind[] = ['agent', 'human', 'local'];

export function isAgentWorkStage(value: string): value is AgentWorkStage {
  return (AGENT_WORK_STAGES as readonly string[]).includes(value);
}

export function parseAgentTestProgress(value: unknown): AgentTestProgress | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('test 必须是对象或 null');
  const record = value as Record<string, unknown>;
  const status = record['status'];
  if (typeof status !== 'string' || !(TEST_STATUSES as readonly string[]).includes(status)) {
    throw new Error('test.status 必须是 running / passed / failed');
  }
  const result: { status: AgentTestStatus; passed?: number; failed?: number; total?: number } = {
    status: status as AgentTestStatus,
  };
  for (const key of ['passed', 'failed', 'total'] as const) {
    const raw = record[key];
    if (raw === undefined || raw === null) continue;
    if (typeof raw !== 'number' || !Number.isFinite(raw) || raw < 0 || !Number.isInteger(raw)) {
      throw new Error(`test.${key} 必须是非负整数`);
    }
    result[key] = raw;
  }
  return result;
}

export function summarizeWorkText(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string') throw new Error('summary 必须是字符串或 null');
  const text = value.replace(/\s+/g, ' ').trim();
  return text === '' ? null : text.slice(0, MAX_SUMMARY_LENGTH);
}

/** 同仓兄弟 worktree 的工作 target 映射到已打开标签的项目子路径。 */
export function mapWorktreeTarget(raw: string, sourceRoot: string, worktreeRoot: string, subpath: string): string {
  const absolute = isAbsolute(raw) ? resolve(raw) : resolve(sourceRoot, raw);
  const rel = relative(worktreeRoot, absolute).replace(/\\/g, '/');
  if (rel === '' || rel === '..' || rel.startsWith('../') || isAbsolute(rel)) return raw;
  if (subpath === '') return rel;
  return rel === subpath || rel.startsWith(`${subpath}/`) ? rel.slice(subpath.length + 1) : raw;
}

export class AgentWorkTracker {
  private readonly root: string;
  private readonly coalesceMs: number;
  private readonly states = new Map<string, AgentWorkState>();
  private readonly listeners = new Set<(work: readonly AgentWorkState[]) => void>();
  private actionSequence = 0;
  private expiryTimer: ReturnType<typeof setTimeout> | null = null;
  private notifyTimer: ReturnType<typeof setTimeout> | null = null;
  private disposed = false;

  constructor(options: { readonly root: string; readonly coalesceMs?: number }) {
    this.root = resolve(options.root);
    const coalesce = options.coalesceMs ?? DEFAULT_COALESCE_MS;
    this.coalesceMs = Number.isFinite(coalesce) ? Math.max(0, coalesce) : DEFAULT_COALESCE_MS;
  }

  report(input: AgentWorkInput): readonly AgentWorkState[] {
    if (this.disposed) return this.snapshot();
    if (input.sessionId.trim() === '') throw new Error('sessionId 不能为空');
    if (input.actor.trim() === '') throw new Error('actor 不能为空');
    if (!isAgentWorkStage(input.stage)) throw new Error(`非法 stage: ${String(input.stage)}`);
    const kind = input.kind ?? 'agent';
    if (!KINDS.includes(kind)) throw new Error(`非法 kind: ${String(kind)}`);
    const nowMs = Date.now();
    this.pruneExpired(nowMs);
    if (input.stage === 'done') {
      const removed = this.states.delete(input.sessionId);
      if (removed) {
        this.scheduleExpiry(nowMs);
        this.scheduleNotify();
      }
      return this.snapshot();
    }
    const summary = summarizeWorkText(input.summary);
    const file = this.normalizeFile(input.file);
    const targets = this.normalizeTargets(input.targets);
    const test = parseAgentTestProgress(input.test);
    const proposalRaw = input.proposalId;
    if (proposalRaw !== undefined && proposalRaw !== null && typeof proposalRaw !== 'string') {
      throw new Error('proposalId 必须是字符串或 null');
    }
    const proposalId = typeof proposalRaw === 'string' && proposalRaw.trim() !== '' ? proposalRaw.trim().slice(0, 96) : null;
    const previousActions = this.states.get(input.sessionId)?.actions ?? [];
    const action = input.action === undefined || input.action === null
      ? input.action
      : { ...input.action, target: this.normalizeActionTarget(input.action.target) };
    const actions = this.applyAction(previousActions, action, input.stage, nowMs);
    const ttlMs = this.ttlFor(input.ttlMs);
    this.states.set(input.sessionId, {
      sessionId: input.sessionId,
      actor: input.actor,
      kind,
      stage: input.stage,
      summary,
      file,
      targets,
      test,
      proposalId,
      actions,
      updatedAtMs: nowMs,
      expiresAtMs: nowMs + ttlMs,
      ...(input.worktree === undefined || input.worktree === null ? {} : { worktree: input.worktree }),
    });
    this.enforceLimit();
    this.scheduleExpiry(nowMs);
    this.scheduleNotify();
    return this.snapshot();
  }

  snapshot(): readonly AgentWorkState[] {
    const nowMs = Date.now();
    return [...this.states.values()]
      .map((state) => ({
        ...state,
        targets: [...state.targets],
        actions: state.actions.map((action) =>
          action.status === 'running' && nowMs - action.startedAtMs >= ACTION_RUNNING_STALE_MS
            ? { ...action, status: 'unknown' as const, endedAtMs: action.startedAtMs + ACTION_RUNNING_STALE_MS }
            : { ...action },
        ),
        ...(state.test === null ? {} : { test: { ...state.test } }),
      }))
      .sort((a, b) => b.updatedAtMs - a.updatedAtMs || (a.sessionId < b.sessionId ? -1 : a.sessionId > b.sessionId ? 1 : 0));
  }

  onSnapshot(listener: (work: readonly AgentWorkState[]) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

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
    this.states.clear();
  }

  private ttlFor(ttlMs: number | undefined): number {
    if (ttlMs === undefined || !Number.isFinite(ttlMs) || ttlMs <= 0) return DEFAULT_WORK_TTL_MS;
    return Math.min(Math.floor(ttlMs), MAX_WORK_TTL_MS);
  }

  private applyAction(
    previous: readonly AgentActionRecord[],
    input: AgentActionEvent | null | undefined,
    stage: AgentWorkVisibleStage,
    nowMs: number,
  ): readonly AgentActionRecord[] {
    const fresh = previous.map((action) =>
      action.status === 'running' && nowMs - action.startedAtMs >= ACTION_RUNNING_STALE_MS
        ? { ...action, status: 'unknown' as const, endedAtMs: action.startedAtMs + ACTION_RUNNING_STALE_MS }
        : action,
    );
    if (input === undefined || input === null) return fresh;
    const id = input.id ?? `auto-${nowMs}-${this.actionSequence++}`;
    const index = fresh.findIndex((action) => action.id === id);
    if (index >= 0) {
      const old = fresh[index]!;
      const terminal = isTerminalAction(input.status);
      const updated: AgentActionRecord = {
        ...old,
        stage,
        tool: input.tool ?? old.tool,
        target: input.target ?? old.target,
        commandSummary: input.commandSummary ?? old.commandSummary,
        status: input.status,
        endedAtMs: terminal ? nowMs : null,
        durationMs: terminal ? (input.durationMs ?? Math.max(0, nowMs - old.startedAtMs)) : null,
      };
      return fresh.map((action, item) => (item === index ? updated : action));
    }
    const terminal = isTerminalAction(input.status);
    const record: AgentActionRecord = {
      id,
      stage,
      tool: input.tool,
      target: input.target,
      commandSummary: input.commandSummary,
      status: input.status,
      startedAtMs: nowMs,
      endedAtMs: terminal ? nowMs : null,
      durationMs: terminal ? (input.durationMs ?? 0) : null,
    };
    return [record, ...fresh].slice(0, MAX_ACTIONS_PER_SESSION);
  }

  private normalizeFile(input: string | null | undefined): string | null {
    if (input === undefined || input === null || input.trim() === '') return null;
    const value = this.relativize(input);
    if (value === null) throw new Error(`路径越出仓库根: ${input}`);
    return value;
  }

  private normalizeActionTarget(input: string | null | undefined): string | null {
    if (input === undefined || input === null || input.trim() === '') return null;
    const rel = this.relativize(input);
    return rel === null ? null : rel;
  }

  private normalizeTargets(input: readonly string[] | null | undefined): readonly string[] {
    if (input === undefined || input === null) return [];
    if (!Array.isArray(input)) throw new Error('targets 必须是字符串数组');
    const result: string[] = [];
    for (const raw of input) {
      if (typeof raw !== 'string') throw new Error('targets 必须全部是字符串');
      if (raw.trim() === '') continue;
      const path = this.relativize(raw);
      if (path === null) throw new Error(`路径越出仓库根: ${raw}`);
      if (!result.includes(path)) result.push(path);
      if (result.length >= MAX_WORK_TARGETS) break;
    }
    return result;
  }

  private relativize(input: string): string | null {
    const absolute = isAbsolute(input) ? resolve(input) : resolve(this.root, input);
    const rel = relative(this.root, absolute);
    if (rel === '' || isAbsolute(rel)) return null;
    const posix = rel.replace(/\\/g, '/');
    if (posix === '..' || posix.startsWith('../')) return null;
    return posix;
  }

  private enforceLimit(): void {
    if (this.states.size <= MAX_WORK_SESSIONS) return;
    const ordered = [...this.states.values()].sort((a, b) => a.updatedAtMs - b.updatedAtMs);
    while (this.states.size > MAX_WORK_SESSIONS) {
      const oldest = ordered.shift();
      if (oldest === undefined) break;
      this.states.delete(oldest.sessionId);
    }
  }

  private pruneExpired(nowMs: number): boolean {
    let changed = false;
    for (const [sessionId, state] of this.states) {
      if (state.expiresAtMs <= nowMs) {
        this.states.delete(sessionId);
        changed = true;
      }
    }
    return changed;
  }

  private scheduleExpiry(nowMs: number): void {
    if (this.expiryTimer !== null) {
      clearTimeout(this.expiryTimer);
      this.expiryTimer = null;
    }
    if (this.disposed || this.states.size === 0) return;
    let earliest = Number.POSITIVE_INFINITY;
    for (const state of this.states.values()) {
      if (state.expiresAtMs < earliest) earliest = state.expiresAtMs;
    }
    const timer = setTimeout(() => {
      this.expiryTimer = null;
      if (this.disposed) return;
      const now = Date.now();
      const changed = this.pruneExpired(now);
      this.scheduleExpiry(now);
      if (changed) this.scheduleNotify();
    }, Math.max(0, earliest - nowMs) + 10);
    timer.unref?.();
    this.expiryTimer = timer;
  }

  private scheduleNotify(): void {
    if (this.disposed || this.notifyTimer !== null) return;
    const timer = setTimeout(() => {
      this.notifyTimer = null;
      if (this.disposed) return;
      const work = this.snapshot();
      for (const listener of [...this.listeners]) {
        try {
          listener(work);
        } catch {
          // 单个订阅者异常不能影响其它订阅者。
        }
      }
    }, this.coalesceMs);
    timer.unref?.();
    this.notifyTimer = timer;
  }
}
