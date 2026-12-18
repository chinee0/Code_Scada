/**
 * 分块与信号判定：谁能当包裹块、节点该亮什么颜色。
 *
 * 全部是**纯函数**，不认识视图，也不认识 Cytoscape——`build-*` 三个视图共用这里。
 */

import type { ApiState, Signal } from '../drivers/api-types';

import type { GraphNode, GraphNodeMeta } from './model';
import { planLabel, planStatusOf } from './proposal-overlay';

export function signalFor(flags: {
  readonly red: number;
  readonly added: boolean;
  readonly changed: boolean;
  readonly amber: number;
}): Signal {
  if (flags.red > 0) return 'red';
  if (flags.added) return 'added';
  if (flags.changed) return 'changed';
  if (flags.amber > 0) return 'amber';
  return 'normal';
}

export function compareIds(a: { id: string }, b: { id: string }): number {
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export const EMPTY_META = (): GraphNodeMeta => ({
  red: 0,
  amber: 0,
  added: false,
  changed: false,
  entry: false,
});

export function changedFiles(state: ApiState): Set<string> {
  return new Set<string>(state.delta.files.changed);
}

export function addedFiles(state: ApiState): Set<string> {
  return new Set<string>(state.delta.files.added);
}

export const ENTRY_RE = /(^|\/)(index\.[cm]?[jt]sx?|main\.[cm]?[jt]sx?|App\.tsx|app\.tsx|__init__\.py|__main__\.py|main\.py)$/;

export function fileAlertCounts(state: ApiState): {
  readonly red: ReadonlyMap<string, number>;
  readonly amber: ReadonlyMap<string, number>;
} {
  const red = new Map<string, number>();
  const amber = new Map<string, number>();
  const bump = (target: Map<string, number>, key: string): void => {
    target.set(key, (target.get(key) ?? 0) + 1);
  };
  for (const alert of state.alerts) {
    const bucket = alert.severity === 'red' ? red : amber;
    for (const path of [alert.from, alert.to ?? '', ...(alert.members ?? [])]) {
      if (path !== '') bump(bucket, path);
    }
  }
  return { red, amber };
}

export function layerAlertCounts(state: ApiState): {
  readonly red: ReadonlyMap<string, number>;
  readonly amber: ReadonlyMap<string, number>;
} {
  const red = new Map<string, number>();
  const amber = new Map<string, number>();
  const bump = (target: Map<string, number>, key: string): void => {
    target.set(key, (target.get(key) ?? 0) + 1);
  };
  for (const alert of state.alerts) {
    const layer = alert.layerFrom ?? state.projection.fileLayer[alert.from] ?? null;
    if (layer === null) continue;
    bump(alert.severity === 'red' ? red : amber, layer);
    // 跨层告警两端都算：运维需要一眼看到"这条线的两头都脏了"。
    if (alert.layerTo !== null && alert.layerTo !== layer) {
      bump(alert.severity === 'red' ? red : amber, alert.layerTo);
    }
  }
  return { red, amber };
}

export function fileNode(
  state: ApiState,
  path: string,
  parent: string | null,
  counters: { readonly red: ReadonlyMap<string, number>; readonly amber: ReadonlyMap<string, number> },
  touched: { readonly added: ReadonlySet<string>; readonly changed: ReadonlySet<string> },
  fileIndex: ReadonlyMap<string, ApiState['snapshot']['files'][number]>,
): GraphNode {
  const info = fileIndex.get(path);
  const redCount = counters.red.get(path) ?? 0;
  const amberCount = counters.amber.get(path) ?? 0;
  const isAdded = touched.added.has(path);
  const isChanged = touched.changed.has(path);
  const name = path.slice(path.lastIndexOf('/') + 1);
  // 拟修改优先改写标签：`+ x.ts / 拟增` 比 "x.ts / 12 行" 更能说明"这个文件会怎样变"。
  const plan = planStatusOf(state, path);
  const label =
    plan !== null
      ? planLabel(name, plan)
      : info === undefined || info.loc === 0
        ? name
        : `${name}\n${info.loc} 行`;
  return {
    id: `file:${path}`,
    label,
    kind: 'file',
    parent,
    signal: signalFor({ red: redCount, added: isAdded, changed: isChanged, amber: amberCount }),
    ...(plan === null ? {} : { planStatus: plan }),
    meta: {
      loc: info?.loc ?? 0,
      decls: info?.topLevelDecls.length ?? 0,
      red: redCount,
      amber: amberCount,
      added: isAdded,
      changed: isChanged,
      entry: ENTRY_RE.test(path),
    },
  };
}

export function containerSignal(nodes: readonly GraphNode[]): Signal {
  const red = nodes.reduce((sum, node) => sum + node.meta.red, 0);
  const amber = nodes.reduce((sum, node) => sum + node.meta.amber, 0);
  return signalFor({
    red,
    added: nodes.some((node) => node.meta.added),
    changed: nodes.some((node) => node.meta.changed),
    amber,
  });
}
