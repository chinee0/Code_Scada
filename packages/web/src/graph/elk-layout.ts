/**
 * elkjs 层级布局的**纯函数**实现（不碰 Worker / DOM），可在 Node 里被单测直接驱动。
 *
 * 坐标语义（踩过两次，写死在这里）：
 * - elkjs 的节点 `x/y` 是**相对父容器左上角**的，需要递归累加成全局绝对坐标；
 * - Cytoscape.js 里**包括 compound child 在内**，`position` 都是画布全局绝对模型坐标；
 * - 边的 `sections` 同样是容器内相对坐标，要加上 `edge.container` 的全局左上角。
 *
 * 第三点是本轮的关键：之前只取了节点坐标、把边的折点丢了，前端只能盲走 `taxi`，
 * 于是 `core-port → core-model` 这种跳列长边会直接横穿 `core-delta` 的肚皮。
 */

import ELK from 'elkjs/lib/elk.bundled.js';
import type { ElkExtendedEdge, ElkNode } from 'elkjs/lib/elk.bundled.js';

import type { EdgeRoute, LayoutRequest, LayoutResponse, Point } from './layout';

const elk = new ELK();

const ROOT_OPTIONS = (direction: string): Record<string, string> => ({
  'elk.algorithm': 'layered',
  'elk.direction': direction,
  'elk.hierarchyHandling': 'INCLUDE_CHILDREN',
  'elk.layered.spacing.nodeNodeBetweenLayers': '80',
  'elk.spacing.nodeNode': '36',
  // 正交走线 + 明确的绕行通道间距：
  // 这些数字不是装饰，它们决定"边能不能从节点旁边绕过去"。
  'elk.edgeRouting': 'ORTHOGONAL',
  'elk.spacing.edgeNode': '24',
  'elk.spacing.edgeEdge': '16',
  'elk.layered.spacing.edgeNodeBetweenLayers': '28',
  'elk.layered.spacing.edgeEdgeBetweenLayers': '16',
  'elk.layered.crossingMinimization.strategy': 'LAYER_SWEEP',
  'elk.padding': '[top=16,left=16,bottom=16,right=16]',
  'elk.layered.considerModelOrder.strategy': 'NODES_AND_EDGES',
});

const CONTAINER_OPTIONS: Record<string, string> = {
  // 上方留出标题栏的空白，否则标题会压住第一个子节点。
  'elk.padding': '[top=40,left=16,bottom=16,right=16]',
};

/** 容器判据：被别的节点引用为 parent。与 `elements.ts` 保持完全一致。 */
export function containerIdsOf(request: LayoutRequest): Set<string> {
  const ids = new Set<string>();
  for (const node of request.nodes) {
    if (node.parent !== null) ids.add(node.parent);
  }
  return ids;
}

interface Rect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

export async function computeElkLayout(request: LayoutRequest): Promise<LayoutResponse> {
  const containers = containerIdsOf(request);

  const buildChildren = (parentId: string | null): ElkNode[] =>
    request.nodes
      .filter((node) => node.parent === parentId)
      .map((node) =>
        containers.has(node.id)
          ? { id: node.id, layoutOptions: CONTAINER_OPTIONS, children: buildChildren(node.id) }
          : { id: node.id, width: node.width, height: node.height },
      );

  const graph = {
    id: 'root',
    layoutOptions: ROOT_OPTIONS(request.direction),
    children: buildChildren(null),
    edges: request.edges.map((edge) => ({
      id: edge.id,
      sources: [edge.source],
      targets: [edge.target],
    })),
  };

  const laid = await elk.layout(graph);

  // 第一遍：相对父容器左上角 → 全局绝对左上角
  const rects = new Map<string, Rect>();
  const walk = (node: ElkNode, origin: Point): void => {
    const x = origin.x + (node.x ?? 0);
    const y = origin.y + (node.y ?? 0);
    const w = node.width ?? 0;
    const h = node.height ?? 0;
    rects.set(node.id, { x, y, w, h });
    for (const child of node.children ?? []) walk(child, { x, y });
  };
  for (const child of laid.children ?? []) walk(child, { x: 0, y: 0 });

  // 第二遍：节点位置 = 全局绝对中心（容器不输出，由 Cytoscape 撑开）
  const positions: Record<string, Point> = {};
  for (const [id, rect] of rects) {
    if (containers.has(id)) continue;
    positions[id] = { x: rect.x + rect.w / 2, y: rect.y + rect.h / 2 };
  }

  // 第三遍：边路由。**elk 把所有边都放在 laid.edges 里**（子节点 edges 恒为空数组），
  // 每条边的 sections 坐标相对 `edge.container` 的左上角——必须按 container 加回偏移，
  // 否则跨容器长边会整体位移，看起来就是"线跑到别的层里去穿节点"。
  const edgeRoutes: Record<string, EdgeRoute> = {};
  for (const edge of (laid.edges ?? []) as ElkExtendedEdge[]) {
    const containerId = edge.container ?? 'root';
    const containerRect = containerId === 'root' ? undefined : rects.get(containerId);
    const origin: Point =
      containerRect === undefined ? { x: 0, y: 0 } : { x: containerRect.x, y: containerRect.y };
    const route = toRoute(edge, origin);
    if (route !== null) edgeRoutes[edge.id] = route;
  }

  return { requestId: request.requestId, positions, edgeRoutes };
}

/**
 * 把 elk 的一条边折成绝对坐标路由。
 *
 * `origin` 是这条边所属容器的全局左上角——**必须加**，否则嵌套图里所有边都会整体偏移。
 */
function toRoute(edge: ElkExtendedEdge, origin: Point): EdgeRoute | null {
  const section = edge.sections?.[0];
  if (section === undefined) return null;

  const shift = (point: Point): Point => ({ x: origin.x + point.x, y: origin.y + point.y });
  return {
    start: shift(section.startPoint),
    bends: (section.bendPoints ?? []).map(shift),
    end: shift(section.endPoint),
  };
}
