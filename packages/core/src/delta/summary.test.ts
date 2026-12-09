import { describe, expect, it } from 'vitest';

import { aggregateEdgeChanges, renderSummary } from './summary.js';
import type { EdgeChange } from '../model/types.js';

/**
 * 展示层的"降噪"口径：
 * - 同一对文件的 value + type 两条边**只算一处依赖**；
 * - 合法跨层不进摘要（真违规由告警段落凸显）；
 * - 底层 `Snapshot.edges` / `edgeKey` / 事件完全不动。
 */

function edge(overrides: Partial<EdgeChange> & Pick<EdgeChange, 'from' | 'to'>): EdgeChange {
  return {
    typeOnly: false,
    line: 1,
    fromLayer: null,
    toLayer: null,
    ...overrides,
  };
}

const EMPTY_INPUT = {
  filesAdded: 0,
  filesRemoved: 0,
  sursges: [],
  declsAdded: [],
  declsRemoved: [],
  edgesAdded: [],
  edgesRemoved: [],
  alertsRaised: [],
  alertsCleared: [],
  cyclesAdded: [],
} as const;

describe('摘要 · (from, to) 引用聚合', () => {
  it('同一对文件的 value + type 合并为一条 value+type', () => {
    const merged = aggregateEdgeChanges([
      edge({ from: 'a.ts', to: 'b.ts', typeOnly: false }),
      edge({ from: 'a.ts', to: 'b.ts', typeOnly: true, line: 2 }),
    ]);
    expect(merged).toHaveLength(1);
    expect(merged[0]?.kind).toBe('value+type');
  });

  it('只有 value / 只有 type 各自保持原样', () => {
    const refs = aggregateEdgeChanges([
      edge({ from: 'a.ts', to: 'b.ts' }),
      edge({ from: 'a.ts', to: 'c.ts', typeOnly: true }),
    ]);
    expect(refs.map((ref) => [ref.to, ref.kind])).toEqual([
      ['b.ts', 'value'],
      ['c.ts', 'type'],
    ]);
  });

  it('按 (from, to) 升序稳定输出，并带上跨层判定', () => {
    const refs = aggregateEdgeChanges([
      edge({ from: 'b.ts', to: 'c.ts', fromLayer: 'core', toLayer: 'ui' }),
      edge({ from: 'a.ts', to: 'b.ts', fromLayer: 'core', toLayer: 'core' }),
    ]);
    expect(refs.map((ref) => ref.from)).toEqual(['a.ts', 'b.ts']);
    expect(refs[0]?.isCrossLayer).toBe(false);
    expect(refs[1]?.isCrossLayer).toBe(true);
  });

  it('无层的边不算跨层', () => {
    const [ref] = aggregateEdgeChanges([edge({ from: 'a.ts', to: 'b.ts' })]);
    expect(ref?.isCrossLayer).toBe(false);
  });

  it('value + type 两条边只让摘要说"新增 1 处依赖"', () => {
    const summary = renderSummary({
      ...EMPTY_INPUT,
      edgesAdded: [
        edge({ from: 'a.ts', to: 'b.ts', typeOnly: false }),
        edge({ from: 'a.ts', to: 'b.ts', typeOnly: true }),
      ],
    });
    expect(summary).toContain('新增 1 处依赖');
    expect(summary).not.toContain('2 处');
    expect(summary).not.toContain('仅类型');
  });

  it('纯 type 项会标注"含 M 处仅类型"', () => {
    const summary = renderSummary({
      ...EMPTY_INPUT,
      edgesAdded: [
        edge({ from: 'a.ts', to: 'b.ts', typeOnly: false }),
        edge({ from: 'a.ts', to: 'c.ts', typeOnly: true }),
      ],
    });
    expect(summary).toContain('新增 2 处依赖');
    expect(summary).toContain('含 1 处仅类型');
  });

  it('摘要不再出现"跨层"噪声（合法跨层不制造假警报）', () => {
    const summary = renderSummary({
      ...EMPTY_INPUT,
      edgesAdded: [edge({ from: 'a.ts', to: 'b.ts', fromLayer: 'core', toLayer: 'ui' })],
    });
    expect(summary).toContain('新增 1 处依赖');
    expect(summary).not.toContain('跨层');
  });

  it('移除方向同样聚合', () => {
    const summary = renderSummary({
      ...EMPTY_INPUT,
      edgesRemoved: [
        edge({ from: 'a.ts', to: 'b.ts', typeOnly: false }),
        edge({ from: 'a.ts', to: 'b.ts', typeOnly: true }),
      ],
    });
    expect(summary).toContain('移除 1 处依赖');
  });
});
