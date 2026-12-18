/**
 * LayerProjector —— 运行期归层。
 *
 * **层不是代码事实**，所以它绝不写进 `Snapshot`（SPEC §3.1）。改一次 `scada.yaml`
 * 只影响投影，不会让全仓库历史快照失效。
 *
 * 两种模式：
 * - **配置模式**：`scada.yaml` 给了 `layers`，按最长目录前缀匹配；没命中的内部文件进 `_unlayered`。
 * - **零配置模式**：按目录推导 1~2 级层。规则必须确定，且要在一眼看上去合理：
 *   若全仓库只有一个顶层目录 T 且 T 下有多于一个二级目录，就取 `T/二级目录` 作为层；
 *   否则直接取顶层目录名。仓库根下的散文件归 `_root`。
 */

import { compareStrings } from '../model/canonical.js';
import type {
  DisplayTreeOptions,
  LayerEdgeAggregate,
  LayerProjection,
  ProjectedLayer,
  ResolvedConfig,
  Snapshot,
} from '../model/types.js';
import { buildDisplayTree } from './display-tree.js';

/** 未命中任何配置层的内部文件。 */
export const UNLAYERED = '_unlayered';
/** 零配置模式下，位于取样根第一层的散文件。 */
export const ROOT_LAYER = '_root';

function normalizePrefix(prefix: string): string {
  return prefix.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
}

function matchesPrefix(path: string, prefix: string): boolean {
  return path === prefix || path.startsWith(`${prefix}/`);
}

interface Matcher {
  readonly layer: string;
  readonly prefixes: readonly string[];
}

function buildMatchers(config: ResolvedConfig | null): readonly Matcher[] | null {
  if (config === null || config.layers === null) return null;
  const matchers: Matcher[] = [];
  // 层名排序，保证"长度相同前缀"时也能取到确定的一个（生成顺序不影响结果）。
  const names = Object.keys(config.layers).sort(compareStrings);
  for (const name of names) {
    const prefixes = (config.layers[name] ?? []).map(normalizePrefix).filter((p) => p !== '');
    matchers.push({ layer: name, prefixes });
  }
  return matchers;
}

function longestPrefixLayer(path: string, matchers: readonly Matcher[]): string | null {
  let best: { layer: string; length: number } | null = null;
  for (const matcher of matchers) {
    for (const prefix of matcher.prefixes) {
      if (!matchesPrefix(path, prefix)) continue;
      if (best === null || prefix.length > best.length) {
        best = { layer: matcher.layer, length: prefix.length };
      }
    }
  }
  return best === null ? null : best.layer;
}

/** 零配置推导：先算全局形状，再给每个文件定层。 */
function deriveZeroConfigLayers(paths: readonly string[]): (path: string) => string {
  const nonRootOuter = new Set<string>();
  let rootLevelCount = 0;
  for (const path of paths) {
    const segments = path.split('/');
    if (segments.length === 1) {
      rootLevelCount += 1;
      continue;
    }
    const outer = segments[0];
    if (outer !== undefined) nonRootOuter.add(outer);
  }

  // 只有一个顶层目录时才值得下钻二级；否则顶层目录本身就是层。
  if (nonRootOuter.size === 1) {
    const outer = [...nonRootOuter][0];
    if (outer !== undefined) {
      const second = new Set<string>();
      for (const path of paths) {
        const segments = path.split('/');
        if (segments.length >= 3) {
          const inner = segments[1];
          if (inner !== undefined) second.add(inner);
        }
      }
      if (second.size >= 2) {
        return (path: string): string => {
          const segments = path.split('/');
          const first = segments[0];
          if (segments.length === 1 || first === undefined) return ROOT_LAYER;
          const inner = segments[1];
          if (segments.length === 2 || inner === undefined) return first;
          return `${first}/${inner}`;
        };
      }
      return (path: string): string => {
        const segments = path.split('/');
        const first = segments[0];
        if (segments.length === 1 || first === undefined) return ROOT_LAYER;
        return first;
      };
    }
  }

  return (path: string): string => {
    const segments = path.split('/');
    const first = segments[0];
    if (segments.length === 1 || first === undefined) return ROOT_LAYER;
    return first;
  };
}

