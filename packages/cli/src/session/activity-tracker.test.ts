import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { ActivityTracker } from './activity-tracker.js';
import type { ActivityInput } from './activity-tracker.js';

let root = '';

function input(overrides: Partial<ActivityInput> = {}): ActivityInput {
  return {
    sessionId: 's1',
    actor: 'agent-a',
    kind: 'agent',
    file: 'src/a.ts',
    phase: 'editing',
    ...overrides,
  };
}

function layerOf(file: string): string | null {
  return file.startsWith('src/') ? 'app' : null;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
  root = mkdtempSync(join(tmpdir(), 'scada-activity-'));
});

afterEach(() => {
  vi.useRealTimers();
  rmSync(root, { recursive: true, force: true });
});

describe('ActivityTracker · 租约生命周期', () => {
  it('创建租约、同一会话切文件原地移动、归层映射与 TTL 上限', () => {
    const tracker = new ActivityTracker({ root, layerOf, coalesceMs: 100 });
    expect(tracker.snapshot()).toEqual({ leases: [], conflicts: [], recent: [] });
    expect(tracker.hasActiveTimer()).toBe(false);

    tracker.report(input());
    const first = tracker.snapshot();
    expect(first.leases).toHaveLength(1);
    expect(first.leases[0]).toMatchObject({
      sessionId: 's1',
      file: 'src/a.ts',
      layer: 'app',
      phase: 'editing',
      tool: null,
    });
    expect((first.leases[0]?.expiresAtMs ?? 0) - (first.leases[0]?.updatedAtMs ?? 0)).toBe(25000);
    expect(tracker.hasActiveTimer()).toBe(true);

    tracker.report(input({ file: 'src/b.ts', phase: 'saved', tool: 'Edit' }));
    const moved = tracker.snapshot();
    expect(moved.leases).toHaveLength(1);
    expect(moved.leases[0]).toMatchObject({ file: 'src/b.ts', phase: 'saved', tool: 'Edit' });
    expect((moved.leases[0]?.expiresAtMs ?? 0) - (moved.leases[0]?.updatedAtMs ?? 0)).toBe(6000);

    tracker.report(input({ file: 'src/b.ts', ttlMs: 999999 }));
    const clamped = tracker.snapshot().leases[0];
    expect((clamped?.expiresAtMs ?? 0) - (clamped?.updatedAtMs ?? 0)).toBe(60000);

    tracker.report(input({ file: 'src/b.ts', phase: 'idle' }));
    const idle = tracker.snapshot();
    expect(idle.leases).toEqual([]);
    expect(idle.recent[0]).toMatchObject({ file: 'src/b.ts', phase: 'idle' });
    expect(tracker.hasActiveTimer()).toBe(false);
    tracker.dispose();
  });

  it('TTL 精确到期自动清除；idle 立即移除并清空唯一到期定时器', () => {
    const tracker = new ActivityTracker({ root, layerOf, coalesceMs: 100 });
    tracker.report(input({ ttlMs: 1000 }));
    expect(tracker.hasActiveTimer()).toBe(true);

    vi.advanceTimersByTime(999);
    expect(tracker.snapshot().leases).toHaveLength(1);

    vi.advanceTimersByTime(1);
    expect(tracker.snapshot().leases).toEqual([]);
    expect(tracker.hasActiveTimer()).toBe(false);
    tracker.dispose();

    const second = new ActivityTracker({ root, layerOf, coalesceMs: 100 });
    second.report(input());
    expect(second.hasActiveTimer()).toBe(true);
    second.report(input({ phase: 'idle' }));
    expect(second.snapshot().leases).toEqual([]);
    expect(second.hasActiveTimer()).toBe(false);
    second.dispose();
  });

  it('越出仓库根的路径被拒绝（相对穿越与仓外绝对路径）', () => {
    const tracker = new ActivityTracker({ root, layerOf });
    expect(() => tracker.report(input({ file: '../outside.ts' }))).toThrow();
    expect(() =>
      tracker.report(input({ file: join(dirname(root), 'outside.ts') })),
    ).toThrow();
    expect(tracker.snapshot().leases).toEqual([]);
    tracker.dispose();
  });

  it('空闲态 0 定时器：无租约时 hasActiveTimer 恒为 false', () => {
    const tracker = new ActivityTracker({ root, layerOf });
    expect(tracker.hasActiveTimer()).toBe(false);
    tracker.report(input({ ttlMs: 500 }));
    expect(tracker.hasActiveTimer()).toBe(true);
    vi.advanceTimersByTime(500);
    expect(tracker.hasActiveTimer()).toBe(false);
    expect(tracker.snapshot().leases).toEqual([]);
    tracker.dispose();
  });
});

