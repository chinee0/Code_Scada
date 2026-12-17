import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { GitAccessError, runGit } from './repo.js';
import { inspectGitWorktree, listGitWorktrees, mapSubpathToWorktree } from './worktrees.js';

let base = '';
let mainRepo = '';
let wtA = '';
let wtB = '';

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', [...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function writeFiles(root: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), content, 'utf8');
  }
}

beforeAll(() => {
  base = mkdtempSync(join(tmpdir(), 'scada-v010-worktrees-'));
  mainRepo = join(base, 'main');
  wtA = join(base, 'wt-a');
  wtB = join(base, 'wt-b');
  writeFiles(mainRepo, {
    '.gitignore': '.scada/\n',
    'webapp/scada.yaml': "layers:\n  ui: ['src/ui/']\n",
    'webapp/src/ui/App.tsx': 'export const App = () => null;\n',
    'backend/app.py': 'def main():\n    return 1\n',
  });
  git(mainRepo, ['init', '-q']);
  git(mainRepo, ['checkout', '-q', '-b', 'main']);
  git(mainRepo, ['add', '-A']);
  git(mainRepo, [
    '-c',
    'user.name=SCADA Test',
    '-c',
    'user.email=test@example.com',
    'commit',
    '-q',
    '-m',
    'init',
    '--no-gpg-sign',
  ]);
  git(mainRepo, ['worktree', 'add', '-q', '-b', 'feat/a', wtA, 'main']);
  git(mainRepo, ['worktree', 'add', '-q', '-b', 'feat/b', wtB, 'main']);
});

afterAll(() => {
  rmSync(base, { recursive: true, force: true });
});

describe('Git worktree 纯 fs 发现', () => {
  it('inspect：主仓 / 链接 worktree / 尚不存在的未来文件共享 commonDir 且分支各自准确', () => {
    const mainInfo = inspectGitWorktree(join(mainRepo, 'webapp/src/ui/App.tsx'));
    const linkedInfo = inspectGitWorktree(join(wtA, 'webapp/src/ui/App.tsx'));
    const futureFile = join(wtA, 'webapp/src/ui/BrandNew.tsx');
    const futureInfo = inspectGitWorktree(futureFile);
    const futureMainInfo = inspectGitWorktree(join(mainRepo, 'webapp/src/ui/Future.tsx'));

    expect(existsSync(futureFile)).toBe(false);
    expect(mainInfo).toMatchObject({
      worktreeRoot: resolve(mainRepo),
      branch: 'main',
      isMain: true,
      name: 'main',
    });
    expect(linkedInfo).toMatchObject({
      worktreeRoot: resolve(wtA),
      branch: 'feat/a',
      isMain: false,
      name: 'wt-a',
    });
    expect(futureInfo).toMatchObject({
      worktreeRoot: resolve(wtA),
      branch: 'feat/a',
      isMain: false,
      name: 'wt-a',
    });
    expect(linkedInfo?.commonDir).toBe(mainInfo?.commonDir);
    expect(futureInfo?.commonDir).toBe(mainInfo?.commonDir);
    expect(futureMainInfo?.commonDir).toBe(mainInfo?.commonDir);
    expect(inspectGitWorktree(join(base, 'not-a-repo'))).toBeNull();
  });

  it('mapSubpathToWorktree：根与 monorepo 子目录映射，并报告目标是否存在', () => {
    expect(mapSubpathToWorktree(join(mainRepo, 'webapp'), mainRepo, wtA)).toEqual({
      mappedRoot: resolve(wtA, 'webapp'),
      subpath: 'webapp',
      exists: true,
    });
    expect(mapSubpathToWorktree(join(mainRepo, 'backend'), mainRepo, wtA)).toEqual({
      mappedRoot: resolve(wtA, 'backend'),
      subpath: 'backend',
      exists: true,
    });
    expect(mapSubpathToWorktree(mainRepo, mainRepo, wtA)).toEqual({
      mappedRoot: resolve(wtA),
      subpath: '',
      exists: true,
    });
    expect(mapSubpathToWorktree(join(mainRepo, 'does-not-exist'), mainRepo, wtA)).toEqual({
      mappedRoot: resolve(wtA, 'does-not-exist'),
      subpath: 'does-not-exist',
      exists: false,
    });
  });

  it('红线守卫：仓库访问层仍拒绝 git worktree 子命令', () => {
    expect(() => runGit(mainRepo, ['worktree', 'list'])).toThrow(GitAccessError);
    expect(() => runGit(wtA, ['worktree', 'add', wtB])).toThrow(GitAccessError);
  });

  it('list：主仓优先、其余按 name 升序；已删目录自动过滤；非 Git 返回空数组', () => {
    const initial = listGitWorktrees(join(mainRepo, 'webapp'));
    expect(initial).toEqual([
      { name: 'main', worktreeRoot: resolve(mainRepo), branch: 'main', isMain: true },
      { name: 'wt-a', worktreeRoot: resolve(wtA), branch: 'feat/a', isMain: false },
      { name: 'wt-b', worktreeRoot: resolve(wtB), branch: 'feat/b', isMain: false },
    ]);
    expect(listGitWorktrees(wtA).map((entry) => entry.name)).toEqual(['main', 'wt-a', 'wt-b']);

    rmSync(wtB, { recursive: true, force: true });
    expect(listGitWorktrees(mainRepo).map((entry) => entry.name)).toEqual(['main', 'wt-a']);
    expect(listGitWorktrees(join(base, 'not-a-repo'))).toEqual([]);
  });
});
