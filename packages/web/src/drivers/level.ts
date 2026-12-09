/** 三级下钻状态。L1 层间态势 → L2 文件子图 → L3 文件详情；ALL 是全景文件图。 */

export type Level =
  | { readonly kind: 'L1' }
  | { readonly kind: 'L2'; readonly layer: string }
  | { readonly kind: 'L3'; readonly layer: string; readonly path: string };

export const L1: Level = { kind: 'L1' };

/** 全景文件图（不是下钻层级，是同级的另一个视图）。 */
export type ViewMode = 'layered' | 'all';
