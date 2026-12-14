/**
 * ALL 全景文件图：层包裹块 → 子目录包裹块 → 文件（含跨层依赖边）。
 *
 * 存在的理由很具体：L1 只告诉你"ui 和 session 之间有红线"，
 * 排查时你需要知道**是哪个文件的哪一行**连过去的。这一层就是那个答案。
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
  fileAlertCounts,
  fileNode,
  subdirOf,
} from './grouping';
import type { GraphModel, GraphNode, GraphOptions } from './model';
import { ghostFiles, ghostNode } from './proposal-overlay';

export function buildAllFilesGraph(state: ApiState, options: GraphOptions): GraphModel {
  const counters = fileAlertCounts(state);
  const touched = { added: addedFiles(state), changed: changedFiles(state) };
  const fileIndex = new Map(state.snapshot.files.map((file) => [file.path, file]));

  const byLayer = new Map<string, string[]>();
  for (const file of state.snapshot.files) {
    const layer = state.projection.fileLayer[file.path] ?? '_unlayered';
    const bucket = byLayer.get(layer);
    if (bucket === undefined) byLayer.set(layer, [file.path]);
    else bucket.push(file.path);
  }

  const containers: GraphNode[] = [];
  const files: GraphNode[] = [];
  const baseByLayer = new Map<string, string>();

  for (const [layerName, members] of [...byLayer.entries()].sort((a, b) => compareIds({ id: a[0] }, { id: b[0] }))) {
    const layerContainerId = `layer:${layerName}`;
    const base = commonDir(members);
    baseByLayer.set(layerName, base);

    const dirs = new Map<string, string[]>();
    for (const path of members) {
      const subdir = subdirOf(path, base);
      const key = dirNodeId(layerName, subdir);
      const bucket = dirs.get(key);
      if (bucket === undefined) dirs.set(key, [path]);
      else bucket.push(path);
    }

    for (const [dirId, dirMembers] of [...dirs.entries()].sort((a, b) => compareIds({ id: a[0] }, { id: b[0] }))) {
      const isRoot = dirId.endsWith(ROOT_BLOCK_ID);
      for (const path of dirMembers) {
        files.push(
          fileNode(state, path, isRoot ? layerContainerId : dirId, counters, touched, fileIndex),
        );
      }
      if (isRoot) continue;
      const subdir = dirId.replace(`dir:${layerName}/`, '');
      const preview = files.filter((node) => node.parent === dirId);
      containers.push({
        id: dirId,
        label: subdir,
        kind: 'dir',
        parent: layerContainerId,
        signal: containerSignal(preview),
        meta: {
          ...EMPTY_META(),
          files: dirMembers.length,
          red: preview.reduce((sum, node) => sum + node.meta.red, 0),
          amber: preview.reduce((sum, node) => sum + node.meta.amber, 0),
          added: preview.some((node) => node.meta.added),
          changed: preview.some((node) => node.meta.changed),
        },
      });
    }

    const layerFiles = files.filter(
      (node) =>
        node.parent !== null &&
        (node.parent === layerContainerId || node.parent.startsWith(`dir:${layerName}/`)),
    );
    containers.push({
      id: layerContainerId,
      label: `${layerName} · ${members.length} 文件`,
      kind: 'layer',
      parent: null,
      signal: containerSignal(layerFiles),
      meta: {
        ...EMPTY_META(),
        files: members.length,
        red: layerFiles.reduce((sum, node) => sum + node.meta.red, 0),
        amber: layerFiles.reduce((sum, node) => sum + node.meta.amber, 0),
        added: layerFiles.some((node) => node.meta.added),
        changed: layerFiles.some((node) => node.meta.changed),
      },
    });
  }

  // 拟删幽灵节点：挂回原层的子目录块（拿不到就挂层块；层已经整个消失就补一个"拟删"层块）。
  const containerIds = new Set(containers.map((node) => node.id));
  for (const ghost of ghostFiles(state)) {
    const layerName = ghost.layer ?? '（拟删）';
    const layerContainerId = `layer:${layerName}`;
    if (!containerIds.has(layerContainerId)) {
      containers.push({
        id: layerContainerId,
        label: `${layerName} · 拟删`,
        kind: 'layer',
        parent: null,
        signal: 'normal',
        planStatus: 'plan-remove',
        meta: { ...EMPTY_META(), files: 0 },
      });
      containerIds.add(layerContainerId);
    }
    const subdir = subdirOf(ghost.path, baseByLayer.get(layerName) ?? '');
    const candidate = dirNodeId(layerName, subdir);
    const parent = containerIds.has(candidate) ? candidate : layerContainerId;
    files.push(ghostNode(state, ghost, parent));
  }

  const all = new Set(state.snapshot.files.map((file) => file.path));
  const edges = mergeFileEdges(fileEdgeDrafts(state, all, options.includeTypeOnly), options.includeTypeOnly);

  const allNodes = [...containers, ...files];
  let finalNodes = allNodes;
  if (options.onlyChanged) {
    const visible = new Set<string>();
    // 拟修改节点没有 signal，但预演时它是最该被看见的：不能被"仅看异变"吞掉。
    for (const node of files) {
      if (node.signal !== 'normal' || node.planStatus !== undefined) visible.add(node.id);
    }
    const result: GraphNode[] = [];
    for (const node of allNodes) {
      if (node.kind === 'file' && !visible.has(node.id)) continue;
      if (node.kind !== 'file') continue;
      result.push(node);
      let parentId = node.parent;
      while (parentId !== null) {
        const parent = containers.find((item) => item.id === parentId);
        if (parent === undefined) break;
        if (!result.some((item) => item.id === parent.id)) result.push(parent);
        parentId = parent.parent;
      }
    }
    finalNodes = result;
  }

  const kept = new Set(finalNodes.map((node) => node.id));
  return {
    level: 'ALL',
    title: `全景 · ${finalNodes.filter((node) => node.kind === 'file').length} / ${state.snapshot.files.length} 文件`,
    nodes: finalNodes.sort((a, b) => {
      const depth = (id: string | null): number => (id === null ? 0 : id.startsWith('layer:') ? 1 : 2);
      return depth(a.parent) - depth(b.parent) || compareIds(a, b);
    }),
    edges: edges.filter((edge) => kept.has(edge.source) && kept.has(edge.target)),
  };
}
