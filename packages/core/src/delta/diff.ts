/**
 * DiffEngine —— 语义化结构异变。
 *
 * **单向数据流**（用户 Step 1 契约 #3）：本模块**不做任何规则判定**。
 * 告警由 `AlertEngine` 各自算出 base / head 的 `Alert[]`，再作为入参传进来，
 * 这里只算差集。这样 `AlertEngine` 永远不必知道"两个版本"的存在，也不存在互相调用。
 *
 * 两条防坑设计（不这么做的话 diff 全是噪声，人会立刻不信这个工具）：
 * 1. **边的身份不含行号**：`(from, to, type, typeOnly)`。顶部插一行让所有 `import`
 *    行号 +1，不该被记成"删了一堆依赖又加了一堆"。
 * 2. **声明的身份不含行号**：`(kind, name)`。理由同上。
 */

import { compareStrings } from '../model/canonical.js';
import { ConfigError } from '../model/config.js';
import { alertKey, cycleKey, declKey, edgeKey } from '../model/keys.js';
import { buildEvents, renderSummary } from './summary.js';
import type {
  Alert,
  CycleChange,
  DeclChange,
  DeclKind,
  EdgeChange,
  LocSurge,
  LayerProjection,
  RefLabel,
  Snapshot,
  SnapshotEdge,
  SnapshotFile,
  StructuralDelta,
  StructuralEvent,
  TopLevelDecl,
} from '../model/types.js';

export interface LocSurgePolicy {
  /** 行数绝对增量达到它就报。默认 200。 */
  readonly absolute: number;
  /** 或：原文件不少于 minBase 行且至少翻 ratio 倍。默认 50 行 / 2 倍。 */
  readonly minBase: number;
  readonly ratio: number;
}

const DEFAULT_LOC_SURGE: LocSurgePolicy = { absolute: 200, minBase: 50, ratio: 2 };

export interface DiffOptions {
  readonly base: RefLabel;
  readonly head: RefLabel;
  /** `AlertEngine` 对 base 快照的结果。缺省视为无告警。 */
  readonly baseAlerts?: readonly Alert[];
  /** `AlertEngine` 对 head 快照的结果。缺省视为无告警。 */
  readonly headAlerts?: readonly Alert[];
  readonly baseProjection?: LayerProjection | null;
  readonly headProjection?: LayerProjection | null;
  readonly locSurge?: LocSurgePolicy;
}

function declSignature(file: SnapshotFile): string {
  return file.topLevelDecls
    .map(declKey)
    .sort(compareStrings)
    .join('\u0000');
}

