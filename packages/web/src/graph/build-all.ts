/**
 * ALL 全景文件图：展示目录树 → 子目录包裹块 → 文件（含跨层依赖边）。
 *
 * 容器层级只读 `projection.display`；规则层只通过 fileLayer 继续给文件判红/着色，
 * 不再兼任顶层容器。存在的理由不变：L1 告诉你哪层违规，ALL 告诉你是哪个文件连过去。
 */

import type { ApiState } from '../drivers/api-types';

import { fileEdgeDrafts, mergeFileEdges } from './edges';
import {
  displayParentFor,
  makeDisplayContainers,
  retainVisibleNodes,
  sortGraphNodesByHierarchy,
} from './display';
import { addedFiles, changedFiles, fileAlertCounts, fileNode } from './grouping';
import type { GraphModel, GraphNode, GraphOptions } from './model';
import { ghostFiles, ghostNode } from './proposal-overlay';

export function buildAllFilesGraph(state: ApiState, options: GraphOptions): GraphModel {
  const counters = fileAlertCounts(state);
  const touched = { added: addedFiles(state), changed: changedFiles(state) };
  const fileIndex = new Map(state.snapshot.files.map((file) => [file.path, file]));
  const tree = state.projection.display;

  const files: GraphNode[] = [];
  for (const file of state.snapshot.files) {
    const parent = displayParentFor(tree, file.path);
    files.push(fileNode(state, file.path, parent, counters, touched, fileIndex));
  }
  const included = new Set(
    tree.nodes.filter((node) => node.id !== tree.root).map((node) => node.id),
  );
  const containers = makeDisplayContainers(tree, included, files);

  // 拟删幽灵文件：同样挂回展示树中最近的已存在父容器（不伪造层容器）。
  for (const ghost of ghostFiles(state)) {
    const parent = displayParentFor(tree, ghost.path);
    files.push(ghostNode(state, ghost, parent));
  }

  const allNodes = [...containers, ...files];
  let finalNodes = sortGraphNodesByHierarchy(allNodes);
  if (options.onlyChanged) {
    const visible = new Set<string>();
    for (const node of files) {
      if (node.signal !== 'normal' || node.planStatus !== undefined) visible.add(node.id);
    }
    finalNodes = retainVisibleNodes(allNodes, visible);
  }

  const kept = new Set(finalNodes.map((node) => node.id));
  const all = new Set(state.snapshot.files.map((file) => file.path));
  const edges = mergeFileEdges(
    fileEdgeDrafts(state, all, options.includeTypeOnly),
    options.includeTypeOnly,
  ).filter((edge) => kept.has(edge.source) && kept.has(edge.target));

  return {
    level: 'ALL',
    title: `全景 · ${finalNodes.filter((node) => node.kind === 'file').length} / ${state.snapshot.files.length} 文件`,
    nodes: finalNodes,
    edges,
  };
}
