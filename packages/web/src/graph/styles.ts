/**
 * 画布样式（纯数据）。
 *
 * 颜色分工（v0.10.2 修正）：
 * - 叶子/规则层卡片承担语义色（新增/修改/琥珀/红/拟修改）；告警背景绝不作用于包裹块。
 * - `.kind-dir` 包裹块只用顶层分支色相（tone）与深度明暗阶梯（depth 1..4）表达归属；
 *   兄弟 top-level 块按稳定顺序分配 6 个冷色相，子目录继承同一色相不再轮换。
 * - 容器边框可由子树信号染成告警色（仅 border，不改填充），空容器/折叠态仍靠 `.kind-dir` 保持颜色。
 *
 * 几何单测必须用真样式：容器 padding 与 compound-sizing-wrt-labels 影响 boundingBox；
 * 容器样式一律锚定 `.kind-dir`，不依赖 `node:parent`。
 *
 * 拟修改叠加顺序铁律：signal-added/changed/amber → plan-* → signal-red；红永远最后说话。
 */

import type { StylesheetJson } from 'cytoscape';

export interface DirPaletteSwatch {
  readonly background: string;
  readonly border: string;
}

/** 6 个顶层分支色相 × 深度 1..4 的明度阶梯（暗色主题校准，见 container-style.test.ts）。 */
export const DIR_PALETTE: readonly (readonly DirPaletteSwatch[])[] = [
  [
    { background: '#132824', border: '#286357' },
    { background: '#152d29', border: '#255b50' },
    { background: '#17312c', border: '#22544a' },
    { background: '#1a3631', border: '#204d44' },
  ],
  [
    { background: '#14272b', border: '#2c606b' },
    { background: '#172c30', border: '#285963' },
    { background: '#193035', border: '#25525b' },
    { background: '#1c353b', border: '#224c54' },
  ],
  [
    { background: '#182534', border: '#375b86' },
    { background: '#1b2a3a', border: '#32547b' },
    { background: '#1e2e40', border: '#2e4e71' },
    { background: '#213346', border: '#2b4869' },
  ],
  [
    { background: '#1e2241', border: '#4650ac' },
    { background: '#222648', border: '#414a9e' },
    { background: '#252a4f', border: '#3c4492' },
    { background: '#292e57', border: '#373f86' },
  ],
  [
    { background: '#281f41', border: '#6246ac' },
    { background: '#2d2249', border: '#5a41a0' },
    { background: '#312650', border: '#533c93' },
    { background: '#362958', border: '#4d3788' },
  ],
  [
    { background: '#311c3c', border: '#793f9b' },
    { background: '#362043', border: '#703a8f' },
    { background: '#3b234a', border: '#673684' },
    { background: '#412651', border: '#5f3279' },
  ],
];

export const DIR_DEPTH_BORDER_WIDTHS: readonly number[] = [1.3, 1.1, 1.0, 0.9];
export const DIR_TONE_COUNT = DIR_PALETTE.length;
export const DIR_MAX_DEPTH = DIR_PALETTE[0]?.length ?? 0;

/** 叶子/规则层填充（供对比度护栏测试与样式共用）。 */
export const LEAF_FILLS = {
  normal: '#3c4a5d',
  layer: '#44566a',
  added: '#22523a',
  changed: '#1e506b',
  amber: '#684918',
  red: '#7a333f',
  planAdd: '#1b5876',
  planMod: '#41468a',
  planRemove: '#823641',
} as const;

export const CANVAS_FILLS: readonly string[] = ['#0e151d', '#090d12'];

const dirToneStyles: StylesheetJson = [];
for (let tone = 0; tone < DIR_PALETTE.length; tone += 1) {
  const depths = DIR_PALETTE[tone] ?? [];
  depths.forEach((swatch, index) => {
    dirToneStyles.push({
      selector: `node.kind-dir.dir-tone-${tone}.dir-depth-${index + 1}`,
      style: {
        'background-color': swatch.background,
        'border-color': swatch.border,
        'border-width': DIR_DEPTH_BORDER_WIDTHS[index] ?? 1,
      },
    });
  });
}