/**
 * 投影。
 *
 * 只聚合 `targetKind === 'internal' && confidence === 'certain'` 的边：
 * `maybe` 边的目标本身就不确定，把它算进 L1 的依赖数会让人对着一个假数字做决策。
 */
export function projectLayers(
  snapshot: Snapshot,
  config: ResolvedConfig | null = null,
  options: DisplayTreeOptions = {},
): LayerProjection {
  const paths = snapshot.files.map((file) => file.path);
  const matchers = buildMatchers(config);
  const zeroConfig = deriveZeroConfigLayers(paths);

  const fileLayer: Record<string, string> = {};
  for (const path of paths) {
    const matched = matchers === null ? null : longestPrefixLayer(path, matchers);
    fileLayer[path] = matched ?? (matchers === null ? zeroConfig(path) : UNLAYERED);
  }

  const layerFiles = new Map<string, string[]>();
  const locByLayer = new Map<string, number>();
  const declByLayer = new Map<string, number>();
  for (const file of snapshot.files) {
    const layer = fileLayer[file.path] ?? UNLAYERED;
    const bucket = layerFiles.get(layer);
    if (bucket === undefined) layerFiles.set(layer, [file.path]);
    else bucket.push(file.path);
    locByLayer.set(layer, (locByLayer.get(layer) ?? 0) + file.loc);
    declByLayer.set(layer, (declByLayer.get(layer) ?? 0) + file.topLevelDecls.length);
  }

  const edgeOut = new Map<string, number>();
  const edgeIn = new Map<string, number>();
  const aggregate = new Map<string, { total: number; runtime: number; typeOnly: number }>();

  for (const edge of snapshot.edges) {
    if (edge.targetKind !== 'internal' || edge.confidence !== 'certain') continue;
    const fromLayer = fileLayer[edge.from];
    const toLayer = fileLayer[edge.to];
    if (fromLayer === undefined || toLayer === undefined) continue;

    edgeOut.set(fromLayer, (edgeOut.get(fromLayer) ?? 0) + 1);
    edgeIn.set(toLayer, (edgeIn.get(toLayer) ?? 0) + 1);

    const key = `${fromLayer}\u0000${toLayer}`;
    const slot = aggregate.get(key);
    if (slot === undefined) {
      aggregate.set(key, {
        total: 1,
        runtime: edge.typeOnly ? 0 : 1,
        typeOnly: edge.typeOnly ? 1 : 0,
      });
    } else {
      slot.total += 1;
      if (edge.typeOnly) slot.typeOnly += 1;
      else slot.runtime += 1;
    }
  }

  const names = [...layerFiles.keys()].sort(compareStrings);
  const layers: ProjectedLayer[] = names.map((name) => ({
    name,
    files: [...(layerFiles.get(name) ?? [])].sort(compareStrings),
    loc: locByLayer.get(name) ?? 0,
    declCount: declByLayer.get(name) ?? 0,
    edgeOut: edgeOut.get(name) ?? 0,
    edgeIn: edgeIn.get(name) ?? 0,
  }));

  const layerEdges: LayerEdgeAggregate[] = [...aggregate.entries()]
    .map(([key, value]) => {
      const separator = key.indexOf('\u0000');
      return {
        from: key.slice(0, separator),
        to: key.slice(separator + 1),
        total: value.total,
        runtime: value.runtime,
        typeOnly: value.typeOnly,
      };
    })
    .sort((a, b) => compareStrings(a.from, b.from) || compareStrings(a.to, b.to));

  const sortedFileLayer: Record<string, string> = {};
  for (const path of [...paths].sort(compareStrings)) {
    const layer = fileLayer[path];
    if (layer !== undefined) sortedFileLayer[path] = layer;
  }

  const displayOptions: DisplayTreeOptions = options.display !== undefined
    ? options
    : { ...options, display: config?.display ?? null };
  const display = buildDisplayTree(snapshot, sortedFileLayer, displayOptions);
  return { names, fileLayer: sortedFileLayer, layers, layerEdges, display };
}
