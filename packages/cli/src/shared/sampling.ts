/**
 * 采样规则：哪些文件进快照。
 *
 * 默认排除的面（用户 Step 2 裁决 §6#11）：
 * - 依赖与产物目录：`node_modules/`、`dist/`、`build/`、`out/`、`coverage/`、`.next/`、`.turbo/`
 * - 运行态与版本库：`.scada/`、`.git/`
 * - 测试文件：`*.test.*`、`*.spec.*`，以及 `__tests__/`、`__mocks__/`、`__fixtures__/`
 *
 * 刻意**不**排除名为 `test/`、`tests/` 的目录：很多仓库把真实源码放在这种目录里，
 * 按目录名一刀切会静默吞掉半个仓库。文件名模式已经覆盖了绝大多数测试文件。
 *
 * 开关：`--include-tests` 或 `scada.yaml` 里 `sampling.includeTests: true`
 * 可把测试文件重新纳入（例如想观察测试本身的依赖结构）。
 */

import { readdirSync, readFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join, sep } from 'node:path';

import type { LanguageId } from './language-detect.js';

/** 会被解析的 TS/JS 后缀。与 `@code-scada/core` 的 TS 适配器保持一致。 */
export const SOURCE_EXTENSIONS: readonly string[] = [
  '.ts',
  '.tsx',
  '.mts',
  '.cts',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
];

export const PYTHON_SOURCE_EXTENSIONS: readonly string[] = ['.py', '.pyi'];

/** 默认跳过的目录名（任意层级）。 */
export const DEFAULT_EXCLUDED_DIRS: readonly string[] = [
  'node_modules',
  'dist',
  'build',
  'out',
  'coverage',
  '.git',
  '.scada',
  '.next',
  '.turbo',
  '.cache',
  '.idea',
  '__pycache__',
  '.venv',
  'venv',
  '.mypy_cache',
  '.pytest_cache',
  '.ruff_cache',
  '.tox',
  '.eggs',
  'site-packages',
];

const TEST_DIRS: readonly string[] = ['__tests__', '__mocks__', '__fixtures__'];
const TEST_FILE_RE = /\.(test|spec)\.[cm]?[jt]sx?$/;
const PYTHON_TEST_FILE_RE = /(^|\/)(test_[^/]+\.pyi?|[^/]+_test\.pyi?|conftest\.py)$/;

/**
 * 第三方构建产物：压缩/打包后的库会被当成"业务层文件"混进图里
 * （`pdf.min.js`、`vendor.bundle.js` 这类）。它们不是我们写的代码，不该出现在结构图上。
 */
const VENDOR_BUNDLE_RE = /\.(min|bundle)\.[cm]?js$/;

export interface SamplingOptions {
  /** true 时把测试文件/测试目录也纳入采样。默认 false。 */
  readonly includeTests: boolean;
  /** 额外排除项：目录名（任意层级）或路径前缀（相对采样根）。 */
  readonly exclude: readonly string[];
  /**
   * 非空时**只**采样这些前缀（相对采样根）。
   *
   * 大仓的真实用法：`--root <项目根> --scope src/features/sample`。
   * 这样 tsconfig 的 `paths` 仍然按仓根解析（别名不丢），但只有目标子树进图。
   */
  readonly include?: readonly string[];
  /** 本次采样的语言；缺省等价 `['ts']`，保持旧调用方与指纹兼容。 */
  readonly languages?: readonly LanguageId[];
  /** 仅用于历史缓存隔离的 Python 源码根；工作区解析由 pythonOptions 负责。 */
  readonly pythonPaths?: readonly string[];
}

export const DEFAULT_SAMPLING: SamplingOptions = { includeTests: false, exclude: [], include: [] };

/**
 * 采样参数的指纹。
 *
 * 历史快照缓存必须区分采样口径：同一个 commit，`--include-tests` 与否产出的是**两张不同的图**。
 * 只按 sha 缓存会让第二次带不同参数的调用读到上一次的结果，而且是静默的错。
 */
