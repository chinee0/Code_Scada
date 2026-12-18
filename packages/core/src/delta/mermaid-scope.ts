/**
 * Mermaid 图模型的**事实索引 + ID 分配**。
 *
 * 只依赖 `../model/*`（`core-delta → core-model` 单向规则）。本文件不拼字符串、
 * 不关心 `classDef`，它只回答两个问题：
 * 1. 这个仓库此刻有哪些"事实"（哪些文件红/琥珀/变化、哪些边被判违规）；
 * 2. 这一堆候选节点该拿什么 Mermaid ID。
 *
 * 节点身份用**语义键**而不是 Mermaid ID：`f:<path>` / `l:<layer>` / `x:<module>`。
 * 真正的 `n1..nk` / `sg1..sgm` 在 `finalize` 里按"优先级 + 键升序"统一分配——
 * 插入顺序永远影响不了输出字节，也就顺带免疫了保留字 `end` / `graph` 炸语法。
 * 具体画哪些节点/边由 `mermaid-collect.ts` 决定，两边各有各的测试。
 */

import { compareStrings } from '../model/canonical.js';
import type {
  MermaidInput,
  MermaidOptions,
  ProposalEdgeStatus,
  ProposalNodeStatus,
} from '../model/mermaid.js';
import type { DisplayNode, SnapshotEdge, StructuralDelta } from '../model/types.js';

/** 边型：运行时 / 纯类型 / 拟增 / 拟删 / 违规（跨层禁向或成环）。 */
export type EdgeKind = 'runtime' | 'typeOnly' | 'planAdd' | 'planRemove' | 'violation';

export interface DraftNode {
  readonly key: string;
  readonly label: string;
  readonly cls: string;
  readonly group: string;
  readonly rank: number;
}

export interface DraftEdge {
  readonly from: string;
  readonly to: string;
  readonly kind: EdgeKind;
  readonly label: string;
}

export interface ModelNode {
  readonly id: string;
  readonly label: string;
  readonly cls: string;
  readonly group: string;
}

export interface ModelEdge {
  readonly from: string;
  readonly to: string;
  readonly kind: EdgeKind;
  readonly label: string;
}

export interface ModelGroup {
  readonly id: string;
  readonly label: string;
  /** 父展示组 ID（顶层组为 null）；嵌套 subgraph 的唯一依据。 */
  readonly parent: string | null;
  readonly nodes: readonly string[];
}

/** `finalize` 的产物：ID 已分配、边已排序过滤，交给 emit 只做排版。 */
export interface MermaidModel {
  readonly nodes: readonly ModelNode[];
  readonly edges: readonly ModelEdge[];
  readonly groups: readonly ModelGroup[];
  readonly truncated: boolean;
  readonly omittedNodes: number;
  /** 非 null 时由 emit 写进顶部注释（目前只有 impact 稳态回退用）。 */
  readonly fallbackNote: string | null;
}

export interface DraftGroup {
  readonly label: string;
  readonly parent: string | null;
}

export interface Draft {
  readonly nodes: Map<string, DraftNode>;
  readonly groups: Map<string, DraftGroup>;
  readonly edges: DraftEdge[];
  fallbackNote: string | null;
}

interface LayerPair {
  readonly red: number;
  readonly amber: number;
}

/** 收集期上下文：只读事实 + 可变草稿。 */
export interface Scope {
  readonly input: MermaidInput;
  readonly options: MermaidOptions;
  readonly fileSet: ReadonlySet<string>;
  readonly changed: ReadonlySet<string>;
  readonly changedLayers: ReadonlySet<string>;
  readonly redFiles: ReadonlySet<string>;
  readonly amberFiles: ReadonlySet<string>;
  readonly displayNodes: ReadonlyMap<string, DisplayNode>;
  readonly displayRoot: string | null;
  readonly planFiles: ReadonlyMap<string, ProposalNodeStatus>;
  readonly planEdges: ReadonlyMap<string, ProposalEdgeStatus>;
  readonly violations: ReadonlySet<string>;
  readonly layerPairs: ReadonlyMap<string, LayerPair>;
  readonly layerRed: ReadonlyMap<string, number>;
  readonly layerAmber: ReadonlyMap<string, number>;
  readonly draft: Draft;
}

export const NUL = '\u0000';

export function pairKey(from: string, to: string): string {
  return `${from}${NUL}${to}`;
}

export const keyOfFile = (path: string): string => `f:${path}`;
export const keyOfLayer = (name: string): string => `l:${name}`;
export const keyOfModule = (name: string): string => `x:${name}`;

/** 截断优先级：拟修改 > 红灯 > 琥珀 > 异变 > 其余（值越小越优先保留）。 */
export function rankOf(cls: string): number {
  if (cls === 'planAdd' || cls === 'planMod' || cls === 'planRemove') return 0;
  if (cls === 'alertRed') return 1;
  if (cls === 'alertAmber') return 2;
  if (cls === 'changed') return 3;
  return 4;
}

