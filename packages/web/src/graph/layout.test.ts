import { describe, expect, it } from 'vitest';

import { fallbackLayout } from './layout';
import type { LayoutRequest } from './layout';

const request: LayoutRequest = {
  requestId: 1,
  direction: 'RIGHT',
  nodes: [
    { id: 'c', parent: null, width: 100, height: 40 },
    { id: 'a', parent: null, width: 100, height: 40 },
    { id: 'b', parent: null, width: 100, height: 40 },
    { id: 'd', parent: null, width: 100, height: 40 },
  ],
  edges: [],
};

describe('布局 · 无 Worker 时的确定性退化', () => {
  it('同输入两次产出完全相同的坐标', () => {
    expect(fallbackLayout(request)).toEqual(fallbackLayout(request));
  });

  it('节点顺序打乱不影响坐标（按 id 排序后铺网格）', () => {
    const shuffled: LayoutRequest = { ...request, nodes: [...request.nodes].reverse() };
    expect(fallbackLayout(shuffled)).toEqual(fallbackLayout(request));
  });

  it('坐标按列优先铺开，不是全部堆在原点', () => {
    const { positions } = fallbackLayout(request);
    expect(positions['a']).toEqual({ x: 0, y: 0 });
    expect(positions['b']).toEqual({ x: 240, y: 0 });
    expect(positions['c']).not.toEqual(positions['a']);
  });

  it('requestId 原样带回（用于丢弃过期结果）', () => {
    expect(fallbackLayout(request).requestId).toBe(1);
  });
});

describe('布局 · 包裹块', () => {
  const nested: LayoutRequest = {
    requestId: 2,
    direction: 'RIGHT',
    nodes: [
      { id: 'layer:ui', parent: null, width: 220, height: 60 },
      { id: 'dir:ui/panels', parent: 'layer:ui', width: 200, height: 48 },
      { id: 'file:p1', parent: 'dir:ui/panels', width: 210, height: 46 },
      { id: 'file:p2', parent: 'dir:ui/panels', width: 210, height: 46 },
      { id: 'file:root', parent: 'layer:ui', width: 210, height: 46 },
      { id: 'layer:core', parent: null, width: 220, height: 60 },
      { id: 'file:c1', parent: 'layer:core', width: 210, height: 46 },
    ],
    edges: [],
  };

  it('容器（被引用为 parent 的节点）不参与坐标分配', () => {
    const { positions } = fallbackLayout(nested);
    expect(positions['layer:ui']).toBeUndefined();
    expect(positions['dir:ui/panels']).toBeUndefined();
    expect(positions['layer:core']).toBeUndefined();
  });

  it('不同父容器的分组累加偏移，绝不互相重叠', () => {
    const { positions } = fallbackLayout(nested);
    const panels = [positions['file:p1'], positions['file:p2']].filter(
      (value): value is { x: number; y: number } => value !== undefined,
    );
    const uiRoot = positions['file:root'];
    const coreRoot = positions['file:c1'];
    expect(uiRoot).toBeDefined();
    expect(coreRoot).toBeDefined();

    // 三个分组（dir:ui/panels / layer:ui / layer:core）的 x 必须各不相同，
    // 否则降级布局下包裹块会叠在一起。
    const groupXs = new Set<number>([panels[0]!.x, uiRoot!.x, coreRoot!.x]);
    expect(groupXs.size).toBe(3);
    // 且每个分组内部仍从 0 行开始
    expect(panels[0]!.y).toBe(0);
    expect(uiRoot!.y).toBe(0);
    expect(coreRoot!.y).toBe(0);
  });
});
