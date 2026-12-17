import { describe, expect, it } from 'vitest';

import type { ApiActivityConflict, ApiActivityLease } from '../drivers/activity-types';
import { AGENT_COLORS, computeCursorPositions, cursorColor } from './cursor-layout';
import type { CursorBox } from './cursor-layout';

function lease(overrides: Partial<ApiActivityLease> = {}): ApiActivityLease {
  return {
    sessionId: 's1',
    actor: 'agent-1',
    kind: 'agent',
    file: 'src/ui/a.ts',
    layer: 'ui',
    phase: 'editing',
    tool: null,
    updatedAtMs: 1,
    expiresAtMs: 999999,
    ...overrides,
  };
}

const BOXES: Record<string, CursorBox> = {
  'file:src/ui/a.ts': { x1: 10, y1: 20, x2: 110, y2: 70 },
  'file:src/ui/b.ts': { x1: 10, y1: 90, x2: 110, y2: 140 },
  'file:src/core/c.ts': { x1: 310, y1: 120, x2: 410, y2: 170 },
  'layer:ui': { x1: 0, y1: 0, x2: 200, y2: 120 },
  'layer:core': { x1: 300, y1: 100, x2: 500, y2: 220 },
};

function boxOf(nodeId: string): CursorBox | null {
  return BOXES[nodeId] ?? null;
}

describe('cursor-layout · 节点映射优先级', () => {
  it('L2/ALL 精确命中 file:<path>，胶囊只显示 actor', () => {
    const result = computeCursorPositions({
      leases: [lease()],
      conflicts: [],
      boxOf,
      viewport: { width: 800, height: 600 },
    });
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      sessionId: 's1',
      targetNodeId: 'file:src/ui/a.ts',
      folded: false,
      label: 'agent-1',
      x: 102,
      y: 26,
      visible: true,
      offCanvas: false,
      conflict: false,
    });
  });

  it('L1 只有层块时自动折叠到 layer:<layer>，文案附带文件名', () => {
    const l1Boxes: Record<string, CursorBox> = {
      'layer:ui': BOXES['layer:ui'] as CursorBox,
      'layer:core': BOXES['layer:core'] as CursorBox,
    };
    const result = computeCursorPositions({
      leases: [lease()],
      conflicts: [],
      boxOf: (nodeId) => l1Boxes[nodeId] ?? null,
      viewport: { width: 800, height: 600 },
    });
    expect(result[0]).toMatchObject({
      targetNodeId: 'layer:ui',
      folded: true,
      label: 'agent-1 · a.ts',
      x: 192,
      y: 6,
      visible: true,
      offCanvas: false,
    });
  });

  it('目标层不在当前画布（L2 看 ui 层而 Agent 改 core 文件）→ offCanvas 不误贴', () => {
    const onlyUi = new Map<string, CursorBox>([
      ['file:src/ui/a.ts', BOXES['file:src/ui/a.ts'] as CursorBox],
      ['layer:ui', BOXES['layer:ui'] as CursorBox],
    ]);
    const result = computeCursorPositions({
      leases: [
        lease({ sessionId: 's-core', file: 'src/core/c.ts', layer: 'core' }),
        lease({ sessionId: 's-ui' }),
      ],
      conflicts: [],
      boxOf: (nodeId) => onlyUi.get(nodeId) ?? null,
      viewport: { width: 800, height: 600 },
    });
    const off = result.find((item) => item.sessionId === 's-core');
    expect(off).toMatchObject({
      targetNodeId: null,
      offCanvas: true,
      visible: false,
      folded: false,
    });
    const visible = result.find((item) => item.sessionId === 's-ui');
    expect(visible?.offCanvas).toBe(false);
    expect(visible?.visible).toBe(true);
  });
});

