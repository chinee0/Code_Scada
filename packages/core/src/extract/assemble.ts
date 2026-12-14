/**
 * 拼装：`ParsedFileFacts` 集合 → 规范 `Snapshot`。
 *
 * 这是**唯一**把"解析产物"变成"快照"的地方。一次性的 `buildSnapshot` 与增量的
 * `SnapshotBuilder` 都走这里，保证两条路径产出的字节完全一致（否则"实时视图"与
 * "版本轴视图"会对不上，而这个 bug 极难发现）。
 */

import type { LanguageAdapter, ParsedFileFacts, ResolveContext } from './language-adapter.js';
import { typescriptAdapter } from './typescript-adapter.js';
import { canonicalizeSnapshot, compareStrings } from '../model/canonical.js';
import { SCHEMA_VERSION } from '../model/types.js';
import type {
  PathMapping,
  PythonResolveOptions,
  Snapshot,
  SnapshotEdge,
  SnapshotFile,
} from '../model/types.js';

export interface AssembleOptions {
  /** 语言适配器注册表；缺省只用 TypeScript。 */
  readonly adapters?: readonly LanguageAdapter[];
  readonly python?: PythonResolveOptions | null;
}

/**
 * 按文件后缀选适配器：小写、最长后缀优先；无命中回退首个。
 *
 * 后一条是刻意保留的旧行为：单适配器调用时任何陌生文件仍交给它，
 * 不让"混进一个 .css"把整次采样打断。
 */
export function selectAdapter(path: string, adapters: readonly LanguageAdapter[]): LanguageAdapter {
  const first = adapters[0];
  if (first === undefined) throw new Error('至少需要一个语言适配器');
  const lower = path.toLowerCase();
  let selected = first;
  let matched = -1;
  for (const adapter of adapters) {
    for (const extension of adapter.extensions) {
      const ext = extension.toLowerCase();
      if (ext.length > matched && lower.endsWith(ext)) {
        selected = adapter;
        matched = ext.length;
      }
    }
  }
  return selected;
}

/**
 * @param root     取样根（相对仓库，POSIX）。空串表示仓库根。
 * @param facts    路径 → 解析产物。路径必须已是 POSIX 相对路径。
 * @param mapping  tsconfig 的 baseUrl / paths；不提供则只认相对路径与裸模块。
 * @param options  多适配器注册表与 Python 导入根；缺省保持旧单 TS 行为。
 */
export function assembleSnapshot(
  root: string,
  facts: ReadonlyMap<string, ParsedFileFacts>,
  mapping: PathMapping | null,
  options: AssembleOptions = {},
): Snapshot {
  const adapters = options.adapters ?? [typescriptAdapter];
  const context: ResolveContext = {
    tsMapping: mapping,
    python: options.python ?? null,
  };
  const paths = [...facts.keys()].sort(compareStrings);
  const fileSet = new Set(paths);

  const files: SnapshotFile[] = [];
  for (const path of paths) {
    const fact = facts.get(path);
    if (fact === undefined) continue;
    files.push({ path, loc: fact.loc, topLevelDecls: fact.decls });
  }

  const edges: SnapshotEdge[] = [];
  const seen = new Set<string>();
  for (const path of paths) {
    const fact = facts.get(path);
    if (fact === undefined) continue;
    const adapter = selectAdapter(path, adapters);
    for (const raw of fact.imports) {
      const resolved = adapter.resolveImport(raw, path, fileSet, context);
      const deferred = raw.deferred === true;
      // 同一文件内同说明符/同 deferred/同行重复（极罕见）只留一条，保证确定性。
      const key = `${path}\u0000${resolved.to}\u0000${raw.typeOnly ? '1' : '0'}\u0000${raw.line}\u0000${deferred ? '1' : '0'}`;
      if (seen.has(key)) continue;
      seen.add(key);
      edges.push({
        from: path,
        to: resolved.to,
        type: 'imports',
        typeOnly: raw.typeOnly,
        line: raw.line,
        targetKind: resolved.targetKind,
        confidence: resolved.confidence,
        ...(deferred ? { deferred: true } : {}),
      });
    }
  }

  return canonicalizeSnapshot({ schemaVersion: SCHEMA_VERSION, root, files, edges });
}
