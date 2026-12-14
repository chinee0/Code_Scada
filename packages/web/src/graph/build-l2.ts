/**
 * L2 单层文件子图：层内 → 子目录包裹块 → 文件。
 *
 * 子目录由**最长公共目录**算出（不读配置前缀），最多两级，避免越套越窄。
 */

import type { ApiState } from '../drivers/api-types';

import { fileEdgeDrafts, mergeFileEdges } from './edges';
import {
  EMPTY_META,
  ROOT_BLOCK_ID,
  addedFiles,
  changedFiles,
  commonDir,
  compareIds,
  containerSignal,
  dirNodeId,
  dirNodeLabel,
  fileAlertCounts,
  fileNode,
  subdirOf,
} from './grouping';
import type { GraphModel, GraphNode, GraphOptions } from './model';
import { ghostFiles, ghostNode } from './proposal-overlay';

export function buildFileScope(
  state: ApiState,
  files: readonly string[],
  scopeLabel: string,
  containers: 'dir-only' | 'layer-and-dir',
  options: GraphOptions,
): GraphModel {
  const counters = fileAlertCounts(state);
  const touched = { added: addedFiles(state), changed: changedFiles(state) };
  const fileIndex = new Map(state.snapshot.files.map((file) => [file.path, file]));
  const allowed = new Set(files);

  const base = commonDir(files);
  const layerName = scopeLabel;
  const layerContainerId = `layer:${layerName}`;

  const nodes: GraphNode[] = [];
  const buckets = new Map<string, string[]>();
  for (const path of files) {
    const subdir = subdirOf(path, base);
    const key = dirNodeId(layerName, subdir);
    const bucket = buckets.get(key);
    if (bucket === undefined) buckets.set(key, [path]);
    else bucket.push(path);
  }

  let layerContainer: GraphNode | null = null;
  const dirNodes: GraphNode[] = [];

  for (const [dirId, members] of [...buckets.entries()].sort((a, b) => compareIds({ id: a[0] }, { id: b[0] }))) {
    const subdir = dirId.replace(`dir:${layerName}/`, '');
    const isRoot = subdir === ROOT_BLOCK_ID;
    // ALL 视图里层根散文件直接挂到层容器上，少一层套娃；L2 里给它们一个"（层根）"块。
    const parentForFiles =
      isRoot && containers === 'layer-and-dir'
        ? layerContainerId
        : dirId;

    if (!(isRoot && containers === 'layer-and-dir')) {
      const preview = members.map((path) =>
        fileNode(state, path, parentForFiles, counters, touched, fileIndex),
      );
      dirNodes.push({
        id: dirId,
        label: dirNodeLabel(isRoot ? null : subdir),
        kind: 'dir',
        parent: containers === 'layer-and-dir' ? layerContainerId : null,
        signal: containerSignal(preview),
        meta: {
          ...EMPTY_META(),
          files: members.length,
          red: preview.reduce((sum, node) => sum + node.meta.red, 0),
          amber: preview.reduce((sum, node) => sum + node.meta.amber, 0),
          added: preview.some((node) => node.meta.added),
          changed: preview.some((node) => node.meta.changed),
        },
      });
    }

    for (const path of members) {
      nodes.push(fileNode(state, path, parentForFiles, counters, touched, fileIndex));
    }
  }

  // 拟删幽灵节点：虚拟快照里已经没有它了，但预演时必须看见"这层少了什么"。
  // 父容器只在**已存在**的里面挑（挂到不存在的 parent 上 Cytoscape 会直接丢节点）。
  const dirIds = new Set(dirNodes.map((node) => node.id));
  const rootDirId = dirNodeId(layerName, null);
  for (const ghost of ghostFiles(state)) {
    if (containers === 'dir-only' && ghost.layer !== layerName) continue;
    const subdir = subdirOf(ghost.path, base);
    const candidate = dirNodeId(layerName, subdir);
    const parent = dirIds.has(candidate)
      ? candidate
      : dirIds.has(rootDirId)
        ? rootDirId
        : containers === 'layer-and-dir'
          ? `layer:${layerName}`
          : null;
    nodes.push(ghostNode(state, ghost, parent));
  }

  if (containers === 'layer-and-dir') {
    layerContainer = {
      id: layerContainerId,
      label: `${layerName} · ${files.length} 文件`,
      kind: 'layer',
      parent: null,
      signal: containerSignal([...dirNodes, ...nodes]),
      meta: {
        ...EMPTY_META(),
        files: files.length,
        red: [...dirNodes, ...nodes].reduce((sum, node) => sum + node.meta.red, 0),
        amber: [...dirNodes, ...nodes].reduce((sum, node) => sum + node.meta.amber, 0),
        added: [...dirNodes, ...nodes].some((node) => node.meta.added),
        changed: [...dirNodes, ...nodes].some((node) => node.meta.changed),
      },
    };
    if (layerContainer.meta.red > 0) layerContainer = { ...layerContainer, signal: 'red' };
  }

  const allContainers = [...(layerContainer === null ? [] : [layerContainer]), ...dirNodes];
  const keep = new Set([...allContainers, ...nodes].map((node) => node.id));

  const edges = mergeFileEdges(fileEdgeDrafts(state, allowed, options.includeTypeOnly), options.includeTypeOnly)
    .filter((edge) => keep.has(edge.source) && keep.has(edge.target));

  // onlyChanged：保留有信号的叶子、它们的祖先容器，以及两端都在的边。
  // 拟修改节点例外：预演时"拟删"本身没有 signal，但它是这一屏最该被看见的东西。
  const finalNodes = options.onlyChanged
    ? (() => {
        const visible = new Set<string>();
        for (const node of nodes) {
          if (node.signal !== 'normal' || node.planStatus !== undefined) visible.add(node.id);
        }
        const result: GraphNode[] = [];
        let parentId: string | null = null;
        for (const node of nodes) {
          if (!visible.has(node.id)) continue;
          result.push(node);
          parentId = node.parent;
          // 把祖先容器一并放进来（否则 Cytoscape 会因为找不到 parent 直接丢节点）
          while (parentId !== null) {
            const parent = allContainers.find((item) => item.id === parentId);
            if (parent === undefined) break;
            if (!result.some((item) => item.id === parent.id)) result.push(parent);
            parentId = parent.parent;
          }
        }
        return result;
      })()
    : [...allContainers, ...nodes];

  const keptIds = new Set(finalNodes.map((node) => node.id));
  return {
    level: containers === 'layer-and-dir' ? 'ALL' : 'L2',
    title:
      containers === 'layer-and-dir'
        ? `全景 · ${nodes.length} / ${state.snapshot.files.length} 文件`
        : `${layerName} · ${nodes.length} / ${files.length} 文件`,
    nodes: finalNodes.sort((a, b) => {
      // 父节点必须先于子节点加入 Cytoscape
      const depth = (id: string | null): number => (id === null ? 0 : id.startsWith('layer:') ? 1 : 2);
      return depth(a.parent) - depth(b.parent) || compareIds(a, b);
    }),
    edges: edges.filter((edge) => keptIds.has(edge.source) && keptIds.has(edge.target)),
  };
}

export function buildFileGraph(
  state: ApiState,
  layerName: string,
  options: GraphOptions,
): GraphModel {
  const layer = state.projection.layers.find((item) => item.name === layerName);
  if (layer === undefined) return { level: 'L2', title: layerName, nodes: [], edges: [] };
  return buildFileScope(state, layer.files, layerName, 'dir-only', options);
}

/**
 * 全景文件图：全部文件 + 全部内部依赖（含跨层），外层是层包裹块、内层是子目录包裹块。
 *
 * 存在的理由很具体：L1 只告诉你"ui 层和 session 层之间有条红线"，
 * 但排查时你需要知道**是哪个文件的哪一行**连过去的。这一层就是那个答案。
 */