export function samplingFingerprint(options: SamplingOptions): string {
  // include 必须进指纹：同一 commit、不同子树 = 两张不同的图，共用缓存就是静默串味。
  const key = `${options.includeTests ? '1' : '0'}|${[...(options.exclude ?? [])].sort().join(',')}|${[...(options.include ?? [])].sort().join(',')}`;
  const languages = [...new Set(options.languages ?? ['ts'])].sort();
  const lang = languages.length === 1 && languages[0] === 'ts' ? '' : `|lang=${languages.join(',')}`;
  const pythonPaths = [...new Set(options.pythonPaths ?? [])].sort();
  const py = pythonPaths.length === 0 ? '' : `|py=${pythonPaths.join(',')}`;
  return createHash('sha1').update(`${key}${lang}${py}`, 'utf8').digest('hex').slice(0, 8);
}

export const DEFAULT_SAMPLING_FINGERPRINT = samplingFingerprint(DEFAULT_SAMPLING);

export function toPosix(value: string): string {
  return value.split(sep).join('/').replace(/\\/g, '/');
}

export function isSourceFile(relPath: string, languages: readonly LanguageId[] = ['ts']): boolean {
  if (VENDOR_BUNDLE_RE.test(relPath)) return false;
  const lower = relPath.toLowerCase();
  return languages.some((language) =>
    language === 'python'
      ? PYTHON_SOURCE_EXTENSIONS.some((ext) => lower.endsWith(ext))
      : SOURCE_EXTENSIONS.some((ext) => lower.endsWith(ext)),
  );
}

export function isTestFile(relPath: string): boolean {
  return TEST_FILE_RE.test(relPath) || PYTHON_TEST_FILE_RE.test(relPath);
}

export function isInTestDir(relPath: string): boolean {
  const segments = relPath.split('/');
  segments.pop();
  return segments.some((segment) => TEST_DIRS.includes(segment));
}

export function isExcludedPath(relPath: string, exclude: readonly string[]): boolean {
  const segments = relPath.split('/');
  segments.pop();
  if (segments.some((segment) => DEFAULT_EXCLUDED_DIRS.includes(segment))) return true;
  return exclude.some((entry) => {
    const trimmed = entry.replace(/\/+$/, '');
    if (trimmed === '') return false;
    if (trimmed.includes('/')) return relPath === trimmed || relPath.startsWith(`${trimmed}/`);
    // 裸名既可能是目录名，也可能是**根下某个文件**（如 vitest.config.ts）。
    // 只判目录段会把根文件漏掉，于是它变成 _unlayered 并亮琥珀。
    return relPath === trimmed || segments.includes(trimmed);
  });
}