function emptyDraft(): Draft {
  return { nodes: new Map(), groups: new Map(), edges: [], fallbackNote: null };
}

/**
 * 把一个节点登记进展示组及其全部祖先组。
 * key 用 DisplayTree 的稳定 `dir:` ID，label/parent 取展示树，保证与画布同一口径。
 */
export function useDisplayGroup(scope: Scope, nodeId: string | null): string {
  if (nodeId === null || nodeId === scope.displayRoot) return '';
  const chain: DisplayNode[] = [];
  const seen = new Set<string>();
  let current = scope.displayNodes.get(nodeId);
  while (current !== undefined && current.id !== scope.displayRoot && !seen.has(current.id)) {
    seen.add(current.id);
    chain.unshift(current);
    current =
      current.parent === null || current.parent === scope.displayRoot
        ? undefined
        : scope.displayNodes.get(current.parent);
  }
  if (chain.length === 0) return '';
  for (const node of chain) {
    const parent = node.parent === scope.displayRoot ? null : node.parent;
    if (!scope.draft.groups.has(node.id)) {
      scope.draft.groups.set(node.id, { label: node.label, parent });
    }
  }
  return nodeId;
}

/** 告警/异变/拟修改三路事实一次性索引好，后面各档粒度只查表。 */
export function createScope(input: MermaidInput, options: MermaidOptions): Scope {
  const delta: StructuralDelta | null = input.delta ?? null;
  const changed = new Set<string>();
  if (delta !== null) {
    for (const path of delta.files.added) changed.add(path);
    for (const path of delta.files.changed) changed.add(path);
    for (const path of delta.files.removed) changed.add(path);
  }

  const redFiles = new Set<string>();
  const amberFiles = new Set<string>();
  const violations = new Set<string>();
  const layerPairs = new Map<string, LayerPair>();
  const layerRed = new Map<string, number>();
  const layerAmber = new Map<string, number>();

  for (const alert of input.alerts) {
    const bucket = alert.severity === 'red' ? redFiles : amberFiles;
    bucket.add(alert.from);
    if (alert.to !== null && alert.to !== '') bucket.add(alert.to);
    for (const member of alert.members ?? []) bucket.add(member);

    // 违规边只认红灯：amber 是"提示"（如进出未归层），把提示升格成红色粗箭头会让审阅 AI 误判优先级。
    if (alert.severity === 'red') {
      if (alert.rule === 'fileCycle') {
        const members = alert.members ?? [];
        for (const left of members) {
          for (const right of members) {
            if (left !== right) violations.add(pairKey(left, right));
          }
        }
      } else if (alert.to !== null && alert.to !== '') {
        violations.add(pairKey(alert.from, alert.to));
      }
    }

    const layers = new Set<string>();
    if (alert.layerFrom !== null) layers.add(alert.layerFrom);
    if (alert.layerTo !== null) layers.add(alert.layerTo);
    for (const name of layers) {
      if (alert.severity === 'red') layerRed.set(name, (layerRed.get(name) ?? 0) + 1);
      else layerAmber.set(name, (layerAmber.get(name) ?? 0) + 1);
    }

    if (alert.layerFrom !== null && alert.layerTo !== null) {
      const key = pairKey(alert.layerFrom, alert.layerTo);
      const previous = layerPairs.get(key) ?? { red: 0, amber: 0 };
      layerPairs.set(
        key,
        alert.severity === 'red'
          ? { red: previous.red + 1, amber: previous.amber }
          : { red: previous.red, amber: previous.amber + 1 },
      );
    }
  }

  const changedLayers = new Set<string>();
  for (const path of changed) {
    const owner = input.projection.fileLayer[path];
    if (owner !== undefined) changedLayers.add(owner);
  }

  return {
    input,
    options,
    fileSet: new Set(input.snapshot.files.map((file) => file.path)),
    changed,
    changedLayers,
    redFiles,
    amberFiles,
    planFiles: new Map(Object.entries(input.proposal?.fileStatus ?? {})),
    planEdges: new Map(Object.entries(input.proposal?.edgeStatus ?? {})),
    violations,
    layerPairs,
    layerRed,
    layerAmber,
    displayNodes: new Map(input.projection.display.nodes.map((node) => [node.id, node])),
    displayRoot: input.projection.display.root,
    draft: emptyDraft(),
  };
}

export function addNode(scope: Scope, node: DraftNode): void {
  if (scope.draft.nodes.has(node.key)) return;
  scope.draft.nodes.set(node.key, node);
  if (node.group !== '' && !scope.draft.groups.has(node.group)) {
    scope.draft.groups.set(node.group, { label: node.group, parent: null });
  }
}

export function addEdge(scope: Scope, edge: DraftEdge): void {
  scope.draft.edges.push(edge);
}

