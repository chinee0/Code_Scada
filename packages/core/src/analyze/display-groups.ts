/**
 * 可选 `display.groups` → DisplayTree：显式父子展示组 + 组路径下的自动子目录。
 *
 * 纯函数、零 I/O，只依赖 model。与规则归层完全解耦：fileLayer 仅用于计算 layerAnchor。
 * 未匹配任何配置前缀的文件退回自动目录子树（仍挂同一棵树，不丢失文件）。
 */

import { compareStrings } from '../model/canonical.js';
import type {
  DisplayNode,
  DisplayTree,
  ResolvedDisplayGroup,
  Snapshot,
} from '../model/types.js';

const ROOT_LABEL = '（根目录）';
const SYNTHETIC_ROOT = 'display:root';

interface MutableNode {
  readonly id: string;
  readonly label: string;
  readonly path: string;
  parent: string | null;
  readonly children: Set<string>;
}

function normalizePath(value: string): string {
  const posix = value
    .replace(/\\/g, '/')
    .replace(/\/+/g, '/')
    .replace(/^\.\//, '')
    .replace(/\/+$/g, '');
  return posix === '.' ? '' : posix;
}

function parentOf(path: string): string {
  const index = path.lastIndexOf('/');
  return index === -1 ? '' : path.slice(0, index);
}

function baseOf(path: string): string {
  const index = path.lastIndexOf('/');
  return index === -1 ? path : path.slice(index + 1);
}

function segmentsOf(path: string): string[] {
  return path === '' ? [] : path.split('/');
}

function commonDir(dirs: readonly string[]): string {
  if (dirs.length === 0) return '';
  let common = segmentsOf(dirs[0] ?? '');
  for (const dir of dirs.slice(1)) {
    const segments = segmentsOf(dir);
    let index = 0;
    while (index < common.length && index < segments.length && common[index] === segments[index]) {
      index += 1;
    }
    common = common.slice(0, index);
  }
  return common.join('/');
}

function groupIdOf(name: string): string {
  return `group:${name}`;
}

export function buildConfiguredDisplayTree(
  snapshot: Snapshot,
  fileLayer: Readonly<Record<string, string>>,
  groups: readonly ResolvedDisplayGroup[],
): DisplayTree {
  const files = [
    ...new Set(
      snapshot.files
        .map((file) => normalizePath(file.path))
        .filter((path) => path !== ''),
    ),
  ].sort(compareStrings);
  if (files.length === 0) return { root: null, nodes: [], fileParent: {}, layerAnchor: {} };

  const groupByName = new Map(groups.map((group) => [group.name, group]));
  const prefixOwners = groups
    .flatMap((group) => group.paths.map((path) => ({ path, name: group.name })))
    .sort(
      (left, right) =>
        right.path.length - left.path.length ||
        compareStrings(left.name, right.name) ||
        compareStrings(left.path, right.path),
    );

  const mutable = new Map<string, MutableNode>();
  const topIds = new Set<string>();
  const fileParentDraft = new Map<string, string>();

  function addChild(parentId: string, childId: string): void {
    mutable.get(parentId)?.children.add(childId);
  }

  function ensureGroup(name: string): string {
    const id = groupIdOf(name);
    const existing = mutable.get(id);
    if (existing !== undefined) return id;
    const group = groupByName.get(name);
    if (group === undefined) throw new Error(`unknown display group: ${name}`);
    let parentId: string | null = null;
    if (group.parent !== null) parentId = ensureGroup(group.parent);
    mutable.set(id, {
      id,
      label: group.name,
      path: group.paths[0] ?? '',
      parent: parentId,
      children: new Set(),
    });
    if (parentId === null) topIds.add(id);
    else addChild(parentId, id);
    return id;
  }

  function appendAutoDirs(base: string, relative: string, startParent: string): string {
    let parentId = startParent;
    let current = base;
    if (relative === '') return parentId;
    for (const segment of relative.split('/')) {
      current = current === '' ? segment : `${current}/${segment}`;
      const id = `dir:${current}`;
      let node = mutable.get(id);
      if (node === undefined) {
        node = { id, label: segment, path: current, parent: parentId, children: new Set() };
        mutable.set(id, node);
        addChild(parentId, id);
      }
      parentId = id;
    }
    return parentId;
  }

  const unmatched: string[] = [];
  for (const file of files) {
    const dirPath = parentOf(file);
    const match = prefixOwners.find(
      (candidate) => dirPath === candidate.path || dirPath.startsWith(`${candidate.path}/`),
    );
    if (match === undefined) {
      unmatched.push(file);
      continue;
    }
    const groupId = ensureGroup(match.name);
    const relative = dirPath === match.path ? '' : dirPath.slice(match.path.length + 1);
    fileParentDraft.set(file, appendAutoDirs(match.path, relative, groupId));
  }

  if (unmatched.length > 0) {
    const base = commonDir(unmatched.map(parentOf));
    const rootId = `dir:${base}`;
    if (!mutable.has(rootId)) {
      mutable.set(rootId, {
        id: rootId,
        label: base === '' ? ROOT_LABEL : baseOf(base),
        path: base,
        parent: null,
        children: new Set(),
      });
      topIds.add(rootId);
    }
    for (const file of unmatched) {
      const dirPath = parentOf(file);
      const relative = dirPath === base ? '' : dirPath.slice(base.length === 0 ? 0 : base.length + 1);
      fileParentDraft.set(file, appendAutoDirs(base, relative, rootId));
    }
  }

  const topList = [...topIds].sort(compareStrings);
  // 根永远是“不可见画框”：显式配置的顶层组保持在画框下，作为可见命名包裹块。
  const synthetic: MutableNode = {
    id: SYNTHETIC_ROOT,
    label: ROOT_LABEL,
    path: '',
    parent: null,
    children: new Set(topList),
  };
  mutable.set(synthetic.id, synthetic);
  for (const topId of topList) {
    const node = mutable.get(topId);
    if (node !== undefined) node.parent = synthetic.id;
  }
  const rootId: string | null = synthetic.id;

  const byPathThenId = (left: MutableNode, right: MutableNode): number =>
    compareStrings(left.path, right.path) || compareStrings(left.id, right.id);
  const ordered = [...mutable.values()].sort(byPathThenId);
  const nodesById = new Map(ordered.map((node) => [node.id, node]));
  const nodes: DisplayNode[] = ordered.map((node) => ({
    id: node.id,
    label: node.label,
    path: node.path,
    parent: node.parent,
    children: [...node.children]
      .map((id) => nodesById.get(id))
      .filter((child): child is MutableNode => child !== undefined)
      .sort(byPathThenId)
      .map((child) => child.id),
  }));
  const nodeById = new Map(nodes.map((node) => [node.id, node]));

  const fileParent: Record<string, string> = {};
  for (const file of files) {
    const parent = fileParentDraft.get(file);
    if (parent !== undefined) fileParent[file] = parent;
  }

  const depths = new Map<string, number>();
  function depthOf(id: string): number {
    const cached = depths.get(id);
    if (cached !== undefined) return cached;
    const node = nodeById.get(id);
    if (node === undefined || node.parent === null) return 0;
    const value = 1 + depthOf(node.parent);
    depths.set(id, value);
    return value;
  }

  function lca(leftId: string, rightId: string): string {
    let left = leftId;
    let right = rightId;
    let leftDepth = depthOf(left);
    let rightDepth = depthOf(right);
    while (leftDepth > rightDepth) {
      left = nodeById.get(left)?.parent ?? left;
      leftDepth -= 1;
    }
    while (rightDepth > leftDepth) {
      right = nodeById.get(right)?.parent ?? right;
      rightDepth -= 1;
    }
    while (left !== right) {
      const nextLeft = nodeById.get(left)?.parent;
      const nextRight = nodeById.get(right)?.parent;
      if (nextLeft === undefined || nextLeft === null || nextRight === undefined || nextRight === null) {
        break;
      }
      left = nextLeft;
      right = nextRight;
    }
    return left;
  }

  const dirsByLayer = new Map<string, string[]>();
  for (const file of files) {
    const layer = fileLayer[file];
    const parentId = fileParent[file];
    if (layer === undefined || parentId === undefined) continue;
    const bucket = dirsByLayer.get(layer);
    if (bucket === undefined) dirsByLayer.set(layer, [parentId]);
    else bucket.push(parentId);
  }
  const layerAnchor: Record<string, string> = {};
  for (const layer of [...dirsByLayer.keys()].sort(compareStrings)) {
    const parents = dirsByLayer.get(layer) ?? [];
    const first = parents[0];
    if (first !== undefined) layerAnchor[layer] = parents.slice(1).reduce(lca, first);
  }

  return { root: rootId, nodes, fileParent, layerAnchor };
}
