/**
 * 配置加载：`scada.yaml` → 已解析对象 → `core.resolveConfig()`。
 *
 * 分工（保持不变式）：YAML / JSONC 解析属于 I/O 侧的文本处理，放在 cli；
 * core 只吃普通对象，因此同一份逻辑既能用于工作区文件，也能用于 `git show` 取出的历史文本。
 */

import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve } from 'node:path';

import { resolveConfig } from '@code-scada/core';
import type { PathMapping, ResolvedConfig, ScadaConfigInput } from '@code-scada/core';
import { parse as parseYaml } from 'yaml';

import { DEFAULT_SAMPLING, toPosix } from './sampling.js';
import type { SamplingOptions } from './sampling.js';
import type { LanguageId } from './language-detect.js';

export class ConfigFileError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigFileError';
  }
}

export interface LoadedConfig {
  readonly resolved: ResolvedConfig;
  readonly raw: ScadaConfigInput | null;
  readonly sampling: SamplingOptions;
  /** `scada.yaml` 的 `python.sourceRoots`；未配置为空数组。 */
  readonly pythonSourceRoots: readonly string[];
  /** 实际读取的配置文件绝对路径；零配置时为 null。 */
  readonly source: string | null;
}

/**
 * 去掉 UTF-8 BOM。
 *
 * Windows 上一堆工具（PowerShell 的 `Set-Content -Encoding utf8`、旧版 Visual Studio、
 * 某些构建脚本）会写带 BOM 的文件。`JSON.parse` 遇到 BOM 会直接抛
 * "Unexpected token" —— 而用户看到的只是一个"无法解析"的错误，完全看不出是 BOM。
 * 这个坑是在真实样本仓上第一次跑就撞到的。
 */
export function stripBom(text: string): string {
  return text.charCodeAt(0) === 0xfeff ? text.slice(1) : text;
}

/**
 * 去掉 JSONC 的注释（`tsconfig.json` 允许注释，`JSON.parse` 不允许）。
 * 必须感知字符串与转义，否则 `"http://x"` 里的 `//` 会被当成注释吃掉。
 */
export function stripJsonComments(text: string): string {
  let out = '';
  let index = 0;
  let inString = false;
  let quote = '';
  while (index < text.length) {
    const char = text[index] ?? '';
    const next = text[index + 1] ?? '';
    if (inString) {
      out += char;
      if (char === '\\') {
        out += next;
        index += 2;
        continue;
      }
      if (char === quote) inString = false;
      index += 1;
      continue;
    }
    if (char === '"' || char === "'") {
      inString = true;
      quote = char;
      out += char;
      index += 1;
      continue;
    }
    if (char === '/' && next === '/') {
      while (index < text.length && text[index] !== '\n') index += 1;
      continue;
    }
    if (char === '/' && next === '*') {
      index += 2;
      while (index < text.length && !(text[index] === '*' && text[index + 1] === '/')) index += 1;
      index += 2;
      continue;
    }
    out += char;
    index += 1;
  }
  // 容忍尾逗号
  return out.replace(/,(\s*[}\]])/g, '$1');
}

/** 解析 `scada.yaml` 文本。空文件视为零配置。 */
export function parseScadaYaml(text: string): Record<string, unknown> | null {
  const trimmed = stripBom(text).trim();
  if (trimmed === '') return null;
  const parsed: unknown = parseYaml(trimmed);
  if (parsed === null || parsed === undefined) return null;
  if (typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new ConfigFileError('scada.yaml 顶层必须是对象');
  }
  return parsed as Record<string, unknown>;
}

function readSampling(raw: Record<string, unknown> | null): SamplingOptions {
  if (raw === null) return DEFAULT_SAMPLING;
  const sampling = raw['sampling'];
  if (sampling === undefined || sampling === null) return DEFAULT_SAMPLING;
  if (typeof sampling !== 'object' || Array.isArray(sampling)) {
    throw new ConfigFileError('sampling 必须是对象');
  }
  const record = sampling as Record<string, unknown>;
  const includeTests = record['includeTests'];
  if (includeTests !== undefined && typeof includeTests !== 'boolean') {
    throw new ConfigFileError('sampling.includeTests 必须是布尔值');
  }
  const exclude = record['exclude'];
  if (exclude !== undefined) {
    if (!Array.isArray(exclude) || exclude.some((item) => typeof item !== 'string')) {
      throw new ConfigFileError('sampling.exclude 必须是字符串数组');
    }
  }
  const include = record['include'];
  if (include !== undefined) {
    if (!Array.isArray(include) || include.some((item) => typeof item !== 'string')) {
      throw new ConfigFileError('sampling.include 必须是字符串数组');
    }
  }
  const languages = record['languages'];
  if (
    languages !== undefined &&
    (!Array.isArray(languages) ||
      languages.some((item) => item !== 'ts' && item !== 'python'))
  ) {
    throw new ConfigFileError("sampling.languages 只能是 'ts' | 'python' 数组");
  }
  return {
    includeTests: includeTests === true,
    exclude: (exclude as string[] | undefined) ?? [],
    include: (include as string[] | undefined) ?? [],
    ...(languages === undefined ? {} : { languages: languages as LanguageId[] }),
  };
}

