/**
 * 四档粒度的"画什么"：L1 层间拓扑 / L2 单层子图 / impact 一跳影响圈 / all 全量。
 *
 * 与 `mermaid-scope.ts` 的分工：那边管事实索引与 ID 分配，这边只管**取材范围**。
 * 拆开的好处是"取材错了"和"排版错了"能被不同的单测钉住，不会混成一个巨型失败。
 *
 * 所有遍历都按路径升序进候选集，最终顺序再由 `finalize` 的 `(rank, key)` 排序决定——
 * 也就是说本文件里 `for ...` 的顺序**不会**泄漏到输出字节里（快照 edges 顺序无关）。
 */

import { compareStrings } from '../model/canonical.js';
import { MermaidError } from '../model/mermaid.js';
import type { EdgeKind, Scope } from './mermaid-scope.js';
import {
  NUL,
  addEdge,
  addFileNode,
  addNode,
  edgeKindFor,
  keyOfFile,
  keyOfLayer,
  keyOfModule,
  pairKey,
  rankOf,
  useDisplayGroup,
} from './mermaid-scope.js';

/** 仅用于 L2 文件标签（保留相对层根短名的既有口径；不参与分组/容器计算）。 */
function labelBase(paths: readonly string[]): string {
  let base = '';
  for (const path of paths) {
    const cut = path.lastIndexOf('/');
    const dir = cut === -1 ? '' : path.slice(0, cut);
    if (base === '') {
      base = dir;
      continue;
    }
    while (base !== '' && dir !== base && !dir.startsWith(`${base}/`)) {
      const up = base.lastIndexOf('/');
      base = up === -1 ? '' : base.slice(0, up);
    }
  }
  return base;
}

/**
 * 文件 → 展示组：null = 无展示树/节点可归（走旧层分组），'' = 项目根画框下的顶层节点。
 * 幽灵/边界文件按最长目录前缀回退；根画框本身不成为 subgraph。
 */
function displayGroupForPath(scope: Scope, path: string): string | null {
  const tree = scope.input.projection.display;
  if (tree.root === null) return null;
  const direct = tree.fileParent[path];
  if (direct !== undefined) {
    return direct === tree.root ? '' : useDisplayGroup(scope, direct);
  }
  const posix = path.replace(/\\/g, '/');
  let best: { readonly id: string; readonly length: number } | null = null;
  for (const node of tree.nodes) {
    if (node.id !== tree.root && (node.path === '' || posix === node.path || posix.startsWith(`${node.path}/`))) {
      if (best === null || node.path.length > best.length) {
        best = { id: node.id, length: node.path.length };
      }
    }
  }
  if (best !== null) return useDisplayGroup(scope, best.id);
  const rootNode = scope.displayNodes.get(tree.root);
  const underFrame =
    rootNode !== undefined &&
    (rootNode.path === '' || posix === rootNode.path || posix.startsWith(`${rootNode.path}/`));
  return underFrame ? '' : null;
}

function displayGroupForLayer(scope: Scope, name: string): string {
  const tree = scope.input.projection.display;
  return useDisplayGroup(scope, tree.layerAnchor[name] ?? tree.root);
}

/** 拟删文件：虚拟快照里已经不存在，只能靠 overlay 的 `fileStatus` + `removedFileLayers` 补一个节点。 */
function addProposalRemoved(scope: Scope, path: string, group: string | null): void {
  const layer = scope.input.proposal?.removedFileLayers?.[path] ?? null;
  const target = group === null ? (layer === null ? '（拟删）' : `拟删 · ${layer}`) : group;
  addNode(scope, {
    key: keyOfFile(path),
    label: `✕ ${path} [拟删]`,
    cls: 'planRemove',
    group: target,
    rank: rankOf('planRemove'),
  });
}

/** 所有 `plan-remove` 但已不在当前快照里的路径（各档粒度按需补节点）。 */
function removedOutsideSnapshot(scope: Scope): string[] {
  const out: string[] = [];
  for (const [path, status] of scope.planFiles) {
    if (status !== 'plan-remove') continue;
    if (scope.fileSet.has(path)) continue;
    out.push(path);
  }
  return out.sort(compareStrings);
}

