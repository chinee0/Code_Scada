import { describe, expect, it } from 'vitest';

import { EMPTY_ACTIVITY } from '../drivers/activity-types';
import type { ApiActivitySnapshot, ApiTabActivitySummary } from '../drivers/activity-types';
import { ActivityStore } from './activity-store';

function snapshot(sessionId: string, file: string): ApiActivitySnapshot {
  return {
    leases: [
      {
        sessionId,
        actor: 'agent-a',
        kind: 'agent',
        file,
        layer: 'app',
        phase: 'editing',
        tool: null,
        updatedAtMs: 1,
        expiresAtMs: 999999,
      },
    ],
    conflicts: [],
    recent: [
      {
        atMs: 1,
        sessionId,
        actor: 'agent-a',
        kind: 'agent',
        file,
        phase: 'editing',
      },
    ],
  };
}

describe('ActivityStore · 多标签隔离', () => {
  it('当前在 tab-1 时忽略 tab-2 帧（订阅者 0 次回调）；setTab 切换立刻清空旧租约', () => {
    const store = new ActivityStore();
    store.setTab('tab-1');
    const seen: number[] = [];
    const unsubscribe = store.subscribe(() => {
      seen.push(store.getSnapshot().leases.length);
    });

    const first = snapshot('s1', 'src/a.ts');
    store.applyFrame('tab-1', first);
    expect(store.getSnapshot()).toBe(first);
    expect(seen).toEqual([1]);

    store.applyFrame('tab-2', snapshot('s2', 'src/b.ts'));
    expect(seen).toEqual([1]);
    expect(store.getSnapshot()).toBe(first);

    store.setTab('tab-2');
    expect(store.getSnapshot()).toBe(EMPTY_ACTIVITY);
    expect(seen).toEqual([1, 0]);

    const second = snapshot('s2', 'src/b.ts');
    store.applyFrame('tab-2', second);
    expect(store.getSnapshot()).toBe(second);
    expect(seen).toEqual([1, 0, 1]);
    unsubscribe();
  });

  it('currentTabId 为空时接受帧；无 tabId 的帧也接受（跟随当前）', () => {
    const store = new ActivityStore();
    expect(store.currentTabId).toBeNull();
    const first = snapshot('s1', 'src/a.ts');
    store.applyFrame('tab-1', first);
    expect(store.getSnapshot()).toBe(first);

    const second = snapshot('s1', 'src/b.ts');
    store.applyFrame(null, second);
    expect(store.getSnapshot()).toBe(second);
  });
});

describe('ActivityStore · 多标签摘要独立通道（v0.10-B）', () => {
  const summary = (leases: number): ApiTabActivitySummary => ({
    leases,
    localLeases: leases,
    crossWorktreeLeases: 0,
    conflicts: 0,
    localConflicts: 0,
    crossWorktreeConflicts: 0,
  });

  it('applyTabSummaries 按内容去重，且摘要与单标签快照订阅互不触发', () => {
    const store = new ActivityStore();
    store.setTab('tab-a');
    let snapshotCalls = 0;
    let summaryCalls = 0;
    const offSnapshot = store.subscribe(() => {
      snapshotCalls += 1;
    });
    const offSummary = store.subscribeSummaries(() => {
      summaryCalls += 1;
    });

    const first = { 'tab-a': summary(1), 'tab-b': summary(0) };
    store.applyTabSummaries(first);
    expect(summaryCalls).toBe(1);
    expect(snapshotCalls).toBe(0);
    expect(store.getTabSummaries()).toEqual(first);

    store.applyTabSummaries({ 'tab-a': summary(1), 'tab-b': summary(0) });
    expect(summaryCalls).toBe(1);

    store.applyFrame('tab-a', snapshot('s1', 'src/a.ts'));
    expect(snapshotCalls).toBe(1);
    expect(summaryCalls).toBe(1);

    store.applyTabSummaries({ 'tab-a': summary(2), 'tab-b': summary(0) });
    expect(summaryCalls).toBe(2);
    expect(snapshotCalls).toBe(1);
    expect(store.getSnapshot().leases).toHaveLength(1);
    offSnapshot();
    offSummary();
  });

  it('applyTabSummaries({}) 清空旧摘要；重复空映射 0 通知且不惊动单标签快照', () => {
    const store = new ActivityStore();
    const calls: number[] = [];
    let snapshotCalls = 0;
    const offSummary = store.subscribeSummaries(() => {
      calls.push(Object.keys(store.getTabSummaries()).length);
    });
    const offSnapshot = store.subscribe(() => {
      snapshotCalls += 1;
    });
    store.applyTabSummaries({ 'tab-a': summary(1), 'tab-b': summary(2) });
    expect(Object.keys(store.getTabSummaries())).toEqual(['tab-a', 'tab-b']);
    store.applyTabSummaries({});
    expect(store.getTabSummaries()).toEqual({});
    store.applyTabSummaries({});
    expect(calls).toEqual([2, 0]);
    expect(snapshotCalls).toBe(0);
    offSnapshot();
    offSummary();
  });
});