export const GRAPH_STYLES: StylesheetJson = [
  {
    selector: 'node',
    style: {
      'background-color': LEAF_FILLS.normal,
      'border-width': 1,
      'border-color': '#566b84',
      label: 'data(label)',
      color: '#d2deea',
      'font-size': 11,
      'font-family': 'ui-monospace, Consolas, monospace',
      'text-valign': 'center',
      'text-halign': 'center',
      'text-wrap': 'wrap',
      'text-max-width': '178px',
      shape: 'round-rectangle',
      width: 'data(w)',
      height: 'data(h)',
    },
  },
  // 包裹块：只用 .kind-dir 选择器（空容器/折叠态 class 恒在），不再依赖 node:parent。
  {
    selector: 'node.kind-dir',
    style: {
      shape: 'round-rectangle',
      'background-color': '#182534',
      'border-width': 1,
      'border-color': '#375b86',
      'text-valign': 'top',
      'text-halign': 'center',
      'text-margin-y': -6,
      color: '#d9e5f2',
      'font-size': 12,
      'font-weight': 600,
      'compound-sizing-wrt-labels': 'include',
      padding: '12px',
    },
  },
  ...dirToneStyles,
  // 规则层是独立语义卡片（不再是包裹块容器）。
  {
    selector: 'node.kind-layer',
    style: {
      'background-color': LEAF_FILLS.layer,
      'border-color': '#6d86a3',
      color: '#edf4fb',
      'font-weight': 600,
    },
  },
  {
    selector: 'node.kind-file.entry',
    style: { 'border-style': 'dashed', 'border-color': '#7dd3fc' },
  },
  /* ---- 叶子 / 规则层语义色（只作用于卡片填充，不渗到包裹块） ---- */
  {
    selector: 'node.kind-file.signal-added, node.kind-layer.signal-added',
    style: {
      'border-color': '#22c55e',
      'border-width': 1.6,
      'background-color': LEAF_FILLS.added,
      color: '#d4f5e2',
    },
  },
  {
    selector: 'node.kind-file.signal-changed, node.kind-layer.signal-changed',
    style: {
      'border-color': '#38bdf8',
      'border-width': 1.6,
      'background-color': LEAF_FILLS.changed,
      color: '#d9f0ff',
    },
  },
  {
    selector: 'node.kind-file.signal-amber, node.kind-layer.signal-amber',
    style: {
      'border-color': '#f59e0b',
      'border-width': 1.4,
      'background-color': LEAF_FILLS.amber,
      color: '#ffe6bd',
    },
  },
  /* ---- 拟修改叠加（在 added/changed/amber 之后，在 red 之前） ---- */
  {
    selector: 'node.kind-file.plan-add, node.kind-layer.plan-add',
    style: {
      'background-color': LEAF_FILLS.planAdd,
      'border-color': '#38bdf8',
      'border-width': 2,
      'border-style': 'dashed',
      color: '#d6f2ff',
    },
  },
  {
    selector: 'node.kind-file.plan-modify, node.kind-layer.plan-modify, node.kind-file.plan-move, node.kind-layer.plan-move',
    style: {
      'background-color': LEAF_FILLS.planMod,
      'border-color': '#818cf8',
      'border-width': 2,
      'border-style': 'dashed',
      color: '#e0e7ff',
    },
  },
  {
    selector: 'node.kind-file.plan-remove, node.kind-layer.plan-remove',
    style: {
      'background-color': LEAF_FILLS.planRemove,
      'border-color': '#f43f5e',
      'border-width': 1.5,
      'border-style': 'dashed',
      color: '#ffd0d8',
      opacity: 0.72,
    },
  },
  {
    selector: 'node.selected',
    style: { 'overlay-color': '#38bdf8', 'overlay-opacity': 0.14, 'overlay-padding': 10 },
  },
  { selector: '.dimmed', style: { opacity: 0.18 } },
  /* ---- 红灯永远最后说话：仅叶子/规则层填充 ---- */
  {
    selector: 'node.kind-file.signal-red, node.kind-layer.signal-red',
    style: {
      'border-color': '#ef4444',
      'border-width': 2,
      'background-color': LEAF_FILLS.red,
      color: '#ffd9dd',
    },
  },
  /* ---- 包裹块信号只染边框；结构色背景由 dir-tone/dir-depth 保持 ---- */
  {
    selector: 'node.kind-dir.signal-added',
    style: { 'border-color': '#22c55e', 'border-width': 1.4 },
  },
  {
    selector: 'node.kind-dir.signal-changed',
    style: { 'border-color': '#38bdf8', 'border-width': 1.4 },
  },
  {
    selector: 'node.kind-dir.signal-amber',
    style: { 'border-color': '#f59e0b', 'border-width': 1.4 },
  },
  {
    selector: 'node.kind-dir.signal-red',
    style: { 'border-color': '#ef4444', 'border-width': 1.6 },
  },
  /* ---- 边 ---- */
  {
    selector: 'edge',
    style: {
      width: 1.2,
      'line-color': '#61788f',
      'target-arrow-color': '#61788f',
      'target-arrow-shape': 'triangle',
      'arrow-scale': 0.6,
      'curve-style': 'taxi',
      'taxi-turn': '50%',
      'taxi-turn-min-distance': 16,
      label: 'data(label)',
      'font-size': 9,
      'font-family': 'ui-monospace, Consolas, monospace',
      color: '#a9bacb',
      'text-rotation': 'none',
      'text-background-color': '#0b0f14',
      'text-background-opacity': 0.85,
      'text-background-padding': '2px',
    },
  },
  {
    selector: 'edge.self-loop',
    style: {
      'curve-style': 'bezier',
      'loop-direction': '0deg',
      'loop-sweep': '55deg',
    },
  },
  {
    selector: 'edge.routed',
    style: {
      'curve-style': 'round-segments',
      'segment-radii': [8],
      'edge-distances': 'node-position',
    },
  },
  {
    selector: 'edge.type-only',
    style: {
      'line-style': 'dashed',
      'line-color': '#455a6f',
      'target-arrow-color': '#455a6f',
      opacity: 0.9,
    },
  },
  {
    selector: 'edge.signal-added',
    style: { 'line-color': '#22c55e', 'target-arrow-color': '#22c55e', width: 1.6 },
  },
  {
    selector: 'edge.signal-changed',
    style: { 'line-color': '#38bdf8', 'target-arrow-color': '#38bdf8', width: 1.6 },
  },
  {
    selector: 'edge.signal-amber',
    style: { 'line-color': '#f59e0b', 'target-arrow-color': '#f59e0b', width: 1.4 },
  },
  {
    selector: 'edge.plan-add',
    style: {
      'line-style': 'dashed',
      'line-color': '#38bdf8',
      'target-arrow-color': '#38bdf8',
      width: 1.8,
      color: '#bae6fd',
    },
  },
  {
    selector: 'edge.plan-remove',
    style: {
      'line-style': 'dashed',
      'line-color': '#f43f5e',
      'target-arrow-color': '#f43f5e',
      width: 1.6,
      opacity: 0.55,
      color: '#fda4af',
    },
  },
  {
    selector: 'edge.signal-red',
    style: {
      'line-style': 'solid',
      'line-color': '#ef4444',
      'target-arrow-color': '#ef4444',
      width: 2.2,
      color: '#fca5a5',
    },
  },
];
