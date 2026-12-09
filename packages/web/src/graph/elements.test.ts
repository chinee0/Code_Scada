import { describe, expect, it } from 'vitest';

import { buildElements, edgeRouteStyle } from './elements';
import type { EdgeRoute, Point } from './layout';
import type { GraphModel } from './model';

/**
 * 自环（source === target）的防线。
 *
 * 背景：L1 曾给每个"有同层内部边"的层头顶挂了一圈打结的自环（bfs 标注 6 的那个小圈）。
 * 根因不是布局，而是把自环也塞进了 `round-segments`——零向量构造不出正交基。
 * 这里从两个层面把这条钉死：数据层（不标 routed）与几何层（不给投影参数）。
 */

const source: Point = { x: 100, y: 100 };
const target: Point = { x: 400, y: 100 };

function graphWith(edges: GraphModel['edges']): GraphModel {
  return {
    level: 'L2',
    title: 'self-loop',
    nodes: [
      {
        id: 'file:a.ts',
        label: 'a.ts',
        kind: 'file',
        signal: 'normal',
        parent: null,
        meta: { red: 0, amber: 0, added: false, changed: false, entry: false },
      },
      {
        id: 'file:b.ts',
        label: 'b.ts',
        kind: 'file',
        signal: 'normal',
        parent: null,
        meta: { red: 0, amber: 0, added: false, changed: false, entry: false },
      },
    ],
    edges,
  };
}

const selfLoopEdge = {
  id: 'edge:file:a.ts->file:a.ts',
  source: 'file:a.ts',
  target: 'file:a.ts',
  signal: 'red' as const,
  label: '红1',
  total: 1,
  runtime: 1,
  typeOnly: 0,
};

const normalEdge = {
  id: 'edge:file:a.ts->file:b.ts',
  source: 'file:a.ts',
  target: 'file:b.ts',
  signal: 'normal' as const,
  label: '',
  total: 1,
  runtime: 1,
  typeOnly: 0,
};

describe('elements · 自环防御', () => {
  it('即使给了路由点，自环也不会被标成 routed（不套 round-segments）', () => {
    const positions = { 'file:a.ts': source, 'file:b.ts': target };
    // 故意塞一条假路由：真实链路里 elk 对自环也没有可用的 S→T
    const fakeRoute: EdgeRoute = { start: source, bends: [], end: source };
    const elements = buildElements(graphWith([selfLoopEdge]), positions, null, {
      [selfLoopEdge.id]: fakeRoute,
    });

    const edge = elements.find((element) => element.data['id'] === selfLoopEdge.id);
    expect(edge).toBeDefined();
    expect(edge?.data['routed']).toBe(false);
    expect(edge?.classes).toContain('self-loop');
    expect(edge?.classes).not.toContain('routed');
  });

  it('零向量不给投影参数，退回标准平滑自环', () => {
    const style = edgeRouteStyle({ start: source, bends: [], end: source }, source, source);
    expect(style['curve-style']).toBe('bezier');
    expect(style['loop-direction']).toBe('0deg');
    expect(style['loop-sweep']).toBe('55deg');
    // 关键：不能出现任何需要 |T-S| 的参数
    expect(style['segment-weights']).toBeUndefined();
    expect(style['segment-distances']).toBeUndefined();
    expect(style['source-endpoint']).toBeUndefined();
    expect(style['target-endpoint']).toBeUndefined();
  });

  it('普通边仍然走折线（别把防御写成了全局退化）', () => {
    const style = edgeRouteStyle(
      { start: { x: 190, y: 100 }, bends: [{ x: 250, y: 60 }], end: { x: 310, y: 100 } },
      source,
      target,
    );
    expect(style['curve-style']).toBe('round-segments');
    expect(style['segment-weights']).toHaveLength(1);
    expect(style['source-endpoint']).toBeDefined();
  });
});
