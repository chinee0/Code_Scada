/**
 * 展示目录树：把真实文件路径转成带父子关系的可见容器。
 *
 * 这里只依赖 `model/`，纯函数、零 I/O。规则归层（`fileLayer`）是另一条轴：
 * 展示树只读文件路径与归层结果来算 `layerAnchor`，绝不参与判禁边/告警。
 */

import { compareStrings } from '../model/canonical.js';
import { buildConfiguredDisplayTree } from './display-groups.js';
import type {
  DisplayNode,
  DisplayTree,
  DisplayTreeOptions,
  Snapshot,
} from '../model/types.js';

const ROOT_LABEL = '（根目录）';

interface DirEntry {
  readonly parentPath: string | null;
  readonly children: Set<string>;
  readonly files: string[];
}

interface VisibleDir {
  readonly path: string;
  readonly label: string;
  /** 父节点 ID（不是目录路径）。 */
  readonly parent: string | null;
  readonly childIds: string[];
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
    while (
      index < common.length &&
      index < segments.length &&
      common[index] === segments[index]
    ) {
      index += 1;
    }
    common = common.slice(0, index);
  }
  return common.join('/');
}

function displayRoot(files: readonly string[], includes: readonly string[] | undefined): string {
  const requested = (includes ?? []).map(normalizePath).filter((item) => item !== '');
  let root =
    includes !== undefined && includes.length > 0
      ? commonDir(requested)
      : commonDir(files.map((file) => parentOf(file)));
  // 采样范围异常地宽于实际文件时，仍保证每个文件都在根之下（公共祖先收口）。
  for (const file of files) {
    root = commonDir([root, parentOf(file)]);
  }
  return root;
}

function idOfDir(path: string): string {
  return `dir:${path}`;
}

export function buildDisplayTree(
  snapshot: Snapshot,
  fileLayer: Readonly<Record<string, string>>,
  options: DisplayTreeOptions = {},
): DisplayTree {
  const files = [
    ...new Set(
      snapshot.files
        .map((file) => normalizePath(file.path))
        .filter((path) => path !== ''),
    ),
  ].sort(compareStrings);
  if (files.length === 0) {
    return { root: null, nodes: [], fileParent: {}, layerAnchor: {} };
  }
  const configured = options.display?.groups ?? [];
  if (configured.length > 0) return buildConfiguredDisplayTree(snapshot, fileLayer, configured);

  const rootPath = displayRoot(files, options.samplingInclude);
  const rootId = idOfDir(rootPath);
  const dirs = new Map<string, DirEntry>();

  function ensureDir(path: string): void {
    if (dirs.has(path)) return;
    if (path === rootPath) {
      dirs.set(path, { parentPath: null, children: new Set(), files: [] });
      return;
    }
    const parentPath = parentOf(path);
    ensureDir(parentPath);
    dirs.get(parentPath)?.children.add(path);
    dirs.set(path, { parentPath, children: new Set(), files: [] });
  }

  ensureDir(rootPath);
  for (const file of files) {
    const dirPath = parentOf(file);
    ensureDir(dirPath);
    dirs.get(dirPath)?.files.push(file);
  }

  const visible = new Map<string, VisibleDir>();
  const representative = new Map<string, string>();

  function addVisible(startPath: string, parentId: string | null, isRoot: boolean): void {
    let current = startPath;
    const chain = [current];
    if (!isRoot) {
      for (;;) {
        const entry = dirs.get(current);
        if (
          entry === undefined ||
          entry.files.length > 0 ||
          entry.children.size !== 1
        ) {
          break;
        }
        const next = [...entry.children][0];
        if (next === undefined) break;
        chain.push(next);
        current = next;
      }
    }
    const id = idOfDir(current);
    const label =
      isRoot
        ? rootPath === ''
          ? ROOT_LABEL
          : baseOf(rootPath)
        : chain.map(baseOf).join('/');
    visible.set(id, { path: current, label, parent: parentId, childIds: [] });
    for (const path of chain) representative.set(path, id);
    if (parentId !== null) visible.get(parentId)?.childIds.push(id);
    const childPaths = [...(dirs.get(current)?.children ?? [])].sort(compareStrings);
    for (const childPath of childPaths) addVisible(childPath, id, false);
  }

  addVisible(rootPath, null, true);

  const nodes: DisplayNode[] = [...visible.values()]
    .sort((left, right) => compareStrings(left.path, right.path))
    .map((entry) => ({
      id: idOfDir(entry.path),
      label: entry.label,
      path: entry.path,
      parent: entry.parent,
      children: [...entry.childIds].sort(compareStrings),
    }));
  const nodeById = new Map(nodes.map((node) => [node.id, node]));

  const fileParent: Record<string, string> = {};
  for (const file of files) {
    const parentId = representative.get(parentOf(file));
    if (parentId !== undefined) fileParent[file] = parentId;
  }

  const depths = new Map<string, number>();
  function depthOf(id: string): number {
    const cached = depths.get(id);
    if (cached !== undefined) return cached;
    const node = nodeById.get(id);
    if (node === undefined) return 0;
    const depth = node.parent === null ? 0 : depthOf(node.parent);
    depths.set(id, depth);
    return depth;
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
      left = nodeById.get(left)?.parent ?? left;
      right = nodeById.get(right)?.parent ?? right;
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
    if (first === undefined) continue;
    layerAnchor[layer] = parents.slice(1).reduce(lca, first);
  }

  return {
    root: nodes.some((node) => node.id === rootId) ? rootId : null,
    nodes,
    fileParent,
    layerAnchor,
  };
}