function countBy<T>(items: readonly T[], keyOf: (item: T) => string): Map<string, number> {
  const counts = new Map<string, number>();
  for (const item of items) {
    const key = keyOf(item);
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return counts;
}

/** 多集差：按 key 计数，按原数组顺序取"多出来的那几次"。 */
function diffMultiset<T>(
  baseItems: readonly T[],
  headItems: readonly T[],
  keyOf: (item: T) => string,
): { added: T[]; removed: T[] } {
  const baseCounts = countBy(baseItems, keyOf);
  const headCounts = countBy(headItems, keyOf);

  const owedAdded = new Map<string, number>();
  for (const [key, count] of headCounts) {
    const surplus = count - (baseCounts.get(key) ?? 0);
    if (surplus > 0) owedAdded.set(key, surplus);
  }
  const added: T[] = [];
  for (const item of headItems) {
    const key = keyOf(item);
    const owed = owedAdded.get(key) ?? 0;
    if (owed <= 0) continue;
    owedAdded.set(key, owed - 1);
    added.push(item);
  }

  const owedRemoved = new Map<string, number>();
  for (const [key, count] of baseCounts) {
    const surplus = count - (headCounts.get(key) ?? 0);
    if (surplus > 0) owedRemoved.set(key, surplus);
  }
  const removed: T[] = [];
  for (const item of baseItems) {
    const key = keyOf(item);
    const owed = owedRemoved.get(key) ?? 0;
    if (owed <= 0) continue;
    owedRemoved.set(key, owed - 1);
    removed.push(item);
  }

  return { added, removed };
}

/** 每个文件的出边集合签名。用来判断"只改了 import 目标"这种改动。 */
function edgeSignatureByFile(edges: readonly SnapshotEdge[]): Map<string, string> {
  const buckets = new Map<string, string[]>();
  for (const edge of edges) {
    const key = `${edge.to}|${edge.type}|${edge.typeOnly ? '1' : '0'}`;
    const bucket = buckets.get(edge.from);
    if (bucket === undefined) buckets.set(edge.from, [key]);
    else bucket.push(key);
  }
  const signatures = new Map<string, string>();
  for (const [path, keys] of buckets) {
    signatures.set(path, keys.sort(compareStrings).join('\u0000'));
  }
  return signatures;
}

function layerOf(projection: LayerProjection | null | undefined, path: string): string | null {
  if (projection === null || projection === undefined) return null;
  return projection.fileLayer[path] ?? null;
}

function toEdgeChange(
  edge: SnapshotEdge,
  projection: LayerProjection | null | undefined,
): EdgeChange {
  return {
    from: edge.from,
    to: edge.to,
    typeOnly: edge.typeOnly,
    line: edge.line,
    fromLayer: layerOf(projection, edge.from),
    toLayer: layerOf(projection, edge.to),
  };
}

function cyclesOf(alerts: readonly Alert[]): CycleChange[] {
  const out: CycleChange[] = [];
  for (const alert of alerts) {
    if (alert.rule === 'fileCycle') {
      out.push({ scope: 'file', members: alert.members ?? [alert.from] });
    } else if (alert.rule === 'layerCycle') {
      out.push({ scope: 'layer', members: alert.members ?? [alert.from] });
    }
  }
  return out.sort((a, b) => compareStrings(cycleKey(a), cycleKey(b)));
}

/* ------------------------------------------------------------------ */
/* 摘要模板                                                            */
/* ------------------------------------------------------------------ */

export function diffSnapshots(
  base: Snapshot,
  head: Snapshot,
  options: DiffOptions,
): StructuralDelta {
  const policy = options.locSurge ?? DEFAULT_LOC_SURGE;
  if (policy.absolute <= 0 || policy.ratio <= 1 || policy.minBase < 0) {
    throw new ConfigError('locSurge 策略非法：absolute 需为正、ratio 需 >1');
  }

  const baseProjection = options.baseProjection ?? null;
  const headProjection = options.headProjection ?? null;
  const baseAlerts = options.baseAlerts ?? [];
  const headAlerts = options.headAlerts ?? [];

  const baseByPath = new Map(base.files.map((file) => [file.path, file]));
  const headByPath = new Map(head.files.map((file) => [file.path, file]));

  const addedFiles = [...headByPath.keys()].filter((path) => !baseByPath.has(path)).sort(compareStrings);
  const removedFiles = [...baseByPath.keys()].filter((path) => !headByPath.has(path)).sort(compareStrings);

  const changedFiles: string[] = [];
  const locSurges: LocSurge[] = [];
  const declsAdded: DeclChange[] = [];
  const declsRemoved: DeclChange[] = [];
  const baseEdgeSig = edgeSignatureByFile(base.edges);
  const headEdgeSig = edgeSignatureByFile(head.edges);

  for (const path of [...headByPath.keys()].sort(compareStrings)) {
    const headFile = headByPath.get(path);
    if (headFile === undefined) continue;
    const baseFile = baseByPath.get(path);
    if (baseFile === undefined) continue;

    // 三个维度任一变化都算 changed：行数、顶层声明集合、**出边集合**。
    // 少了第三项，"改一行 import 目标、行数与声明数都不变"的文件会被漏掉，
    // 于是图上会看到依赖变了、却没有任何文件被标成变动。
    const changed =
      baseFile.loc !== headFile.loc ||
      declSignature(baseFile) !== declSignature(headFile) ||
      (baseEdgeSig.get(path) ?? '') !== (headEdgeSig.get(path) ?? '');
    if (changed) changedFiles.push(path);

    const delta = headFile.loc - baseFile.loc;
    if (delta > 0) {
      const byAbsolute = delta >= policy.absolute;
      const byRatio =
        baseFile.loc >= policy.minBase && headFile.loc >= baseFile.loc * policy.ratio;
      if (byAbsolute || byRatio) {
        locSurges.push({ path, from: baseFile.loc, to: headFile.loc, delta });
      }
    }

    const decls = diffMultiset(baseFile.topLevelDecls, headFile.topLevelDecls, declKey);
    for (const decl of decls.added) {
      declsAdded.push({ path, kind: decl.kind, name: decl.name, line: decl.line });
    }
    for (const decl of decls.removed) {
      declsRemoved.push({ path, kind: decl.kind, name: decl.name, line: decl.line });
    }
  }

  // 新增/删除文件里的所有声明同样是"新增/删除"。
  for (const path of addedFiles) {
    const headFile = headByPath.get(path);
    if (headFile === undefined) continue;
    for (const decl of headFile.topLevelDecls) {
      declsAdded.push({ path, kind: decl.kind, name: decl.name, line: decl.line });
    }
  }
  for (const path of removedFiles) {
    const baseFile = baseByPath.get(path);
    if (baseFile === undefined) continue;
    for (const decl of baseFile.topLevelDecls) {
      declsRemoved.push({ path, kind: decl.kind, name: decl.name, line: decl.line });
    }
  }

  declsAdded.sort(
    (a, b) =>
      compareStrings(a.path, b.path) ||
      (a.line ?? -1) - (b.line ?? -1) ||
      compareStrings(a.name, b.name),
  );
  declsRemoved.sort(
    (a, b) =>
      compareStrings(a.path, b.path) ||
      (a.line ?? -1) - (b.line ?? -1) ||
      compareStrings(a.name, b.name),
  );

  const edgeDiff = diffMultiset(base.edges, head.edges, edgeKey);
  const edgesAdded = edgeDiff.added.map((edge) => toEdgeChange(edge, headProjection));
  const edgesRemoved = edgeDiff.removed.map((edge) => toEdgeChange(edge, baseProjection));

  const baseAlertKeys = new Map<string, Alert>();
  for (const alert of baseAlerts) baseAlertKeys.set(alertKey(alert), alert);
  const headAlertKeys = new Map<string, Alert>();
  for (const alert of headAlerts) headAlertKeys.set(alertKey(alert), alert);

  const alertsRaised = [...headAlertKeys.entries()]
    .filter(([key]) => !baseAlertKeys.has(key))
    .map(([, alert]) => alert);
  const alertsCleared = [...baseAlertKeys.entries()]
    .filter(([key]) => !headAlertKeys.has(key))
    .map(([, alert]) => alert);

  const baseCycles = cyclesOf(baseAlerts);
  const headCycles = cyclesOf(headAlerts);
  const baseCycleKeys = new Set(baseCycles.map(cycleKey));
  const headCycleKeys = new Set(headCycles.map(cycleKey));
  const cyclesAdded = headCycles.filter((cycle) => !baseCycleKeys.has(cycleKey(cycle)));
  const cyclesRemoved = baseCycles.filter((cycle) => !headCycleKeys.has(cycleKey(cycle)));

  const events = buildEvents({
    addedFiles,
    removedFiles,
    declsAdded,
    declsRemoved,
    edgesAdded,
    edgesRemoved,
    alertsRaised,
    alertsCleared,
    cyclesAdded,
    cyclesRemoved,
    locSurges,
  });

  const summary = renderSummary({
    filesAdded: addedFiles.length,
    filesRemoved: removedFiles.length,
    sursges: locSurges,
    declsAdded,
    declsRemoved,
    edgesAdded,
    edgesRemoved,
    alertsRaised,
    alertsCleared,
    cyclesAdded,
  });

  return {
    base: options.base,
    head: options.head,
    files: { added: addedFiles, removed: removedFiles, changed: changedFiles, locSurges },
    declsAdded,
    declsRemoved,
    edgesAdded,
    edgesRemoved,
    alertsRaised,
    alertsCleared,
    cyclesAdded,
    cyclesRemoved,
    events,
    summary,
  };
}

