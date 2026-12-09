/**
 * 拼装：`ParsedFileFacts` 集合 → 规范 `Snapshot`。
 *
 * 这是**唯一**把"解析产物"变成"快照"的地方。一次性的 `buildSnapshot` 与增量的
 * `SnapshotBuilder` 都走这里，保证两条路径产出的字节完全一致（否则"实时视图"与
 * "版本轴视图"会对不上，而这个 bug 极难发现）。
 */

import { resolveModuleSpecifier } from './resolve-module.js';
import type { ParsedFileFacts } from './language-adapter.js';
import { canonicalizeSnapshot, compareStrings } from '../model/canonical.js';
import { SCHEMA_VERSION } from '../model/types.js';
import type { PathMapping, Snapshot, SnapshotEdge, SnapshotFile } from '../model/types.js';

/**
 * @param root     取样根（相对仓库，POSIX）。空串表示仓库根。
 * @param facts    路径 → 解析产物。路径必须已是 POSIX 相对路径。
 * @param mapping  tsconfig 的 baseUrl / paths；不提供则只认相对路径与裸模块。
 */
export function assembleSnapshot(
  root: string,
  facts: ReadonlyMap<string, ParsedFileFacts>,
  mapping: PathMapping | null,
): Snapshot {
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
    for (const raw of fact.imports) {
      const resolved = resolveModuleSpecifier(raw.specifier, path, fileSet, mapping);
      // 同一文件内同说明符同行重复（极罕见）只留一条，保证确定性。
      const key = `${path}\u0000${resolved.to}\u0000${raw.typeOnly ? '1' : '0'}\u0000${raw.line}`;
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
      });
    }
  }

  return canonicalizeSnapshot({ schemaVersion: SCHEMA_VERSION, root, files, edges });
}
