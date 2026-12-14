/**
 * 拟修改叠加层的**纯函数**助手：谁被标成 `plan-*`、幽灵拟删节点长什么样、每层有几处拟修改。
 *
 * 为什么单独成文件：`grouping` / `build-l1` / `build-l2` / `build-all` 四个视图都要用同一套判据。
 * 判据一旦分叉，就会出现"L2 里是青色拟增、全景里却是绿色新增"这种自相矛盾的画面。
 *
 * 依赖方向：本文件只引 `drivers/*` 与 `model` 的类型，**不引 grouping**，
 * 这样 `grouping` 反过来 import 它时不会形成环。
 */

import type { ApiState } from '../drivers/api-types';
import {
  PLAN_STATUS_LABEL,
  PLAN_STATUS_MARK,
  type ApiProposalOverlay,
  type ProposalNodeStatus,
} from '../drivers/proposal-types';

import type { GraphNode } from './model';

export interface PlanCounts {
  readonly add: number;
  readonly modify: number;
  readonly move: number;
  readonly remove: number;
}

export const ZERO_PLAN_COUNTS: PlanCounts = { add: 0, modify: 0, move: 0, remove: 0 };

/** 当前生效态是否带拟修改叠加（真实态的 `proposalOverlay` 不存在）。 */
export function planOverlay(state: ApiState): ApiProposalOverlay | null {
  return state.proposalOverlay ?? null;
}

export function hasPlan(state: ApiState): boolean {
  const overlay = planOverlay(state);
  return overlay !== null && Object.keys(overlay.fileStatus).length > 0;
}

/** 文件 → 拟修改状态；真实态或未涉及的文件返回 null。 */
export function planStatusOf(state: ApiState, path: string): ProposalNodeStatus | null {
  return planOverlay(state)?.fileStatus[path] ?? null;
}

/** 边 → 拟增/拟删；键是 `from\u0000to`（与后端约定一致）。 */
export function edgePlanStatusOf(
  state: ApiState,
  from: string,
  to: string,
): 'plan-add' | 'plan-remove' | null {
  const edgeStatus = planOverlay(state)?.edgeStatus;
  if (edgeStatus === undefined) return null;
  return edgeStatus[`${from}\u0000${to}`] ?? null;
}

/** 被拟删文件的原层：虚拟投影里已经查不到，只能靠 overlay 记着。 */
export function planLayerOf(state: ApiState, path: string): string | null {
  return (
    state.projection.fileLayer[path] ??
    planOverlay(state)?.removedFileLayers?.[path] ??
    null
  );
}

/** 节点标签：`+ x.ts\n拟增` / `✕ x.ts\n拟删`（两行，短且一眼可辨）。 */
export function planLabel(name: string, status: ProposalNodeStatus): string {
  return `${PLAN_STATUS_MARK[status]} ${name}\n${PLAN_STATUS_LABEL[status]}`;
}

export function addPlanCounts(left: PlanCounts, right: PlanCounts): PlanCounts {
  return {
    add: left.add + right.add,
    modify: left.modify + right.modify,
    move: left.move + right.move,
    remove: left.remove + right.remove,
  };
}

export function planCountTotal(counts: PlanCounts): number {
  return counts.add + counts.modify + counts.move + counts.remove;
}

function bump(counts: PlanCounts, status: ProposalNodeStatus): PlanCounts {
  if (status === 'plan-add') return { ...counts, add: counts.add + 1 };
  if (status === 'plan-remove') return { ...counts, remove: counts.remove + 1 };
  if (status === 'plan-move') return { ...counts, move: counts.move + 1 };
  return { ...counts, modify: counts.modify + 1 };
}

/** 按层聚合拟修改处数（L1 层节点标签与"触及范围"用）。 */
export function layerPlans(state: ApiState): Map<string, PlanCounts> {
  const overlay = planOverlay(state);
  const out = new Map<string, PlanCounts>();
  if (overlay === null) return out;
  for (const [path, status] of Object.entries(overlay.fileStatus)) {
    const layer = planLayerOf(state, path);
    if (layer === null) continue;
    out.set(layer, bump(out.get(layer) ?? ZERO_PLAN_COUNTS, status));
  }
  return out;
}

/** 层节点该挂哪种 plan 样式：拟增优先（加东西最需要被看见），其次拟删，再次拟改。 */
export function layerPlanStatus(counts: PlanCounts | undefined): ProposalNodeStatus | undefined {
  if (counts === undefined || planCountTotal(counts) === 0) return undefined;
  if (counts.add > 0) return 'plan-add';
  if (counts.remove > 0) return 'plan-remove';
  return 'plan-modify';
}

/** 层对（`from\0to`）上的拟增/拟删边条数（L1 边标签用）。 */
export function layerEdgePlans(state: ApiState): Map<string, { add: number; remove: number }> {
  const overlay = planOverlay(state);
  const out = new Map<string, { add: number; remove: number }>();
  if (overlay === null || overlay.edgeStatus === undefined) return out;
  for (const [key, status] of Object.entries(overlay.edgeStatus)) {
    const cut = key.indexOf('\u0000');
    if (cut === -1) continue;
    const fromLayer = planLayerOf(state, key.slice(0, cut));
    const toLayer = planLayerOf(state, key.slice(cut + 1));
    if (fromLayer === null || toLayer === null || fromLayer === toLayer) continue;
    const pair = `${fromLayer}\u0000${toLayer}`;
    const previous = out.get(pair) ?? { add: 0, remove: 0 };
    out.set(
      pair,
      status === 'plan-add'
        ? { add: previous.add + 1, remove: previous.remove }
        : { add: previous.add, remove: previous.remove + 1 },
    );
  }
  return out;
}

/* ------------------------------------------------------------------ */
/* 拟删幽灵节点                                                        */
/* ------------------------------------------------------------------ */

export interface GhostFile {
  readonly path: string;
  /** 原层；查不到时为 null（会落到"（拟删）"桶）。 */
  readonly layer: string | null;
  readonly name: string;
}

const GHOST_META = {
  red: 0,
  amber: 0,
  added: false,
  changed: false,
  entry: false,
} as const;

/**
 * 拟删文件清单：`overlay.fileStatus === 'plan-remove'` 且**已不在当前快照里**。
 *
 * 之所以要幽灵节点：虚拟快照里它已经被删掉了，如果画布也跟着不画，
 * 审阅者就只能看到"方案说要删 3 个文件"却不知道是哪 3 个——那等于没画。
 */
export function ghostFiles(state: ApiState): readonly GhostFile[] {
  const overlay = planOverlay(state);
  if (overlay === null) return [];
  const present = new Set(state.snapshot.files.map((file) => file.path));
  const out: GhostFile[] = [];
  for (const [path, status] of Object.entries(overlay.fileStatus)) {
    if (status !== 'plan-remove' || present.has(path)) continue;
    const name = path.slice(path.lastIndexOf('/') + 1);
    out.push({ path, layer: planLayerOf(state, path), name });
  }
  return out.sort((left, right) => (left.path < right.path ? -1 : left.path > right.path ? 1 : 0));
}

export function ghostNode(state: ApiState, ghost: GhostFile, parent: string | null): GraphNode {
  return {
    id: `file:${ghost.path}`,
    label: planLabel(ghost.name, 'plan-remove'),
    kind: 'file',
    parent,
    // 幽灵节点不参与红灯统计：它在虚拟世界里已经不存在了。
    signal: 'normal',
    planStatus: 'plan-remove',
    meta: { ...GHOST_META },
  };
}