describe('cursor-layout · 冲突扇形错开与确定性颜色', () => {
  it('同文件双会话：冲突标记 + 按 sessionId 稳定排序 + 坐标严格错开', () => {
    const conflict: ApiActivityConflict = {
      file: 'src/ui/a.ts',
      layer: 'ui',
      sessionIds: ['s1', 's2'],
      actors: ['agent-1', 'agent-2'],
    };
    const result = computeCursorPositions({
      leases: [
        lease({ sessionId: 's2', actor: 'agent-2' }),
        lease({ sessionId: 's1', actor: 'agent-1' }),
      ],
      conflicts: [conflict],
      boxOf,
      viewport: { width: 800, height: 600 },
    });
    expect(result.map((item) => item.sessionId)).toEqual(['s1', 's2']);
    expect(result.every((item) => item.conflict)).toBe(true);
    expect(result.every((item) => item.color === '#ef4444')).toBe(true);
    const first = result[0];
    const second = result[1];
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    if (first === undefined || second === undefined) return;
    expect(second.x - first.x).toBe(8);
    expect(second.y - first.y).toBe(24);
    expect(Math.hypot(second.x - first.x, second.y - first.y)).toBeGreaterThanOrEqual(16);
  });

  it('颜色确定性：同 sessionId 恒同色、agent 取 6 色工业色板、human/local 绿、冲突红', () => {
    const first = cursorColor('agent-42', 'agent', false);
    const second = cursorColor('agent-42', 'agent', false);
    expect(first).toBe(second);
    expect(AGENT_COLORS).toContain(first);
    expect(cursorColor('agent-42', 'agent', true)).toBe('#ef4444');
    expect(cursorColor('agent-42', 'human', false)).toBe('#22c55e');
    expect(cursorColor('local-edit', 'local', false)).toBe('#22c55e');
    expect(cursorColor('local-edit', 'local', true)).toBe('#ef4444');
    const colors = new Set(
      ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'].map((id) => cursorColor(id, 'agent', false)),
    );
    expect(colors.size).toBeGreaterThan(1);
  });

  it('画布边界裁剪：节点被拖到视图外时 visible=false', () => {
    const result = computeCursorPositions({
      leases: [lease({ sessionId: 'far', file: 'src/far.ts', layer: null })],
      conflicts: [],
      boxOf: (nodeId) =>
        nodeId === 'file:src/far.ts' ? { x1: 2000, y1: 1500, x2: 2100, y2: 1550 } : null,
      viewport: { width: 800, height: 600 },
    });
    expect(result[0]?.visible).toBe(false);
    expect(result[0]?.offCanvas).toBe(false);
  });
});

describe('cursor-layout · 性能微基准', () => {
  it('8 个活跃光标 × 1,000 次模拟 pan/zoom 重算总耗时 < 100ms，单帧均值 < 0.1ms', () => {
    const leases: ApiActivityLease[] = Array.from({ length: 8 }, (_, index) =>
      lease({
        sessionId: `session-${index}`,
        actor: `agent-${index}`,
        file: index < 4 ? `src/ui/f${index}.ts` : `src/core/f${index}.ts`,
        layer: index < 4 ? 'ui' : 'core',
      }),
    );
    const baseBoxes: Record<string, CursorBox> = {
      'layer:ui': { x1: 0, y1: 0, x2: 200, y2: 120 },
      'layer:core': { x1: 300, y1: 100, x2: 500, y2: 220 },
    };
    for (const item of leases) {
      baseBoxes[`file:${item.file}`] = { x1: 10, y1: 20, x2: 110, y2: 70 };
    }
    const viewport = { width: 1280, height: 800 };
    const started = performance.now();
    for (let frame = 0; frame < 1000; frame += 1) {
      const dx = (frame % 37) - 18;
      const dy = (frame % 23) - 11;
      computeCursorPositions({
        leases,
        conflicts: [],
        viewport,
        boxOf: (nodeId) => {
          const box = baseBoxes[nodeId];
          if (box === undefined) return null;
          return { x1: box.x1 + dx, y1: box.y1 + dy, x2: box.x2 + dx, y2: box.y2 + dy };
        },
      });
    }
    const totalMs = performance.now() - started;
    const avgMs = totalMs / 1000;
    console.log(
      `[cursor-bench] 8 cursors x 1000 frames = ${totalMs.toFixed(2)}ms, avg=${avgMs.toFixed(4)}ms`,
    );
    expect(totalMs).toBeLessThan(100);
    expect(avgMs).toBeLessThan(0.1);
  });
});

