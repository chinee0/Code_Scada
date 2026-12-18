/**
 * L1 层间态势（默认首屏）：嵌套目录展示组 + 细粒度规则层节点。
 *
 * 规则层继续逐层保留并画 layerEdges / 告警计数；parent 由 projection.display.layerAnchor
 * 决定，绝不在视图里自行合并规则层或重算锚点。
 */

import type { ApiState } from '../drivers/api-types';

import {
  displayRenderParent,
  includedDisplayIds,
  makeDisplayContainers,
  retainVisibleNodes,
  sortGraphNodesByHierarchy,
} from './display';
import { addedFiles, changedFiles, compareIds, layerAlertCounts, signalFor } from './grouping';
import type { GraphEdge, GraphModel, GraphNode, GraphOptions } from './model';
import { layerEdgePlans, layerPlanStatus, layerPlans, planCountTotal } from './proposal-overlay';

export function buildLayerGraph(state: ApiState, options: GraphOptions): GraphModel {
  const { red, amber } = layerAlertCounts(state);
  const changed = changedFiles(state);
  const added = addedFiles(state);
  const plansByLayer = layerPlans(state);
  const pairPlans = layerEdgePlans(state);
  const tree = state.projection.display;
  const treeIds = new Set(tree.nodes.map((node) => node.id));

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

  const layerNodes: GraphNode[] = state.projection.layers.map((layer) => {
    const redCount = red.get(layer.name) ?? 0;
    const amberCount = amber.get(layer.name) ?? 0;
    const plans = plansByLayer.get(layer.name);
    const planCount = plans === undefined ? 0 : planCountTotal(plans);
    const planStatus = layerPlanStatus(plans);
    const label = `${layer.name} · ${layer.files.length} 文件${redCount > 0 ? ` · ${redCount} 红` : ''}${
      planCount > 0 ? ` · 拟${planCount}` : ''
    }`;
    const anchor = tree.layerAnchor[layer.name] ?? tree.root;
    const parent =
      anchor !== null && anchor !== undefined && treeIds.has(anchor)
        ? displayRenderParent(tree, anchor)
        : null;
    return {
      id: `layer:${layer.name}`,
      label,
      kind: 'layer' as const,
      parent,
      signal: signalFor({
        red: redCount,
        added: touchedAdded.has(layer.name),
        changed: touchedChanged.has(layer.name),
        amber: amberCount,
      }),
      ...(planStatus === undefined ? {} : { planStatus }),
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

  const included = includedDisplayIds(tree, layerNodes.map((node) => node.parent));
  const containers = makeDisplayContainers(tree, included, layerNodes);
  const allNodes = [...containers, ...layerNodes];
  let finalNodes = sortGraphNodesByHierarchy(allNodes);
  if (options.onlyChanged) {
    const visible = new Set<string>();
    for (const node of layerNodes) {
      if (node.signal !== 'normal') visible.add(node.id);
    }
    finalNodes = retainVisibleNodes(allNodes, visible);
  }

  const keptLayers = new Set(
    finalNodes.filter((node) => node.kind === 'layer').map((node) => node.id),
  );
  const edges: GraphEdge[] = state.projection.layerEdges
    .map((edge): GraphEdge | null => {
      // L1 只画跨层依赖；同层自环留给右侧面板与 L2。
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
      if (!options.includeTypeOnly && edge.runtime === 0) return null;
      const pair = pairPlans.get(`${edge.from}\u0000${edge.to}`);
      const planAdd = pair?.add ?? 0;
      const planRemove = pair?.remove ?? 0;
      const planSuffix = planAdd > 0 ? ` · +${planAdd} 拟` : planRemove > 0 ? ` · -${planRemove} 拟` : '';
      const planStatus = planAdd > 0 ? ('plan-add' as const) : planRemove > 0 ? ('plan-remove' as const) : null;
      return {
        id: `edge:${edge.from}->${edge.to}`,
        source: `layer:${edge.from}`,
        target: `layer:${edge.to}`,
        signal: signalFor({ red: edgeRed, added: planAdd > 0, changed: isChanged, amber: edgeAmber }),
        label: `${edge.total}${edgeRed > 0 ? ` · 红${edgeRed}` : ''}${planSuffix}`,
        total: edge.total,
        runtime: edge.runtime,
        typeOnly: edge.typeOnly,
        ...(planStatus === null ? {} : { planStatus }),
      };
    })
    .filter((edge): edge is GraphEdge => edge !== null && keptLayers.has(edge.source) && keptLayers.has(edge.target))
    .sort(compareIds);

  return {
    level: 'L1',
    title: `层间态势 · ${keptLayers.size} 层`,
    nodes: finalNodes,
    edges,
  };
}
