/**
 * Python 适配器：纯结构化 AST 接口 + 真实解析器注入。
 *
 * 本文件**不 import Tree-sitter**，也不读盘。WASM 解析器由调用方（CLI）在运行时注入；
 * 单测可以用真实 `tree-sitter-python.wasm`，实现层则保持零 WASM 依赖。
 * `parseFile` 必须在 finally 里释放 Tree，防止桌面上长驻泄漏 WASM 堆。
 */
import type { DeclKind, TopLevelDecl } from '../model/types.js';
import type {
  LanguageAdapter,
  ParsedFileFacts,
  RawImport,
  ResolveContext,
} from './language-adapter.js';
import type { ResolveResult } from './resolve-module.js';
import { PYTHON_EXTENSIONS, resolvePythonImport } from './resolve-python.js';
export interface PySyntaxNode {
  readonly type: string;
  readonly text: string;
  readonly startPosition: { readonly row: number; readonly column: number };
  readonly namedChildren: readonly PySyntaxNode[];
  childForFieldName(name: string): PySyntaxNode | null;
}
export interface PySyntaxTree {
  readonly rootNode: PySyntaxNode;
  delete?: () => void;
}
export type PyParseTreeFn = (text: string) => PySyntaxTree;
interface ImportContext {
  readonly inTypeChecking: boolean;
  readonly inFunction: boolean;
}
const TOP_LEVEL = { inTypeChecking: false, inFunction: false } as const;
function countLines(text: string): number {
  if (text === '') return 0;
  let lines = 1;
  for (let index = 0; index < text.length; index += 1) {
    if (text.charCodeAt(index) === 10) lines += 1;
  }
  return lines;
}
function addImport(out: RawImport[], node: PySyntaxNode, specifier: string, context: ImportContext): void {
  out.push({
    specifier,
    typeOnly: context.inTypeChecking,
    line: node.startPosition.row + 1,
    ...(context.inFunction && !context.inTypeChecking ? { deferred: true } : {}),
  });
}
function relativeModuleText(node: PySyntaxNode): string {
  const prefix = node.namedChildren.find((child) => child.type === 'import_prefix')?.text ?? '';
  const dotted = node.namedChildren.find((child) => child.type === 'dotted_name')?.text ?? '';
  return `${prefix}${dotted}`;
}
function collectImportNode(node: PySyntaxNode, context: ImportContext, out: RawImport[]): boolean {
  if (node.type === 'import_statement') {
    for (const child of node.namedChildren) {
      const name = child.type === 'aliased_import' ? child.childForFieldName('name') : child;
      if (name !== null) addImport(out, node, name.text, context);
    }
    return true;
  }
  if (node.type === 'import_from_statement') {
    const moduleNode = node.childForFieldName('module_name');
    const moduleSpec = moduleNode === null ? '' : moduleNode.type === 'relative_import' ? relativeModuleText(moduleNode) : moduleNode.text;
    for (const child of node.namedChildren) {
      if (moduleNode !== null && child.type === moduleNode.type && child.startPosition.row === moduleNode.startPosition.row && child.startPosition.column === moduleNode.startPosition.column) continue;
      if (child.type === 'wildcard_import') {
        addImport(out, node, moduleSpec, context);
      } else if (child.type === 'dotted_name') {
        addImport(out, node, `${moduleSpec}:${child.text}`, context);
      } else if (child.type === 'aliased_import') {
        const original = child.childForFieldName('name');
        if (original !== null) addImport(out, node, `${moduleSpec}:${original.text}`, context);
      }
    }
    return true;
  }
  return false;
}
function walkImports(node: PySyntaxNode, context: ImportContext, out: RawImport[]): void {
  if (collectImportNode(node, context, out)) return;

  if (node.type === 'if_statement') {
    const condition = node.childForFieldName('condition')?.text.replace(/[\s()]/g, '') ?? '';
    const checking = condition === 'TYPE_CHECKING' || condition === 'typing.TYPE_CHECKING';
    const consequence = node.childForFieldName('consequence');
    if (consequence !== null) {
      walkImports(consequence, checking ? { ...context, inTypeChecking: true } : context, out);
    }
    for (const child of node.namedChildren) {
      if (child === consequence) continue;
      if (child.type === 'elif_clause' || child.type === 'else_clause') {
        walkImports(child, context, out);
      }
    }
    return;
  }

  if (node.type === 'function_definition') {
    const body = node.childForFieldName('body');
    if (body !== null) walkImports(body, { ...context, inFunction: true }, out);
    return;
  }

  for (const child of node.namedChildren) walkImports(child, context, out);
}

