/**
 * 画布视口同步策略（纯函数/纯状态机，无 DOM、无 Cytoscape 依赖）。
 *
 * 原则：
 * - 同 viewKey（标签/视图/方向）且拓扑签名不变：只原地 patch，不重排、不 fit。
 * - 空图不消耗首屏 fit；等首批非空节点 apply 时 fit 一次并置位。
 * - 拓扑变化允许重排，但视口由叶子锚点保持；锚点不选 compound 父目录。
 * - 锚点降级顺序：当前选中/最后操作叶子 → 视口中心最近的存活叶子 → fit。
 */

import type { GraphModel, GraphNode } from './model';

export interface ViewportPoint {
  readonly x: number;
  readonly y: number;
}

export interface ViewportAnchor extends ViewportPoint {
  readonly id: string;
}

export interface ViewportPlan {
  readonly mode: 'patch' | 'layout' | 'empty';
  readonly contextChanged: boolean;
  readonly signature: string;
}

export function viewContextKey(viewKey: string, direction: string): string {
  return `${viewKey}\u0000${direction}`;
}

/** 只包含影响 ELK 拓扑/尺寸的字段；label、signal、告警数等样式数据不触发重排。 */
export function layoutSignature(graph: GraphModel): string {
  const nodes = [...graph.nodes]
    .map((node) => `${node.id}\u0000${node.parent ?? ''}\u0000${node.kind}`)
    .sort();
  const edges = [...graph.edges]
    .map((edge) => `${edge.id}\u0000${edge.source}\u0000${edge.target}`)
    .sort();
  return JSON.stringify({ nodes, edges });
}

export function isLeafKind(kind: GraphNode['kind']): boolean {
  return kind !== 'dir';
}

export interface AnchorChoiceInput {
  readonly preferredIds: readonly (string | null | undefined)[];
  readonly oldLeaves: readonly ViewportAnchor[];
  readonly survivingLeafIds: ReadonlySet<string>;
  readonly center: ViewportPoint;
}

/** 只在存活叶子里选：compound 目录中心会随子节点增删漂移，永不作为锚点。 */
export function chooseViewportAnchor(input: AnchorChoiceInput): ViewportAnchor | null {
  const candidates = input.oldLeaves.filter((leaf) => input.survivingLeafIds.has(leaf.id));
  if (candidates.length === 0) return null;
  for (const preferred of input.preferredIds) {
    if (typeof preferred !== 'string' || preferred === '') continue;
    const hit = candidates.find((leaf) => leaf.id === preferred);
    if (hit !== undefined) return { id: hit.id, x: hit.x, y: hit.y };
  }
  let best = candidates[0]!;
  let bestDistance = Number.POSITIVE_INFINITY;
  for (const leaf of candidates) {
    const distance = (leaf.x - input.center.x) ** 2 + (leaf.y - input.center.y) ** 2;
    if (distance < bestDistance - 1e-9 || (Math.abs(distance - bestDistance) <= 1e-9 && leaf.id < best.id)) {
      best = leaf;
      bestDistance = distance;
    }
  }
  return { id: best.id, x: best.x, y: best.y };
}

/** 重排后保持锚点旧屏幕像素位置：新 pan = 旧 pan + (旧屏幕位置 - 新屏幕位置)。 */
export function anchorPan(anchor: ViewportPoint, after: ViewportPoint, pan: ViewportPoint): ViewportPoint {
  return { x: pan.x + (anchor.x - after.x), y: pan.y + (anchor.y - after.y) };
}

/** Canvas 的视口同步记忆：patch/layout/empty 判定与首屏 fit 是否已消费。 */
export class CanvasViewportState {
  private contextKey: string | null = null;
  private signature: string | null = null;
  private fitPending = true;

  get pendingInitialFit(): boolean {
    return this.fitPending;
  }

  begin(graph: GraphModel, contextKey: string): ViewportPlan {
    const contextChanged = this.contextKey !== contextKey;
    if (contextChanged) {
      this.contextKey = contextKey;
      this.signature = null;
      this.fitPending = true;
    }
    const signature = layoutSignature(graph);
    if (graph.nodes.length === 0) {
      this.signature = null;
      return { mode: 'empty', contextChanged, signature };
    }
    if (!contextChanged && this.signature === signature) {
      return { mode: 'patch', contextChanged: false, signature };
    }
    return { mode: 'layout', contextChanged, signature };
  }

  commit(signature: string, nodeCount: number): void {
    this.signature = nodeCount === 0 ? null : signature;
    if (nodeCount > 0) this.fitPending = false;
  }
}
