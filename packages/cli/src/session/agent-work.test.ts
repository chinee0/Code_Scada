import { describe, expect, it } from 'vitest';

import {
  AgentWorkTracker,
  DEFAULT_WORK_TTL_MS,
  MAX_WORK_TARGETS,
  mapWorktreeTarget,
  parseAgentTestProgress,
  summarizeWorkText,
} from './agent-work.js';

const sleep = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

describe('AgentWorkTracker · 纯内存实时工作阶段', () => {
  it('无文件思考可上报；规范化 targets/summary/test，保留方案关联，不产生编辑 lease', () => {
    const tracker = new AgentWorkTracker({ root: 'C:/repo', coalesceMs: 0 });
    const state = tracker.report({
      sessionId: 's1',
      actor: '修复 Agent',
      stage: 'thinking',
      summary: '  确认   包裹块颜色来源  ',
      targets: ['src/a.ts', 'C:/repo/src/a.ts', 'packages/web'],
      proposalId: 'p-color',
    });
    expect(state).toHaveLength(1);
    expect(state[0]).toMatchObject({
      sessionId: 's1',
      actor: '修复 Agent',
      kind: 'agent',
      stage: 'thinking',
      summary: '确认 包裹块颜色来源',
      file: null,
      targets: ['src/a.ts', 'packages/web'],
      test: null,
      proposalId: 'p-color',
    });
    expect(state[0]!.expiresAtMs - state[0]!.updatedAtMs).toBe(DEFAULT_WORK_TTL_MS);
    expect(tracker.hasActiveTimer()).toBe(true);
    tracker.dispose();
    expect(tracker.hasActiveTimer()).toBe(false);
    expect(tracker.snapshot()).toEqual([]);
  });

  it('写测试/跑测试可绑定测试文件并带结构化 test 状态；done 清除该会话状态', () => {
    const tracker = new AgentWorkTracker({ root: 'C:/repo', coalesceMs: 0 });
    tracker.report({
      sessionId: 's1',
      actor: '测试 Agent',
      stage: 'writing-test',
      file: 'src/a.test.ts',
      summary: '补回归测试',
    });
    tracker.report({
      sessionId: 's2',
      actor: '另一 Agent',
      stage: 'planning',
      summary: '整理方案',
    });
    const state = tracker.report({
      sessionId: 's1',
      actor: '测试 Agent',
      stage: 'running-test',
      file: 'src/a.test.ts',
      summary: '运行定向测试',
      test: { status: 'failed', passed: 11, failed: 2 },
      targets: ['src/a.ts'],
    });
    expect(state).toHaveLength(2);
    expect(state[0]).toMatchObject({
      sessionId: 's1',
      stage: 'running-test',
      file: 'src/a.test.ts',
      test: { status: 'failed', passed: 11, failed: 2 },
      targets: ['src/a.ts'],
    });
    const done = tracker.report({ sessionId: 's1', actor: '测试 Agent', stage: 'done' });
    expect(done.map((item) => item.sessionId)).toEqual(['s2']);
    tracker.report({ sessionId: 's2', actor: '另一 Agent', stage: 'done' });
    expect(tracker.snapshot()).toEqual([]);
    expect(tracker.hasActiveTimer()).toBe(false);
    tracker.dispose();
  });

  it('TTL 到期自动消失并通知；非法 stage/test/targets 明确拒绝', async () => {
    const tracker = new AgentWorkTracker({ root: 'C:/repo', coalesceMs: 0 });
    let notifications = 0;
    const off = tracker.onSnapshot(() => {
      notifications += 1;
    });
    tracker.report({
      sessionId: 's1',
      actor: 'Agent',
      stage: 'thinking',
      summary: '短租约',
      ttlMs: 20,
    });
    expect(tracker.snapshot()[0]?.stage).toBe('thinking');
    await sleep(70);
    expect(tracker.snapshot()).toEqual([]);
    expect(notifications).toBeGreaterThanOrEqual(2);
    expect(tracker.hasActiveTimer()).toBe(false);
    expect(() =>
      tracker.report({ sessionId: 's1', actor: 'Agent', stage: 'dance' as never }),
    ).toThrow(/非法 stage/);
    expect(() =>
      tracker.report({
        sessionId: 's1',
        actor: 'Agent',
        stage: 'running-test',
        test: { status: 'running', passed: -1 },
      }),
    ).toThrow(/test.passed/);
    const tooMany = Array.from({ length: 12 }, (_, index) => `src/f${index}.ts`);
    expect(
      tracker.report({ sessionId: 's1', actor: 'Agent', stage: 'reading', targets: tooMany })[0]
        ?.targets.length,
    ).toBe(MAX_WORK_TARGETS);
    off();
    tracker.dispose();
  });

  it('summary 清洗与 test 解析边界；worktree target 映射', () => {
    expect(summarizeWorkText('  a\n\tb  ')).toBe('a b');
    expect(summarizeWorkText('x'.repeat(300))).toHaveLength(160);
    expect(parseAgentTestProgress(null)).toBeNull();
    expect(parseAgentTestProgress({ status: 'passed', passed: 13, failed: 0 })).toEqual({
      status: 'passed',
      passed: 13,
      failed: 0,
    });
    expect(() => parseAgentTestProgress({ status: 'ok' })).toThrow(/test.status/);
    expect(() => parseAgentTestProgress({ status: 'running', total: 1.5 })).toThrow(/test.total/);
    expect(mapWorktreeTarget('sub/src/a.ts', 'C:/wt', 'C:/wt', 'sub')).toBe('src/a.ts');
    expect(mapWorktreeTarget('other/a.ts', 'C:/wt', 'C:/wt', 'sub')).toBe('other/a.ts');
  });

  it('动作轨迹按 id 对账 running→ok/error；无 id 生成独立记录；每会话最多 20 条，done 清除', () => {
    const tracker = new AgentWorkTracker({ root: 'C:/repo', coalesceMs: 0 });
    const first = tracker.report({
      sessionId: 's1',
      actor: 'Agent',
      stage: 'coding',
      action: { id: 'call-1', tool: 'Edit', status: 'running', target: 'C:/repo/src/a.ts', commandSummary: null, durationMs: null },
    });
    expect(first[0]?.actions[0]).toMatchObject({
      id: 'call-1',
      stage: 'coding',
      tool: 'Edit',
      target: 'src/a.ts',
      status: 'running',
    });
    const second = tracker.report({
      sessionId: 's1',
      actor: 'Agent',
      stage: 'coding',
      action: { id: 'call-1', tool: 'Edit', status: 'ok', target: null, commandSummary: null, durationMs: 42 },
    });
    expect(second[0]?.actions).toHaveLength(1);
    expect(second[0]?.actions[0]).toMatchObject({ id: 'call-1', status: 'ok', durationMs: 42 });
    const shell = tracker.report({
      sessionId: 's1',
      actor: 'Agent',
      stage: 'running-test',
      action: { id: null, tool: 'Bash', status: 'error', target: null, commandSummary: 'pnpm test', durationMs: 321 },
    });
    expect(shell[0]?.actions).toHaveLength(2);
    expect(shell[0]?.actions[0]).toMatchObject({
      status: 'error',
      commandSummary: 'pnpm test',
      durationMs: 321,
    });
    for (let index = 0; index < 24; index += 1) {
      tracker.report({
        sessionId: 's1',
        actor: 'Agent',
        stage: 'reading',
        action: { id: null, tool: 'Read', status: 'ok', target: 'src/a.ts', commandSummary: null, durationMs: null },
      });
    }
    expect(tracker.snapshot()[0]?.actions).toHaveLength(20);
    const cleared = tracker.report({ sessionId: 's1', actor: 'Agent', stage: 'done' });
    expect(cleared).toEqual([]);
  });
});
