/**
 * TypeScript 适配器（M1 唯一实现）。
 *
 * 技术底座刻意用**原生 Compiler API 的 `createSourceFile`**，不用 `ts-morph`：
 * - 单文件解析，不需要 Program / LanguageService，`<50ms` 增量目标才守得住；
 * - 不持有任何全局 Project 状态，缓存由调用方显式管理（见 `snapshot.ts`）。
 *
 * **M2 扩展点**：抽 `calls / inherits / implements` 需要 `TypeChecker`。
 * 届时在本文件旁新增 `typescript-checker.ts`，接一个 `Program`，复用同一套
 * `assembleSnapshot`；`ParsedFileFacts` 上加可选字段即可，不必改 `Snapshot`。
 */

import ts from 'typescript';

import type { DeclKind, TopLevelDecl } from '../model/types.js';
import type {
  LanguageAdapter,
  ParsedFileFacts,
  RawImport,
  ResolveContext,
} from './language-adapter.js';
import { resolveModuleSpecifier } from './resolve-module.js';
import type { ResolveResult } from './resolve-module.js';

const EXTENSIONS: readonly string[] = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];

function scriptKindOf(path: string): ts.ScriptKind {
  if (path.endsWith('.tsx')) return ts.ScriptKind.TSX;
  if (path.endsWith('.jsx')) return ts.ScriptKind.JSX;
  if (path.endsWith('.js') || path.endsWith('.mjs') || path.endsWith('.cjs')) {
    return ts.ScriptKind.JS;
  }
  return ts.ScriptKind.TS;
}

/** 行数：以 `\n` 计。空文件记 0 行（而不是 1），避免空文件与单行文件混淆。 */
function countLines(text: string): number {
  if (text === '') return 0;
  let lines = 1;
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) === 10) lines += 1;
  }
  return lines;
}

function hasModifier(node: ts.Node, kind: ts.SyntaxKind): boolean {
  if (!ts.canHaveModifiers(node)) return false;
  const modifiers = ts.getModifiers(node);
  if (modifiers === undefined) return false;
  return modifiers.some((modifier) => modifier.kind === kind);
}

function isExported(node: ts.Node): boolean {
  return (
    hasModifier(node, ts.SyntaxKind.ExportKeyword) ||
    hasModifier(node, ts.SyntaxKind.DefaultKeyword)
  );
}

/**
 * 剥掉不影响"值是什么函数"的包装层。
 *
 * `const f = (() => {}) as Fn` / `const f = (() => {}) satisfies Fn` / `const f = (() => {})!`
 * 在语义上都是函数值。不看穿这层包装，就会把它归成 `const`，于是 `fileKinds` 的
 * `allow: [const]` 又把它放过去 —— 和 §2.5 那个坑是同一个洞的另一个入口。
 */
function unwrapExpression(expression: ts.Expression): ts.Expression {
  let current = expression;
  for (;;) {
    if (
      ts.isParenthesizedExpression(current) ||
      ts.isAsExpression(current) ||
      ts.isSatisfiesExpression(current) ||
      ts.isNonNullExpression(current) ||
      ts.isTypeAssertionExpression(current)
    ) {
      current = current.expression;
      continue;
    }
    return current;
  }
}

/**
 * `const Foo = () => {}` / `const Foo = function () {}` 必须归 `function` 而不是 `const`。
 *
 * 判据是**初始化表达式**（解包后），不是声明关键字。这条如果写错，`fileKinds` 的
 * `allow: [const]` 会把一个函数当成常量放过去，正好漏掉它要抓的东西。
 */
function isFunctionValuedInitializer(initializer: ts.Expression | undefined): boolean {
  if (initializer === undefined) return false;
  const inner = unwrapExpression(initializer);
  return ts.isArrowFunction(inner) || ts.isFunctionExpression(inner);
}

function lineOf(source: ts.SourceFile, node: ts.Node): number {
  return source.getLineAndCharacterOfPosition(node.getStart(source)).line + 1;
}

function stringLiteralText(node: ts.Expression): string | null {
  return ts.isStringLiteral(node) ? node.text : null;
}

/**
 * 判断一条 import 是否**整个**只是类型引用。
 *
 * 三种写法都要吃对（SPEC §3.1）：
 * - `import type { A } from 'm'`            → importClause.isTypeOnly
 * - `import { type A } from 'm'`            → 全部具名元素带 type 修饰符
 * - `import { type A, B } from 'm'`         → **false**（B 是运行时绑定，模块会被求值）
 *
 * `import type X from 'm'` / `import type * as ns from 'm'` 由 isTypeOnly 直接覆盖。
 */
