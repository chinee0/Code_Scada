/**
 * 布局协议 + Worker 入口封装 + 无 Worker 时的确定性退化布局。
 *
 * 坐标约定（**这是唯一的事实来源**）：
 * - Cytoscape.js 里所有节点的 `position`（含 compound child）都是**画布全局绝对模型坐标**；
 * - 容器节点的 `position` 我们不设，交给 Cytoscape 依子节点撑开；
 * - 谁是容器只由"是否被别人引用为 parent"决定，**不由节点类型决定**。
 *
 * 边的坐标同样是**全局绝对坐标**：`edgeRoutes` 直接来自 elkjs 的 `sections`，
 * 并且已经把嵌套容器（`edge.container`）的偏移加回去了。前端只消费、不重算——
 * 一旦在这里丢了折点，前端就只能用盲目的 `taxi` 走线，长边必然穿节点。
 */

export interface LayoutNodeInput {
  readonly id: string;
  readonly parent: string | null;
  readonly width: number;
  readonly height: number;
}

export interface LayoutEdgeInput {
  readonly id: string;
  readonly source: string;
  readonly target: string;
}

export type LayoutDirection = 'RIGHT' | 'DOWN';

export interface LayoutRequest {
  readonly requestId: number;
  readonly direction: LayoutDirection;
  readonly nodes: readonly LayoutNodeInput[];
  readonly edges: readonly LayoutEdgeInput[];
}

export interface Point {
  readonly x: number;
  readonly y: number;
}

/** 一条边的避障路径（全局绝对坐标）。`bends` 为空表示直线。 */
export interface EdgeRoute {
  readonly start: Point;
  readonly bends: readonly Point[];
  readonly end: Point;
}

export interface LayoutResponse {
  readonly requestId: number;
  readonly positions: Readonly<Record<string, { readonly x: number; readonly y: number }>>;
  /** 边 id → 路由点。没有路由（降级布局）时为空对象。 */
  readonly edgeRoutes: Readonly<Record<string, EdgeRoute>>;
}

/** 创建布局 Worker；环境不支持（Node / 老浏览器）时返回 null。 */
export function createLayoutWorker(): Worker | null {
  if (typeof Worker === 'undefined') return null;
  try {
    return new Worker(new URL('./layout.worker.ts', import.meta.url), { type: 'module' });
  } catch {
    return null;
  }
}

/**
 * 没有 Worker 时的确定性退化布局。
 *
 * 每个父容器一组，各自铺网格；**不同分组之间累加偏移**，保证降级时包裹块也不会重叠。
 * 退化路径不产出边路由，画布会退回 `taxi` 正交走线（丑，但不会空）。
 */
export function fallbackLayout(request: LayoutRequest): LayoutResponse {
  const containers = new Set<string>();
  for (const node of request.nodes) {
    if (node.parent !== null) containers.add(node.parent);
  }

  const groups = new Map<string, LayoutNodeInput[]>();
  for (const node of request.nodes) {
    if (containers.has(node.id)) continue; // 容器不参与铺格
    const key = node.parent ?? '';
    const bucket = groups.get(key);
    if (bucket === undefined) groups.set(key, [node]);
    else bucket.push(node);
  }

  const positions: Record<string, { x: number; y: number }> = {};
  const columnGap = 240;
  const rowGap = 96;
  const blockGap = 180;

  let offsetX = 0;
  for (const [, members] of [...groups.entries()].sort((a, b) => (a[0] < b[0] ? -1 : 1))) {
    const sorted = [...members].sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    const columns = Math.max(1, Math.ceil(Math.sqrt(sorted.length)));
    sorted.forEach((node, index) => {
      const column = index % columns;
      const row = Math.floor(index / columns);
      positions[node.id] = { x: offsetX + column * columnGap, y: row * rowGap };
    });
    offsetX += columns * columnGap + blockGap;
  }

  return { requestId: request.requestId, positions, edgeRoutes: {} };
}
