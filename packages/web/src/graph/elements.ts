/**
 * 图模型 → Cytoscape 元素（**纯函数**，可在 Node 里直接跑）。
 *
 * 一个关键判据：**谁是容器，只看"有没有别的节点把它当 parent"**。
 * 绝不能按 `kind !== 'file'` 判断——L1 里的 `layer` 节点没有子节点，它是叶子，
 * 必须拿到坐标；否则首屏所有层节点会全部叠在 (0,0)。
 *
 * 边的走线：有 elk 路由点就渲染成 `round-segments`（避障圆角折线），
 * 没有就退回 `taxi` 正交折线（降级布局）。**绝不用盲目折线去猜避障**。
 */

import type { GraphModel, GraphNode } from './model';
import type { EdgeRoute, Point } from './layout';
import { DIR_MAX_DEPTH, DIR_TONE_COUNT } from './styles';

export interface NodeDimensions {
  readonly w: number;
  readonly h: number;
}

export const DIMENSIONS: Record<GraphNode['kind'], NodeDimensions> = {
  layer: { w: 220, h: 60 },
  dir: { w: 200, h: 48 },
  file: { w: 210, h: 46 },
};

export interface CyElement {
  readonly data: Record<string, unknown>;
  readonly position?: { readonly x: number; readonly y: number };
  readonly classes: string;
}

/** 被别的节点引用为 parent 的 id 集合——**唯一**的容器判据。 */
export function containerIds(graph: GraphModel): Set<string> {
  const ids = new Set<string>();
  for (const node of graph.nodes) {
    if (node.parent !== null) ids.add(node.parent);
  }
  return ids;
}

function classesFor(node: GraphNode, selected: boolean, extra: readonly string[] = []): string {
  const classes = [`kind-${node.kind}`];
  for (const name of extra) classes.push(name);
  if (node.signal !== 'normal') classes.push(`signal-${node.signal}`);
  // `plan-*` 与 `signal-*` 并存是正常的（拟增同时是本次新增）；谁赢由 styles.ts 的顺序决定。
  if (node.planStatus !== undefined) classes.push(`plan-${node.planStatus}`);
  if (node.meta.entry) classes.push('entry');
  if (selected) classes.push('selected');
  return classes.join(' ');
}

export function buildElements(
  graph: GraphModel,
  positions: Readonly<Record<string, Point>>,
  selectedId: string | null,
  routes: Readonly<Record<string, EdgeRoute>> = {},
): CyElement[] {
  const containers = containerIds(graph);
  const byId = new Map(graph.nodes.map((node) => [node.id, node] as const));
  const depths = new Map<string, number>();
  const depthOf = (node: GraphNode, seen: Set<string>): number => {
    const cached = depths.get(node.id);
    if (cached !== undefined) return cached;
    if (node.parent === null || seen.has(node.id)) return 0;
    const parent = byId.get(node.parent);
    if (parent === undefined) return 0;
    seen.add(node.id);
    const value = 1 + depthOf(parent, seen);
    depths.set(node.id, value);
    return value;
  };
  const ordered = [...graph.nodes].sort(
    (a, b) =>
      depthOf(a, new Set()) - depthOf(b, new Set()) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );

  // 包裹块结构色：depth=1 的顶层兄弟按稳定 ID 次序分 6 个色相，子目录继承色相只升深度。
  const topTones = new Map<string, number>();
  graph.nodes
    .filter((node) => node.kind === 'dir' && node.parent === null)
    .sort((left, right) => (left.id < right.id ? -1 : left.id > right.id ? 1 : 0))
    .forEach((node, index) => topTones.set(node.id, index % DIR_TONE_COUNT));
  const containerClasses = new Map<string, readonly string[]>();
  for (const node of graph.nodes) {
    if (node.kind !== 'dir') continue;
    let top = node;
    const seen = new Set<string>();
    while (top.parent !== null && !seen.has(top.id)) {
      seen.add(top.id);
      const parent = byId.get(top.parent);
      if (parent === undefined) break;
      top = parent;
    }
    const tone = topTones.get(top.id) ?? 0;
    const depth = Math.min(DIR_MAX_DEPTH, Math.max(1, depthOf(node, new Set()) + 1));
    containerClasses.set(node.id, [`dir-depth-${depth}`, `dir-tone-${tone}`]);
  }

  const elements: CyElement[] = [];
  for (const node of ordered) {
    const data: Record<string, unknown> = {
      id: node.id,
      label: node.label,
      w: DIMENSIONS[node.kind].w,
      h: DIMENSIONS[node.kind].h,
    };
    if (node.parent !== null) data['parent'] = node.parent;

    const position = positions[node.id];
    const isContainer = containers.has(node.id);
    elements.push({
      data,
      // 容器不设坐标：位置与尺寸由 Cytoscape 依子节点自动撑开。
      // 非容器（L1 的层 / L2-ALL 的文件）必须拿到坐标。
      ...(isContainer ? {} : position === undefined ? {} : { position }),
      classes: classesFor(node, node.id === selectedId, containerClasses.get(node.id) ?? []),
    });
  }

  for (const edge of graph.edges) {
    // 自环（source === target）没有可用的 S→T 方向：|T-S| = 0 构造不出正交基，
    // 硬套 round-segments 只会得到一团扭曲的铁丝。统一交给 Cytoscape 的标准平滑自环。
    const selfLoop = edge.source === edge.target;
    const routed = !selfLoop && routes[edge.id] !== undefined;
    const classes = [
      selfLoop ? 'self-loop' : routed ? 'routed' : 'unrouted',
      edge.typeOnly > 0 && edge.runtime === 0 ? 'type-only' : '',
      edge.signal === 'normal' ? '' : `signal-${edge.signal}`,
      edge.planStatus === undefined ? '' : `plan-${edge.planStatus}`,
    ]
      .filter(Boolean)
      .join(' ');
    elements.push({
      data: {
        id: edge.id,
        source: edge.source,
        target: edge.target,
        label: edge.label,
        routed,
      },
      classes,
    });
  }

  return elements;
}

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

