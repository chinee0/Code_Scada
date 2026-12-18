/**
 * 展示树 → 图模型的公共适配：目录容器、文件挂载、可见祖先保留与任意深度排序。
 *
 * 规则归层只通过 `fileLayer` 继续决定文件颜色/告警；画布容器一律从这里取 DisplayTree。
 * `tree.root` 只是不可见采样/配置根画框：不产出容器，根的子目录成为顶层包裹块。
 */

import type { ApiDisplayNode, ApiDisplayTree } from '../drivers/api-types';

import { EMPTY_META, compareIds, containerSignal } from './grouping';
import type { GraphNode } from './model';

export function displayNodeMap(tree: ApiDisplayTree): Map<string, ApiDisplayNode> {
  return new Map(tree.nodes.map((node) => [node.id, node]));
}

/** 根只是不可见画框：挂到根上的渲染父级一律提为顶层。 */
export function displayRenderParent(tree: ApiDisplayTree, parentId: string | null): string | null {
  return parentId !== null && parentId === tree.root ? null : parentId;
}

export function displayAncestors(tree: ApiDisplayTree, id: string | null): string[] {
  if (id === null) return [];
  const map = displayNodeMap(tree);
  const out: string[] = [];
  const seen = new Set<string>();
  let current: string | null = id;
  while (current !== null && !seen.has(current)) {
    seen.add(current);
    const node = map.get(current);
    if (node === undefined) break;
    out.push(node.id);
    current = node.parent;
  }
  return out;
}

/** 文件直接父容器；拟删幽灵路径用最长目录前缀回退到已存在（且允许的）容器。 */
export function displayParentFor(
  tree: ApiDisplayTree,
  filePath: string,
  allowed?: ReadonlySet<string>,
): string | null {
  const direct = tree.fileParent[filePath];
  // 根画框不是可见包裹块：直接落在项目根下的文件成为顶层叶子。
  if (direct !== undefined) {
    if (direct === tree.root) return null;
    if (allowed === undefined || allowed.has(direct)) return direct;
  }
  const posix = filePath.replace(/\\/g, '/');
  let best: string | null = null;
  let bestLength = -1;
  for (const node of tree.nodes) {
    if (node.id === tree.root) continue;
    if (allowed !== undefined && !allowed.has(node.id)) continue;
    const ancestor = node.path === '' || posix.startsWith(`${node.path}/`);
    if (ancestor && node.path.length > bestLength) {
      best = node.id;
      bestLength = node.path.length;
    }
  }
  return best;
}

export function includedDisplayIds(
  tree: ApiDisplayTree,
  parents: Iterable<string | null>,
): Set<string> {
  const included = new Set<string>();
  for (const parent of parents) {
    for (const id of displayAncestors(tree, parent)) {
      if (id !== tree.root) included.add(id);
    }
  }
  return included;
}

function depthOfTreeNodes(tree: ApiDisplayTree): Map<string, number> {
  const map = displayNodeMap(tree);
  const cache = new Map<string, number>();
  const depth = (id: string): number => {
    const cached = cache.get(id);
    if (cached !== undefined) return cached;
    const parent = map.get(id)?.parent ?? null;
    const value = parent === null ? 0 : 1 + depth(parent);
    cache.set(id, value);
    return value;
  };
  for (const node of tree.nodes) depth(node.id);
  return cache;
}

/**
 * 把 DisplayTree 中选中的节点做成 compound 容器（kind=dir）。
 * `children` 可以是文件节点或 L1 规则层节点；容器元数据自底向上聚合。
 */
export function makeDisplayContainers(
  tree: ApiDisplayTree,
  included: ReadonlySet<string>,
  children: readonly GraphNode[],
): GraphNode[] {
  const rendered = new Set([...included].filter((id) => id !== tree.root));
  const depths = depthOfTreeNodes(tree);
  const directByParent = new Map<string, GraphNode[]>();
  for (const child of children) {
    if (child.parent === null || !rendered.has(child.parent)) continue;
    const list = directByParent.get(child.parent);
    if (list === undefined) directByParent.set(child.parent, [child]);
    else list.push(child);
  }
  const containers = new Map<string, GraphNode>();
  const ordered = tree.nodes
    .filter((node) => rendered.has(node.id))
    .sort((a, b) => (depths.get(b.id) ?? 0) - (depths.get(a.id) ?? 0) || compareIds(a, b));
  for (const treeNode of ordered) {
    const direct = [...(directByParent.get(treeNode.id) ?? [])].sort(compareIds);
    const nested = treeNode.children
      .filter((id) => rendered.has(id))
      .map((id) => containers.get(id))
      .filter((node): node is GraphNode => node !== undefined)
      .sort(compareIds);
    const combined = [...direct, ...nested];
    if (combined.length === 0) continue;
    const directFiles = direct.reduce(
      (sum, node) =>
        sum + (node.kind === 'file' ? 1 : node.kind === 'layer' ? (node.meta.files ?? 0) : 0),
      0,
    );
    const meta = {
      ...EMPTY_META(),
      files: directFiles + nested.reduce((sum, node) => sum + (node.meta.files ?? 0), 0),
      red: combined.reduce((sum, node) => sum + node.meta.red, 0),
      amber: combined.reduce((sum, node) => sum + node.meta.amber, 0),
      added: combined.some((node) => node.meta.added),
      changed: combined.some((node) => node.meta.changed),
    };
    containers.set(treeNode.id, {
      id: treeNode.id,
      label: treeNode.label,
      kind: 'dir',
      parent: treeNode.parent !== null && rendered.has(treeNode.parent) ? treeNode.parent : null,
      signal: containerSignal(combined),
      meta,
    });
  }
  return [...containers.values()];
}

/** 任意嵌套深度下满足"父节点必须先于子节点"的确定顺序。 */
export function sortGraphNodesByHierarchy(nodes: readonly GraphNode[]): GraphNode[] {
  const map = new Map(nodes.map((node) => [node.id, node]));
  const cache = new Map<string, number>();
  const depth = (node: GraphNode, seen: Set<string>): number => {
    const cached = cache.get(node.id);
    if (cached !== undefined) return cached;
    if (node.parent === null || seen.has(node.id)) return 0;
    const parent = map.get(node.parent);
    if (parent === undefined) return 0;
    seen.add(node.id);
    const value = 1 + depth(parent, seen);
    cache.set(node.id, value);
    return value;
  };
  return [...nodes].sort(
    (left, right) => depth(left, new Set()) - depth(right, new Set()) || compareIds(left, right),
  );
}

/** onlyChanged：保留指定叶子及其全部祖先容器（任意深度），再排序。 */
export function retainVisibleNodes(
  nodes: readonly GraphNode[],
  visibleIds: ReadonlySet<string>,
): GraphNode[] {
  const map = new Map(nodes.map((node) => [node.id, node]));
  const keep = new Set<string>();
  for (const id of visibleIds) {
    let current = map.get(id);
    while (current !== undefined && !keep.has(current.id)) {
      keep.add(current.id);
      current = current.parent === null ? undefined : map.get(current.parent);
    }
  }
  return sortGraphNodesByHierarchy(nodes.filter((node) => keep.has(node.id)));
}
