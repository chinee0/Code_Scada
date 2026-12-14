/**
 * Canonicalizer —— 路径与顺序的唯一出口。
 *
 * 这是全项目**唯一**允许把路径写进快照的地方（SPEC §3.1）。凡是想绕过它构造
 * `SnapshotFile.path` / `SnapshotEdge.to` 的代码都是 bug：Windows 的 `\` 会让同一份
 * 代码在两台机器上产出不同字节，快照就失去"可复现证据"的性质。
 *
 * 排序一律用码点比较（`<` / `>`），**禁止** `localeCompare`——后者依赖进程 locale，
 * 在中文 Windows 与 CI 上会给出不同顺序。
 */

import { SCHEMA_VERSION } from './types.js';
import type {
  DeclKind,
  Snapshot,
  SnapshotEdge,
  SnapshotFile,
  TopLevelDecl,
} from './types.js';

/** 路径违反契约时抛这个，而不是悄悄产生一个"看起来能用"的绝对路径。 */
export class PathContractError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'PathContractError';
  }
}

const DRIVE_RE = /^[A-Za-z]:/;

/**
 * 任意输入 → POSIX 相对路径。
 *
 * 拒绝：绝对路径（`C:\x`、`/x`、`\\server\share`）、越出根目录（`../x`）、归一化为空。
 * 接受：混合分隔符、`./`、重复斜杠、`a/../b`。
 */
export function toPosixRelPath(input: string): string {
  if (typeof input !== 'string' || input.length === 0) {
    throw new PathContractError('路径为空');
  }
  const raw = input.replace(/\\/g, '/');
  if (DRIVE_RE.test(raw)) {
    throw new PathContractError(`绝对路径（Windows 盘符）不得进入快照: ${input}`);
  }
  if (raw.startsWith('//')) {
    throw new PathContractError(`UNC 路径不得进入快照: ${input}`);
  }
  if (raw.startsWith('/')) {
    throw new PathContractError(`绝对路径不得进入快照: ${input}`);
  }

  const out: string[] = [];
  for (const segment of raw.split('/')) {
    if (segment === '' || segment === '.') continue;
    if (segment === '..') {
      if (out.length === 0) {
        throw new PathContractError(`路径越出根目录: ${input}`);
      }
      out.pop();
      continue;
    }
    out.push(segment);
  }
  if (out.length === 0) {
    throw new PathContractError(`路径归一化后为空: ${input}`);
  }
  return out.join('/');
}

/** 逗号式拼接，已按 POSIX 归一。不抛错（内部用于模块解析的中间态）。 */
export function joinPosix(...parts: readonly string[]): string {
  const out: string[] = [];
  for (const part of parts) {
    if (!part) continue;
    for (const segment of part.replace(/\\/g, '/').split('/')) {
      if (segment === '' || segment === '.') continue;
      if (segment === '..') {
        out.pop();
        continue;
      }
      out.push(segment);
    }
  }
  return out.join('/');
}

/** POSIX 版本的 dirname。`'a.ts'` → `''`，`'src/a.ts'` → `'src'`。 */
export function dirnamePosix(path: string): string {
  const index = path.lastIndexOf('/');
  return index <= 0 ? '' : path.slice(0, index);
}

/** 码点比较。确定性排序的唯一基础。 */
export function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

const DECL_KINDS: readonly DeclKind[] = ['const', 'function', 'class', 'interface', 'type'];

function compareDecls(a: TopLevelDecl, b: TopLevelDecl): number {
  return (
    a.line - b.line || compareStrings(a.name, b.name) || compareStrings(a.kind, b.kind)
  );
}

/**
 * 边的排序键：`(from, to, type, typeOnly, line, deferred)`。
 *
 * 注意 `typeOnly` 参与**排序**但不参与**身份**（见 `diff.ts`）：`false` 排在 `true` 前，
 * 因为 `Number(false) < Number(true)`。`deferred` 同理：普通边排在延迟边前。
 */
function compareEdges(a: SnapshotEdge, b: SnapshotEdge): number {
  return (
    compareStrings(a.from, b.from) ||
    compareStrings(a.to, b.to) ||
    compareStrings(a.type, b.type) ||
    Number(a.typeOnly) - Number(b.typeOnly) ||
    a.line - b.line ||
    Number(a.deferred === true) - Number(b.deferred === true)
  );
}

function assertDeclKind(kind: string, path: string, name: string): DeclKind {
  if (!DECL_KINDS.includes(kind as DeclKind)) {
    throw new PathContractError(`未知的声明种类 ${kind}（${path}#${name}）`);
  }
  return kind as DeclKind;
}

/**
 * 产出规范化的 Snapshot：路径归一、数组升序、字段顺序固定、重复项拒绝。
 * 幂等——对已规范的输入再跑一次，结果逐字节相同。
 */
export function canonicalizeSnapshot(snapshot: Snapshot): Snapshot {
  const seen = new Set<string>();
  const files: SnapshotFile[] = [];

  for (const file of snapshot.files) {
    const path = toPosixRelPath(file.path);
    if (seen.has(path)) {
      throw new PathContractError(`快照中存在重复文件路径: ${path}`);
    }
    seen.add(path);
    files.push({
      path,
      loc: file.loc,
      topLevelDecls: [...file.topLevelDecls]
        .map<TopLevelDecl>((decl) => ({
          kind: assertDeclKind(decl.kind, path, decl.name),
          name: decl.name,
          line: decl.line,
          exported: decl.exported,
        }))
        .sort(compareDecls),
    });
  }
  files.sort((a, b) => compareStrings(a.path, b.path));

  const edges: SnapshotEdge[] = snapshot.edges.map((edge) => ({
    from: toPosixRelPath(edge.from),
    to: edge.to,
    type: edge.type,
    typeOnly: edge.typeOnly,
    line: edge.line,
    targetKind: edge.targetKind,
    confidence: edge.confidence,
    ...(edge.deferred === true ? { deferred: true } : {}),
  }));
  edges.sort(compareEdges);

  return {
    schemaVersion: SCHEMA_VERSION,
    root: snapshot.root === '' ? '' : toPosixRelPath(snapshot.root),
    files,
    edges,
  };
}

/**
 * 逐字节确定的序列化。
 *
 * 用显式对象字面量重建（而不是直接 `JSON.stringify(snapshot)`），因为
 * `JSON.stringify` 按**插入顺序**输出键，而插入顺序取决于构造方式，不稳定。
 * 结尾统一补一个 `\n`，便于 `fc`/`git diff` 与文本工具处理。
 */
export function serializeSnapshot(snapshot: Snapshot): string {
  const canonical = canonicalizeSnapshot(snapshot);
  const plain = {
    schemaVersion: SCHEMA_VERSION,
    root: canonical.root,
    files: canonical.files.map((file) => ({
      path: file.path,
      loc: file.loc,
      topLevelDecls: file.topLevelDecls.map((decl) => ({
        kind: decl.kind,
        name: decl.name,
        line: decl.line,
        exported: decl.exported,
      })),
    })),
    edges: canonical.edges.map((edge) => ({
      from: edge.from,
      to: edge.to,
      type: edge.type,
      typeOnly: edge.typeOnly,
      line: edge.line,
      targetKind: edge.targetKind,
      confidence: edge.confidence,
      ...(edge.deferred === true ? { deferred: true } : {}),
    })),
  };
  return `${JSON.stringify(plain, null, 2)}\n`;
}