/** 文件级边：合并同向同类重复 import，>1 时才在标签上写条数。 */
function addFileEdges(scope: Scope, included: ReadonlySet<string>): void {
  const buckets = new Map<string, { from: string; to: string; kind: EdgeKind; count: number }>();
  for (const edge of scope.input.snapshot.edges) {
    if (edge.targetKind !== 'internal' || edge.confidence !== 'certain') continue;
    if (edge.typeOnly && !scope.options.includeTypeOnly) continue;
    if (!included.has(edge.from) || !included.has(edge.to)) continue;
    const kind = edgeKindFor(scope, edge);
    const key = `${pairKey(edge.from, edge.to)}${NUL}${kind}`;
    const previous = buckets.get(key);
    if (previous === undefined) buckets.set(key, { from: edge.from, to: edge.to, kind, count: 1 });
    else buckets.set(key, { ...previous, count: previous.count + 1 });
  }

  // 拟增边可能当前还不存在于快照（Step M2 的数据），这里也要画出来。
  for (const [key, status] of scope.planEdges) {
    const cut = key.indexOf(NUL);
    if (cut === -1) continue;
    const from = key.slice(0, cut);
    const to = key.slice(cut + 1);
    if (!included.has(from) || !included.has(to)) continue;
    // 违规优先：拟增边若触发跨层红灯/新环，红色 `==>` 必须盖过青色虚线。
    const kind: EdgeKind = scope.violations.has(pairKey(from, to))
      ? 'violation'
      : status === 'plan-add'
        ? 'planAdd'
        : 'planRemove';
    const bucketKey = `${pairKey(from, to)}${NUL}${kind}`;
    if (buckets.has(bucketKey)) continue;
    buckets.set(bucketKey, { from, to, kind, count: 1 });
  }

  for (const bucket of buckets.values()) {
    addEdge(scope, {
      from: keyOfFile(bucket.from),
      to: keyOfFile(bucket.to),
      kind: bucket.kind,
      label: bucket.count > 1 ? `${bucket.count} 条` : '',
    });
  }

  if (!scope.options.includeExternal) return;
  for (const edge of scope.input.snapshot.edges) {
    if (edge.targetKind !== 'external') continue;
    if (edge.typeOnly && !scope.options.includeTypeOnly) continue;
    if (!included.has(edge.from)) continue;
    addNode(scope, {
      key: keyOfModule(edge.to),
      label: edge.to,
      cls: 'existing',
      group: '外部模块',
      rank: 5,
    });
    addEdge(scope, {
      from: keyOfFile(edge.from),
      to: keyOfModule(edge.to),
      kind: edge.typeOnly ? 'typeOnly' : 'runtime',
      label: '',
    });
  }
}

/**
 * L1：层间拓扑。与画布 L1 同一条规则——**跳过 `from === to` 自环**，
 * 否则每个健康层头顶都会多一圈没意义的回环。
 */
export function collectL1(scope: Scope): void {
  for (const layer of scope.input.projection.layers) {
    const red = scope.layerRed.get(layer.name) ?? 0;
    const amber = scope.layerAmber.get(layer.name) ?? 0;
    const touched = red === 0 && amber === 0 && scope.changedLayers.has(layer.name);
    const cls = red > 0 ? 'alertRed' : amber > 0 ? 'alertAmber' : touched ? 'changed' : 'existing';
    const label = `${layer.name} (${layer.files.length} 文件)${red > 0 ? ` · ✖ 红${red}` : ''}`;
    addNode(scope, {
      key: keyOfLayer(layer.name),
      label,
      cls,
      group: displayGroupForLayer(scope, layer.name),
      rank: rankOf(cls),
    });
  }

  for (const edge of scope.input.projection.layerEdges) {
    if (edge.from === edge.to) continue;
    if (!scope.options.includeTypeOnly && edge.runtime === 0) continue;
    const pair = scope.layerPairs.get(pairKey(edge.from, edge.to));
    const red = pair?.red ?? 0;
    const amber = pair?.amber ?? 0;
    const suffix = red > 0 ? `✖ 红${red} · ` : amber > 0 ? `提示${amber} · ` : '';
    addEdge(scope, {
      from: keyOfLayer(edge.from),
      to: keyOfLayer(edge.to),
      kind: red > 0 ? 'violation' : 'runtime',
      label: `${suffix}${edge.total} 依赖`,
    });
  }
}

