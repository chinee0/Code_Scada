/**
 * Cytoscape 图元原地更新 / 重排 / 锚点视口保持（P0 视口稳定性）。
 * 不负责 fit 决策，不修改 zoom；fit 由 Canvas 仅首屏/显式视图变化/锚点降级时调用。
 */

import type { Core, ElementDefinition } from 'cytoscape';

import { applyEdgeRoute, buildElements } from './elements';
import type { EdgeRoute, LayoutDirection, Point } from './layout';
import type { GraphModel } from './model';
import {
  anchorPan,
  chooseViewportAnchor,
  isLeafKind,
  type ViewportAnchor,
} from './viewport-policy';

export interface ReplaceGraphInput {
  readonly cy: Core;
  readonly graph: GraphModel;
  readonly positions: Readonly<Record<string, Point>>;
  readonly routes: Readonly<Record<string, EdgeRoute>>;
  readonly selectedId: string | null;
  readonly direction: LayoutDirection;
}

/** 重排时替换图元；故意不调用 cy.fit（调用方按首屏/锚点规则处理视口）。 */
export function replaceGraphElements(input: ReplaceGraphInput): void {
  const { cy, graph, positions, routes, selectedId, direction } = input;
  cy.elements().remove();
  if (graph.nodes.length === 0) return;
  const elements = buildElements(graph, positions, selectedId, routes) as unknown as ElementDefinition[];
  cy.add(elements);
  cy.elements().panify();
  for (const edge of graph.edges) {
    if (edge.source === edge.target) continue;
    const route = routes[edge.id];
    if (route === undefined) continue;
    const source = positions[edge.source];
    const target = positions[edge.target];
    if (source === undefined || target === undefined) continue;
    applyEdgeRoute(cy.getElementById(edge.id), route, source, target);
  }
  cy.style()
    .selector('edge')
    .style({ 'taxi-direction': direction === 'RIGHT' ? 'rightward' : 'downward' })
    .update();
  cy.layout({ name: 'preset', fit: false }).run();
}

/**
 * 同 viewKey + 同拓扑：只更新 data/class，不删元素、不重跑布局、不改位置。
 * routes 沿用上次布局结果，保留 routed/type-only/self-loop 等 class 与折线样式。
 */
export function patchGraphElements(
  cy: Core,
  graph: GraphModel,
  selectedId: string | null,
  routes: Readonly<Record<string, EdgeRoute>>,
): boolean {
  const next = buildElements(graph, {}, selectedId, routes) as unknown as ElementDefinition[];
  if (next.length !== cy.elements().length) return false;
  const updates: { readonly current: ReturnType<Core['getElementById']>; readonly element: ElementDefinition }[] = [];
  for (const element of next) {
    const id = String(element.data['id']);
    const current = cy.getElementById(id);
    if (current.length === 0) return false;
    updates.push({ current, element });
  }
  for (const { current, element } of updates) {
    current.data(element.data);
    const classText = Array.isArray(element.classes)
      ? element.classes.join(' ')
      : element.classes ?? '';
    current.classes(classText);
  }
  return true;
}

export function captureViewportAnchor(
  cy: Core,
  oldGraph: GraphModel,
  newGraph: GraphModel,
  preferredIds: readonly (string | null | undefined)[],
): ViewportAnchor | null {
  const oldLeaves: ViewportAnchor[] = [];
  for (const node of oldGraph.nodes) {
    if (!isLeafKind(node.kind)) continue;
    const element = cy.getElementById(node.id);
    if (element.length === 0) continue;
    const rendered = element.renderedPosition();
    if (!Number.isFinite(rendered.x) || !Number.isFinite(rendered.y)) continue;
    oldLeaves.push({ id: node.id, x: rendered.x, y: rendered.y });
  }
  const survivingLeafIds = new Set(
    newGraph.nodes.filter((node) => isLeafKind(node.kind)).map((node) => node.id),
  );
  return chooseViewportAnchor({
    preferredIds,
    oldLeaves,
    survivingLeafIds,
    center: { x: cy.width() / 2, y: cy.height() / 2 },
  });
}

export function preserveViewportAnchor(cy: Core, anchor: ViewportAnchor): void {
  const element = cy.getElementById(anchor.id);
  if (element.length === 0) return;
  const after = element.renderedPosition();
  if (!Number.isFinite(after.x) || !Number.isFinite(after.y)) return;
  const pan = cy.pan();
  const next = anchorPan(anchor, after, pan);
  if (Number.isFinite(next.x) && Number.isFinite(next.y)) cy.pan(next);
}
