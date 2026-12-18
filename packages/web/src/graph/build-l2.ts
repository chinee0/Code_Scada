/**
 * L2 单层文件子图：从全局展示树裁出该层文件的子树 → 子目录包裹块 → 文件。
 *
 * 规则层只负责"选哪些文件"与颜色/告警；层级不再从层根用 commonDir/subdirOf 重算。
 */

import type { ApiState } from '../drivers/api-types';

import { fileEdgeDrafts, mergeFileEdges } from './edges';
import {
  displayParentFor,
  includedDisplayIds,
  makeDisplayContainers,
  retainVisibleNodes,
  sortGraphNodesByHierarchy,
} from './display';
import { addedFiles, changedFiles, fileAlertCounts, fileNode } from './grouping';
import type { GraphModel, GraphNode, GraphOptions } from './model';
import { ghostFiles, ghostNode } from './proposal-overlay';

export function buildFileScope(
  state: ApiState,
  files: readonly string[],
  scopeLabel: string,
  _containers: 'dir-only' | 'layer-and-dir',
  options: GraphOptions,
): GraphModel {
  const counters = fileAlertCounts(state);
  const touched = { added: addedFiles(state), changed: changedFiles(state) };
  const fileIndex = new Map(state.snapshot.files.map((file) => [file.path, file]));
  const tree = state.projection.display;

  const nodes: GraphNode[] = [];
  for (const path of files) {
    const parent = displayParentFor(tree, path);
    nodes.push(fileNode(state, path, parent, counters, touched, fileIndex));
  }
  const included = includedDisplayIds(tree, nodes.map((node) => node.parent));
  const containers = makeDisplayContainers(tree, included, nodes);

  // 拟删幽灵节点：只回挂到本层文件已经撑开的展示容器；目录已空则挂最近祖先。
  for (const ghost of ghostFiles(state)) {
    if (ghost.layer !== scopeLabel) continue;
    nodes.push(ghostNode(state, ghost, displayParentFor(tree, ghost.path, included)));
  }

  const allNodes = [...containers, ...nodes];
  let finalNodes = sortGraphNodesByHierarchy(allNodes);
  if (options.onlyChanged) {
    const visible = new Set<string>();
    for (const node of nodes) {
      if (node.signal !== 'normal' || node.planStatus !== undefined) visible.add(node.id);
    }
    finalNodes = retainVisibleNodes(allNodes, visible);
  }

  const kept = new Set(finalNodes.map((node) => node.id));
  const allowed = new Set(files);
  const edges = mergeFileEdges(
    fileEdgeDrafts(state, allowed, options.includeTypeOnly),
    options.includeTypeOnly,
  ).filter((edge) => kept.has(edge.source) && kept.has(edge.target));

  return {
    level: 'L2',
    title: `${scopeLabel} · ${nodes.length} / ${files.length} 文件`,
    nodes: finalNodes,
    edges,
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
