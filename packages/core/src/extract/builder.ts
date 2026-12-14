/**
 * 快照构建：一次性构建 + 内存增量构建。
 *
 * 增量策略（SPEC §3.1 的 `<50ms` 目标全靠它）：
 * - **解析**（`createSourceFile`，贵）按文件缓存，只对变化文件重跑；
 * - **解析边**（字符串前缀/后缀匹配，便宜）每次全量重跑，因为文件集合一变，
 *   原本解析不到的说明符可能突然命中——只重算变化文件会让图悄悄过期。
 *
 * 缓存只在内存里，生命周期与 builder 实例一致。core 不写盘，也没法写盘：
 * 它连 `node:fs` 都没 import。
 */

import { toPosixRelPath } from '../model/canonical.js';
import { assembleSnapshot, selectAdapter } from './assemble.js';
import type { LanguageAdapter, ParsedFileFacts } from './language-adapter.js';
import { typescriptAdapter } from './typescript-adapter.js';
import type { PathMapping, PythonResolveOptions, Snapshot } from '../model/types.js';

export interface SnapshotOptions {
  /** 取样根（相对仓库，POSIX）。默认空串 = 仓库根。 */
  readonly root?: string;
  readonly mapping?: PathMapping | null;
  /** 旧单适配器入口；与 `adapters` 同时给时以 `adapters` 为准。 */
  readonly adapter?: LanguageAdapter;
  /** 多语言注册表；缺省 `[typescriptAdapter]`。 */
  readonly adapters?: readonly LanguageAdapter[];
  readonly python?: PythonResolveOptions | null;
}

export interface UpdateResult {
  readonly snapshot: Snapshot;
  /** 本次真正重解析的文件（升序）。用于观测增量是否真的增量。 */
  readonly reparsed: readonly string[];
  /** 本次被移除的文件（升序）。 */
  readonly removed: readonly string[];
  /** 文本未变因而跳过重解析的文件数。 */
  readonly skipped: number;
}

interface CacheEntry {
  readonly text: string;
  readonly facts: ParsedFileFacts;
}

/** 兼容旧单适配器：`adapters` 非空优先，其次 `adapter`，最后单 TS。 */
function adaptersFor(options: SnapshotOptions): readonly LanguageAdapter[] {
  if (options.adapters !== undefined && options.adapters.length > 0) return options.adapters;
  if (options.adapter !== undefined) return [options.adapter];
  return [typescriptAdapter];
}

/**
 * 增量构建器。
 *
 * 用法：
 * ```ts
 * const builder = new SnapshotBuilder({ root: '' });
 * builder.update(new Map(allFiles));          // 首轮全量
 * builder.update(new Map([['src/a.ts', next]])); // 之后单文件
 * ```
 * 传 `null` 表示删除该文件。
 */
export class SnapshotBuilder {
  private readonly root: string;
  private readonly mapping: PathMapping | null;
  private readonly adapters: readonly LanguageAdapter[];
  private readonly python: PythonResolveOptions | null;
  private readonly cache = new Map<string, CacheEntry>();

  constructor(options: SnapshotOptions = {}) {
    this.root = options.root ?? '';
    this.mapping = options.mapping ?? null;
    this.adapters = adaptersFor(options);
    this.python = options.python ?? null;
  }

  /** 当前已缓存的文件数。 */
  get fileCount(): number {
    return this.cache.size;
  }

  update(changes: ReadonlyMap<string, string | null>): UpdateResult {
    const reparsed: string[] = [];
    const removed: string[] = [];
    let skipped = 0;

    for (const [rawPath, text] of changes) {
      const path = toPosixRelPath(rawPath);
      if (text === null) {
        if (this.cache.delete(path)) removed.push(path);
        continue;
      }
      const existing = this.cache.get(path);
      if (existing !== undefined && existing.text === text) {
        skipped += 1;
        continue;
      }
      this.cache.set(path, {
        text,
        facts: selectAdapter(path, this.adapters).parseFile(path, text),
      });
      reparsed.push(path);
    }

    reparsed.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    removed.sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));

    const facts = new Map<string, ParsedFileFacts>();
    for (const [path, entry] of this.cache) facts.set(path, entry.facts);

    return {
      snapshot: assembleSnapshot(this.root, facts, this.mapping, {
        adapters: this.adapters,
        python: this.python,
      }),
      reparsed,
      removed,
      skipped,
    };
  }

  /** 取当前快照（不重算解析，只重新拼装一次）。 */
  snapshot(): Snapshot {
    const facts = new Map<string, ParsedFileFacts>();
    for (const [path, entry] of this.cache) facts.set(path, entry.facts);
    return assembleSnapshot(this.root, facts, this.mapping, {
      adapters: this.adapters,
      python: this.python,
    });
  }
}

/**
 * 一次性构建（无缓存复用）。给 `diff` 这种"两边各算一次就扔"的场景用。
 *
 * 与 `new SnapshotBuilder(opts).update(all).snapshot` 产出逐字节相同——
 * 两条路径共用 `assembleSnapshot`，这是刻意设计，且有单测守着。
 */
export function buildSnapshot(
  files: ReadonlyMap<string, string>,
  options: SnapshotOptions = {},
): Snapshot {
  const adapters = adaptersFor(options);
  const facts = new Map<string, ParsedFileFacts>();
  for (const [rawPath, text] of files) {
    const path = toPosixRelPath(rawPath);
    facts.set(path, selectAdapter(path, adapters).parseFile(path, text));
  }
  return assembleSnapshot(options.root ?? '', facts, options.mapping ?? null, {
    adapters,
    python: options.python ?? null,
  });
}