describe('ActivityTracker · 并发写冲突', () => {
  it('两个不同会话编辑同一文件产生冲突；idle / 切走 / 过期都会让冲突消失', () => {
    const tracker = new ActivityTracker({ root, layerOf, coalesceMs: 100 });
    tracker.report(input({ sessionId: 's1', actor: 'agent-a' }));
    tracker.report(input({ sessionId: 's2', actor: 'agent-b' }));

    const conflict = tracker.snapshot().conflicts;
    expect(conflict).toHaveLength(1);
    expect(conflict[0]).toMatchObject({
      file: 'src/a.ts',
      layer: 'app',
      sessionIds: ['s1', 's2'],
      actors: ['agent-a', 'agent-b'],
    });

    tracker.report(input({ sessionId: 's1', actor: 'agent-a', phase: 'idle' }));
    expect(tracker.snapshot().conflicts).toEqual([]);
    expect(tracker.snapshot().leases.map((lease) => lease.sessionId)).toEqual(['s2']);

    tracker.report(input({ sessionId: 's1', actor: 'agent-a' }));
    expect(tracker.snapshot().conflicts).toHaveLength(1);
    tracker.report(input({ sessionId: 's1', actor: 'agent-a', file: 'src/other.ts' }));
    expect(tracker.snapshot().conflicts).toEqual([]);

    tracker.report(input({ sessionId: 's1', actor: 'agent-a', file: 'src/a.ts', ttlMs: 5000 }));
    tracker.report(input({ sessionId: 's2', actor: 'agent-b', ttlMs: 1000 }));
    expect(tracker.snapshot().conflicts).toHaveLength(1);
    vi.advanceTimersByTime(1000);
    expect(tracker.snapshot().conflicts).toEqual([]);
    expect(tracker.snapshot().leases.map((lease) => lease.sessionId)).toEqual(['s1']);
    tracker.dispose();
  });

  it('超过 32 个会话时先清过期，再淘汰最早 updatedAtMs 的非冲突会话', () => {
    const tracker = new ActivityTracker({ root, layerOf, coalesceMs: 100 });
    tracker.report(input({ sessionId: 'a1', file: 'src/shared.ts' }));
    tracker.report(input({ sessionId: 'a2', file: 'src/shared.ts' }));
    expect(tracker.snapshot().conflicts).toHaveLength(1);

    for (let index = 0; index < 30; index += 1) {
      tracker.report(input({ sessionId: `z${String(index).padStart(2, '0')}`, file: `src/f${index}.ts` }));
    }
    expect(tracker.snapshot().leases).toHaveLength(32);

    tracker.report(input({ sessionId: 'zz-overflow', file: 'src/overflow.ts' }));
    const snapshot = tracker.snapshot();
    expect(snapshot.leases).toHaveLength(32);
    const ids = snapshot.leases.map((lease) => lease.sessionId);
    // 冲突中的 a1/a2 保留，最早的非冲突会话 z00 被淘汰。
    expect(ids).toContain('a1');
    expect(ids).toContain('a2');
    expect(ids).not.toContain('z00');
    expect(ids).toContain('zz-overflow');
    expect(snapshot.conflicts).toHaveLength(1);
    tracker.dispose();
  });
});

describe('ActivityTracker · Watcher 补集归因', () => {
  it('无租约时记 local-edit；3s 归属窗与活跃非 local 租约内不重复记 local', () => {
    const tracker = new ActivityTracker({ root, layerOf, coalesceMs: 100 });
    tracker.recordDiskChanges(['src/local.ts']);
    const local = tracker.snapshot().leases;
    expect(local).toHaveLength(1);
    expect(local[0]).toMatchObject({
      sessionId: 'local-edit',
      actor: '本地/人工',
      kind: 'local',
      file: 'src/local.ts',
      phase: 'saved',
    });
    expect((local[0]?.expiresAtMs ?? 0) - (local[0]?.updatedAtMs ?? 0)).toBe(8000);
    tracker.dispose();

    const claimedTracker = new ActivityTracker({ root, layerOf, coalesceMs: 100 });
    claimedTracker.report(input({ file: 'src/claimed.ts', phase: 'idle' }));
    claimedTracker.report(input({ file: 'src/active.ts', phase: 'editing' }));
    claimedTracker.recordDiskChanges(['src/active.ts']);
    expect(
      claimedTracker.snapshot().leases.find((lease) => lease.file === 'src/active.ts')?.kind,
    ).toBe('agent');
    expect(claimedTracker.snapshot().leases.some((lease) => lease.kind === 'local')).toBe(false);
    claimedTracker.report(input({ file: 'src/active.ts', phase: 'idle' }));
    vi.advanceTimersByTime(2999);
    claimedTracker.recordDiskChanges(['src/claimed.ts']);
    expect(claimedTracker.snapshot().leases.some((lease) => lease.kind === 'local')).toBe(false);
    vi.advanceTimersByTime(2);
    claimedTracker.recordDiskChanges(['src/claimed.ts']);
    expect(
      claimedTracker.snapshot().leases.find((lease) => lease.kind === 'local')?.file,
    ).toBe('src/claimed.ts');
    claimedTracker.dispose();
  });

  it('单批 >5 文件的风暴抑制：不产生任何 local 光标', () => {
    const tracker = new ActivityTracker({ root, layerOf, coalesceMs: 100 });
    tracker.recordDiskChanges([
      'src/b1.ts',
      'src/b2.ts',
      'src/b3.ts',
      'src/b4.ts',
      'src/b5.ts',
      'src/b6.ts',
    ]);
    const snapshot = tracker.snapshot();
    expect(snapshot.leases).toEqual([]);
    expect(snapshot.recent).toEqual([]);
    expect(tracker.hasActiveTimer()).toBe(false);
    tracker.dispose();
  });
});

describe('ActivityTracker · 100ms 尾沿合批', () => {
  it('高频写入只合并派发 1 次快照，dispose 清掉未触发的定时器', () => {
    const tracker = new ActivityTracker({ root, layerOf, coalesceMs: 100 });
    const seen: string[][] = [];
    tracker.onSnapshot((snapshot) => {
      seen.push(snapshot.leases.map((lease) => lease.file));
    });
    for (let index = 0; index < 10; index += 1) {
      tracker.report(input({ file: `src/f${index}.ts` }));
    }
    expect(seen).toHaveLength(0);
    vi.advanceTimersByTime(99);
    expect(seen).toHaveLength(0);
    vi.advanceTimersByTime(1);
    expect(seen).toHaveLength(1);
    expect(seen[0]).toEqual(['src/f9.ts']);

    tracker.report(input({ file: 'src/f10.ts' }));
    tracker.dispose();
    vi.advanceTimersByTime(100);
    expect(seen).toHaveLength(1);
    expect(tracker.hasActiveTimer()).toBe(false);
  });
});
