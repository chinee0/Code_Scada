/**
 * 文件监听：`fs.watch` + 去抖队列。
 *
 * 取舍：只用 Node 内置 `fs.watch`，不引 chokidar。Windows / macOS 支持 `recursive`，
 * Linux 内核级不支持——那边会退化成只监听根目录一层（会漏掉深层改动）。
 * 这是**已知上限**，升级路径就是换 chokidar，等真需要跨平台再说。
 *
 * 事件到达后不是立刻重算：编辑器的"保存"往往对应多次事件（临时文件 rename 等），
 * 去抖 120ms 后一次性提交，避免一次保存触发十几次全图重算。
 */

import { existsSync, readFileSync, watch } from 'node:fs';
import type { FSWatcher } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, resolve } from 'node:path';

import { findGitDir } from '../git/repo.js';
import type { Logger } from '../../shared/log.js';
import { shouldSample, toPosix } from '../../shared/sampling.js';
import type { SamplingOptions } from '../../shared/sampling.js';

export interface WatcherOptions {
  readonly root: string;
  readonly sampling: SamplingOptions;
  readonly logger: Logger;
  readonly debounceMs?: number;
  readonly onChanges: (changes: Map<string, string | null>) => void;
  /**
   * `.git` 目录有动静时回调（典型场景：用户在 `dev` 挂着时 `git commit`）。
   * 不传就不监听 `.git`，省一个 inotify/watch 句柄。
   */
  readonly onGitChange?: () => void;
  /** 显式 `--config` 绝对化路径；目录监听，兼容仓外 / 自定义文件名与原子重命名保存。 */
  readonly configPath?: string | null;
  /** 配置文件落盘后的刷新回调（与源码批次分开，绝不进入 diskChangeListeners）。 */
  readonly onConfigChange?: () => void;
}

export interface WatcherHandle {
  close(): void;
  /** 退化警告（Linux 无 recursive）是否已触发。 */
  readonly degraded: boolean;
}

const CONFIG_FILES: readonly string[] = ['scada.yaml', 'tsconfig.json'];

export function startWatcher(options: WatcherOptions): WatcherHandle {
  const { root, sampling, logger, onChanges } = options;
  const debounceMs = options.debounceMs ?? 120;

  const pending = new Set<string>();
  let timer: ReturnType<typeof setTimeout> | null = null;
  let closed = false;
  let degraded = false;

  const relativize = (filename: string): string | null => {
    const absolute = isAbsolute(filename) ? filename : resolve(root, filename);
    const rel = relative(root, absolute);
    if (rel === '' || rel.startsWith('..')) return null;
    return toPosix(rel);
  };

  const flush = (): void => {
    timer = null;
    if (closed) return;
    const batch = [...pending];
    pending.clear();

    const changes = new Map<string, string | null>();
    for (const rel of batch) {
      if (!CONFIG_FILES.includes(rel) && !shouldSample(rel, sampling)) continue;
      try {
        changes.set(rel, readFileSync(resolve(root, rel), 'utf8'));
      } catch {
        // 读不到就是被删了（或正在被写）。交给 core 当作删除处理，删不存在的文件是 no-op。
        changes.set(rel, null);
      }
    }
    if (changes.size > 0) onChanges(changes);
  };

  const schedule = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = setTimeout(flush, debounceMs);
  };

  const attach = (recursive: boolean): FSWatcher =>
    watch(root, { recursive }, (_event, filename) => {
      if (filename === null) {
        // 平台没给文件名：无法增量，只能等下一次明确事件。
        return;
      }
      const rel = relativize(String(filename));
      if (rel === null) return;
      pending.add(rel);
      schedule();
    });

  let watcher: FSWatcher;
  try {
    watcher = attach(true);
  } catch (error) {
    degraded = true;
    const message = error instanceof Error ? error.message : String(error);
    logger.warn(`递归监听不可用（${message}），退化为仅监听根目录一层；深层改动可能漏推`);
    watcher = attach(false);
  }

  // 单独盯 .git：commit 只改引用文件，工作区一个文件都不动，
  // 光靠源码事件永远等不到那次"基线该推进了"。
  const onGitChange = options.onGitChange;
  let gitWatcher: FSWatcher | null = null;
  let gitTimer: ReturnType<typeof setTimeout> | null = null;
  if (onGitChange !== undefined) {
    // 向上找真正的 .git：--root 指到子目录时，仓库根在父级。
    const gitDir = findGitDir(root);
    if (gitDir !== null) {
      try {
        gitWatcher = watch(gitDir, { recursive: true }, () => {
          if (closed) return;
          if (gitTimer !== null) clearTimeout(gitTimer);
          gitTimer = setTimeout(() => {
            gitTimer = null;
            if (!closed) onGitChange();
          }, debounceMs);
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        logger.warn(`.git 监听不可用（${message}），commit 后基线需等到下次文件变动才推进`);
      }
    }
  }

  // 显式配置文件：盯目录而非文件本身，Windows / macOS 的原子重命名保存不会丢监听。
  let configWatcher: FSWatcher | null = null;
  let configTimer: ReturnType<typeof setTimeout> | null = null;
  const configPath = options.configPath;
  const onConfigChange = options.onConfigChange;
  if (typeof configPath === 'string' && configPath.trim() !== '' && onConfigChange !== undefined) {
    const absoluteConfig = resolve(configPath);
    const configName = basename(absoluteConfig);
    try {
      configWatcher = watch(dirname(absoluteConfig), { recursive: false }, (_event, filename) => {
        if (closed) return;
        if (filename !== null) {
          const changed = basename(String(filename));
          const same = process.platform === 'win32'
            ? changed.toLowerCase() === configName.toLowerCase()
            : changed === configName;
          if (!same) return;
        }
        if (configTimer !== null) clearTimeout(configTimer);
        configTimer = setTimeout(() => {
          configTimer = null;
          if (!closed) onConfigChange();
        }, 120);
      });
      configWatcher.on('error', (error: Error) => {
        logger.warn(`配置文件目录监听异常（${absoluteConfig}）：${error.message}`);
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      logger.warn(`配置文件目录监听不可用（${absoluteConfig}）：${message}`);
      configWatcher = null;
    }
  }

  return {
    get degraded(): boolean {
      return degraded;
    },
    close(): void {
      closed = true;
      if (timer !== null) clearTimeout(timer);
      if (gitTimer !== null) clearTimeout(gitTimer);
      if (configTimer !== null) clearTimeout(configTimer);
      watcher.close();
      gitWatcher?.close();
      configWatcher?.close();
    },
  };
}