function readPythonSourceRoots(raw: Record<string, unknown> | null): readonly string[] {
  if (raw === null) return [];
  const python = raw['python'];
  if (python === undefined || python === null) return [];
  if (typeof python !== 'object' || Array.isArray(python)) {
    throw new ConfigFileError('python 必须是对象');
  }
  const roots = (python as Record<string, unknown>)['sourceRoots'];
  if (roots === undefined) return [];
  if (!Array.isArray(roots) || roots.some((item) => typeof item !== 'string')) {
    throw new ConfigFileError('python.sourceRoots 必须是字符串数组');
  }
  return roots as string[];
}

/** 由已解析对象与来源标签组装 LoadedConfig。零配置传 `null`。 */
export function configFromObject(
  raw: Record<string, unknown> | null,
  source: string | null,
): LoadedConfig {
  if (raw === null) {
    return {
      resolved: resolveConfig(null),
      raw: null,
      sampling: DEFAULT_SAMPLING,
      pythonSourceRoots: [],
      source,
    };
  }
  return {
    resolved: resolveConfig(raw as unknown as ScadaConfigInput),
    raw: raw as unknown as ScadaConfigInput,
    sampling: readSampling(raw),
    pythonSourceRoots: readPythonSourceRoots(raw),
    source,
  };
}

/** 从工作区读取 `scada.yaml`；不存在则零配置。`explicitPath` 支持 `--config`。 */
export function loadConfig(root: string, explicitPath?: string | null): LoadedConfig {
  const candidate = explicitPath ?? join(root, 'scada.yaml');
  if (!existsSync(candidate)) {
    if (explicitPath !== undefined && explicitPath !== null) {
      throw new ConfigFileError(`指定的配置文件不存在: ${explicitPath}`);
    }
    return configFromObject(null, null);
  }
  return configFromText(readFileSync(candidate, 'utf8'), candidate);
}

/** 从文本加载（历史版本走这条路，不需要落盘）。 */
export function configFromText(text: string | null, source: string | null): LoadedConfig {
  if (text === null) return configFromObject(null, null);
  return configFromObject(parseScadaYaml(text), source);
}

/**
 * 读 `tsconfig.json` 的 `baseUrl` / `paths`。
 *
 * 返回值的 `baseUrl` 是**相对采样根**的 POSIX 路径（根目录写作 `''`），
 * 这样 core 的解析器不需要知道本机绝对路径。
 */
export function parseTsconfigText(text: string, tsconfigDirRel = '.'): PathMapping | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripJsonComments(stripBom(text)));
  } catch {
    throw new ConfigFileError('tsconfig.json 无法解析（不是合法 JSON/JSONC）');
  }
  if (parsed === null || typeof parsed !== 'object') return null;
  const compilerOptions = (parsed as Record<string, unknown>)['compilerOptions'];
  if (compilerOptions === undefined || compilerOptions === null) return null;
  if (typeof compilerOptions !== 'object') return null;

  const options = compilerOptions as Record<string, unknown>;
  const rawBaseUrl = options['baseUrl'];
  const rawPaths = options['paths'];

  let baseUrl: string | null = null;
  if (typeof rawBaseUrl === 'string') {
    const dir = tsconfigDirRel === '.' ? '' : toPosix(tsconfigDirRel);
    baseUrl = toPosix(join(dir === '' ? '' : dir, rawBaseUrl)).replace(/\/+$/, '');
    if (baseUrl === '.') baseUrl = '';
  }

  const paths: Record<string, string[]> = {};
  if (rawPaths !== undefined && rawPaths !== null && typeof rawPaths === 'object') {
    for (const [key, value] of Object.entries(rawPaths as Record<string, unknown>)) {
      if (Array.isArray(value) && value.every((item) => typeof item === 'string')) {
        paths[key] = value as string[];
      }
    }
  }

  if (baseUrl === null && Object.keys(paths).length === 0) return null;
  return { baseUrl, paths };
}

function isExistingFile(path: string): boolean {
  return existsSync(path) && statSync(path).isFile();
}

