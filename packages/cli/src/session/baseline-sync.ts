/**
 * 基线策略：Git `HEAD` 指纹、基线加载、以及"commit 后自动推进基线"的判定。
 *
 * 从 `workspace-session.ts` 拆出来的都是**策略**（什么时候换基线、换成什么），
 * 编排器只负责把结果写回自己的字段。这样 `dev` 挂着时 `git commit` 的行为
 * 只在这一个文件里定义，改动不会碰编排器。
 *
 * 基线语义：
 * - 有 Git `HEAD` → 基线是那个 commit 的快照（`.scada/cache/` 或 `git show`）；
 * - 无 Git 或空仓 → 基线是**启动时刻**的工作区快照；
 * - 任何时刻都可以由会话的 `resetBaseline()` 顶到当前状态。
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Alert, LanguageAdapter, LayerProjection, RefLabel, Snapshot } from '@code-scada/core';

import { detectGit } from '../drivers/git/repo.js';
import { findGitDir } from '../drivers/git/repo.js';
import type { GitStatus } from '../drivers/git/repo.js';
import type { Logger } from '../shared/log.js';
import type { SamplingOptions } from '../shared/sampling.js';
import { loadSnapshotForRef } from './snapshot-loader.js';

export interface GitBaseline {
  readonly snapshot: Snapshot;
  readonly label: RefLabel;
  readonly sha: string | null;
  readonly projection: LayerProjection;
  readonly alerts: readonly Alert[];
}

export type DeriveFn = (snapshot: Snapshot) => {
  readonly projection: LayerProjection;
  readonly alerts: readonly Alert[];
};

/**
 * 读 `.git/HEAD` 与它指向的 ref 内容，拼成指纹。
 *
 * 为什么不用 `git rev-parse HEAD`：Watcher 每批改动都会问一次，Windows 上每次
 * spawn 一个 git 进程要 10~20ms。而 `git commit` 的可见效果就是 ref 文件内容变了，
 * 直接读文件就能零成本判断"值不值得真去问 git"。
 */
export function readGitToken(root: string): string | null {
  // 复用 findGitDir：--root 在子目录时，.git 在父级；worktree 的 .git 还是文件。
  const gitDir = findGitDir(root);
  if (gitDir === null) return null;
  try {
    const head = readFileSync(join(gitDir, 'HEAD'), 'utf8').trim();
    const match = /^ref:\s*(?<ref>.+)$/.exec(head);
    if (match?.groups === undefined) return head; // detached HEAD：内容就是 sha
    const refPath = join(gitDir, match.groups['ref'] ?? '');
    const sha = existsSync(refPath) ? readFileSync(refPath, 'utf8').trim() : 'unborn';
    return `${head}|${sha}`;
  } catch {
    return null;
  }
}

/** 读某个 commit 的快照并算好投影/告警；失败返回 null（调用方决定怎么退化）。 */
export function loadGitBaseline(input: {
  readonly root: string;
  readonly head: string;
  readonly sampling: SamplingOptions;
  readonly logger: Logger;
  readonly derive: DeriveFn;
  readonly adapters?: readonly LanguageAdapter[] | undefined;
}): GitBaseline | null {
  try {
    const loaded = loadSnapshotForRef(input.root, input.head, input.sampling, input.logger, {
      ...(input.adapters === undefined ? {} : { adapters: input.adapters }),
    });
    const derived = input.derive(loaded.snapshot);
    return {
      snapshot: loaded.snapshot,
      label: { kind: 'git', ref: input.head },
      sha: loaded.sha,
      projection: derived.projection,
      alerts: derived.alerts,
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    input.logger.warn(`读取 HEAD 快照失败（沿用当前基线）: ${message}`);
    return null;
  }
}

export interface HeadSyncInput {
  readonly root: string;
  readonly previousToken: string | null;
  readonly previousGit: GitStatus;
  /** 当前基线类型：只有 `git` 基线才会跟着 commit 走。 */
  readonly baselineKind: RefLabel['kind'];
  readonly sampling: SamplingOptions;
  readonly logger: Logger;
  readonly derive: DeriveFn;
  readonly adapters?: readonly LanguageAdapter[] | undefined;
}

export interface HeadSyncResult {
  /** 最新指纹（调用方要存回去，否则每批改动都会重新探测）。 */
  readonly token: string | null;
  /** 最新的 Git 状态（未变化时可能原样返回）。 */
  readonly git: GitStatus;
  /** 需要切换基线时给出新基线；否则 null。 */
  readonly baseline: GitBaseline | null;
}

/**
 * 比较 `.git` 指纹，必要时推进基线。
 *
 * 场景很具体：`dev` 挂着、用户中途 `git commit`。若基线不跟着走，大屏会永远显示
 * "相对启动时那个旧 commit 的异变"，而且越积越多——比不显示更误导。
 */
export function syncGitBaseline(input: HeadSyncInput): HeadSyncResult {
  const token = readGitToken(input.root);
  if (token === input.previousToken) {
    return { token, git: input.previousGit, baseline: null };
  }

  const next = detectGit(input.root);
  const moved =
    next.isRepository !== input.previousGit.isRepository || next.head !== input.previousGit.head;
  if (!moved) return { token, git: next, baseline: null };
  if (input.baselineKind !== 'git' || next.head === null) {
    return { token, git: next, baseline: null };
  }

  const baseline = loadGitBaseline({
    root: input.root,
    head: next.head,
    sampling: input.sampling,
    logger: input.logger,
    derive: input.derive,
    ...(input.adapters === undefined ? {} : { adapters: input.adapters }),
  });
  if (baseline !== null) {
    input.logger.info(`Git HEAD 变化，基线已切换到 ${next.head.slice(0, 7)}`);
  }
  return { token, git: next, baseline };
}

/**
 * 启动时的基线：能用 Git HEAD 就用它，否则返回 null 让调用方退回"启动时刻快照"。
 *
 * 注意这里**不**打印"未检测到 Git"那条提示——措辞属于编排器的启动日志。
 */
export function initialBaseline(input: {
  readonly root: string;
  readonly git: GitStatus;
  readonly sampling: SamplingOptions;
  readonly logger: Logger;
  readonly derive: DeriveFn;
  readonly adapters?: readonly LanguageAdapter[] | undefined;
}): GitBaseline | null {
  if (!input.git.isRepository || input.git.head === null) return null;
  return loadGitBaseline({
    root: input.root,
    head: input.git.head,
    sampling: input.sampling,
    logger: input.logger,
    derive: input.derive,
    ...(input.adapters === undefined ? {} : { adapters: input.adapters }),
  });
}
