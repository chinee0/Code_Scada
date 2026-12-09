/**
 * 配置加载：`scada.yaml` → 已解析对象 → `core.resolveConfig()`。
 *
 * 分工（保持不变式）：YAML / JSONC 解析属于 I/O 侧的文本处理，放在 cli；
 * core 只吃普通对象，因此同一份逻辑既能用于工作区文件，也能用于 `git show` 取出的历史文本。
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import { resolveConfig } from '@code-scada/core';
import type { PathMapping, ResolvedConfig, ScadaConfigInput } from '@code-scada/core';
import { parse as parseYaml } from 'yaml';

import { DEFAULT_SAMPLING, toPosix } from './sampling.js';
import type { SamplingOptions } from './sampling.js';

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
  return {
    includeTests: includeTests === true,
    exclude: (exclude as string[] | undefined) ?? [],
  };
}

/** 由已解析对象与来源标签组装 LoadedConfig。零配置传 `null`。 */
export function configFromObject(
  raw: Record<string, unknown> | null,
  source: string | null,
): LoadedConfig {
  if (raw === null) {
    return { resolved: resolveConfig(null), raw: null, sampling: DEFAULT_SAMPLING, source };
  }
  return {
    resolved: resolveConfig(raw as unknown as ScadaConfigInput),
    raw: raw as unknown as ScadaConfigInput,
    sampling: readSampling(raw),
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

/** 从工作区读 tsconfig 映射；没有则返回 null（相对路径照常解析）。 */
export function loadPathMapping(root: string): PathMapping | null {
  const candidate = join(root, 'tsconfig.json');
  if (!existsSync(candidate)) return null;
  return parseTsconfigText(readFileSync(candidate, 'utf8'), '.');
}