/** 归一化一条 include 前缀：反斜杠转 POSIX、去掉前导 `./` 与尾随 `/`。 */
function normalizeIncludePrefix(entry: string): string {
  return entry
    .replace(/\\/g, '/')
    .replace(/^\.\//, '')
    .replace(/\/+$/, '');
}

/** 前缀匹配：按**路径段**匹配，`src/a.ts` 不会被 `src/ab` 误命中。 */
export function matchesInclude(relPath: string, include: readonly string[] | undefined): boolean {
  const prefixes = (include ?? []).map(normalizeIncludePrefix).filter((entry) => entry !== '');
  if (prefixes.length === 0) return true;
  return prefixes.some((prefix) => relPath === prefix || relPath.startsWith(`${prefix}/`));
}

/** 单个路径是否应进入快照。纯函数，Git 路径与工作区路径共用一套判定。 */
export function shouldSample(relPath: string, options: SamplingOptions = DEFAULT_SAMPLING): boolean {
  if (relPath === '') return false;
  if (!isSourceFile(relPath, options.languages)) return false;
  if (!matchesInclude(relPath, options.include)) return false;
  if (isExcludedPath(relPath, options.exclude)) return false;
  if (!options.includeTests && (isTestFile(relPath) || isInTestDir(relPath))) return false;
  return true;
}

/**
 * 递归扫描工作区，返回 `相对路径(POSIX) → 源码文本`。
 *
 * 只有 `packages/cli` 允许读盘；core 收到的永远是这张内存 Map。
 */
export interface SamplingStats {
  readonly sampled: number;
  /** 因为是测试文件/测试目录而被跳过（且未开 `--include-tests`）。 */
  readonly excludedTests: number;
  /** 因为 `exclude` 规则或 include 前缀不匹配而跳过。 */
  readonly excludedByRule: number;
  /** 因 `--scope` / `sampling.include` 剪枝跳过的目录前缀（升序去重，不递归进入）。 */
  readonly prunedDirs: readonly string[];
}

/**
 * 这个目录还可能包含 include 目标吗？不可能就直接剪枝，别在大仓里白扫几万目录。
 * 采样扫描与语言探测共用同一套目录语义，避免两份实现漂移。
 */
export function mayContainIncluded(
  relativeDir: string,
  include: readonly string[] | undefined,
): boolean {
  if (relativeDir === '' || include === undefined || include.length === 0) return true;
  const prefixes = include.map(normalizeIncludePrefix).filter((entry) => entry !== '');
  return prefixes.some(
    (prefix) =>
      prefix === relativeDir ||
      prefix.startsWith(`${relativeDir}/`) ||
      relativeDir.startsWith(`${prefix}/`),
  );
}

/**
 * 递归扫描工作区，返回 `相对路径(POSIX) → 源码文本`。
 *
 * 只有 `packages/cli` 允许读盘；core 收到的永远是这张内存 Map。
 */
export function collectWorkspaceFiles(
  root: string,
  options: SamplingOptions = DEFAULT_SAMPLING,
): Map<string, string> {
  return collectWorkspaceFilesWithStats(root, options).files;
}

/**
 * 带统计的扫描。
 *
 * 两条性能约束（别为了数字好看牺牲它们）：
 * 1. **不取消目录剪枝**——scope 之外的目录只记一个前缀，绝不递归进去数文件；
 * 2. 统计只在**已经遍历到的目录内**做，不额外多扫一遍磁盘。
 */
export function collectWorkspaceFilesWithStats(
  root: string,
  options: SamplingOptions = DEFAULT_SAMPLING,
): { readonly files: Map<string, string>; readonly stats: SamplingStats } {
  const files = new Map<string, string>();
  const pruned = new Set<string>();
  let excludedTests = 0;
  let excludedByRule = 0;

  const walk = (absoluteDir: string, relativeDir: string): void => {
    let entries;
    try {
      entries = readdirSync(absoluteDir, { withFileTypes: true });
    } catch {
      return; // 权限不足或目录在遍历中被删除：静默跳过，不中断整次采样
    }
    for (const entry of entries) {
      const relative = relativeDir === '' ? entry.name : `${relativeDir}/${entry.name}`;
      if (entry.isDirectory()) {
        if (DEFAULT_EXCLUDED_DIRS.includes(entry.name)) continue;
        if (options.exclude.includes(entry.name)) continue;
        if (!mayContainIncluded(relative, options.include)) {
          pruned.add(relative);
          continue;
        }
        walk(join(absoluteDir, entry.name), relative);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!isSourceFile(relative, options.languages)) continue; // 非源码（md/json）不算"被排除"，本来就不是采样对象

      if (!matchesInclude(relative, options.include)) {
        excludedByRule += 1;
        continue;
      }
      if (isExcludedPath(relative, options.exclude)) {
        excludedByRule += 1;
        continue;
      }
      if (!options.includeTests && (isTestFile(relative) || isInTestDir(relative))) {
        excludedTests += 1;
        continue;
      }
      try {
        files.set(relative, readFileSync(join(absoluteDir, entry.name), 'utf8'));
      } catch {
        // 读失败（例如并发删除）就跳过，宁可少一个文件也不让整次采样失败
      }
    }
  };
  walk(root, '');

  return {
    files,
    stats: {
      sampled: files.size,
      excludedTests,
      excludedByRule,
      prunedDirs: [...pruned].sort(),
    },
  };
}