describe('cursor-layout · 跨 Worktree 光标（v0.10-B）', () => {
  const origin = {
    name: 'wt-a',
    branch: 'feat/a',
    worktreeRoot: '/tmp/wt-a',
    mappedRoot: '/tmp/wt-a/webapp',
  };
  const cross = lease({
    sessionId: 'cross-a',
    actor: 'agent-cross',
    worktree: origin,
  });

  it('跨 worktree 租约：L2 精确贴文件且 L1 折叠；label 带 [feat/a] 前缀', () => {
    const l2 = computeCursorPositions({
      leases: [cross],
      conflicts: [],
      boxOf,
      viewport: { width: 800, height: 600 },
    });
    expect(l2[0]).toMatchObject({
      sessionId: 'cross-a',
      crossWorktree: true,
      worktreeBranch: 'feat/a',
      worktreeConflict: false,
      targetNodeId: 'file:src/ui/a.ts',
      folded: false,
      label: '[feat/a] agent-cross',
    });
    const l1 = computeCursorPositions({
      leases: [cross],
      conflicts: [],
      boxOf: (nodeId) => (nodeId === 'layer:ui' ? BOXES['layer:ui'] ?? null : null),
      viewport: { width: 800, height: 600 },
    });
    expect(l1[0]).toMatchObject({
      targetNodeId: 'layer:ui',
      folded: true,
      label: '[feat/a] agent-cross · a.ts',
    });
  });

  it('showCrossWorktree: false 过滤跨 worktree 租约，且不产出跨分支冲突', () => {
    const local = lease({ sessionId: 'local-a', actor: 'agent-local' });
    const conflict: ApiActivityConflict = {
      file: 'src/ui/a.ts',
      layer: 'ui',
      sessionIds: ['cross-a', 'local-a'],
      actors: ['agent-cross', 'agent-local'],
      crossWorktree: true,
    };
    const hidden = computeCursorPositions({
      leases: [cross, local],
      conflicts: [conflict],
      boxOf,
      viewport: { width: 800, height: 600 },
      showCrossWorktree: false,
    });
    expect(hidden.map((item) => item.sessionId)).toEqual(['local-a']);
    expect(hidden[0]).toMatchObject({
      crossWorktree: false,
      worktreeBranch: null,
      worktreeConflict: false,
      conflict: false,
      label: 'agent-local',
    });
    expect(
      computeCursorPositions({
        leases: [cross],
        conflicts: [],
        boxOf,
        viewport: { width: 800, height: 600 },
        showCrossWorktree: false,
      }),
    ).toEqual([]);
  });

  it('crossWorktree: true 冲突映射到 worktreeConflict: true，保留普通 conflict 标记', () => {
    const conflict: ApiActivityConflict = {
      file: 'src/ui/a.ts',
      layer: 'ui',
      sessionIds: ['cross-a', 'local-a'],
      actors: ['agent-cross', 'agent-local'],
      crossWorktree: true,
    };
    const result = computeCursorPositions({
      leases: [cross, lease({ sessionId: 'local-a', actor: 'agent-local' })],
      conflicts: [conflict],
      boxOf,
      viewport: { width: 800, height: 600 },
    });
    expect(result).toHaveLength(2);
    expect(result.find((item) => item.sessionId === 'cross-a')).toMatchObject({
      conflict: true,
      crossWorktree: true,
      worktreeConflict: true,
      color: '#ef4444',
    });
    expect(result.find((item) => item.sessionId === 'local-a')).toMatchObject({
      conflict: true,
      crossWorktree: false,
      worktreeConflict: true,
    });
  });
});
