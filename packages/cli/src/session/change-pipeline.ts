/**
 * 变更流水线：把"一批文件变了 / 需要全量重扫 / 基线要被顶掉"翻译成新的内存态。
 *
 * 与编排器分离的理由：这段逻辑全部是**纯流程**（过滤 → 应用 → 重算 → 广播），
 * 不需要知道会话怎么构造、怎么监听。编排器只提供一组回调，流水线按顺序调用。
 */

import { isAbsolute, relative, resolve } from 'node:path';

import type { SnapshotBuilder } from '@code-scada/core';
import type { Snapshot } from '@code-scada/core';

import type { Logger } from '../shared/log.js';
import { shouldSample, toPosix } from '../shared/sampling.js';
import type { SamplingOptions } from '../shared/sampling.js';
import type { SessionState } from './session-contracts.js';

/** 流水线需要编排器提供的回调；由会话用闭包实现，避免把私有方法暴露成 API。 */
export interface ChangeTarget {
  readonly root: string;
  readonly sampling: SamplingOptions;
  readonly logger: Logger;
  readonly builder: SnapshotBuilder;
  readonly state: () => SessionState;
  readonly syncGitHead: () => boolean;
  readonly rebuildFromDisk: () => void;
  /** 用新快照替换当前态，并重算投影/告警。 */
  readonly applySnapshot: (snapshot: Snapshot) => void;
  readonly computeDelta: () => void;
  readonly emit: () => void;
  /** 把基线顶到当前快照。 */
  readonly resetBaseline: () => void;
  readonly reloadConfig: () => void;
  readonly fingerprint: () => string;
  readonly baselineFingerprint: () => string;
  readonly initBaseline: () => void;
}

/** 绝对/相对路径 → 仓库内 POSIX 相对路径；仓库外的返回 null。 */
export function relativize(target: ChangeTarget, input: string): string | null {
  const absolute = isAbsolute(input) ? input : resolve(target.root, input);
  const rel = relative(target.root, absolute);
  if (rel === '' || rel.startsWith('..')) return null;
  return toPosix(rel);
}

/**
 * 应用一批文件变更（Watcher 的落点）。
 *
 * `text === null` 表示删除。配置文件（`scada.yaml` / `tsconfig.json`）变化会触发
 * 全量重扫——因为它们改变的是"怎么采样"，不是"某个文件的内容"。
 */
export function applyChangesTo(
  target: ChangeTarget,
  changes: ReadonlyMap<string, string | null>,
): SessionState {
  // 先看 HEAD 有没有动（用户可能在编辑器外 commit 了一次）。
  const gitMoved = target.syncGitHead();
  if (gitMoved) target.rebuildFromDisk();

  const normalized = new Map<string, string | null>();
  let needsFullRefresh = false;

  for (const [rawPath, text] of changes) {
    const rel = relativize(target, rawPath);
    if (rel === null) continue;
    if (
      rel === 'scada.yaml' ||
      rel === 'tsconfig.json' ||
      rel === 'pyproject.toml' ||
      rel === 'pyrightconfig.json'
    ) {
      needsFullRefresh = true;
      continue;
    }
    // 新增的、本不该采样的文件（例如 node_modules 里的）直接忽略；
    // 删除则放行，否则被删掉的旧文件会永远留在快照里。
    if (text !== null && !shouldSample(rel, target.sampling)) continue;
    normalized.set(rel, text);
  }

  if (needsFullRefresh) return refreshTarget(target);
  if (normalized.size === 0) {
    // 没有采样内文件变化，但基线可能刚因为 commit 换过：这时 delta 也得重算。
    if (gitMoved) {
      target.computeDelta();
      target.emit();
    }
    return target.state();
  }

  const result = target.builder.update(normalized);
  target.applySnapshot(result.snapshot);
  target.computeDelta();
  target.emit();
  return target.state();
}

/** 全量重扫（配置变化、或需要与磁盘强制对齐时）。 */
export function refreshTarget(target: ChangeTarget): SessionState {
  target.syncGitHead();
  target.rebuildFromDisk();

  // 采样口径变了：原来那份基线是用旧口径算的，不能继续拿来比。
  if (target.baselineFingerprint() !== target.fingerprint()) {
    target.logger.info('采样口径已变化，重新建立基线');
    target.initBaseline();
  }

  target.computeDelta();
  target.emit();
  return target.state();
}

/** 把基线顶到当前状态（API: POST /api/baseline/reset）。 */
export function resetBaselineTarget(target: ChangeTarget): SessionState {
  target.resetBaseline();
  target.computeDelta();
  target.emit();
  return target.state();
}
