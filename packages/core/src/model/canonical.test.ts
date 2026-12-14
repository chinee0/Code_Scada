import { describe, expect, it } from 'vitest';

import {
  PathContractError,
  SCHEMA_VERSION,
  canonicalizeSnapshot,
  serializeSnapshot,
  toPosixRelPath,
} from '../index.js';
import type { Snapshot, SnapshotEdge, SnapshotFile } from '../index.js';

function snapshotOf(files: readonly SnapshotFile[], edges: readonly SnapshotEdge[]): Snapshot {
  return { schemaVersion: SCHEMA_VERSION, root: '', files, edges };
}

describe('toPosixRelPath · 路径契约', () => {
  it('把 Windows 分隔符归一为 POSIX', () => {
    expect(toPosixRelPath('src\\core\\a.ts')).toBe('src/core/a.ts');
  });

  it('折叠 ./、重复斜杠与冗余目录', () => {
    expect(toPosixRelPath('./src//core/./a.ts')).toBe('src/core/a.ts');
    expect(toPosixRelPath('src/core/../a.ts')).toBe('src/a.ts');
  });

  it('拒绝 Windows 盘符绝对路径', () => {
    expect(() => toPosixRelPath('C:\\repo\\src\\a.ts')).toThrow(PathContractError);
  });

  it('拒绝 POSIX 绝对路径', () => {
    expect(() => toPosixRelPath('/repo/src/a.ts')).toThrow(PathContractError);
  });

  it('拒绝 UNC 路径', () => {
    expect(() => toPosixRelPath('\\\\server\\share\\a.ts')).toThrow(PathContractError);
  });

  it('拒绝越出根目录', () => {
    expect(() => toPosixRelPath('../a.ts')).toThrow(PathContractError);
  });

  it('拒绝空路径', () => {
    expect(() => toPosixRelPath('')).toThrow(PathContractError);
  });
});

describe('canonicalizeSnapshot · 固定顺序', () => {
  it('files 按 path 升序、edges 按 (from,to,type,typeOnly,line) 升序', () => {
    const snapshot = snapshotOf(
      [
        { path: 'src/z.ts', loc: 3, topLevelDecls: [] },
        { path: 'src/a.ts', loc: 1, topLevelDecls: [] },
      ],
      [
        { from: 'src/z.ts', to: 'src/y.ts', type: 'imports', typeOnly: true, line: 1, targetKind: 'internal', confidence: 'certain' },
        { from: 'src/z.ts', to: 'src/y.ts', type: 'imports', typeOnly: false, line: 9, targetKind: 'internal', confidence: 'certain' },
        { from: 'src/a.ts', to: 'src/z.ts', type: 'imports', typeOnly: false, line: 2, targetKind: 'internal', confidence: 'certain' },
      ],
    );

    const canonical = canonicalizeSnapshot(snapshot);

    expect(canonical.files.map((file) => file.path)).toEqual(['src/a.ts', 'src/z.ts']);
    expect(
      canonical.edges.map((edge) => `${edge.from}>${edge.to}:${String(edge.typeOnly)}:${edge.line}`),
    ).toEqual(['src/a.ts>src/z.ts:false:2', 'src/z.ts>src/y.ts:false:9', 'src/z.ts>src/y.ts:true:1']);
  });

  it('topLevelDecls 按 (line, name, kind) 升序', () => {
    const canonical = canonicalizeSnapshot(
      snapshotOf(
        [
          {
            path: 'src/a.ts',
            loc: 10,
            topLevelDecls: [
              { kind: 'class', name: 'B', line: 9, exported: false },
              { kind: 'function', name: 'A', line: 3, exported: true },
            ],
          },
        ],
        [],
      ),
    );
    expect(canonical.files[0]?.topLevelDecls.map((decl) => decl.name)).toEqual(['A', 'B']);
  });

  it('重复路径直接拒绝，不静默去重', () => {
    expect(() =>
      canonicalizeSnapshot(
        snapshotOf(
          [
            { path: 'src/a.ts', loc: 1, topLevelDecls: [] },
            { path: 'src\\a.ts', loc: 2, topLevelDecls: [] },
          ],
          [],
        ),
      ),
    ).toThrow(PathContractError);
  });

  it('对已规范输入幂等', () => {
    const once = canonicalizeSnapshot(
      snapshotOf([{ path: 'src/b.ts', loc: 1, topLevelDecls: [] }], []),
    );
    const twice = canonicalizeSnapshot(once);
    expect(serializeSnapshot(twice)).toBe(serializeSnapshot(once));
  });
});

describe('serializeSnapshot · 逐字节确定', () => {
  it('字段构造顺序不同不影响输出字节', () => {
    const fileA: SnapshotFile = { path: 'src/a.ts', loc: 2, topLevelDecls: [] };
    const fileB: SnapshotFile = { path: 'src/b.ts', loc: 4, topLevelDecls: [] };
    const edge: SnapshotEdge = {
      from: 'src/a.ts',
      to: 'src/b.ts',
      type: 'imports',
      typeOnly: false,
      line: 1,
      targetKind: 'internal',
      confidence: 'certain',
    };

    const left = serializeSnapshot(snapshotOf([fileA, fileB], [edge]));
    const right = serializeSnapshot(snapshotOf([fileB, fileA], [{ ...edge }]));

    expect(right).toBe(left);
  });

  it('输出为以换行结尾的 2 空格缩进 JSON', () => {
    const text = serializeSnapshot(snapshotOf([], []));
    expect(text.endsWith('}\n')).toBe(true);
    expect(text).toContain('"schemaVersion": 1');
  });

  it('序列化结果不含 generatedAt 与 layer 字段', () => {
    const text = serializeSnapshot(snapshotOf([], []));
    expect(text).not.toContain('generatedAt');
    expect(text).not.toContain('"layer"');
  });

  it('deferred: true 经规范化与序列化往返保留', () => {
    const edge: SnapshotEdge = {
      from: 'src/a.py',
      to: 'src/b.py',
      type: 'imports',
      typeOnly: false,
      line: 3,
      targetKind: 'internal',
      confidence: 'certain',
      deferred: true,
    };
    const canonical = canonicalizeSnapshot(snapshotOf([], [edge]));
    expect(canonical.edges[0]?.deferred).toBe(true);

    const parsed = JSON.parse(serializeSnapshot(snapshotOf([], [edge]))) as {
      edges: { deferred?: boolean }[];
    };
    expect(parsed.edges[0]?.deferred).toBe(true);
  });

  it('deferred 未传或为 false 时序列化不出现该键（TS 快照零污染）', () => {
    const base: SnapshotEdge = {
      from: 'src/a.ts',
      to: 'src/b.ts',
      type: 'imports',
      typeOnly: false,
      line: 1,
      targetKind: 'internal',
      confidence: 'certain',
    };
    expect(JSON.stringify(canonicalizeSnapshot(snapshotOf([], [base])).edges)).not.toContain(
      '"deferred"',
    );
    expect(serializeSnapshot(snapshotOf([], [base]))).not.toContain('"deferred"');
    expect(serializeSnapshot(snapshotOf([], [{ ...base, deferred: false }]))).not.toContain(
      '"deferred"',
    );
  });
});
