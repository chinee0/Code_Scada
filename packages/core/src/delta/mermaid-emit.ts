/**
 * Mermaid 文本输出层：只做"把模型排版成字符串"和转义。
 *
 * 三条硬约束全在这里落地：
 * 1. **ID 安全**：节点/子图 ID 只可能是 `n1..nk` / `sg1..sgm`（见 `mermaid-scope`），
 *    本文件从不拿路径当 ID，所以 `end` / `graph` / `subgraph` / `class` / `style`
 *    这些保留字与路径里的 `[](){}|` 永远进不了 ID 位置。
 * 2. **标签转义**：`#` 先转成 `#35;`，再转 `"` / `<` / `>` / 换行，避免二次解释。
 * 3. **linkStyle 索引**：按**实际输出顺序**累加 `edgeIndex`，只对红灯与拟增/拟删边发指令，
 *    索引必然落在 `0..edgeCount-1` 内，不可能越界。
 */

import type { MermaidInput, MermaidOptions, MermaidResult } from '../model/mermaid.js';
import type { EdgeKind, ModelEdge, MermaidModel } from './mermaid-scope.js';

/** 统一 classDef：颜色与画布同源（面板深色底 + 1px 边框，无霓虹渐变）。 */
const CLASS_DEFS: readonly { readonly name: string; readonly css: string }[] = [
  { name: 'existing', css: 'fill:#0f1620,stroke:#2b3a4d,color:#c8d6e5' },
  { name: 'changed', css: 'fill:#0e1c26,stroke:#38bdf8,color:#e6f2ff' },
  { name: 'alertRed', css: 'fill:#241417,stroke:#e05a5a,color:#ffd9d9' },
  { name: 'alertAmber', css: 'fill:#241f14,stroke:#d6a35a,color:#ffe9c7' },
  // 拟增/拟移统一青色虚线（与已批准 UX 效果图一致）；拟删保持暗红虚线。
  { name: 'planAdd', css: 'fill:#0b1f2a,stroke:#38bdf8,color:#d6f2ff,stroke-dasharray: 5 5' },
  { name: 'planMod', css: 'fill:#151a2e,stroke:#6c7cf0,color:#dfe3ff,stroke-dasharray: 5 5' },
  { name: 'planRemove', css: 'fill:#241517,stroke:#8a3a44,color:#ffd9dd,stroke-dasharray: 5 5' },
];

/** 只有这三类边发 `linkStyle`；`null` 表示保持默认样式。 */
const LINK_STYLE: Readonly<Record<EdgeKind, string | null>> = {
  runtime: null,
  typeOnly: null,
  planAdd: 'stroke:#38bdf8,stroke-width:2px,stroke-dasharray:5 5',
  planRemove: 'stroke:#8a3a44,stroke-width:2px',
  violation: 'stroke:#e05a5a,stroke-width:2.5px',
};

const MAX_HEADER_ALERTS = 15;