/** L2：目标层内部按展示树目录分包，并把跨界邻居作为"边界参考"补进来。 */
export function collectL2(scope: Scope): void {
  const layerName = scope.options.layer ?? '';
  const layer = scope.input.projection.layers.find((item) => item.name === layerName);
  if (layer === undefined) {
    const names = scope.input.projection.layers.map((item) => item.name).join(' / ');
    throw new MermaidError(`层不存在: ${layerName === '' ? '(空)' : layerName}；当前只有 ${names}`);
  }

  const inner = new Set(layer.files);
  const included = new Set(inner);
  const base = labelBase(layer.files);
  for (const path of layer.files) {
    const relative = base === '' ? path : path.slice(base.length + 1);
    addFileNode(scope, path, displayGroupForPath(scope, path) ?? '（层根）', relative);
  }

  const boundary = new Set<string>();
  for (const edge of scope.input.snapshot.edges) {
    if (edge.targetKind !== 'internal' || edge.confidence !== 'certain') continue;
    // 被过滤掉的纯类型边不能再贡献边界节点，否则会留下一圈没有边的孤儿节点。
    if (edge.typeOnly && !scope.options.includeTypeOnly) continue;
    const fromInner = inner.has(edge.from);
    const toInner = inner.has(edge.to);
    if (fromInner === toInner) continue;
    boundary.add(fromInner ? edge.to : edge.from);
  }
  for (const path of [...boundary].sort(compareStrings)) {
    const owner = scope.input.projection.fileLayer[path] ?? '（未归层）';
    addFileNode(scope, path, `边界 · ${owner}`, path);
    included.add(path);
  }
  // 拟删文件若原本属于该层，补一个 `✕ [拟删]` 节点，别让"这层少了什么"从图上消失。
  for (const path of removedOutsideSnapshot(scope)) {
    const owner = scope.input.proposal?.removedFileLayers?.[path] ?? null;
    if (owner === layerName) addProposalRemoved(scope, path, displayGroupForPath(scope, path));
  }

  addFileEdges(scope, included);
}

function impactSeeds(scope: Scope): Set<string> {
  const seeds = new Set<string>();
  for (const path of scope.changed) seeds.add(path);
  for (const path of scope.redFiles) seeds.add(path);
  for (const path of scope.amberFiles) seeds.add(path);
  for (const path of scope.planFiles.keys()) seeds.add(path);
  return seeds;
}

/** impact：种子 = 异变 ∪ 告警 ∪ 拟修改，向外扩 1 跳；空种子回退 L1。 */
export function collectImpact(scope: Scope): void {
  const seeds = impactSeeds(scope);
  if (seeds.size === 0) {
    scope.draft.fallbackNote = '当前处于稳态（无异变与告警），已自动回退为 L1 总览';
    collectL1(scope);
    return;
  }

  const included = new Set<string>();
  for (const path of seeds) {
    if (!scope.fileSet.has(path)) {
      if (scope.planFiles.get(path) === 'plan-remove') {
        addProposalRemoved(scope, path, displayGroupForPath(scope, path));
      }
      else
        addNode(scope, {
          key: keyOfFile(path),
          label: `${path}（已删除）`,
          cls: 'changed',
          group: '（已删除）',
          rank: rankOf('changed'),
        });
      continue;
    }
    included.add(path);
  }

  const frontier = new Set(included);
  for (const edge of scope.input.snapshot.edges) {
    if (edge.targetKind !== 'internal' || edge.confidence !== 'certain') continue;
    if (edge.typeOnly && !scope.options.includeTypeOnly) continue;
    if (frontier.has(edge.from)) included.add(edge.to);
    if (frontier.has(edge.to)) included.add(edge.from);
  }

  for (const path of [...included].sort(compareStrings)) {
    const group = displayGroupForPath(scope, path);
    addFileNode(scope, path, group === null ? '（未归层）' : group, path);
  }
  addFileEdges(scope, included);
}

/** all：全量文件按展示树分包；超 `maxNodes` 时按优先级裁剪（在 `finalize` 里统一裁）。 */
export function collectAll(scope: Scope): void {
  const included = new Set(scope.fileSet);
  for (const path of [...included].sort(compareStrings)) {
    const owner = scope.input.projection.fileLayer[path] ?? '（未归层）';
    const group = displayGroupForPath(scope, path);
    addFileNode(scope, path, group === null ? owner : group, path);
  }
  for (const path of removedOutsideSnapshot(scope)) {
    addProposalRemoved(scope, path, displayGroupForPath(scope, path));
  }
  addFileEdges(scope, included);
}
