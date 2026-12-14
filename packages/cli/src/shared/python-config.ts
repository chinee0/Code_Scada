/**
 * Python 源码根发现：pyrightconfig.json / pyproject.toml 的轻量读取。
 *
 * 刻意不引 TOML 依赖：只提取三处数组（pyright extraPaths、setuptools where、
 * pytest pythonpath），用行扫描足够，且不会把整份 TOML 语义带进 core/cli 边界。
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';

import type { PythonResolveOptions } from '@code-scada/core';

import { stripBom, stripJsonComments } from './config-load.js';
import { toPosix } from './sampling.js';

export interface PythonConfigContent {
  readonly pyprojectText: string | null;
  readonly pyrightText: string | null;
}

function asStringArray(value: unknown): string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
    ? (value as string[])
    : [];
}

function parsePyright(text: string | null): string[] {
  if (text === null) return [];
  try {
    const parsed = JSON.parse(stripJsonComments(stripBom(text))) as Record<string, unknown>;
    const roots = asStringArray(parsed['extraPaths']);
    const environments = Array.isArray(parsed['executionEnvironments'])
      ? parsed['executionEnvironments']
      : [];
    for (const entry of environments) {
      if (entry !== null && typeof entry === 'object') {
        roots.push(...asStringArray((entry as Record<string, unknown>)['extraPaths']));
      }
    }
    return roots;
  } catch {
    return [];
  }
}

function parseTomlStrings(raw: string): string[] {
  const values: string[] = [];
  for (const match of raw.matchAll(/"([^"\n]*)"|'([^'\n]*)'/g)) {
    const value = match[1] ?? match[2];
    if (value !== undefined) values.push(value);
  }
  return values;
}

function stripTomlComment(line: string): string {
  let quote: string | null = null;
  for (let index = 0; index < line.length; index += 1) {
    const char = line[index] ?? '';
    if (quote !== null) {
      if (char === '\\') index += 1;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") quote = char;
    else if (char === '#') return line.slice(0, index);
  }
  return line;
}

function closingBracket(text: string): number {
  let quote: string | null = null;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index] ?? '';
    if (quote !== null) {
      if (char === '\\') index += 1;
      else if (char === quote) quote = null;
      continue;
    }
    if (char === '"' || char === "'") quote = char;
    else if (char === ']') return index;
  }
  return -1;
}

function tomlArray(text: string, section: string, key: string): string[] {
  let current = '';
  let buffer: string | null = null;
  for (const rawLine of text.split(/\r?\n/)) {
    const line = stripTomlComment(rawLine);
    const header = /^\s*\[([^\]]+)\]\s*$/.exec(line);
    if (header) {
      current = header[1]?.trim() ?? '';
      buffer = null;
      continue;
    }
    if (current !== section) continue;
    if (buffer !== null) {
      buffer += `\n${line}`;
      const end = closingBracket(buffer);
      if (end !== -1) return parseTomlStrings(buffer.slice(0, end + 1));
      continue;
    }
    const assignment = new RegExp(`^\\s*${key}\\s*=\\s*(.*)$`).exec(line);
    if (!assignment) continue;
    const rest = assignment[1] ?? '';
    if (!rest.includes('[')) continue;
    const end = closingBracket(rest);
    if (end !== -1) return parseTomlStrings(rest.slice(0, end + 1));
    buffer = rest;
  }
  return [];
}

function parsePyproject(text: string | null): string[] {
  if (text === null) return [];
  return [
    ...tomlArray(text, 'tool.pyright', 'extraPaths'),
    ...tomlArray(text, 'tool.setuptools.packages.find', 'where'),
    ...tomlArray(text, 'tool.pytest.ini_options', 'pythonpath'),
  ];
}

function normalizeRoot(value: string): string | null {
  const posix = toPosix(value).replace(/^\.\//, '').replace(/\/+$/, '');
  return posix.startsWith('../') || isAbsolute(posix) ? null : posix;
}

function addUnique(out: string[], value: string): void {
  const normalized = normalizeRoot(value);
  if (normalized === null) return;
  if (!out.includes(normalized)) out.push(normalized);
}

function hasPythonSource(dir: string): boolean {
  if (!existsSync(dir)) return false;
  const hasDirectPython = (path: string): boolean => {
    try {
      return readdirSync(path, { withFileTypes: true }).some(
        (entry) => entry.isFile() && /\.pyi?$/.test(entry.name),
      );
    } catch {
      return false;
    }
  };
  try {
    return readdirSync(dir, { withFileTypes: true }).some((entry) => {
      if (entry.isFile()) return /\.pyi?$/.test(entry.name);
      if (!entry.isDirectory()) return false;
      const child = join(dir, entry.name);
      return existsSync(join(child, '__init__.py')) || existsSync(join(child, '__init__.pyi')) || hasDirectPython(child);
    });
  } catch {
    return false;
  }
}

/** 从 root 向上找 pyproject.toml / pyrightconfig.json；遇 .git 但无配置即停。 */
export function findUpPythonRoot(root: string): string | null {
  let dir = resolve(root);
  for (let depth = 0; depth < 32; depth += 1) {
    if (existsSync(join(dir, 'pyproject.toml')) || existsSync(join(dir, 'pyrightconfig.json'))) {
      return dir;
    }
    if (existsSync(join(dir, '.git'))) return null;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
  return null;
}

/** 从工作区读取并合并 Python 源码根。 */
export function loadPythonOptions(
  root: string,
  extraPaths: readonly string[] = [],
  configSourceRoots: readonly string[] = [],
): PythonResolveOptions {
  const samplingRoot = resolve(root);
  const configRoot = findUpPythonRoot(samplingRoot);
  const base = configRoot ?? samplingRoot;
  const roots: string[] = [];

  const addFromRoot = (value: string): void => {
    const absolute = isAbsolute(value) ? value : resolve(samplingRoot, value);
    const rel = relative(base, absolute);
    if (!rel.startsWith('..') && !isAbsolute(rel)) addUnique(roots, rel === '' ? '' : rel);
  };
  const addFromConfig = (value: string): void => {
    const absolute = isAbsolute(value) ? value : resolve(base, value);
    const rel = relative(base, absolute);
    if (!rel.startsWith('..') && !isAbsolute(rel)) addUnique(roots, rel === '' ? '' : rel);
  };

  for (const path of extraPaths) addFromRoot(path);
  for (const path of configSourceRoots) addFromRoot(path);

  if (configRoot !== null) {
    const pyright = join(configRoot, 'pyrightconfig.json');
    const pyproject = join(configRoot, 'pyproject.toml');
    const pyrightText = existsSync(pyright) ? readFileSync(pyright, 'utf8') : null;
    const pyprojectText = existsSync(pyproject) ? readFileSync(pyproject, 'utf8') : null;
    for (const path of parsePyright(pyrightText)) addFromConfig(path);
    for (const path of parsePyproject(pyprojectText)) addFromConfig(path);
  }

  if (hasPythonSource(join(base, 'src'))) addUnique(roots, 'src');
  addUnique(roots, '');

  const strip = configRoot === null ? null : relative(configRoot, samplingRoot);
  if (strip === null || strip === '' || strip.startsWith('..') || isAbsolute(strip)) {
    return { sourceRoots: roots };
  }
  return {
    sourceRoots: roots,
    stripPrefix: toPosix(strip).replace(/\/+$/, ''),
  };
}

/** Git 历史快照：只吃 commit 内文本与文件列表，不读工作区。 */
export function pythonOptionsFromCommit(
  content: PythonConfigContent,
  filePaths: readonly string[],
  extraRoots: readonly string[] = [],
): PythonResolveOptions {
  const roots: string[] = [];
  for (const path of extraRoots) addUnique(roots, path);
  for (const path of parsePyright(content.pyrightText)) addUnique(roots, path);
  for (const path of parsePyproject(content.pyprojectText)) addUnique(roots, path);
  if (filePaths.some((path) => path.startsWith('src/') && /\.pyi?$/.test(path))) {
    addUnique(roots, 'src');
  }
  addUnique(roots, '');
  return { sourceRoots: roots };
}
