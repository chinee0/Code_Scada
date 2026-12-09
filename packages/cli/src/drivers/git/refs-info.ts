/**
 * 版本轴与仓库信息：只读 Git 查询。
 *
 * 与 `repo.ts` 同一条红线：只会走白名单里的子命令，绝不碰工作区。
 */

import { GitAccessError, detectGit, listRefs, runGit } from './repo.js';
import type { GitRef } from './repo.js';

export interface CommitSummary {
  readonly sha: string;
  readonly shortSha: string;
  readonly subject: string;
  readonly date: string;
}

/**
 * 最近 N 条提交。
 *
 * 用 `%x09`（TAB）分隔而不是空格：commit subject 里空格极常见，用空格切会切坏。
 */
export function listCommits(cwd: string, limit = 30): CommitSummary[] {
  const output = runGit(
    cwd,
    ['log', `-n`, String(limit), '--pretty=format:%H%x09%h%x09%cI%x09%s'],
    { allowFailure: true },
  );
  if (output === null) return [];

  const commits: CommitSummary[] = [];
  for (const line of output.split('\n')) {
    if (line.trim() === '') continue;
    const [sha, shortSha, date, subject] = line.split('\t');
    if (sha === undefined || shortSha === undefined) continue;
    commits.push({
      sha,
      shortSha,
      date: date ?? '',
      subject: subject ?? '',
    });
  }
  return commits;
}

/**
 * 把 `remote.origin.url` 解析成 GitHub 仓库 HTTPS 根地址；非 GitHub 返回 `null`。
 *
 * 支持四种常见写法：
 * - `git@github.com:owner/repo.git`
 * - `ssh://git@github.com/owner/repo.git`
 * - `https://github.com/owner/repo.git`
 * - `https://github.com/owner/repo`
 *
 * 刻意不在非 GitHub 主机上"猜"一个 URL：GitLab / Gitea / 内网自建的 commit 路径规则不同，
 * 猜错会给出一个 404 链接，比不给更糟。
 */
export function parseGithubRemoteUrl(remote: string | null): string | null {
  if (remote === null) return null;
  const trimmed = remote.trim();
  if (trimmed === '') return null;

  const sshMatch = /^(?:ssh:\/\/)?git@github\.com[:/](?<owner>[^/]+)\/(?<repo>[^/]+?)(?:\.git)?\/?$/.exec(
    trimmed,
  );
  if (sshMatch?.groups !== undefined) {
    return `https://github.com/${sshMatch.groups['owner']}/${sshMatch.groups['repo']}`;
  }

  const httpsMatch = /^https?:\/\/github\.com\/(?<owner>[^/]+)\/(?<repo>[^/]+?)(?:\.git)?\/?$/.exec(
    trimmed,
  );
  if (httpsMatch?.groups !== undefined) {
    return `https://github.com/${httpsMatch.groups['owner']}/${httpsMatch.groups['repo']}`;
  }

  return null;
}

/** 便捷包装：拿不到 remote 就是 null。 */
export function githubUrlFor(cwd: string): string | null {
  return parseGithubRemoteUrl(runGit(cwd, ['config', '--get', 'remote.origin.url'], { allowFailure: true }));
}

/** 让调用方能把 GitAccessError 与其他错误区分开（HTTP 层要映射成 400）。 */
export { GitAccessError };

export interface RefsInfo {
  readonly isRepository: boolean;
  readonly head: string | null;
  readonly branch: string | null;
  readonly reason: string | null;
  readonly refs: readonly GitRef[];
  readonly commits: readonly CommitSummary[];
  readonly githubUrl: string | null;
}

/**
 * 版本轴需要的一切：当前分支/HEAD、可选 ref、最近提交、GitHub 地址。
 *
 * 非 Git 目录不是错误：`isRepository: false` + `reason` 说明原因，前端据此降级。
 */
export function readRefsInfo(root: string): RefsInfo {
  const git = detectGit(root);
  if (!git.isRepository) {
    return {
      isRepository: false,
      head: null,
      branch: null,
      reason: git.reason,
      refs: [],
      commits: [],
      githubUrl: null,
    };
  }
  return {
    isRepository: true,
    head: git.head,
    branch: git.branch,
    reason: git.reason,
    refs: listRefs(root),
    commits: listCommits(root),
    githubUrl: githubUrlFor(root),
  };
}
