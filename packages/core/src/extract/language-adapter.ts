/**
 * 语言适配器契约。
 *
 * 与语言无关的部分（路径归一、排序、序列化、归层、异变、告警）全部在 core 的通用层，
 * 只有"源码文本 → 声明 + import 事实"这一步交给适配器。M2 加 Python 只需实现本接口，
 * 不必碰 `assemble` / `DiffEngine` / `AlertEngine`。
 *
 * 约定：适配器**只吃内存字符串**。禁止在适配器内部读盘——否则 Step 2 的
 * `git show` 纯内存历史解析就得另写一套引擎。
 */

import type { PathMapping, PythonResolveOptions, TopLevelDecl } from '../model/types.js';
import type { ResolveResult } from './resolve-module.js';

/** 源码里出现的一条模块级引用（import 或 re-export），尚未解析成路径。 */
export interface RawImport {
  readonly specifier: string;
  /** `import type { X }` / `import { type X }` / `export type { X } from` 等 → true。 */
  readonly typeOnly: boolean;
  /** 1-based。 */
  readonly line: number;
  /** 仅 Python 函数/方法体内的延迟 import 为 true。 */
  readonly deferred?: boolean;
}

/** 一个文件的解析产物。纯数据，可安全缓存。 */
export interface ParsedFileFacts {
  readonly loc: number;
  readonly decls: readonly TopLevelDecl[];
  readonly imports: readonly RawImport[];
}

/** 解析一条原始 import 时可用的纯数据上下文（不含任何 I/O 句柄）。 */
export interface ResolveContext {
  readonly tsMapping?: PathMapping | null;
  readonly python?: PythonResolveOptions | null;
}

export interface LanguageAdapter {
  /** 稳定标识，会进日志但不进快照（进快照就会让 M2 加语言时全量快照失效）。 */
  readonly id: string;
  /** 本适配器接管的文件后缀，小写，含点。 */
  readonly extensions: readonly string[];
  parseFile(path: string, text: string): ParsedFileFacts;
  resolveImport(
    raw: RawImport,
    importer: string,
    fileSet: ReadonlySet<string>,
    context: ResolveContext,
  ): ResolveResult;
}