describe('ActivityStore · 同内容/空态不乱推与退订', () => {
  it('同内容新对象不重复通知；空快照幂等；clear 只在非空时通知', () => {
    const store = new ActivityStore();
    store.setTab('tab-1');
    let calls = 0;
    const unsubscribe = store.subscribe(() => {
      calls += 1;
    });

    store.applyFrame('tab-1', EMPTY_ACTIVITY);
    expect(calls).toBe(0);

    const first = snapshot('s1', 'src/a.ts');
    store.applyFrame('tab-1', first);
    expect(calls).toBe(1);

    store.applyFrame('tab-1', snapshot('s1', 'src/a.ts'));
    expect(calls).toBe(1);

    store.applyFrame('tab-1', EMPTY_ACTIVITY);
    expect(calls).toBe(2);
    expect(store.getSnapshot()).toBe(EMPTY_ACTIVITY);
    store.applyFrame('tab-1', EMPTY_ACTIVITY);
    expect(calls).toBe(2);

    store.applyFrame('tab-1', first);
    expect(calls).toBe(3);
    store.clear();
    expect(calls).toBe(4);
    expect(store.getSnapshot()).toBe(EMPTY_ACTIVITY);
    store.clear();
    expect(calls).toBe(4);
    unsubscribe();
  });

  it('订阅与退订干净无泄漏：退订后不再收到任何通知', () => {
    const store = new ActivityStore();
    store.setTab('tab-1');
    const calls: string[] = [];
    const offA = store.subscribe(() => calls.push('a'));
    const offB = store.subscribe(() => calls.push('b'));

    store.applyFrame('tab-1', snapshot('s1', 'src/a.ts'));
    expect(calls).toEqual(['a', 'b']);

    offA();
    store.applyFrame('tab-1', snapshot('s2', 'src/b.ts'));
    expect(calls).toEqual(['a', 'b', 'b']);

    offB();
    store.applyFrame('tab-1', snapshot('s3', 'src/c.ts'));
    expect(calls).toEqual(['a', 'b', 'b']);
    // 退订函数重复调用安全
    offA();
    offB();
  });
});

describe('ActivityStore · 实时帧与 HTTP 水合门禁（v0.9-B.1）', () => {
  it("同步 setTab('tab-1') → applyFrame → 幂等再 setTab('tab-1') 不清空已有实时快照", () => {
    const store = new ActivityStore();
    store.setTab('tab-1');
    const live = snapshot('s1', 'src/a.ts');
    store.applyFrame('tab-1', live);
    expect(store.getSnapshot()).toBe(live);
    store.setTab('tab-1');
    expect(store.getSnapshot()).toBe(live);
  });

  it('晚到 HTTP applyInitial 不覆盖已到的 WS 帧；无 WS 时正常水合且后续 WS 仍可覆盖', () => {
    const store = new ActivityStore();
    store.setTab('tab-2');
    const newer = snapshot('live-session', 'src/live.ts');
    store.applyFrame('tab-2', newer);
    store.applyInitial('tab-2', snapshot('http-session', 'src/old.ts'));
    expect(store.getSnapshot()).toBe(newer);
    store.applyInitial('tab-2', EMPTY_ACTIVITY);
    expect(store.getSnapshot()).toBe(newer);

    const hydratedStore = new ActivityStore();
    hydratedStore.setTab('tab-2');
    const hydrated = snapshot('http-session', 'src/hydrated.ts');
    hydratedStore.applyInitial('tab-2', hydrated);
    expect(hydratedStore.getSnapshot()).toBe(hydrated);
    const wsNewer = snapshot('live-session', 'src/ws.ts');
    hydratedStore.applyFrame('tab-2', wsNewer);
    expect(hydratedStore.getSnapshot()).toBe(wsNewer);
    hydratedStore.applyInitial('tab-2', snapshot('stale-session', 'src/stale.ts'));
    expect(hydratedStore.getSnapshot()).toBe(wsNewer);

    hydratedStore.clear();
    expect(hydratedStore.getSnapshot()).toBe(EMPTY_ACTIVITY);
    const afterClear = snapshot('http-session', 'src/after-clear.ts');
    hydratedStore.applyInitial('tab-2', afterClear);
    expect(hydratedStore.getSnapshot()).toBe(afterClear);

    const isolated = new ActivityStore();
    isolated.setTab('tab-1');
    isolated.applyInitial('tab-2', snapshot('other-session', 'src/other.ts'));
    expect(isolated.getSnapshot()).toBe(EMPTY_ACTIVITY);
  });

  it("连续切 tab-1 → tab-2 后立即 applyFrame('tab-2', snap) 不丢帧", () => {
    const store = new ActivityStore();
    store.setTab('tab-1');
    store.applyFrame('tab-1', snapshot('s1', 'src/a.ts'));
    store.setTab('tab-2');
    const snap = snapshot('s2', 'src/b.ts');
    store.applyFrame('tab-2', snap);
    expect(store.getSnapshot()).toBe(snap);
    expect(store.getSnapshot().leases.map((lease) => lease.sessionId)).toEqual(['s2']);
  });

  it('只有 Agent work 状态（无文件 lease）也是非空快照：实时帧/水合都会通知，清空恢复 EMPTY', () => {
    const workOnly: ApiActivitySnapshot = {
      leases: [],
      conflicts: [],
      recent: [],
      work: [
        {
          sessionId: 'think-1',
          actor: '思考 Agent',
          kind: 'agent',
          stage: 'thinking',
          summary: '确认根画框颜色来源',
          file: null,
          targets: ['src/a.ts'],
          test: null,
          proposalId: null,
          updatedAtMs: 1,
          expiresAtMs: 999999,
        },
      ],
    };
    const store = new ActivityStore();
    store.setTab('tab-1');
    let notifications = 0;
    const off = store.subscribe(() => {
      notifications += 1;
    });
    store.applyFrame('tab-1', workOnly);
    expect(store.getSnapshot()).toBe(workOnly);
    expect(notifications).toBe(1);
    store.applyInitial('tab-1', EMPTY_ACTIVITY);
    expect(store.getSnapshot()).toBe(workOnly);
    store.applyFrame('tab-1', EMPTY_ACTIVITY);
    expect(store.getSnapshot()).toBe(EMPTY_ACTIVITY);
    expect(notifications).toBe(2);
    off();
  });
});
