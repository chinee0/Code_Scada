/**
 * 画布样式（纯数据）。
 *
 * 单独抽出来的理由：**几何单测必须用真样式**。
 * 容器的 `padding` 与 `compound-sizing-wrt-labels` 直接决定 `boundingBox()`，
 * 如果测试里另写一份简化样式，就测不到"标题压住子节点""块撑不开"这类问题。
 *
 * 拟修改叠加的**顺序铁律**（`proposal-overlay.test.ts` 会用索引断言钉住）：
 *   `signal-added/changed/amber` → `plan-*` → `signal-red`
 * 也就是说：颜色上是"计划"说话，但**红灯永远最后说话**——
 * 一条既拟增又跨层违规的边，必须画成红色粗实线，绝不能被青色虚线吞掉。
 * 因此 `edge.signal-red` 显式声明 `line-style: solid`（覆盖 plan-add 的 dashed）。
 */

import type { StylesheetJson } from 'cytoscape';

export const GRAPH_STYLES: StylesheetJson = [
  {
    selector: 'node',
    style: {
      'background-color': '#121a23',
      'border-width': 1,
      'border-color': '#2a3644',
      label: 'data(label)',
      color: '#a3b3c4',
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
  // 包裹块：半透明深底 + 细边框 + 左上角标题
  {
    selector: 'node:parent',
    style: {
      shape: 'round-rectangle',
      'background-color': 'rgba(18, 26, 35, 0.55)',
      'border-width': 1,
      'border-color': '#2c3c4e',
      // 标题：**顶边居中、贴在框上方**。
      // 之前是 left + 正偏移，实测会挂到左边框外侧、字号也偏小，读起来像"飘出去的字"。
      'text-valign': 'top',
      'text-halign': 'center',
      'text-margin-y': -6,
      color: '#cbd5e1',
      'font-size': 12,
      // 标题也算进容器尺寸，否则标题会压在第一个子节点上
      'compound-sizing-wrt-labels': 'include',
      padding: '12px',
    },
  },
  {
    selector: 'node.kind-layer',
    style: {
      'background-color': 'rgba(22, 32, 44, 0.6)',
      'border-color': '#33475c',
      // 外层 layer 块再重一档，和子目录块拉开层级
      color: '#e2e8f0',
      'font-weight': 600,
    },
  },
  // 入口 / barrel：冷青虚线细边（信号色优先级更高，会覆盖它）
  {
    selector: 'node.entry',
    style: { 'border-style': 'dashed', 'border-color': '#3f6b7d' },
  },
  {
    selector: 'node.signal-added',
    style: { 'border-color': '#22c55e', 'border-width': 1.6, 'background-color': '#0f1e16' },
  },
  {
    selector: 'node.signal-changed',
    style: { 'border-color': '#38bdf8', 'border-width': 1.6, 'background-color': '#0f1e28' },
  },
  {
    selector: 'node.signal-amber',
    style: { 'border-color': '#f59e0b', 'border-width': 1.4, 'background-color': '#1c1710' },
  },
  /* ---- 拟修改叠加（在 added/changed/amber 之后，在 red 之前） ---- */
  {
    selector: 'node.plan-add',
    style: {
      'background-color': '#0a2233',
      'border-color': '#38bdf8',
      'border-width': 2,
      'border-style': 'dashed',
      color: '#bae6fd',
    },
  },
  {
    selector: 'node.plan-modify, node.plan-move',
    style: {
      'background-color': '#191b34',
      'border-color': '#818cf8',
      'border-width': 2,
      'border-style': 'dashed',
      color: '#e0e7ff',
    },
  },
  {
    selector: 'node.plan-remove',
    style: {
      'background-color': '#261017',
      'border-color': '#f43f5e',
      'border-width': 1.5,
      'border-style': 'dashed',
      color: '#fda4af',
      opacity: 0.72,
    },
  },
  // 合成的"拟删"层块不要整体半透明（会把里面的幽灵节点一起压暗）
  { selector: 'node:parent.plan-remove', style: { opacity: 1 } },
  /* ---- 红灯永远最后说话 ---- */
  {
    selector: 'node.signal-red',
    style: { 'border-color': '#ef4444', 'border-width': 2, 'background-color': '#201316' },
  },
  // 包裹块的信号只用边框表达，底色保持克制
  { selector: 'node:parent.signal-red', style: { 'border-color': '#a33a3f', 'border-width': 1.5 } },
  { selector: 'node:parent.signal-added', style: { 'border-color': '#2f7a4f', 'border-width': 1.2 } },
  {
    selector: 'node:parent.signal-changed',
    style: { 'border-color': '#2b6b86', 'border-width': 1.2 },
  },
  {
    selector: 'node:parent.signal-amber',
    style: { 'border-color': '#7a5a1f', 'border-width': 1.2 },
  },
  {
    selector: 'node.selected',
    style: { 'overlay-color': '#38bdf8', 'overlay-opacity': 0.14, 'overlay-padding': 10 },
  },
  { selector: '.dimmed', style: { opacity: 0.18 } },
  {
    selector: 'edge',
    style: {
      width: 1.2,
      'line-color': '#41556b',
      'target-arrow-color': '#41556b',
      'target-arrow-shape': 'triangle',
      'arrow-scale': 0.6,
      'curve-style': 'taxi',
      'taxi-turn': '50%',
      'taxi-turn-min-distance': 16,
      label: 'data(label)',
      'font-size': 9,
      'font-family': 'ui-monospace, Consolas, monospace',
      color: '#8ea1b3',
      'text-rotation': 'none',
      'text-background-color': '#0b0f14',
      'text-background-opacity': 0.85,
      'text-background-padding': '2px',
    },
  },
  // 自环：源与目标重合，没有方向可言，用 Cytoscape 的标准平滑环
  {
    selector: 'edge.self-loop',
    style: {
      'curve-style': 'bezier',
      'loop-direction': '0deg',
      'loop-sweep': '55deg',
    },
  },
  // 有 elk 路由点的边：渲染成避障圆角折线（点由 elements.edgeRouteStyle 逐条设置）
  {
    selector: 'edge.routed',
    style: {
      'curve-style': 'round-segments',
      'segment-radii': [8],
      'edge-distances': 'node-position',
    },
  },
  // 纯 type-only：虚线 + 更暗，默认还会被上游过滤掉
  {
    selector: 'edge.type-only',
    style: {
      'line-style': 'dashed',
      'line-color': '#2d3d4f',
      'target-arrow-color': '#2d3d4f',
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
  /* ---- 拟修改边（在信号色之后、红灯之前） ---- */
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
  /* ---- 红灯最后说话：显式 solid，压掉 plan-add 的虚线 ---- */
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
