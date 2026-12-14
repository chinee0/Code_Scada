/**
 * 语言探测：显式参数 > 桌面端项目类型 > scada.yaml > 文件系统标记/扩展名。
 * 只读文件系统，零子进程；纯 TS 仓不会因为这里碰 Python 依赖。
 */

import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';

import { DEFAULT_EXCLUDED_DIRS, matchesInclude, mayContainIncluded } from './sampling.js';

export type LanguageId = 'ts' | 'python';
export type ProjectLanguageHint = 'auto' | 'ts' | 'python' | 'mixed';

export class LanguageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'LanguageError';
  }
}

const PYTHON_MARKERS = [
  'pyproject.toml',
  'setup.py',
  'setup.cfg',
  'requirements.txt',
  'Pipfile',
  'pyrightconfig.json',
];
const TS_MARKERS = ['package.json', 'tsconfig.json'];
const TS_EXTS = ['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'];
const PY_EXTS = ['.py', '.pyi'];

function normalize(ids: Iterable<LanguageId>): LanguageId[] {
  const values = new Set(ids);
  return (['ts', 'python'] as const).filter((id) => values.has(id));
}

export function parseLangArg(raw: string | null | undefined): LanguageId[] | null {
  const text = (raw ?? '').trim().toLowerCase();
  if (text === '' || text === 'auto') return null;
  const parts = text
    .split(',')
    .map((part) => part.trim())
    .filter((part) => part !== '');
  if (parts.length === 0 || parts.some((part) => part !== 'ts' && part !== 'python')) {
    throw new LanguageError(`--lang 只能是 auto / ts / python / ts,python，收到: ${raw}`);
  }
  return normalize(parts as LanguageId[]);
}

export function languagesForProjectType(type: ProjectLanguageHint | null | undefined): LanguageId[] | null {
  if (type === 'ts') return ['ts'];
  if (type === 'python') return ['python'];
  if (type === 'mixed') return ['ts', 'python'];
  return null;
}

export interface DetectLanguagesInput {
  readonly root: string;
  readonly scope?: readonly string[];
  readonly explicit?: readonly LanguageId[] | null;
  readonly config?: readonly LanguageId[] | null;
  readonly projectType?: ProjectLanguageHint | null;
}

interface ScanResult {
  readonly ts: boolean;
  readonly python: boolean;
}

function scanSources(root: string, scope: readonly string[]): ScanResult {
  let ts = false;
  let python = false;
  const walk = (dir: string, relativeDir: string): void => {
    if (ts && python) return;
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const relative = relativeDir === '' ? entry.name : `${relativeDir}/${entry.name}`;
      if (entry.isDirectory()) {
        if (DEFAULT_EXCLUDED_DIRS.includes(entry.name)) continue;
        if (!mayContainIncluded(relative, scope)) continue;
        walk(join(dir, entry.name), relative);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!matchesInclude(relative, scope)) continue;
      const lower = entry.name.toLowerCase();
      if (TS_EXTS.some((ext) => lower.endsWith(ext))) ts = true;
      if (PY_EXTS.some((ext) => lower.endsWith(ext))) python = true;
      if (ts && python) return;
    }
  };
  walk(root, '');
  return { ts, python };
}

export function detectLanguages(input: DetectLanguagesInput): LanguageId[] {
  const explicit = input.explicit !== null && input.explicit !== undefined
    ? normalize(input.explicit)
    : [];
  if (explicit.length > 0) return explicit;

  const fromProject = languagesForProjectType(input.projectType);
  if (fromProject !== null) return fromProject;

  const config = input.config !== null && input.config !== undefined ? normalize(input.config) : [];
  if (config.length > 0) return config;

  const hasPythonMarker = PYTHON_MARKERS.some((marker) => existsSync(join(input.root, marker)));
  const hasTsMarker = TS_MARKERS.some((marker) => existsSync(join(input.root, marker)));
  if (hasPythonMarker && !hasTsMarker) return ['python'];
  if (hasTsMarker && !hasPythonMarker) return ['ts'];

  const scanned = scanSources(input.root, input.scope ?? []);
  if (scanned.ts && scanned.python) return ['ts', 'python'];
  return scanned.python ? ['python'] : ['ts'];
}