/** 从工作区读 tsconfig 映射；没有则返回 null（相对路径照常解析）。 */
export function loadPathMapping(root: string, explicitTsconfig: string | null = null): PathMapping | null {
  const explicit = explicitTsconfig !== null && explicitTsconfig.trim() !== '' ? explicitTsconfig : null;
  const tsconfigPath =
    explicit !== null
      ? isAbsolute(explicit)
        ? explicit
        : resolve(explicit)
      : findUpTsconfig(root);
  if (tsconfigPath === null || !isExistingFile(tsconfigPath)) {
    if (explicit !== null) {
      throw new ConfigFileError(`指定的 tsconfig 不存在: ${explicit}`);
    }
    return null;
  }

  const tsconfigDir = dirname(tsconfigPath);
  const own = readRawTsconfig(readFileSync(tsconfigPath, 'utf8'));

  let anchorDir = tsconfigDir;
  let baseUrlRaw = own.baseUrl;
  let paths = own.paths;

  // 单层 `extends`：自身没写 baseUrl/paths 时继承父配置。
  // 只支持单层是刻意的——多层继承的真实收益极低，而解析歧义会直接变成错误连线。
  if (baseUrlRaw === null && Object.keys(paths).length === 0 && own.extendsRel !== null) {
    const candidate = resolve(tsconfigDir, own.extendsRel);
    const parentPath = isExistingFile(candidate)
      ? candidate
      : isExistingFile(`${candidate}.json`)
        ? `${candidate}.json`
        : null;
    if (parentPath !== null) {
      const parent = readRawTsconfig(readFileSync(parentPath, 'utf8'));
      paths = parent.paths;
      baseUrlRaw = parent.baseUrl;
      anchorDir = dirname(parentPath);
    }
  }

  if (baseUrlRaw === null && Object.keys(paths).length === 0) return null;

  const resolvedRoot = resolve(root);
  const rawStrip = toPosix(relative(tsconfigDir, resolvedRoot)).replace(/\/+$/, '');
  const rootOutsideTsconfig =
    rawStrip === '..' ||
    rawStrip.startsWith('../') ||
    isAbsolute(rawStrip) ||
    /^[A-Za-z]:\//.test(rawStrip);

  if (!rootOutsideTsconfig) {
    // baseUrl 统一表达成"相对 tsconfig 目录"——core 只认这个坐标系。
    let baseUrl: string | null = null;
    if (baseUrlRaw !== null) {
      const absolute = resolve(anchorDir, baseUrlRaw);
      const rel = toPosix(relative(tsconfigDir, absolute)).replace(/\/+$/, '');
      baseUrl = rel === '.' ? '' : rel;
    }

    // 采样根在 tsconfig 目录之下时，paths 展开出的目标要先剥掉这段前缀。
    return {
      baseUrl,
      paths,
      ...(rawStrip === '' || rawStrip === '.' ? {} : { stripPrefix: rawStrip }),
    };
  }

  // `--tsconfig` 位于 `root` 子目录或兄弟目录时：禁用 `stripPrefix`，改以 `root` 为原点重基。
  let baseUrl: string | null = null;
  if (baseUrlRaw !== null) {
    const absolute = resolve(anchorDir, baseUrlRaw);
    const rel = toPosix(relative(resolvedRoot, absolute)).replace(/\/+$/, '');
    baseUrl = rel === '.' ? '' : rel;
  } else {
    const rebasedPaths: Record<string, string[]> = {};
    for (const [key, targets] of Object.entries(paths)) {
      rebasedPaths[key] = targets.map((target) =>
        toPosix(relative(resolvedRoot, resolve(anchorDir, target))).replace(/\/+$/, ''),
      );
    }
    paths = rebasedPaths;
  }

  return { baseUrl, paths };
}

/** `extends` 与编译器选项的原始读法（不做坐标系换算）。 */
interface RawTsconfig {
  readonly baseUrl: string | null;
  readonly paths: Record<string, string[]>;
  readonly extendsRel: string | null;
}

function readRawTsconfig(text: string): RawTsconfig {
  let parsed: unknown;
  try {
    parsed = JSON.parse(stripJsonComments(stripBom(text)));
  } catch {
    throw new ConfigFileError('tsconfig.json 无法解析（不是合法 JSON/JSONC）');
  }
  const empty: RawTsconfig = { baseUrl: null, paths: {}, extendsRel: null };
  if (parsed === null || typeof parsed !== 'object') return empty;

  const record = parsed as Record<string, unknown>;
  const rawExtends = record['extends'];
  const extendsRel =
    typeof rawExtends === 'string' && (rawExtends.startsWith('./') || rawExtends.startsWith('../'))
      ? rawExtends
      : null;

  const compilerOptions = record['compilerOptions'];
  if (compilerOptions === null || typeof compilerOptions !== 'object') {
    return { baseUrl: null, paths: {}, extendsRel };
  }
  const options = compilerOptions as Record<string, unknown>;
  const baseUrl = typeof options['baseUrl'] === 'string' ? options['baseUrl'] : null;

  const paths: Record<string, string[]> = {};
  const rawPaths = options['paths'];
  if (rawPaths !== null && typeof rawPaths === 'object') {
    for (const [key, value] of Object.entries(rawPaths as Record<string, unknown>)) {
      if (Array.isArray(value) && value.every((item) => typeof item === 'string')) {
        paths[key] = value as string[];
      }
    }
  }
  return { baseUrl, paths, extendsRel };
}

/**
 * 从 `root` 起逐级向上找最近的 `tsconfig.json`。
 *
 * 停止条件：某一层**有 `.git` 却没有 tsconfig** —— 再往上就是别的项目了，
 * 继续往上找到别人家的 tsconfig 比找不到更糟（会把不相干的 paths 装进来）。
 */
export function findUpTsconfig(root: string): string | null {
  let dir = resolve(root);
  for (let depth = 0; depth < 32; depth += 1) {
    const candidate = join(dir, 'tsconfig.json');
    if (existsSync(candidate)) return candidate;
    if (existsSync(join(dir, '.git'))) return null;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
  return null;
}
