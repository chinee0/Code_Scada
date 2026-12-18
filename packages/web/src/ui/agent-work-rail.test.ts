import { describe, expect, it } from 'vitest';

import {
  agentActionStatusGlyph,
  agentActionText,
  agentWorkStageLabel,
  agentWorkTestBadge,
} from './AgentWorkRail';

describe('AgentWorkRail 纯展示口径', () => {
  it('各工作阶段都有可读标签，写测试/跑测试与思考有明确区分', () => {
    expect(agentWorkStageLabel('thinking')).toContain('思考中');
    expect(agentWorkStageLabel('writing-test')).toContain('写测试');
    expect(agentWorkStageLabel('running-test')).toContain('跑测试');
    expect(agentWorkStageLabel('running')).toContain('执行命令');
    expect(agentWorkStageLabel('blocked')).toContain('阻塞');
  });

  it('test 徽标：运行中 / 通过计数 / 失败计数；无 test 不显示', () => {
    expect(agentWorkTestBadge(null)).toBeNull();
    expect(agentWorkTestBadge({ status: 'running' })).toContain('运行中');
    expect(agentWorkTestBadge({ status: 'running', total: 13 })).toContain('13 tests');
    expect(agentWorkTestBadge({ status: 'passed', passed: 13 })).toBe('✓ 13 passed');
    expect(agentWorkTestBadge({ status: 'failed', passed: 11, failed: 2 })).toBe('✖ 2 failed · 11 passed');
  });

  it('动作轨迹行：安全命令摘要优先展示，读写显示 tool + 归一化目标，状态有可辨字形', () => {
    expect(
      agentActionText({
        id: 'a1',
        stage: 'running-test',
        tool: 'Bash',
        status: 'ok',
        target: null,
        commandSummary: 'pnpm test',
        startedAtMs: 1,
        endedAtMs: 2,
        durationMs: 1,
      }),
    ).toBe('pnpm test');
    expect(
      agentActionText({
        id: 'a2',
        stage: 'reading',
        tool: 'Read',
        status: 'running',
        target: 'src/a.ts',
        commandSummary: null,
        startedAtMs: 1,
        endedAtMs: null,
        durationMs: null,
      }),
    ).toBe('Read src/a.ts');
    expect(agentActionStatusGlyph('error')).toBe('✖');
  });
});
