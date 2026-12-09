/**
 * L1 层间态势（默认首屏）：只画层，不画文件。
 *
 * 首屏必须能在 5 秒内看懂"哪一层和哪一层之间有线、哪条线红了"，
 * 所以这一层刻意不展开文件——展开是 L2/ALL 的事。
 */

import type { ApiState } from '../drivers/api-types';

import { addedFiles, changedFiles, compareIds, layerAlertCounts, signalFor } from './grouping';
import type { GraphEdge, GraphModel, GraphNode, GraphOptions } from './model';

/* ------------------------------------------------------------------ */
/* L1                                                                  */
/* ------------------------------------------------------------------ */

export function buildLayerGraph(state: ApiState, options: GraphOptions): GraphModel {
  const { red, amber } = layerAlertCounts(state);
  const changed = changedFiles(state);
  const added = addedFiles(state);

  const layerOf = new Map<string, string>();
  for (const file of state.snapshot.files) {
    const layer = state.projection.fileLayer[file.path];
    if (layer !== undefined) layerOf.set(file.path, layer);
  }

  const touchedAdded = new Set<string>();
  const touchedChanged = new Set<string>();
  for (const path of added) {
    const layer = layerOf.get(path);
    if (layer !== undefined) touchedAdded.add(layer);
  }
  for (const path of changed) {
    const layer = layerOf.get(path);
    if (layer !== undefined) touchedChanged.add(layer);
  }

  let nodes: GraphNode[] = state.projection.layers.map((layer) => {
    const redCount = red.get(layer.name) ?? 0;
    const amberCount = amber.get(layer.name) ?? 0;
    const label = `${layer.name} · ${layer.files.length} 文件${redCount > 0 ? ` · ${redCount} 红` : ''}`;
    return {
      id: `layer:${layer.name}`,
      label,
      kind: 'layer' as const,
      parent: null,
      signal: signalFor({
        red: redCount,
        added: touchedAdded.has(layer.name),
        changed: touchedChanged.has(layer.name),
        amber: amberCount,
      }),
      meta: {
        files: layer.files.length,
        loc: layer.loc,
        decls: layer.declCount,
        edgeOut: layer.edgeOut,
        edgeIn: layer.edgeIn,
        red: redCount,
        amber: amberCount,
        added: touchedAdded.has(layer.name),
        changed: touchedChanged.has(layer.name),
        entry: false,
      },
    };
  });

  if (options.onlyChanged) nodes = nodes.filter((node) => node.signal !== 'normal');

  const keep = new Set(nodes.map((node) => node.id));
  const edges: GraphEdge[] = state.projection.layerEdges
    .map((edge) => {
      // L1 只画**跨层**依赖。同层内部边（`from === to`）在右侧面板与 L2 子图里看，
      // 挂到每个健康层头顶就是一圈没意义的自环——既占地方，又让人以为出了问题。
      if (edge.from === edge.to) return null;

      let edgeRed = 0;
      let edgeAmber = 0;
      for (const alert of state.alerts) {
        if (alert.layerFrom !== edge.from || alert.layerTo !== edge.to) continue;
        if (alert.severity === 'red') edgeRed += 1;
        else edgeAmber += 1;
      }
      const isChanged = state.delta.edgesAdded.some(
        (item) => item.fromLayer === edge.from && item.toLayer === edge.to,
      );
      // L1 的聚合边不分 type-only（聚合层面区分没有意义），总数就是全部。
      if (!options.includeTypeOnly && edge.runtime === 0) return null;
      return {
        id: `edge:${edge.from}->${edge.to}`,
        source: `layer:${edge.from}`,
        target: `layer:${edge.to}`,
        signal: signalFor({ red: edgeRed, added: false, changed: isChanged, amber: edgeAmber }),
        label: `${edge.total}${edgeRed > 0 ? ` · 红${edgeRed}` : ''}`,
        total: edge.total,
        runtime: edge.runtime,
        typeOnly: edge.typeOnly,
      };
    })
    .filter((edge): edge is GraphEdge => edge !== null && keep.has(edge.source) && keep.has(edge.target))
    .sort(compareIds);

  return {
    level: 'L1',
    title: `层间态势 · ${nodes.length} 层`,
    nodes: nodes.sort(compareIds),
    edges,
  };
}
