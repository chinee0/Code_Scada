/**
 * 从 Git 历史里纯内存读出一个版本的源码 + 配置。
 *
 * 手段只有两条：`git ls-tree -r --name-only`（列文件）与 `git show <ref>:<path>`（取文本）。
 * 不 checkout、不 stash、不建临时工作树——用户的工作区从头到尾一个字节都不动。
 *
 * 同时把**该版本的** `tsconfig.json` 与 `scada.yaml` 一起取出来（用户 Step 2 契约 #3）：
 * 拿当前工作区的路径别名去解析历史代码，会把"当时根本解析不到的别名"意外解析成功，
 * 于是历史结构化出一个假的正确结果。
 */

import { shouldSample } from '../../shared/sampling.js';
import type { SamplingOptions } from '../../shared/sampling.js';
import { GitAccessError, runGit, showPrefix } from './repo.js';

export interface CommitContent {
  /** 相对采样根的 POSIX 路径 → 源码文本。 */
  readonly files: Map<string, string>;
  /** 该版本的 tsconfig.json 文本（相对采样根那一份优先）；没有则 null。 */
  readonly tsconfigText: string | null;
  /** 该版本的 scada.yaml 文本；没有则 null。 */
  readonly scadaText: string | null;
  /** 该版本的 pyproject.toml 文本；没有则 null。 */
  readonly pyprojectText: string | null;
  /** 该版本的 pyrightconfig.json 文本；没有则 null。 */
  readonly pyrightText: string | null;
  /** 读取失败（例如子模块指针）而被跳过的文件数。 */
  readonly skipped: number;
}

/**
 * 读一个 commit / tag / 分支的源码快照。
 *
 * 性能上限（已知取舍）：每个文件一次 `git show`，N 个文件就是 N 个进程。
 * 万级文件仓库会明显变慢。升级路径是 `git cat-file --batch`（一次进程喂 N 个对象），
 * 那是 M2 的事——M1 先把语义做对。
 */
export function readCommitContent(
  cwd: string,
  ref: string,
  sampling: SamplingOptions,
): CommitContent {
  // `--full-tree` 是**必须**的：不加它，git 在子目录 cwd 下会先裁掉目录前缀，
  // 后面再按 `showPrefix(cwd)` 过滤就一个都匹配不上 → 0 文件快照（而且会落盘缓存）。
  const listing = runGit(cwd, ['ls-tree', '--full-tree', '-r', '--name-only', '-z', ref], {
    allowFailure: true,
  });
  if (listing === null) {
    throw new GitAccessError(`无法读取 Git 版本: ${ref}（ref 不存在或仓库不可读）`);
  }

  const prefix = showPrefix(cwd);
  const allPaths = listing.split('\0').filter((path) => path !== '');
  const known = new Set(allPaths);

  const files = new Map<string, string>();
  let skipped = 0;

  for (const fullPath of allPaths) {
    if (prefix !== '' && !fullPath.startsWith(prefix)) continue;
    const relative = prefix === '' ? fullPath : fullPath.slice(prefix.length);
    if (relative === '') continue;
    if (!shouldSample(relative, sampling)) continue;

    const content = runGit(cwd, ['show', `${ref}:${fullPath}`], { allowFailure: true });
    if (content === null) {
      skipped += 1;
      continue;
    }
    files.set(relative, content);
  }

  const readOptional = (name: string): string | null => {
    const fullPath = prefix === '' ? name : `${prefix}${name}`;
    if (!known.has(fullPath)) return null;
    return runGit(cwd, ['show', `${ref}:${fullPath}`], { allowFailure: true });
  };

  return {
    files,
    tsconfigText: readOptional('tsconfig.json'),
    scadaText: readOptional('scada.yaml'),
    pyprojectText: readOptional('pyproject.toml'),
    pyrightText: readOptional('pyrightconfig.json'),
    skipped,
  };
}
