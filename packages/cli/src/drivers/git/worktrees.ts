/**
 * Git worktree 原生发现：纯 `node:fs` 读取 `.git` / `commondir` / `worktrees/*\/gitdir` / `HEAD`。
 * 零 git 子进程；任何文件缺失、坏格式、权限错误均按“无法发现”容错。
 */

import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { basename, dirname, join, relative, resolve } from 'node:path';

export interface GitWorktreeInfo {
  readonly worktreeRoot: string;
  readonly gitDir: string;
  readonly commonDir: string;
  readonly branch: string | null;
  readonly isMain: boolean;
  readonly name: string;
}

export interface GitWorktreeEntry {
  readonly name: string;
  readonly worktreeRoot: string;
  readonly branch: string | null;
  readonly isMain: boolean;
}

export interface WorktreeSubpathMapping {
  readonly mappedRoot: string;
  readonly subpath: string;
  readonly exists: boolean;
}

function keyOf(path: string): string {
  const normalized = resolve(path);
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function readBranch(gitDir: string): string | null {
  try {
    const text = readFileSync(join(gitDir, 'HEAD'), 'utf8').trim();
    const branch = /^ref:\s*refs\/heads\/(.+)$/.exec(text);
    if (branch !== null) return (branch[1] ?? '').trim() || null;
    if (/^[0-9a-fA-F]{40}$/.test(text)) return text.slice(0, 7);
  } catch {
    // HEAD 不可读 / 不存在：按未知分支处理。
  }
  return null;
}

function parseGitdirFile(file: string): string | null {
  try {
    const match = /^gitdir:\s*(.+)$/m.exec(readFileSync(file, 'utf8'));
    const target = match?.[1]?.trim() ?? '';
    return target === '' ? null : target;
  } catch {
    return null;
  }
}

function readTrimmed(file: string): string | null {
  try {
    const text = readFileSync(file, 'utf8').trim();
    return text === '' ? null : text;
  } catch {
    return null;
  }
}

/** 从目标（可为文件、深层目录或尚不存在的未来文件）向上最多 16 层找 worktree。 */
export function inspectGitWorktree(targetPath: string): GitWorktreeInfo | null {
  try {
    let dir = resolve(targetPath);
    for (let depth = 0; depth < 16; depth += 1) {
      const dotGit = join(dir, '.git');
      if (existsSync(dotGit)) {
        const stats = statSync(dotGit);
        let gitDir: string;
        let commonDir: string;
        let isMain: boolean;
        if (stats.isDirectory()) {
          gitDir = dotGit;
          commonDir = dotGit;
          isMain = true;
        } else if (stats.isFile()) {
          const target = parseGitdirFile(dotGit);
          if (target === null) return null;
          gitDir = resolve(dir, target);
          if (!existsSync(gitDir)) return null;
          const commonFile = join(gitDir, 'commondir');
          commonDir = existsSync(commonFile)
            ? resolve(gitDir, readFileSync(commonFile, 'utf8').trim())
            : gitDir;
          isMain = false;
        } else {
          return null;
        }
        return {
          worktreeRoot: dir,
          gitDir,
          commonDir,
          branch: readBranch(gitDir),
          isMain,
          name: basename(dir),
        };
      }
      const parent = dirname(dir);
      if (parent === dir) return null;
      dir = parent;
    }
  } catch {
    // 所有 fs / 格式异常统一按“非 worktree”容错。
  }
  return null;
}

/** 列出同一仓库的主 worktree 与有效链接 worktree：主仓优先，其余按 name 升序。 */
export function listGitWorktrees(root: string): GitWorktreeEntry[] {
  try {
    const info = inspectGitWorktree(root);
    if (info === null) return [];
    const mainRoot = dirname(info.commonDir);
    if (!existsSync(mainRoot)) return [];
    const seen = new Set<string>();
    const entries: GitWorktreeEntry[] = [];
    const push = (worktreeRoot: string, branch: string | null, isMain: boolean): void => {
      const key = keyOf(worktreeRoot);
      if (seen.has(key)) return;
      seen.add(key);
      entries.push({ name: basename(worktreeRoot), worktreeRoot, branch, isMain });
    };
    push(mainRoot, readBranch(info.commonDir), true);
    const worktreesDir = join(info.commonDir, 'worktrees');
    let children: import('node:fs').Dirent[] = [];
    try {
      children = readdirSync(worktreesDir, { withFileTypes: true });
    } catch {
      children = [];
    }
    for (const child of children) {
      if (!child.isDirectory()) continue;
      const entryDir = join(worktreesDir, child.name);
      // `.git/worktrees/<name>/gitdir` 存的是裸路径；只有工作树里的 `.git` 文件带 `gitdir:` 前缀。
      const target = readTrimmed(join(entryDir, 'gitdir'));
      if (target === null) continue;
      const wtRoot = dirname(resolve(entryDir, target));
      if (!existsSync(wtRoot)) continue;
      push(wtRoot, readBranch(entryDir), false);
    }
    const main = entries.filter((entry) => entry.isMain);
    const linked = entries
      .filter((entry) => !entry.isMain)
      .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    return [...main, ...linked];
  } catch {
    return [];
  }
}

/** 把当前标签根相对其 worktree 的子路径（POSIX）映射到目标 worktree。 */
export function mapSubpathToWorktree(
  currentRoot: string,
  currentWorktreeRoot: string,
  targetWorktreeRoot: string,
): WorktreeSubpathMapping {
  const rel = relative(resolve(currentWorktreeRoot), resolve(currentRoot));
  const subpath = rel === '' ? '' : rel.replace(/\\/g, '/');
  const mappedRoot = subpath === '' ? resolve(targetWorktreeRoot) : resolve(targetWorktreeRoot, subpath);
  return { mappedRoot, subpath, exists: existsSync(mappedRoot) };
}
