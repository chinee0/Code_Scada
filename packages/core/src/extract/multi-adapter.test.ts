import { describe, expect, it } from 'vitest';

import {
  SnapshotBuilder,
  buildSnapshot,
  serializeSnapshot,
  typescriptAdapter,
} from '../index.js';
import type {
  LanguageAdapter,
  ParsedFileFacts,
  RawImport,
  ResolveContext,
  ResolveResult,
} from '../index.js';

function parseMock(text: string): ParsedFileFacts {
  const lines = text.split('\n');
  const imports: RawImport[] = [];
  const decls: ParsedFileFacts['decls'][number][] = [];
  lines.forEach((line, index) => {
    const imported = /^IMPORT\s+(\S+)$/.exec(line);
    if (imported?.[1] !== undefined) {
      imports.push({ specifier: imported[1], typeOnly: false, line: index + 1 });
    }
    const declared = /^DEF\s+([A-Za-z_]\w*)$/.exec(line);
    if (declared?.[1] !== undefined) {
      decls.push({ kind: 'function', name: declared[1], line: index + 1, exported: true });
    }
  });
  return { loc: text === '' ? 0 : lines.length, decls, imports };
}

describe('多语言适配器 · 按后缀路由', () => {
  it('TS 与 mockpy 各走各的 parseFile / resolveImport，增量只重解析变化文件', () => {
    const tsParse: string[] = [];
    const tsResolve: string[] = [];
    const pyParse: string[] = [];
    const pyResolve: string[] = [];

    const tsAdapter: LanguageAdapter = {
      ...typescriptAdapter,
      parseFile(path, text) {
        tsParse.push(path);
        return typescriptAdapter.parseFile(path, text);
      },
      resolveImport(raw, importer, fileSet, context) {
        tsResolve.push(raw.specifier);
        return typescriptAdapter.resolveImport(raw, importer, fileSet, context);
      },
    };
    const pyAdapter: LanguageAdapter = {
      id: 'mockpy',
      extensions: ['.mockpy'],
      parseFile(path, text) {
        pyParse.push(path);
        return parseMock(text);
      },
      resolveImport(
        raw: RawImport,
        _importer: string,
        fileSet: ReadonlySet<string>,
        _context: ResolveContext,
      ): ResolveResult {
        pyResolve.push(raw.specifier);
        const target = `src/${raw.specifier}`;
        return fileSet.has(target)
          ? { to: target, targetKind: 'internal', confidence: 'certain' }
          : { to: target, targetKind: 'external', confidence: 'certain' };
      },
    };

    const files = new Map([
      ['src/a.ts', "import { b } from './b';\nexport const a = b;"],
      ['src/b.ts', 'export const b = 1;'],
      ['src/c.mockpy', 'IMPORT d.mockpy\nDEF c'],
      ['src/d.mockpy', 'IMPORT c.mockpy\nDEF d'],
    ]);

    const builder = new SnapshotBuilder({ adapters: [tsAdapter, pyAdapter] });
    const snapshot = builder.update(files).snapshot;

    expect(tsParse).toEqual(['src/a.ts', 'src/b.ts']);
    expect(pyParse).toEqual(['src/c.mockpy', 'src/d.mockpy']);
    expect(tsResolve).toEqual(['./b']);
    expect(pyResolve).toEqual(['d.mockpy', 'c.mockpy']);
    expect(snapshot.edges.map((edge) => `${edge.from}>${edge.to}`)).toEqual([
      'src/a.ts>src/b.ts',
      'src/c.mockpy>src/d.mockpy',
      'src/d.mockpy>src/c.mockpy',
    ]);

    const oneShot = buildSnapshot(files, { adapters: [tsAdapter, pyAdapter] });
    expect(serializeSnapshot(oneShot)).toBe(serializeSnapshot(snapshot));

    tsParse.length = 0;
    pyParse.length = 0;
    const changed = builder.update(
      new Map([['src/c.mockpy', 'IMPORT d.mockpy\nDEF c2']]),
    );
    expect(changed.reparsed).toEqual(['src/c.mockpy']);
    expect(tsParse).toEqual([]);
    expect(pyParse).toEqual(['src/c.mockpy']);
  });
});
