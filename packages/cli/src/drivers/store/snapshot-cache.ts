/**
 * 历史快照缓存：`.scada/cache/<commit-sha>.json`。
 *
 * 两条硬约束：
 * 1. **当前工作区永远实时重算**，绝不读缓存冒充"现在"；缓存只服务历史 commit。
 * 2. 读缓存前校验 `schemaVersion`，不匹配就当作不存在（自动失效重算）。
 *    否则升级 core 之后会拿旧结构去渲染新 UI，出一堆看不懂的错。
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { SCHEMA_VERSION, serializeSnapshot } from '@code-scada/core';
import type { Snapshot } from '@code-scada/core';

import { DEFAULT_SAMPLING_FINGERPRINT } from '../../shared/sampling.js';
import { cacheDir } from './scada-dir.js';

/**
 * 缓存文件名。
 *
 * 默认采样口径下就是 SPEC 说的 `.scada/cache/<commit-sha>.json`；
 * 非默认采样（`--include-tests`、自定义 exclude）会加一个口径指纹后缀。
 * 宁可文件名略有出入，也不能让"带测试"和"不带测试"的两张图互相冒用。
 */
export function cacheFile(
  root: string,
  sha: string,
  fingerprint: string = DEFAULT_SAMPLING_FINGERPRINT,
): string {
  const suffix = fingerprint === DEFAULT_SAMPLING_FINGERPRINT ? '' : `-${fingerprint}`;
  return join(cacheDir(root), `${sha}${suffix}.json`);
}

/** 读历史快照缓存；文件不存在、内容损坏、schemaVersion 不匹配都返回 null。 */
export function readCachedSnapshot(
  root: string,
  sha: string,
  fingerprint: string = DEFAULT_SAMPLING_FINGERPRINT,
): Snapshot | null {
  const file = cacheFile(root, sha, fingerprint);
  if (!existsSync(file)) return null;
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (parsed === null || typeof parsed !== 'object') return null;
    const record = parsed as { schemaVersion?: unknown };
    if (record.schemaVersion !== SCHEMA_VERSION) return null;
    return parsed as Snapshot;
  } catch {
    return null;
  }
}

/** 写历史快照缓存（规范化序列化，保证同一 commit 缓存字节稳定）。 */
export function writeCachedSnapshot(
  root: string,
  sha: string,
  snapshot: Snapshot,
  fingerprint: string = DEFAULT_SAMPLING_FINGERPRINT,
): void {
  mkdirSync(cacheDir(root), { recursive: true });
  writeFileSync(cacheFile(root, sha, fingerprint), serializeSnapshot(snapshot), 'utf8');
}