function fileClass(scope: Scope, path: string): string {
  const plan = scope.planFiles.get(path);
  if (plan === 'plan-add') return 'planAdd';
  if (plan === 'plan-remove') return 'planRemove';
  if (plan === 'plan-modify' || plan === 'plan-move') return 'planMod';
  if (scope.redFiles.has(path)) return 'alertRed';
  if (scope.amberFiles.has(path)) return 'alertAmber';
  if (scope.changed.has(path)) return 'changed';
  return 'existing';
}

export function addFileNode(scope: Scope, path: string, group: string, label: string): void {
  const cls = fileClass(scope, path);
  // 拟移动的文件在虚拟快照里已经是新路径；标出"拟移"才不会被读成新增。
  const text = scope.planFiles.get(path) === 'plan-move' ? `${label} [拟移]` : label;
  addNode(scope, { key: keyOfFile(path), label: text, cls, group, rank: rankOf(cls) });
}

/** 命中拟修改/违规的边改换边型；其余按运行时 vs 纯类型分。 */
export function edgeKindFor(scope: Scope, edge: SnapshotEdge): EdgeKind {
  const key = pairKey(edge.from, edge.to);
  // 违规优先于拟增：拟增边一旦触发跨层红灯或新环，必须渲染成红色 `==>`，不能被 planAdd 吞掉。
  if (scope.violations.has(key)) return 'violation';
  const plan = scope.planEdges.get(key);
  if (plan === 'plan-add') return 'planAdd';
  if (plan === 'plan-remove') return 'planRemove';
  return edge.typeOnly ? 'typeOnly' : 'runtime';
}

/** 排序 → 截断 → 分 ID（n1.. / sg1..）→ 干掉悬空边。 */
export function finalize(scope: Scope): MermaidModel {
  const { draft, options } = scope;
  const sorted = [...draft.nodes.values()].sort(
    (left, right) => left.rank - right.rank || compareStrings(left.key, right.key),
  );
  const keep = options.level === 'L1' ? sorted : sorted.slice(0, options.maxNodes);
  const omittedNodes = sorted.length - keep.length;

  const idByKey = new Map<string, string>();
  const nodes: ModelNode[] = [];
  keep.forEach((node, index) => {
    const id = `n${index + 1}`;
    idByKey.set(node.key, id);
    nodes.push({ id, label: node.label, cls: node.cls, group: node.group });
  });

  const activeKeys = new Set<string>();
  for (const node of nodes) {
    let key = node.group;
    const seenKeys = new Set<string>();
    while (key !== '' && !seenKeys.has(key)) {
      seenKeys.add(key);
      const group = draft.groups.get(key);
      if (group === undefined) break;
      activeKeys.add(key);
      key = group.parent ?? '';
    }
  }
  const depthOfGroup = (key: string, seen: Set<string> = new Set()): number => {
    if (seen.has(key)) return 0;
    const parent = draft.groups.get(key)?.parent ?? null;
    if (parent === null || !activeKeys.has(parent)) return 0;
    seen.add(key);
    return 1 + depthOfGroup(parent, seen);
  };
  const sortedKeys = [...activeKeys].sort(
    (left, right) => depthOfGroup(left) - depthOfGroup(right) || compareStrings(left, right),
  );
  const groupIdByKey = new Map<string, string>();
  for (const key of sortedKeys) groupIdByKey.set(key, `sg${groupIdByKey.size + 1}`);
  const grouped = new Map<string, string[]>();
  for (const node of nodes) {
    if (node.group === '' || !groupIdByKey.has(node.group)) continue;
    const list = grouped.get(node.group);
    if (list === undefined) grouped.set(node.group, [node.id]);
    else list.push(node.id);
  }
  const groups: ModelGroup[] = sortedKeys.map((key) => {
    const group = draft.groups.get(key);
    const parentKey = group?.parent ?? null;
    return {
      id: groupIdByKey.get(key) ?? '',
      label: group?.label ?? key,
      parent: parentKey !== null && groupIdByKey.has(parentKey) ? (groupIdByKey.get(parentKey) ?? null) : null,
      nodes: grouped.get(key) ?? [],
    };
  });

  const edges: ModelEdge[] = [];
  for (const edge of draft.edges) {
    const from = idByKey.get(edge.from);
    const to = idByKey.get(edge.to);
    if (from === undefined || to === undefined || from === to) continue;
    edges.push({ from, to, kind: edge.kind, label: edge.label });
  }
  // 输出顺序也只由 ID 决定，与快照里 edges 的插入顺序无关（逐字节确定性的前提）。
  const idNumber = (id: string): number => Number(id.slice(1));
  edges.sort(
    (left, right) =>
      idNumber(left.from) - idNumber(right.from) ||
      idNumber(left.to) - idNumber(right.to) ||
      compareStrings(left.kind, right.kind),
  );

  return {
    nodes,
    edges,
    groups,
    truncated: omittedNodes > 0,
    omittedNodes,
    fallbackNote: draft.fallbackNote,
  };
}
