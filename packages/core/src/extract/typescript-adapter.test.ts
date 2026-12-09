import { describe, expect, it } from 'vitest';

import { parseTsFile } from '../index.js';
import type { ParsedFileFacts } from '../index.js';

function importMap(facts: ParsedFileFacts): Record<string, boolean> {
  const map: Record<string, boolean> = {};
  for (const raw of facts.imports) map[raw.specifier] = raw.typeOnly;
  return map;
}

function declMap(facts: ParsedFileFacts): Record<string, string> {
  const map: Record<string, string> = {};
  for (const decl of facts.decls) map[decl.name] = decl.kind;
  return map;
}

const SOURCE = [
  "import type { A } from './a';",
  "import { type B } from './b';",
  "import { type C, D } from './c';",
  "import E from './d';",
  "import * as F from './e';",
  "import './f';",
  "export { G } from './g';",
  "export type { H } from './h';",
  "export * from './i';",
  "export * as J from './j';",
  "export { type K, L } from './k';",
  '',
  'export function alpha(): void {}',
  'function beta(): void {}',
  'export const gamma = () => {};',
  'const delta = function () {};',
  'const epsilon = 42;',
  'export class Zeta {}',
  'interface Eta {}',
  'export type Theta = number;',
  'export default function iota(): void {}',
].join('\n');

describe('TypeScript 适配器 · typeOnly 判定', () => {
  const facts = parseTsFile('src/sample.ts', SOURCE);

  it('import type / 内联 type / 混合 / 运行时导入各自标对', () => {
    expect(importMap(facts)).toEqual({
      './a': true, // import type { A }
      './b': true, // import { type B }
      './c': false, // import { type C, D } —— D 是运行时绑定，模块必须被求值
      './d': false, // 默认导入
      './e': false, // import * as
      './f': false, // 副作用导入
      './g': false, // export { G } from
      './h': true, // export type { H } from
      './i': false, // export * from
      './j': false, // export * as J from
      './k': false, // export { type K, L } —— L 是运行时
    });
  });

  it('re-export 也产生依赖边（barrel file 不断链）', () => {
    const specifiers = facts.imports.map((raw) => raw.specifier);
    expect(specifiers).toContain('./g');
    expect(specifiers).toContain('./h');
    expect(specifiers).toContain('./i');
    expect(specifiers).toContain('./j');
  });

  it('行号是 1-based 且指向声明语句起始行', () => {
    const first = facts.imports.find((raw) => raw.specifier === './a');
    const last = facts.imports.find((raw) => raw.specifier === './k');
    expect(first?.line).toBe(1);
    expect(last?.line).toBe(11);
  });
});

describe('TypeScript 适配器 · 顶层声明归类', () => {
  const facts = parseTsFile('src/sample.ts', SOURCE);

  it('箭头函数与函数表达式初始化的 const 归 function，不是 const', () => {
    const kinds = declMap(facts);
    expect(kinds.gamma).toBe('function'); // export const gamma = () => {}
    expect(kinds.delta).toBe('function'); // const delta = function () {}
    expect(kinds.epsilon).toBe('const'); // const epsilon = 42
  });

  it('五种声明种类各自归类正确', () => {
    expect(declMap(facts)).toEqual({
      alpha: 'function',
      beta: 'function',
      gamma: 'function',
      delta: 'function',
      epsilon: 'const',
      Zeta: 'class',
      Eta: 'interface',
      Theta: 'type',
      iota: 'function',
    });
  });

  it('exported 标记正确（含 export default）', () => {
    const exported: Record<string, boolean> = {};
    for (const decl of facts.decls) exported[decl.name] = decl.exported;
    expect(exported.alpha).toBe(true);
    expect(exported.beta).toBe(false);
    expect(exported.iota).toBe(true); // export default function
    expect(exported.Eta).toBe(false);
  });

  it('enum / namespace 不在五种 kind 内，M1 不收录', () => {
    const other = parseTsFile(
      'src/enums.ts',
      ['enum Color { Red }', 'namespace NS { export const x = 1; }'].join('\n'),
    );
    expect(other.decls).toEqual([]);
  });

  it('解构声明与匿名 default 表达式不产生无名字的声明', () => {
    const other = parseTsFile(
      'src/anon.ts',
      ['const { a, b } = obj;', 'export default () => {};'].join('\n'),
    );
    expect(other.decls).toEqual([]);
  });
});

describe('TypeScript 适配器 · 包装表达式解包', () => {
  it('as / satisfies / 括号 / 非空断言包住的箭头函数仍归 function', () => {
    const facts = parseTsFile(
      'src/wrapped.ts',
      [
        'const wrappedAs = (() => 1) as () => number;',
        'const wrappedSatisfies = (() => 2) satisfies () => number;',
        'const wrappedParen = ((() => 3));',
        'const wrappedNonNull = (() => 4)!;',
        'const wrappedFnExpr = (function () { return 5; }) as () => number;',
        'const notAFunction = (42) as number;',
      ].join('\n'),
    );

    expect(declMap(facts)).toEqual({
      wrappedAs: 'function',
      wrappedSatisfies: 'function',
      wrappedParen: 'function',
      wrappedNonNull: 'function',
      wrappedFnExpr: 'function',
      notAFunction: 'const',
    });
  });
});

describe('TypeScript 适配器 · loc', () => {
  it('按 \\n 计行，空文件记 0 行', () => {
    expect(parseTsFile('src/empty.ts', '').loc).toBe(0);
    expect(parseTsFile('src/one.ts', 'const a = 1;').loc).toBe(1);
    expect(parseTsFile('src/two.ts', 'const a = 1;\nconst b = 2;').loc).toBe(2);
  });

  it('CRLF 与 LF 结果一致', () => {
    const lf = parseTsFile('src/x.ts', 'const a = 1;\nconst b = 2;').loc;
    const crlf = parseTsFile('src/x.ts', 'const a = 1;\r\nconst b = 2;').loc;
    expect(crlf).toBe(lf);
  });
});
