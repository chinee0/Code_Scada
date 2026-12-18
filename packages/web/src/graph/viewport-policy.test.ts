import { describe, expect, it } from 'vitest';

import type { GraphModel, GraphNode } from './model';
import {
  CanvasViewportState,
  anchorPan,
  chooseViewportAnchor,
  layoutSignature,
  viewContextKey,
} from './viewport-policy';

function node(id: string, kind: GraphNode['kind'] = 'file', parent: string | null = null): GraphNode {
  return {
    id,
    label: id,
    kind,
    parent,
    signal: 'normal',
    meta: { red: 0, amber: 0, added: false, changed: false, entry: false },
  };
}

function graph(
  nodes: readonly GraphNode[] = [node('file:a'), node('file:b')],
  edges: GraphModel['edges'] = [],
): GraphModel {
  return { level: 'ALL', title: 'viewport fixture', nodes, edges };
}

describe('viewport-policy · 拓扑签名与锚点选择', () => {
  it('layoutSignature 忽略 label/signal/告警等样式数据，只反映拓扑', () => {
    const base = graph();
    const styled: GraphModel = {
      ...base,
      nodes: base.nodes.map((item) => ({ ...item, label: '改标签', signal: 'red' })),
    };
    expect(layoutSignature(styled)).toBe(layoutSignature(base));
    expect(layoutSignature(graph([node('file:a'), node('file:b'), node('file:c')]))).not.toBe(
      layoutSignature(base),
    );
    expect(layoutSignature(graph([node('file:a', 'file', 'dir:x'), node('file:b')]))).not.toBe(
      layoutSignature(graph()),
    );
  });

  it('选中叶子优先；compound 目录不作为锚点，降级为最后操作叶子，再降级为中心最近存活叶子', () => {
    const oldLeaves = [
      { id: 'file:a', x: 10, y: 10 },
      { id: 'file:b', x: 400, y: 300 },
    ];
    const surviving = new Set(['file:a', 'file:b']);
    const center = { x: 400, y: 300 };
    expect(
      chooseViewportAnchor({
        preferredIds: ['file:a', 'dir:box'],
        oldLeaves,
        survivingLeafIds: surviving,
        center,
      })?.id,
    ).toBe('file:a');
    expect(
      chooseViewportAnchor({
        preferredIds: ['dir:box', 'file:a'],
        oldLeaves,
        survivingLeafIds: surviving,
        center,
      })?.id,
    ).toBe('file:a');
    expect(
      chooseViewportAnchor({
        preferredIds: ['dir:box'],
        oldLeaves,
        survivingLeafIds: surviving,
        center,
      }),
    ).toEqual({ id: 'file:b', x: 400, y: 300 });
    expect(
      chooseViewportAnchor({
        preferredIds: ['file:gone'],
        oldLeaves,
        survivingLeafIds: surviving,
        center,
      })?.id,
    ).toBe('file:b');
    expect(
      chooseViewportAnchor({
        preferredIds: ['file:a'],
        oldLeaves,
        survivingLeafIds: new Set(['file:new']),
        center,
      }),
    ).toBeNull();
  });

  it('anchorPan 用旧屏幕像素位置补偿新布局的屏幕位移，保持锚点不动', () => {
    expect(anchorPan({ x: 120, y: 80 }, { x: 400, y: 300 }, { x: 10, y: 20 })).toEqual({
      x: -270,
      y: -200,
    });
  });
});

describe('viewport-policy · 首屏 fit 预算与同拓扑 patch 判定', () => {
  it('空图不消耗首屏 fit；同视图首批非空 fit 一次后，同拓扑刷新走 patch，不再 fit', () => {
    const state = new CanvasViewportState();
    const ctx = viewContextKey('tab-1:all:live', 'RIGHT');
    expect(state.begin(graph([]), ctx).mode).toBe('empty');
    expect(state.pendingInitialFit).toBe(true);
    const first = state.begin(graph(), ctx);
    expect(first.mode).toBe('layout');
    // 上下文在空的首次 begin 时已切换；空图不消耗 fit，非空首批仍靠 pendingInitialFit 触发 fit。
    expect(first.contextChanged).toBe(false);
    expect(state.pendingInitialFit).toBe(true);
    state.commit(first.signature, 2);
    expect(state.pendingInitialFit).toBe(false);

    const sameTopology = state.begin(
      graph([node('file:a'), node('file:b')].map((item) => ({ ...item, signal: 'changed' }))),
      ctx,
    );
    expect(sameTopology.mode).toBe('patch');
    expect(sameTopology.contextChanged).toBe(false);
    expect(state.pendingInitialFit).toBe(false);

    const topologyChanged = state.begin(
      graph([node('file:a'), node('file:b'), node('file:c')]),
      ctx,
    );
    expect(topologyChanged.mode).toBe('layout');
    expect(topologyChanged.contextChanged).toBe(false);
  });

  it('切换 direction 或 viewKey 是新上下文，重新获得一次首屏 fit；同方向运行中 patch 不受影响', () => {
    const state = new CanvasViewportState();
    const right = viewContextKey('tab-1:all:live', 'RIGHT');
    const down = viewContextKey('tab-1:all:live', 'DOWN');
    const plan = state.begin(graph(), right);
    state.commit(plan.signature, 2);
    const same = state.begin(graph(), right);
    expect(same.mode).toBe('patch');
    const turned = state.begin(graph(), down);
    expect(turned.mode).toBe('layout');
    expect(turned.contextChanged).toBe(true);
    expect(state.pendingInitialFit).toBe(true);
    state.commit(turned.signature, 2);
    expect(state.pendingInitialFit).toBe(false);
    const otherView = state.begin(graph(), viewContextKey('tab-1:L1:live', 'DOWN'));
    expect(otherView.mode).toBe('layout');
    expect(otherView.contextChanged).toBe(true);
    expect(state.pendingInitialFit).toBe(true);
  });
});