/**
 * 把 elk 的绝对路由点翻译成 Cytoscape 的 `round-segments` 参数。
 *
 * 数学：以源节点中心 S、目标节点中心 T 建立正交基
 * `u = (T-S)/|T-S|`（沿线方向）、`n = (-u.y, u.x)`（法向）。
 * 每个折点 B 投影成：`weight = (B-S)·u / |T-S|`（沿线的 0..1 比例）、
 * `distance = (B-S)·n`（离线的带符号距离）。
 *
 * 法向量符号**不靠猜**：`geometry.test.ts` 用 `edge.segmentPoints()` 与 elk 的
 * 原始 bend 逐点比对（< 1px），符号反了那条断言会立刻红。
 */
export function edgeRouteStyle(
  route: EdgeRoute,
  source: Point,
  target: Point,
): Record<string, unknown> {
  const dx = target.x - source.x;
  const dy = target.y - source.y;
  const length = Math.hypot(dx, dy);

  // 零向量：源与目标重合（自环）。此时任何"沿线/法向"投影都是除零后的垃圾值，
  // 直接给 Cytoscape 的标准平滑自环参数，别用折线去拼一个环。
  if (length < 1e-6) {
    return {
      'curve-style': 'bezier',
      'loop-direction': '0deg',
      'loop-sweep': '55deg',
    };
  }

  const ux = dx / length;
  const uy = dy / length;
  const nx = -uy;
  const ny = ux;

  const weights: number[] = [];
  const distances: number[] = [];
  for (const bend of route.bends) {
    const rx = bend.x - source.x;
    const ry = bend.y - source.y;
    weights.push((rx * ux + ry * uy) / length);
    distances.push(rx * nx + ry * ny);
  }

  const style: Record<string, unknown> = {
    // 有折点才用折线；直线直接 straight，少一层无意义的分段计算。
    'curve-style': route.bends.length === 0 ? 'straight' : 'round-segments',
    'edge-distances': 'node-position',
    // 让多条出入边按 elk 算好的端口错开，而不是全部挤在节点中心
    'source-endpoint': `${round2(route.start.x - source.x)}px ${round2(route.start.y - source.y)}px`,
    'target-endpoint': `${round2(route.end.x - target.x)}px ${round2(route.end.y - target.y)}px`,
  };
  if (route.bends.length > 0) {
    style['segment-radii'] = 8;
    style['segment-weights'] = weights;
    style['segment-distances'] = distances;
  }
  return style;
}

/** 给一条已存在的边套上避障走线（Canvas 与几何单测共用同一条路径）。 */
export function applyEdgeRoute(
  edge: { style: (value: Record<string, unknown>) => unknown },
  route: EdgeRoute,
  source: Point,
  target: Point,
): void {
  edge.style(edgeRouteStyle(route, source, target));
}