function stringValue(text: string): string | null {
  const match = /^[rRbBuUfF]*('{3}|"{3}|'|")([\s\S]*)\1$/.exec(text);
  return match?.[2] ?? null;
}

function collectStrings(node: PySyntaxNode, out: string[]): void {
  if (node.type === 'string') {
    const value = stringValue(node.text);
    if (value !== null) out.push(value);
    return;
  }
  for (const child of node.namedChildren) collectStrings(child, out);
}

function assignmentOf(statement: PySyntaxNode): PySyntaxNode | null {
  if (statement.type !== 'expression_statement') return null;
  return statement.namedChildren.find((child) => child.type === 'assignment') ?? null;
}

function collectExplicitAll(statements: readonly PySyntaxNode[]): Set<string> | null {
  let found = false;
  const values = new Set<string>();
  for (const statement of statements) {
    const assignment = assignmentOf(statement);
    if (assignment?.childForFieldName('left')?.text !== '__all__') continue;
    found = true;
    const right = assignment.childForFieldName('right');
    if (right === null) continue;
    const strings: string[] = [];
    collectStrings(right, strings);
    for (const value of strings) values.add(value);
  }
  return found ? values : null;
}

function isMainGuard(statement: PySyntaxNode): boolean {
  if (statement.type !== 'if_statement') return false;
  const condition = statement.childForFieldName('condition')?.text.replace(/[\s"']/g, '') ?? '';
  return condition === '__name__==__main__';
}

function baseIdentifier(text: string): string | null {
  return /^([A-Za-z_]\w*)/.exec(text)?.[1] ?? null;
}

function declarationOf(statement: PySyntaxNode, explicitAll: Set<string> | null): TopLevelDecl | null {
  const exported = (name: string): boolean =>
    explicitAll === null ? !name.startsWith('_') : explicitAll.has(name);
  const push = (kind: DeclKind, name: string, line: number): TopLevelDecl => ({
    kind,
    name,
    line,
    exported: exported(name),
  });

  if (statement.type === 'function_definition' || statement.type === 'class_definition') {
    const name = statement.childForFieldName('name')?.text;
    if (name === undefined) return null;
    return push(
      statement.type === 'function_definition' ? 'function' : 'class',
      name,
      statement.startPosition.row + 1,
    );
  }

  if (statement.type === 'decorated_definition') {
    const definition = statement.childForFieldName('definition');
    if (definition === null) return null;
    const name = definition.childForFieldName('name')?.text;
    if (name === undefined) return null;
    return push(
      definition.type === 'function_definition' ? 'function' : 'class',
      name,
      statement.startPosition.row + 1,
    );
  }

  if (statement.type === 'type_alias_statement') {
    const left = statement.childForFieldName('left');
    const name = left === null ? null : baseIdentifier(left.text);
    return name === null ? null : push('type', name, statement.startPosition.row + 1);
  }

  const assignment = assignmentOf(statement);
  if (assignment === null) return null;
  const left = assignment.childForFieldName('left');
  if (left?.type !== 'identifier' || left.text === '__all__') return null;
  const annotation = assignment.childForFieldName('type')?.text ?? '';
  const right = assignment.childForFieldName('right');
  const kind: DeclKind = /\bTypeAlias\b/.test(annotation)
    ? 'type'
    : right?.type === 'lambda'
      ? 'function'
      : 'const';
  return push(kind, left.text, assignment.startPosition.row + 1);
}

/** 纯函数：把注入的 AST 根节点变成结构事实。不释放 tree（由调用方负责）。 */
export function parsePythonTree(root: PySyntaxNode, text: string): ParsedFileFacts {
  const imports: RawImport[] = [];
  walkImports(root, TOP_LEVEL, imports);

  const statements = root.namedChildren.filter((child) => !isMainGuard(child));
  const explicitAll = collectExplicitAll(statements);
  const decls: TopLevelDecl[] = [];
  for (const statement of statements) {
    const decl = declarationOf(statement, explicitAll);
    if (decl !== null) decls.push(decl);
  }
  return { loc: countLines(text), decls, imports };
}

/** 注入真实解析器，得到可注册进 `SnapshotBuilder` 的 Python 适配器。 */
export function createPythonAdapter(parseTree: PyParseTreeFn): LanguageAdapter {
  return {
    id: 'python',
    extensions: PYTHON_EXTENSIONS,
    parseFile(_path, text): ParsedFileFacts {
      const tree = parseTree(text);
      try {
        return parsePythonTree(tree.rootNode, text);
      } finally {
        tree.delete?.();
      }
    },
    resolveImport(raw: RawImport, importer: string, fileSet: ReadonlySet<string>, context: ResolveContext): ResolveResult {
      return resolvePythonImport(raw.specifier, importer, fileSet, context.python ?? null);
    },
  };
}
