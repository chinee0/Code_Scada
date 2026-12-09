/**
 * Git 只读访问层。
 *
 * **红线 4 在这里被落成代码**：只允许白名单里的只读子命令。
 * 一旦有人 future 地想"简化一下，先 checkout 再读文件"，这里会直接抛错，
 * 而不是等到用户发现工作区被改了。
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

/** 纯内存/只读子命令白名单。`checkout` / `stash` / `worktree` 永远不在这里。 */
const ALLOWED_SUBCOMMANDS: ReadonlySet<string> = new Set([
  'rev-parse',
  'ls-tree',
  'show',
  'cat-file',
  'for-each-ref',
  'config',
  'status',
  'log',
]);

export class GitAccessError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GitAccessError';
  }
}

export interface RunGitOptions {
  readonly allowFailure?: boolean;
}

/**
 * 跑一条只读 git 命令，返回 stdout。
 * `allowFailure` 为 true 时失败返回 null（非 Git 目录、空仓、ref 不存在都属于正常情况）。
 */
export function runGit(cwd: string, args: readonly string[], options: RunGitOptions = {}): string | null {
  const subcommand = args[0];
  if (subcommand === undefined || !ALLOWED_SUBCOMMANDS.has(subcommand)) {
    throw new GitAccessError(
      `禁止的 git 子命令: ${String(subcommand)}。本工具只允许纯内存读取，绝不触碰工作区`,
    );
  }
  try {
    return execFileSync('git', [...args], {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      maxBuffer: 64 * 1024 * 1024,
      windowsHide: true,
    });
  } catch (error) {
    if (options.allowFailure === true) return null;
    const message = error instanceof Error ? error.message : String(error);
    throw new GitAccessError(`git ${args.join(' ')} 失败: ${message}`);
  }
}

export interface GitStatus {
  readonly isRepository: boolean;
  readonly head: string | null;
  readonly branch: string | null;
  readonly remote: string | null;
  /** 非 Git 或空仓时给出**人话原因**，前端直接显示，避免"面板空白"式降级。 */
  readonly reason: string | null;
}

/**
 * 探测 Git 状态。**绝不抛错**：非 Git 目录是完全合法的使用场景
 * （本项目根目录自己就还没 `git init`，`dev` 照常要能跑）。
 */
export function detectGit(cwd: string): GitStatus {
  const inside = runGit(cwd, ['rev-parse', '--is-inside-work-tree'], { allowFailure: true });
  if (inside === null || inside.trim() !== 'true') {
    return {
      isRepository: false,
      head: null,
      branch: null,
      remote: null,
      reason: '当前目录不在 Git 工作区内，版本轴不可用（实时监听不受影响）',
    };
  }

  const head = runGit(cwd, ['rev-parse', 'HEAD'], { allowFailure: true })?.trim() ?? '';
  const branch = runGit(cwd, ['rev-parse', '--abbrev-ref', 'HEAD'], { allowFailure: true })?.trim() ?? '';
  const remote = runGit(cwd, ['config', '--get', 'remote.origin.url'], { allowFailure: true })?.trim() ?? '';

  return {
    isRepository: true,
    head: head === '' ? null : head,
    branch: branch === '' || branch === 'HEAD' ? null : branch,
    remote: remote === '' ? null : remote,
    reason: head === '' ? '仓库已初始化但还没有任何 commit，版本轴为空' : null,
  };
}

export interface GitRef {
  readonly name: string;
  readonly sha: string;
  readonly kind: 'branch' | 'tag';
}

/** 列出所有本地分支与 tag，按名字升序。 */
export function listRefs(cwd: string): GitRef[] {
  const output = runGit(
    cwd,
    ['for-each-ref', '--format=%(objectname)%09%(refname:short)%09%(refname)'],
    { allowFailure: true },
  );
  if (output === null) return [];

  const refs: GitRef[] = [];
  for (const line of output.split('\n')) {
    if (line.trim() === '') continue;
    const [sha, name, full] = line.split('\t');
    if (sha === undefined || name === undefined || full === undefined) continue;
    refs.push({
      sha,
      name,
      kind: full.startsWith('refs/tags/') ? 'tag' : 'branch',
    });
  }
  return refs.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
}

/** 把任意 ref（分支 / tag / sha / HEAD~1）解成 commit sha；失败返回 null。 */
export function resolveRef(cwd: string, ref: string): string | null {
  const resolved = runGit(cwd, ['rev-parse', '--verify', `${ref}^{commit}`], { allowFailure: true });
  const trimmed = resolved?.trim() ?? '';
  return trimmed === '' ? null : trimmed;
}

/** 采样根相对 Git 仓库根的前缀（如 `packages/core/`）；仓库根处为空串。 */
export function showPrefix(cwd: string): string {
  return (runGit(cwd, ['rev-parse', '--show-prefix'], { allowFailure: true }) ?? '').trim();
}

/**
 * 从 `root` 起逐级向上找**工作树根**（含 `.git` 的那一层）。
 *
 * 场景：`--root` 指向 `repo/apps/webapp`，而 `.git` 在 `repo/`。
 * 所有"这个仓库是谁"的判断都必须走这里，不能再用 `join(root, '.git')`——
 * 后者在子目录下恒为假，会让历史快照、.git 监听、.gitignore 检查同时静默失效。
 *
 * `.git` 可能是目录（普通仓库），也可能是文件（worktree / submodule，内容为 `gitdir: <path>`）。
 */
export function findGitRoot(root: string): string | null {
  let dir = resolve(root);
  for (let depth = 0; depth < 16; depth += 1) {
    if (existsSync(join(dir, '.git'))) return dir;
    const parent = dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
  return null;
}

/** 真正的 `.git` 目录；worktree/submodule 的 `.git` 文件会被解析成它指向的 gitdir。 */
export function findGitDir(root: string): string | null {
  const gitRoot = findGitRoot(root);
  if (gitRoot === null) return null;

  const candidate = join(gitRoot, '.git');
  let stats;
  try {
    stats = statSync(candidate);
  } catch {
    return null;
  }
  if (stats.isDirectory()) return candidate;
  if (!stats.isFile()) return null;

  try {
    const text = readFileSync(candidate, 'utf8');
    const match = /^gitdir:\s*(.+)$/m.exec(text);
    if (match === null) return null;
    const target = resolve(gitRoot, (match[1] ?? '').trim());
    return existsSync(target) ? target : null;
  } catch {
    return null;
  }
}
