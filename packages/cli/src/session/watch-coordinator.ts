/**
 * 监听协调：把 watcher 驱动的事件翻译成会话的两个动作。
 *
 * 单列一层的实际收益：`dev` 的接线（先应用文件变更、再对齐 HEAD）只在这里发生一次，
 * 编排器只留 `startWatching()` / `stopWatching()` 两个语义化方法。
 */

import { startWatcher } from '../drivers/watcher/watcher.js';
import type { WatcherHandle } from '../drivers/watcher/watcher.js';
import type { Logger } from '../shared/log.js';
import type { SamplingOptions } from '../shared/sampling.js';

export interface WatchCoordinator {
  start(): void;
  stop(): void;
}

export function createWatchCoordinator(input: {
  readonly root: string;
  readonly sampling: SamplingOptions;
  readonly logger: Logger;
  readonly onChanges: (changes: ReadonlyMap<string, string | null>) => void;
  readonly onGitChange: () => void;
  readonly configPath?: string | null;
  readonly onConfigChange?: () => void;
}): WatchCoordinator {
  let handle: WatcherHandle | null = null;
  return {
    start(): void {
      if (handle !== null) return;
      handle = startWatcher({
        root: input.root,
        sampling: input.sampling,
        logger: input.logger,
        onChanges: input.onChanges,
        // commit 不会改工作区里的任何源码，只能靠盯 .git 才能及时把基线推进到新 HEAD。
        onGitChange: input.onGitChange,
        ...(input.configPath === undefined ? {} : { configPath: input.configPath }),
        ...(input.onConfigChange === undefined ? {} : { onConfigChange: input.onConfigChange }),
      });
    },
    stop(): void {
      handle?.close();
      handle = null;
    },
  };
}
