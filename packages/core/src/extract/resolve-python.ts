/**
 * Python 导入说明符解析（纯函数，零 I/O，零 Tree-sitter 依赖）。
 *
 * 说明符约定由 `python-adapter.ts` 产出：
 * `a.b` / `a.b:c` / `.:c` / `.sub:c` / `..core:x`，`:` 只分隔模块路径与成员名。
 */

import { dirnamePosix, joinPosix } from '../model/canonical.js';
import type { PythonResolveOptions } from '../model/types.js';
import type { ResolveResult } from './resolve-module.js';

export const PYTHON_EXTENSIONS: readonly string[] = ['.py', '.pyi'];

interface SplitSpecifier {
  readonly modulePart: string;
  readonly member: string | null;
}

function splitSpecifier(specifier: string): SplitSpecifier {
  const index = specifier.lastIndexOf(':');
  return index === -1
    ? { modulePart: specifier, member: null }
    : { modulePart: specifier.slice(0, index), member: specifier.slice(index + 1) };
}

/** 确定性探测顺序：.py → /__init__.py → .pyi → /__init__.pyi。 */
export function probePythonModule(
  basePath: string,
  fileSet: ReadonlySet<string>,
): string | null {
  const base = joinPosix(basePath);
  if (base === '') return null;
  const candidates = [
    `${base}.py`,
    `${base}/__init__.py`,
    `${base}.pyi`,
    `${base}/__init__.pyi`,
  ];
  for (const candidate of candidates) {
    if (fileSet.has(candidate)) return candidate;
  }
  return null;
}

function internal(to: string, confidence: 'certain' | 'maybe'): ResolveResult {
  return { to, targetKind: 'internal', confidence };
}

function external(to: string): ResolveResult {
  return { to, targetKind: 'external', confidence: 'certain' };
}

function rebaseToRoot(
  target: string,
  stripPrefix: string | undefined,
): { readonly rel: string } | { readonly outside: true } {
  const clean = target.replace(/^\.\//, '').replace(/\/+$/, '');
  if (stripPrefix === undefined || stripPrefix === '') return { rel: clean };
  if (clean === stripPrefix) return { rel: '' };
  if (clean.startsWith(`${stripPrefix}/`)) {
    return { rel: clean.slice(stripPrefix.length + 1) };
  }
  return { outside: true };
}

function resolveRelative(
  importer: string,
  modulePart: string,
  member: string | null,
  dots: number,
  fileSet: ReadonlySet<string>,
): ResolveResult {
  let baseDir = dirnamePosix(importer);
  for (let index = 1; index < dots; index += 1) {
    if (baseDir === '') return external(modulePart || importer);
    baseDir = dirnamePosix(baseDir);
  }

  const modPath = modulePart.slice(dots).replace(/\./g, '/');
  if (member !== null) {
    const submodule = probePythonModule(joinPosix(baseDir, modPath, member), fileSet);
    if (submodule !== null) return internal(submodule, 'certain');
    if (modPath !== '') {
      const module = probePythonModule(joinPosix(baseDir, modPath), fileSet);
      if (module !== null) return internal(module, 'certain');
    } else {
      for (const init of ['__init__.py', '__init__.pyi']) {
        const candidate = joinPosix(baseDir, init);
        if (candidate !== importer && fileSet.has(candidate)) {
          return internal(candidate, 'certain');
        }
      }
    }
  } else {
    const module = probePythonModule(joinPosix(baseDir, modPath), fileSet);
    if (module !== null) return internal(module, 'certain');
  }

  const fallback = modPath === '' ? baseDir : joinPosix(baseDir, modPath);
  return internal(fallback || modulePart || importer, 'maybe');
}

function resolveAbsolute(
  modulePart: string,
  member: string | null,
  fileSet: ReadonlySet<string>,
  options: PythonResolveOptions | null | undefined,
): ResolveResult {
  const modPath = modulePart.replace(/\./g, '/');
  const sourceRoots =
    options?.sourceRoots !== undefined && options.sourceRoots.length > 0
      ? options.sourceRoots
      : [''];

  for (const sourceRoot of sourceRoots) {
    const rebased = rebaseToRoot(joinPosix(sourceRoot, modPath), options?.stripPrefix);
    if ('outside' in rebased) continue;
    if (member !== null) {
      const submodule = probePythonModule(joinPosix(rebased.rel, member), fileSet);
      if (submodule !== null) return internal(submodule, 'certain');
    }
    const module = probePythonModule(rebased.rel, fileSet);
    if (module !== null) return internal(module, 'certain');
  }

  return external(modulePart);
}

/** Python 说明符 → 仓库内相对路径；说明符本身纯字符串，不读盘。 */
export function resolvePythonImport(
  specifier: string,
  importer: string,
  fileSet: ReadonlySet<string>,
  options?: PythonResolveOptions | null,
): ResolveResult {
  const { modulePart, member } = splitSpecifier(specifier);
  if (modulePart.startsWith('.')) {
    let dots = 0;
    while (modulePart[dots] === '.') dots += 1;
    return resolveRelative(importer, modulePart, member, dots, fileSet);
  }
  return resolveAbsolute(modulePart, member, fileSet, options);
}
