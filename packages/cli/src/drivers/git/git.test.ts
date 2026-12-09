import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { loadSnapshotForRef } from '../../session/snapshot-loader.js';
import { cacheFile } from '../store/snapshot-cache.js';
import { scadaDir } from '../store/scada-dir.js';
import { DEFAULT_SAMPLING } from '../../shared/sampling.js';
import { warnIfScadaNotIgnored } from '../store/scada-dir.js';
import { readCommitContent } from './reader.js';
import { githubUrlFor, listCommits, parseGithubRemoteUrl } from './refs-info.js';
import { GitAccessError, detectGit, findGitDir, findGitRoot, listRefs, resolveRef, runGit } from './repo.js';

let repo = '';

function git(args: readonly string[], cwd = repo): string {
  return execFileSync('git', [...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function commitAll(message: string): void {
  git(['add', '-A']);
  git([
    '-c',
    'user.name=SCADA Test',
    '-c',
    'user.email=test@example.com',
    'commit',
    '-m',
    message,
  ]);
}

beforeEach(() => {
  repo = mkdtempSync(join(tmpdir(), 'scada-git-'));
  git(['init', '-q']);
  writeFileSync(join(repo, '.gitignore'), '.scada/\n');
  writeFileSync(join(repo, 'a.ts'), 'export const a = 1;\n');
  commitAll('v1');
  writeFileSync(join(repo, 'a.ts'), 'export const a = 1;\nexport const b = () => 2;\n');
  writeFileSync(join(repo, 'c.ts'), 'export const c = 3;\n');
  commitAll('v2');
});

afterEach(() => {
  // 运行态在用户缓存目录：测试也要清干净，别给人留垃圾
  rmSync(scadaDir(repo), { recursive: true, force: true });
  rmSync(repo, { recursive: true, force: true });
});

describe('Git 访问层 · 红线 4 由代码强制', () => {
  it('拒绝 checkout / stash / worktree', () => {
    for (const subcommand of ['checkout', 'stash', 'worktree', 'reset', 'clean']) {
      expect(() => runGit(repo, [subcommand, '.'])).toThrow(GitAccessError);
    }
  });

  it('允许只读子命令', () => {
    expect(runGit(repo, ['rev-parse', 'HEAD'])?.trim()).toMatch(/^[0-9a-f]{40}$/);
    expect(runGit(repo, ['ls-tree', '-r', '--name-only', 'HEAD'])).toContain('a.ts');
  });

  it('allowFailure 让空仓/非仓目录返回 null 而不是抛错', () => {
    expect(runGit(repo, ['rev-parse', 'no-such-ref'], { allowFailure: true })).toBeNull();
  });
});

describe('Git 探测 · 非 Git 目录优雅降级', () => {
  it('非 Git 目录返回结构化状态而不是崩溃', () => {
    const plain = mkdtempSync(join(tmpdir(), 'scada-plain-'));
    try {
      const status = detectGit(plain);
      expect(status.isRepository).toBe(false);
      expect(status.head).toBeNull();
      expect(status.reason).toContain('不在 Git 工作区');
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
  });

  it('Git 仓库返回 head / branch', () => {
    const status = detectGit(repo);
    expect(status.isRepository).toBe(true);
    expect(status.head).toMatch(/^[0-9a-f]{40}$/);
    expect(status.branch).not.toBeNull();
    expect(status.reason).toBeNull();
  });

  it('listRefs 至少列出当前分支', () => {
    const refs = listRefs(repo);
    expect(refs.some((ref) => ref.kind === 'branch')).toBe(true);
    expect(refs.every((ref) => /^[0-9a-f]{40}$/.test(ref.sha))).toBe(true);
  });
});

describe('Git 读取 · 纯内存且不污染工作区', () => {
  it('读出的文件集合与该版本一致', () => {
    const content = readCommitContent(repo, 'HEAD', DEFAULT_SAMPLING);
    expect([...content.files.keys()].sort()).toEqual(['a.ts', 'c.ts']);
    expect(content.files.get('c.ts')).toContain('export const c');
  });

  it('HEAD~1 只有 v1 的内容', () => {
    const content = readCommitContent(repo, 'HEAD~1', DEFAULT_SAMPLING);
    expect([...content.files.keys()]).toEqual(['a.ts']);
    expect(content.files.get('a.ts')).not.toContain('export const b');
  });

  it('读历史前后 git status 完全一致（工作区没被动过）', () => {
    writeFileSync(join(repo, 'a.ts'), 'export const dirty = true;\n'); // 故意留未提交改动
    const before = git(['status', '--porcelain']);

    readCommitContent(repo, 'HEAD~1', DEFAULT_SAMPLING);
    loadSnapshotForRef(repo, 'HEAD~1', DEFAULT_SAMPLING, { info() {}, warn() {}, error() {} });
    loadSnapshotForRef(repo, 'HEAD', DEFAULT_SAMPLING, { info() {}, warn() {}, error() {} });

    expect(git(['status', '--porcelain'])).toBe(before);
    expect(readFileSync(join(repo, 'a.ts'), 'utf8')).toContain('export const dirty = true;');
  });

  it('loadSnapshotForRef 落缓存，第二次命中缓存', () => {
    const logger = { info() {}, warn() {}, error() {} };
    const first = loadSnapshotForRef(repo, 'HEAD', DEFAULT_SAMPLING, logger);
    expect(first.fromCache).toBe(false);
    expect(first.snapshot.files.map((file) => file.path)).toEqual(['a.ts', 'c.ts']);

    const second = loadSnapshotForRef(repo, 'HEAD', DEFAULT_SAMPLING, logger);
    expect(second.fromCache).toBe(true);
    expect(second.snapshot.files.length).toBe(first.snapshot.files.length);

    const cached = readFileSync(cacheFile(repo, first.sha), 'utf8');
    expect(cached).toContain('"schemaVersion": 1');
  });

  it('schemaVersion 不匹配时缓存自动失效重算', () => {
    const logger = { info() {}, warn() {}, error() {} };
    const first = loadSnapshotForRef(repo, 'HEAD', DEFAULT_SAMPLING, logger);
    const cachePath = cacheFile(repo, first.sha);
    writeFileSync(cachePath, JSON.stringify({ schemaVersion: 999, root: '', files: [], edges: [] }));

    const again = loadSnapshotForRef(repo, 'HEAD', DEFAULT_SAMPLING, logger);
    expect(again.fromCache).toBe(false);
    expect(again.snapshot.files.length).toBe(2);
  });

  it('resolveRef 支持 sha 前缀与 HEAD~1', () => {
    const head = resolveRef(repo, 'HEAD');
    expect(head).not.toBeNull();
    expect(resolveRef(repo, 'HEAD~1')).not.toBe(head);
    expect(resolveRef(repo, 'nope')).toBeNull();
  });
});

describe('版本轴信息 · commits 与 GitHub 链接', () => {
  it('listCommits 按时间倒序返回 sha/shortSha/date/subject', () => {
    const commits = listCommits(repo, 30);
    expect(commits).toHaveLength(2);
    expect(commits[0]?.subject).toBe('v2');
    expect(commits[1]?.subject).toBe('v1');
    expect(commits[0]?.sha).toMatch(/^[0-9a-f]{40}$/);
    expect(commits[0]?.shortSha).toHaveLength(7);
    expect(commits[0]?.date).toMatch(/^\d{4}-\d{2}-\d{2}T/);
  });

  it('limit 生效', () => {
    expect(listCommits(repo, 1)).toHaveLength(1);
  });

  it('listCommits 在非 Git 目录返回空数组而不是抛错', () => {
    const plain = mkdtempSync(join(tmpdir(), 'scada-plain-'));
    try {
      expect(listCommits(plain)).toEqual([]);
    } finally {
      rmSync(plain, { recursive: true, force: true });
    }
  });

  it('parseGithubRemoteUrl 覆盖四种常见写法', () => {
    expect(parseGithubRemoteUrl('git@github.com:owner/repo.git')).toBe('https://github.com/owner/repo');
    expect(parseGithubRemoteUrl('ssh://git@github.com/owner/repo.git')).toBe('https://github.com/owner/repo');
    expect(parseGithubRemoteUrl('https://github.com/owner/repo.git')).toBe('https://github.com/owner/repo');
    expect(parseGithubRemoteUrl('https://github.com/owner/repo')).toBe('https://github.com/owner/repo');
  });

  it('非 GitHub 主机返回 null（不猜链接）', () => {
    expect(parseGithubRemoteUrl('git@gitlab.com:owner/repo.git')).toBeNull();
    expect(parseGithubRemoteUrl('https://gitee.com/owner/repo.git')).toBeNull();
    expect(parseGithubRemoteUrl('https://git.internal.corp/team/repo.git')).toBeNull();
    expect(parseGithubRemoteUrl(null)).toBeNull();
    expect(parseGithubRemoteUrl('   ')).toBeNull();
  });

  it('githubUrlFor 读 remote.origin.url', () => {
    expect(githubUrlFor(repo)).toBeNull();
    git(['remote', 'add', 'origin', 'git@github.com:acme/scada-demo.git']);
    expect(githubUrlFor(repo)).toBe('https://github.com/acme/scada-demo');
  });
});

describe('Git · --root 位于仓库子目录', () => {
  let root = '';
  let sub = '';

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'scada-subdir-'));
    sub = join(root, 'apps', 'web');
    mkdirSync(join(sub, 'src'), { recursive: true });
    git(['init', '-q'], root);
    git(['config', 'user.email', 't@example.com'], root);
    git(['config', 'user.name', 'tester'], root);
    writeFileSync(
      join(sub, 'tsconfig.json'),
      JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@/*': ['src/*'] } } }),
    );
    writeFileSync(join(sub, 'src', 'a.ts'), 'export const a = 1;\n');
    writeFileSync(join(sub, 'src', 'b.ts'), 'export const b = 1;\n');
    git(['add', '.'], root);
    git(['commit', '-q', '-m', 'v1'], root);

    writeFileSync(join(sub, 'src', 'a.ts'), 'export const a = 2;\n');
    writeFileSync(join(sub, 'src', 'c.ts'), 'export const c = 3;\n');
    git(['add', '.'], root);
    git(['commit', '-q', '-m', 'v2'], root);
  });

  afterEach(() => {
    rmSync(scadaDir(root), { recursive: true, force: true });
    rmSync(root, { recursive: true, force: true });
  });

  it('findGitRoot / findGitDir 从子目录向上找到仓库根', () => {
    expect(findGitRoot(sub)).toBe(resolve(root));
    expect(findGitDir(sub)).toBe(join(resolve(root), '.git'));
    // 仓库根自己也能找到
    expect(findGitRoot(root)).toBe(resolve(root));
  });

  it('worktree / submodule 的 .git 文件能解析出真 gitdir', () => {
    const realGit = join(resolve(root), '.git-real');
    renameSync(join(resolve(root), '.git'), realGit);
    writeFileSync(join(resolve(root), '.git'), 'gitdir: .git-real\n');
    expect(findGitRoot(sub)).toBe(resolve(root));
    expect(findGitDir(sub)).toBe(realGit);
  });

  it('readCommitContent 在子目录 cwd 下仍按仓库根口径列出文件（--full-tree）', () => {
    const content = readCommitContent(sub, 'HEAD', DEFAULT_SAMPLING);
    // 关键：路径相对**子目录**（不含 apps/web/ 前缀），且非 0
    expect([...content.files.keys()].sort()).toEqual(['src/a.ts', 'src/b.ts', 'src/c.ts']);
    expect(content.files.get('src/a.ts')).toContain('a = 2');
    expect(content.tsconfigText).not.toBeNull();
    expect(content.tsconfigText ?? '').toContain('"@/*"');
    expect(content.skipped).toBe(0);
  });
});

describe('store · .gitignore 边界语义', () => {
  it('非 Git 目录下只检查采样根一层，不会越界去读父目录的 .gitignore', () => {
    const outer = mkdtempSync(join(tmpdir(), 'scada-nongit-ignore-'));
    try {
      const child = join(outer, 'subproject');
      mkdirSync(child, { recursive: true });
      writeFileSync(join(outer, '.gitignore'), '.scada/\n');

      const warns: string[] = [];
      warnIfScadaNotIgnored(child, {
        info: () => undefined,
        warn: (message: string) => warns.push(message),
        error: () => undefined,
      } as never);
      expect(warns).toHaveLength(1);
    } finally {
      rmSync(outer, { recursive: true, force: true });
    }
  });

  it('父目录 .gitignore 中带前导斜杠的 /.scada/ 只匹配仓库根本身，不误判子目录已忽略', () => {
    const gitRepo = mkdtempSync(join(tmpdir(), 'scada-rooted-ignore-'));
    try {
      const sub = join(gitRepo, 'apps', 'web');
      mkdirSync(join(gitRepo, '.git'), { recursive: true });
      mkdirSync(sub, { recursive: true });
      writeFileSync(join(gitRepo, '.gitignore'), 'node_modules/\n/.scada/\n');

      const rootWarns: string[] = [];
      warnIfScadaNotIgnored(gitRepo, {
        info: () => undefined,
        warn: (message: string) => rootWarns.push(message),
        error: () => undefined,
      } as never);
      expect(rootWarns).toEqual([]);

      const subWarns: string[] = [];
      warnIfScadaNotIgnored(sub, {
        info: () => undefined,
        warn: (message: string) => subWarns.push(message),
        error: () => undefined,
      } as never);
      expect(subWarns).toHaveLength(1);
    } finally {
      rmSync(gitRepo, { recursive: true, force: true });
    }
  });
});
