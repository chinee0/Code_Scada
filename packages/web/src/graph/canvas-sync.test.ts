import cytoscape from 'cytoscape';
import type { Core } from 'cytoscape';
import { describe, expect, it } from 'vitest';

import {
  captureViewportAnchor,
  patchGraphElements,
  preserveViewportAnchor,
  replaceGraphElements,
} from './canvas-sync';
import type { EdgeRoute, Point } from './layout';
import type { GraphModel, GraphNode } from './model';
import { GRAPH_STYLES } from './styles';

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

function edge(id: string, source: string, target: string, signal: GraphNode['signal'] = 'normal') {
  return { id, source, target, signal, label: id, total: 1, runtime: 1, typeOnly: 0 };
}

function makeCy(): Core {
  return cytoscape({
    headless: true,
    styleEnabled: true,
    style: GRAPH_STYLES,
    layout: { name: 'preset' },
    elements: [],
    minZoom: 0.1,
    maxZoom: 5,
  });
}

const positions: Record<string, Point> = {
  'file:a': { x: 100, y: 100 },
  'file:b': { x: 360, y: 180 },
};
const routed: Record<string, EdgeRoute> = {
  'edge:a->b': {
    start: { x: 180, y: 110 },
    bends: [{ x: 270, y: 60 }],
    end: { x: 290, y: 170 },
  },
};

describe('canvas-sync · 同拓扑原地 patch 不触碰视口', () => {
  it('zoom/pan/节点位置不变，label/signal/plan class/边 class 原地更新，routed 路径 class 保留', () => {
    const cy = makeCy();
    const before: GraphModel = {
      level: 'ALL',
      title: 'before',
      nodes: [node('file:a'), node('file:b')],
      edges: [edge('edge:a->b', 'file:a', 'file:b')],
    };
    replaceGraphElements({ cy, graph: before, positions, routes: routed, selectedId: null, direction: 'RIGHT' });
    cy.zoom(1.8);
    cy.pan({ x: 37, y: -24 });
    const oldZoom = cy.zoom();
    const oldPan = cy.pan();
    const oldPos = cy.getElementById('file:a').position();
    expect(cy.getElementById('edge:a->b').hasClass('routed')).toBe(true);

    const after: GraphModel = {
      ...before,
      nodes: [
        { ...node('file:a'), label: 'a 变更', signal: 'changed' },
        { ...node('file:b'), label: 'b 告警', signal: 'red' },
      ],
      edges: [{ ...edge('edge:a->b', 'file:a', 'file:b', 'red'), label: '新的边标签' }],
    };
    expect(patchGraphElements(cy, after, null, routed)).toBe(true);
    expect(cy.zoom()).toBe(oldZoom);
    expect(cy.pan()).toEqual(oldPan);
    expect(cy.getElementById('file:a').position()).toEqual(oldPos);
    expect(cy.getElementById('file:a').data('label')).toBe('a 变更');
    expect(cy.getElementById('file:a').hasClass('signal-changed')).toBe(true);
    expect(cy.getElementById('file:b').hasClass('signal-red')).toBe(true);
    expect(cy.getElementById('edge:a->b').data('label')).toBe('新的边标签');
    expect(cy.getElementById('edge:a->b').hasClass('signal-red')).toBe(true);
    expect(cy.getElementById('edge:a->b').hasClass('routed')).toBe(true);
    cy.destroy();
  });
});

describe('canvas-sync · 拓扑变化锚点保持与降级', () => {
  it('重排后选中叶子屏幕位置和 zoom 保持；选中 compound 目录时改选中心最近存活叶子', () => {
    const cy = makeCy();
    const oldGraph: GraphModel = {
      level: 'ALL',
      title: 'old',
      nodes: [node('dir:box', 'dir'), node('file:a'), node('file:b')],
      edges: [],
    };
    const oldPositions: Record<string, Point> = {
      'file:a': { x: 100, y: 100 },
      'file:b': { x: 600, y: 420 },
    };
    replaceGraphElements({ cy, graph: oldGraph, positions: oldPositions, routes: {}, selectedId: null, direction: 'RIGHT' });
    cy.zoom(1.6);
    cy.pan({ x: 20, y: -10 });
    const oldZoom = cy.zoom();
    const oldRendered = cy.getElementById('file:a').renderedPosition();
    const anchor = captureViewportAnchor(cy, oldGraph, oldGraph, ['file:a']);
    expect(anchor?.id).toBe('file:a');

    const shiftedPositions: Record<string, Point> = {
      'file:a': { x: 420, y: 320 },
      'file:b': { x: 900, y: 620 },
    };
    replaceGraphElements({ cy, graph: oldGraph, positions: shiftedPositions, routes: {}, selectedId: null, direction: 'RIGHT' });
    preserveViewportAnchor(cy, anchor!);
    expect(cy.zoom()).toBe(oldZoom);
    const newRendered = cy.getElementById('file:a').renderedPosition();
    expect(newRendered.x).toBeCloseTo(oldRendered.x, 5);
    expect(newRendered.y).toBeCloseTo(oldRendered.y, 5);

    // 选中 compound 目录不作为锚点：center 应按视口中心最近的存活叶子选择。
    const center = { x: cy.width() / 2, y: cy.height() / 2 };
    const compoundSelected = captureViewportAnchor(cy, oldGraph, oldGraph, ['dir:box']);
    if (compoundSelected !== null) {
      const candidates = ['file:a', 'file:b'].map((id) => {
        const point = cy.getElementById(id).renderedPosition();
        return { id, x: point.x, y: point.y };
      });
      candidates.sort(
        (left, right) =>
          (left.x - center.x) ** 2 +
          (left.y - center.y) ** 2 -
          ((right.x - center.x) ** 2 + (right.y - center.y) ** 2),
      );
      expect(compoundSelected.id).toBe(candidates[0]!.id);
    }
    cy.destroy();
  });
});