function isImportTypeOnly(clause: ts.ImportClause | undefined): boolean {
  if (clause === undefined) return false; // `import 'm'`：副作用导入，运行时求值
  if (clause.isTypeOnly) return true;
  if (clause.name !== undefined) return false; // 有默认导入 → 运行时绑定
  const bindings = clause.namedBindings;
  if (bindings === undefined) return false;
  if (!ts.isNamedImports(bindings)) return false; // `import * as ns` → 运行时
  const elements = bindings.elements;
  if (elements.length === 0) return false;
  return elements.every((element) => element.isTypeOnly);
}

/**
 * 判断一条 re-export 是否只是类型。
 *
 * - `export type { A } from 'm'` → true
 * - `export { type A } from 'm'` → 全类型时为 true
 * - `export * from 'm'` / `export * as ns from 'm'` / `export { A } from 'm'` → false
 */
function isExportTypeOnly(statement: ts.ExportDeclaration): boolean {
  if (statement.isTypeOnly) return true;
  const clause = statement.exportClause;
  if (clause === undefined) return false; // `export * from` → 运行时
  if (!ts.isNamedExports(clause)) return false; // `export * as ns from` → 运行时
  const elements = clause.elements;
  if (elements.length === 0) return false;
  return elements.every((element) => element.isTypeOnly);
}

function collectDeclarations(
  source: ts.SourceFile,
  statement: ts.Statement,
  out: TopLevelDecl[],
): void {
  if (ts.isVariableStatement(statement)) {
    const exported = isExported(statement);
    for (const declaration of statement.declarationList.declarations) {
      if (!ts.isIdentifier(declaration.name)) continue; // 解构不产生稳定名字
      const kind: DeclKind = isFunctionValuedInitializer(declaration.initializer)
        ? 'function'
        : 'const';
      out.push({
        kind,
        name: declaration.name.text,
        line: lineOf(source, declaration),
        exported,
      });
    }
    return;
  }

  if (ts.isFunctionDeclaration(statement)) {
    if (statement.name === undefined) return; // 匿名 default export 没有稳定名字
    out.push({
      kind: 'function',
      name: statement.name.text,
      line: lineOf(source, statement),
      exported: isExported(statement),
    });
    return;
  }

  if (ts.isClassDeclaration(statement)) {
    if (statement.name === undefined) return;
    out.push({
      kind: 'class',
      name: statement.name.text,
      line: lineOf(source, statement),
      exported: isExported(statement),
    });
    return;
  }

  if (ts.isInterfaceDeclaration(statement)) {
    out.push({
      kind: 'interface',
      name: statement.name.text,
      line: lineOf(source, statement),
      exported: isExported(statement),
    });
    return;
  }

  if (ts.isTypeAliasDeclaration(statement)) {
    out.push({
      kind: 'type',
      name: statement.name.text,
      line: lineOf(source, statement),
      exported: isExported(statement),
    });
    return;
  }

  // `enum` / `namespace` / `export default <expr>` 不在 SPEC 的五种 kind 内，M1 不收。
}

function collectImports(
  source: ts.SourceFile,
  statement: ts.Statement,
  out: RawImport[],
): void {
  if (ts.isImportDeclaration(statement)) {
    const specifier = stringLiteralText(statement.moduleSpecifier);
    if (specifier === null) return;
    out.push({
      specifier,
      typeOnly: isImportTypeOnly(statement.importClause),
      line: lineOf(source, statement),
    });
    return;
  }

  // `export { x } from './y'` / `export type { x } from './y'` / `export * from './y'`
  // 也是真实依赖。不收的话 barrel file 会在图上断链（用户 Step 1 契约 #2）。
  if (ts.isExportDeclaration(statement)) {
    const moduleSpecifier = statement.moduleSpecifier;
    if (moduleSpecifier === undefined) return; // `export { x }` 无来源 → 不是依赖
    const specifier = stringLiteralText(moduleSpecifier);
    if (specifier === null) return;
    out.push({
      specifier,
      typeOnly: isExportTypeOnly(statement),
      line: lineOf(source, statement),
    });
  }
}

/** 纯函数：源码文本 → 结构事实。不读盘、不缓存、无副作用。 */
export function parseTsFile(path: string, text: string): ParsedFileFacts {
  const source = ts.createSourceFile(path, text, ts.ScriptTarget.Latest, false, scriptKindOf(path));
  const decls: TopLevelDecl[] = [];
  const imports: RawImport[] = [];

  for (const statement of source.statements) {
    collectDeclarations(source, statement, decls);
    collectImports(source, statement, imports);
  }

  return { loc: countLines(text), decls, imports };
}

export const typescriptAdapter: LanguageAdapter = {
  id: 'typescript',
  extensions: EXTENSIONS,
  parseFile: parseTsFile,
  resolveImport(
    raw: RawImport,
    importer: string,
    fileSet: ReadonlySet<string>,
    context: ResolveContext,
  ): ResolveResult {
    return resolveModuleSpecifier(raw.specifier, importer, fileSet, context.tsMapping ?? null);
  },
};
