/**
 * 环检测：强连通分量 + 文件级/层间环的识别。
 *
 * 从 `alert.ts` 拆出来的理由有两条：
 * 1. `alert.ts` 里塞着一个 80 行的迭代 Tarjan，把规则判定主干淹了；
 * 2. Tarjan 是**图算法**，与"跨层规则/文件种类"完全是两件事，混在一起改一处得读两百行。
 *
 * 这里只产出"发现了哪些环"，**不构造 Alert**——告警的措辞属于 `alert.ts`。
 */

import { compareStrings } from '../model/canonical.js';

/** 一条被识别出的环。`scope` 区分文件级与层间。 */
export interface DetectedCycle {
  readonly scope: 'file' | 'layer';
  /** 升序成员（文件路径或层名）。 */
  readonly members: readonly string[];
  /** 自引用环的具体行号；其余环没有单一目标行。 */
  readonly line: number | null;
  readonly from: string;
  readonly to: string;
  readonly layerFrom: string | null;
  readonly layerTo: string | null;
}

/**
 * 返回所有强连通分量（size > 1），每个分量成员升序。
 * 自环（a → a）不构成 size>1 的分量，由 `detectCycles` 单独处理。
 */
export function findStronglyConnectedComponents(
  nodes: readonly string[],
  edges: ReadonlyArray<readonly [string, string]>,
): string[][] {
  const adjacency = new Map<string, string[]>();
  for (const node of nodes) adjacency.set(node, []);
  for (const [from, to] of edges) {
    const list = adjacency.get(from);
    if (list === undefined) continue;
    list.push(to);
  }
  for (const list of adjacency.values()) {
    list.sort(compareStrings);
  }

  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const components: string[][] = [];
  let counter = 0;

  for (const root of [...nodes].sort(compareStrings)) {
    if (index.has(root)) continue;

    index.set(root, counter);
    low.set(root, counter);
    counter += 1;
    stack.push(root);
    onStack.add(root);

    const frames: { node: string; child: number }[] = [{ node: root, child: 0 }];

    while (frames.length > 0) {
      const frame = frames[frames.length - 1]!;
      const neighbors = adjacency.get(frame.node) ?? [];

      if (frame.child < neighbors.length) {
        const next = neighbors[frame.child]!;
        frame.child += 1;

        if (!index.has(next)) {
          index.set(next, counter);
          low.set(next, counter);
          counter += 1;
          stack.push(next);
          onStack.add(next);
          frames.push({ node: next, child: 0 });
        } else if (onStack.has(next)) {
          const current = low.get(frame.node)!;
          const candidate = index.get(next)!;
          low.set(frame.node, Math.min(current, candidate));
        }
        continue;
      }

      frames.pop();
      const finished = frame.node;
      if (frames.length > 0) {
        const parent = frames[frames.length - 1]!;
        low.set(parent.node, Math.min(low.get(parent.node)!, low.get(finished)!));
      }
      if (low.get(finished) === index.get(finished)) {
        const component: string[] = [];
        for (;;) {
          const member = stack.pop();
          if (member === undefined) break;
          onStack.delete(member);
          component.push(member);
          if (member === finished) break;
        }
        components.push(component.sort(compareStrings));
      }
    }
  }

  return components.filter((component) => component.length > 1);
}

/** 一条运行时依赖（只保留字段，避免把整个 SnapshotEdge 拖进来）。 */
export interface RuntimeEdge {
  readonly from: string;
  readonly to: string;
  readonly line: number;
}

export interface CycleInput {
  readonly nodes: readonly string[];
  readonly runtimeEdges: readonly RuntimeEdge[];
  readonly layerNames: readonly string[];
  readonly layerOf: (path: string) => string | null;
}

/**
 * 识别运行时环：
 * - 文件级自引用（a → a）；
 * - 文件级强连通分量（size > 1）；
 * - 层间环（只统计涉及 ≥2 个层的，避免与文件级环重复刷屏）。
 */
export function detectCycles(input: CycleInput): DetectedCycle[] {
  const { nodes, runtimeEdges, layerNames, layerOf } = input;
  const cycles: DetectedCycle[] = [];

  for (const edge of runtimeEdges) {
    if (edge.from !== edge.to) continue;
    const layer = layerOf(edge.from);
    cycles.push({
      scope: 'file',
      members: [edge.from],
      line: edge.line,
      from: edge.from,
      to: edge.to,
      layerFrom: layer,
      layerTo: layer,
    });
  }

  const fileComponents = findStronglyConnectedComponents(
    nodes,
    runtimeEdges.map((edge) => [edge.from, edge.to] as const),
  );
  for (const members of fileComponents) {
    const first = members[0]!;
    const last = members[members.length - 1]!;
    cycles.push({
      scope: 'file',
      members,
      line: null,
      from: first,
      to: last,
      layerFrom: layerOf(first),
      layerTo: layerOf(last),
    });
  }

  const layerPairs: Array<readonly [string, string]> = [];
  for (const edge of runtimeEdges) {
    const fromLayer = layerOf(edge.from);
    const toLayer = layerOf(edge.to);
    if (fromLayer === null || toLayer === null || fromLayer === toLayer) continue;
    layerPairs.push([fromLayer, toLayer]);
  }
  for (const members of findStronglyConnectedComponents(layerNames, layerPairs)) {
    cycles.push({
      scope: 'layer',
      members,
      line: null,
      from: members[0]!,
      to: members[members.length - 1]!,
      layerFrom: members[0]!,
      layerTo: members[members.length - 1]!,
    });
  }

  return cycles;
}
