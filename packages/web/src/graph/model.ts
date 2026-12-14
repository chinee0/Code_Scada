/**
 * 图模型契约：节点 / 边 / 视图与它们的元数据。
 *
 * 零依赖（只引 `drivers` 的类型），所以 `grouping`、`build-*`、`elements` 都能安全引用它。
 */

import type { NodeKind, Signal } from '../drivers/api-types';

/** 拟修改叠加状态。与 `drivers/proposal-types` 的同名联合类型结构一致（刻意不互相 import）。 */
export type PlanStatus = 'plan-add' | 'plan-modify' | 'plan-move' | 'plan-remove';

export interface GraphNodeMeta {
  readonly files?: number;
  readonly loc?: number;
  readonly decls?: number;
  readonly edgeOut?: number;
  readonly edgeIn?: number;
  readonly red: number;
  readonly amber: number;
  readonly added: boolean;
  readonly changed: boolean;
  /** 入口 / barrel 文件（index / main / App 等），给一点点视觉区分。 */
  readonly entry: boolean;
}

export interface GraphNode {
  readonly id: string;
  readonly label: string;
  readonly kind: NodeKind;
  readonly signal: Signal;
  /** 容器 id；null 表示顶层。 */
  readonly parent: string | null;
  /** 拟修改叠加：有值就额外挂 `plan-*` class（与 signal 并存，红色优先覆盖）。 */
  readonly planStatus?: PlanStatus;
  readonly meta: GraphNodeMeta;
}

export interface GraphEdge {
  readonly id: string;
  readonly source: string;
  readonly target: string;
  readonly signal: Signal;
  /** 边上的文字：L1 给依赖计数，文件级只在有红灯时标注条数。 */
  readonly label: string;
  readonly total: number;
  readonly runtime: number;
  readonly typeOnly: number;
  /** 拟增/拟删边；`plan-add` 与 `signal-red` 同时存在时按"红色粗实线"渲染。 */
  readonly planStatus?: PlanStatus;
}

export interface GraphModel {
  readonly level: 'L1' | 'L2' | 'ALL';
  readonly title: string;
  readonly nodes: readonly GraphNode[];
  readonly edges: readonly GraphEdge[];
}

export interface GraphOptions {
  /** 只保留"有信号"的节点（红灯 / 黄灯 / 本次异变）。 */
  readonly onlyChanged: boolean;
  /** 是否显示**纯 type-only** 的边（默认关：类型引用会把运行主干淹掉）。 */
  readonly includeTypeOnly: boolean;
}

export const EMPTY_GRAPH: GraphModel = { level: 'L1', title: '', nodes: [], edges: [] };