/** Mermaid 引号标签转义：`#` 必须先走，否则会把后面生成的实体再转一次。 */
export function escapeLabel(text: string): string {
  return text
    .replace(/[\r\n]+/g, ' ')
    .replace(/#/g, '#35;')
    .replace(/"/g, '#quot;')
    .replace(/</g, '#lt;')
    .replace(/>/g, '#gt;')
    .trim();
}

function levelLabel(options: MermaidOptions): string {
  if (options.level === 'L2') return `L2 · ${options.layer ?? '(未指定)'}`;
  if (options.level === 'all') return 'all 全量文件';
  if (options.level === 'impact') return 'impact 影响子图（1 跳）';
  return 'L1 层间拓扑';
}

function headerLines(
  input: MermaidInput,
  options: MermaidOptions,
  model: MermaidModel,
): string[] {
  if (!options.includeHeader) return [];
  const out: string[] = ['%% Code SCADA · Mermaid 结构导出（确定性，可直接粘给审阅 AI）'];

  const parts = [`仓库: ${input.repoName ?? '（未命名）'}`, `粒度: ${levelLabel(options)}`];
  parts.push(`方向: ${options.direction}`);
  const languages = input.languages ?? [];
  if (languages.length > 0) parts.push(`语言: ${languages.join('+')}`);
  parts.push(`基线: ${input.baselineLabel ?? '工作区'}`);
  out.push(`%% ${parts.join(' · ')}`);

  out.push(`%% 异变: ${input.delta?.summary ?? '无基线异变数据'}`);

  const red = input.alerts.filter((alert) => alert.severity === 'red').length;
  const amber = input.alerts.length - red;
  out.push(`%% 告警: 红 ${red} · 提示 ${amber}`);

  for (const alert of input.alerts.slice(0, MAX_HEADER_ALERTS)) {
    const tag = alert.severity === 'red' ? '红' : '提示';
    const target = alert.to === null ? '' : ` → ${alert.to}`;
    const layers =
      alert.layerFrom === null || alert.layerTo === null
        ? ''
        : `（${alert.layerFrom} → ${alert.layerTo}）`;
    out.push(`%% - [${tag}] ${alert.rule}: ${alert.from}${target}${layers}`);
  }
  const hidden = input.alerts.length - MAX_HEADER_ALERTS;
  if (hidden > 0) out.push(`%% …另有 ${hidden} 条告警省略`);

  const proposal = input.proposal ?? null;
  if (proposal !== null) {
    const actor = proposal.actor === undefined ? '' : `（${proposal.actor}）`;
    const files = Object.keys(proposal.fileStatus).length;
    out.push(`%% 拟修改: ${proposal.title}${actor} · 涉及 ${files} 文件`);
  }

  if (model.fallbackNote !== null) out.push(`%% ${model.fallbackNote}`);
  if (model.truncated) {
    out.push(
      `%% 已截断: 省略 ${model.omittedNodes} 个节点（上限 ${options.maxNodes}）。改用 L1 / L2 / impact 可看清主干`,
    );
  }
  return out;
}

function edgeLine(edge: ModelEdge): string {
  const label = escapeLabel(edge.label);

  if (edge.kind === 'violation') {
    // 有向粗箭头：`== "…" ==` 没有箭头，渲染器会当成无向连线，方向语义直接丢了。
    return `  ${edge.from} == "${label === '' ? '✖ 违规' : label}" ==> ${edge.to}`;
  }
  if (edge.kind === 'planAdd') {
    return `  ${edge.from} -. "${label === '' ? '+plan' : label}" .-> ${edge.to}`;
  }
  if (edge.kind === 'planRemove') {
    return `  ${edge.from} -. "${label === '' ? '-plan' : label}" .-> ${edge.to}`;
  }
  if (edge.kind === 'typeOnly') {
    return label === '' ? `  ${edge.from} -.-> ${edge.to}` : `  ${edge.from} -.->|"${label}"| ${edge.to}`;
  }
  return label === '' ? `  ${edge.from} --> ${edge.to}` : `  ${edge.from} -->|"${label}"| ${edge.to}`;
}

function nodeLine(id: string, label: string, cls: string, indent: string): string {
  return `${indent}${id}["${escapeLabel(label)}"]:::${cls}`;
}

/** 模型 → `.mmd` 文本 + 指标。指标全部由 `code` 与模型长度推导，不引入时间/随机量。 */
export function emitMermaid(
  input: MermaidInput,
  options: MermaidOptions,
  model: MermaidModel,
): MermaidResult {
  const lines: string[] = headerLines(input, options, model);
  lines.push(`flowchart ${options.direction}`);

  const byId = new Map(model.nodes.map((node) => [node.id, node] as const));
  const groupById = new Map(model.groups.map((group) => [group.id, group] as const));
  const childGroups = new Map<string | null, typeof model.groups[number][]>();
  for (const group of model.groups) {
    const parent = group.parent !== null && groupById.has(group.parent) ? group.parent : null;
    const bucket = childGroups.get(parent);
    if (bucket === undefined) childGroups.set(parent, [group]);
    else bucket.push(group);
  }
  const inGroup = new Set<string>();
  const emitGroup = (group: (typeof model.groups)[number], indent: string): void => {
    lines.push(`${indent}subgraph ${group.id}["${escapeLabel(group.label)}"]`);
    for (const id of group.nodes) {
      inGroup.add(id);
      const node = byId.get(id);
      if (node !== undefined) lines.push(nodeLine(node.id, node.label, node.cls, `${indent}  `));
    }
    for (const child of childGroups.get(group.id) ?? []) emitGroup(child, `${indent}  `);
    lines.push(`${indent}end`);
  };
  for (const group of childGroups.get(null) ?? []) {
    emitGroup(group, '  ');
  }
  for (const node of model.nodes) {
    if (inGroup.has(node.id)) continue;
    lines.push(nodeLine(node.id, node.label, node.cls, '  '));
  }

  const styled: { index: number; style: string }[] = [];
  model.edges.forEach((edge, index) => {
    lines.push(edgeLine(edge));
    const style = LINK_STYLE[edge.kind];
    if (style !== null) styled.push({ index, style });
  });

  for (const definition of CLASS_DEFS) lines.push(`  classDef ${definition.name} ${definition.css}`);

  // 刻意不输出 `class n1,n2 cls`：节点定义已带 `:::cls`，重复一遍只会把跨 AI 导出的 token 翻倍。
  for (const item of styled) lines.push(`  linkStyle ${item.index} ${item.style}`);

  const code = `${lines.join('\n')}\n`;
  return {
    code,
    nodeCount: model.nodes.length,
    edgeCount: model.edges.length,
    lineCount: lines.length,
    estimatedTokens: Math.ceil(code.length / 3.5),
    truncated: model.truncated,
    omittedNodes: model.omittedNodes,
    options,
  };
}
