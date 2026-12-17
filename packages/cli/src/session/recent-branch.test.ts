import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { recentWorkspacesFile } from '../drivers/store/recent-workspaces.js';
import { silentLogger } from '../shared/log.js';
import { WorkspaceManager } from './workspace-manager.js';
import { branchOf } from './worktree-service.js';

let base = '';
let previousStateDir: string | undefined;
let manager: WorkspaceManager | null = null;

function git(cwd: string, args: readonly string[]): void {
  execFileSync('git', [...args], { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
}

function initRepo(name: string): string {
  const repo = join(base, name);
  mkdirSync(join(repo, 'src'), { recursive: true });
  writeFileSync(join(repo, 'src', 'a.ts'), 'export const a = 1;\n');
  git(repo, ['init', '-q', '-b', 'main']);
  git(repo, ['config', 'user.email', 'recent@example.com']);
  git(repo, ['config', 'user.name', 'Recent Tester']);
  git(repo, ['add', '.']);
  git(repo, ['commit', '-q', '-m', 'init']);
  return repo;
}

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'scada-recent-branch-'));
  previousStateDir = process.env['CODE_SCADA_STATE_DIR'];
  process.env['CODE_SCADA_STATE_DIR'] = join(base, 'state');
});

afterEach(() => {
  manager?.close();
  manager = null;
  if (previousStateDir === undefined) delete process.env['CODE_SCADA_STATE_DIR'];
  else process.env['CODE_SCADA_STATE_DIR'] = previousStateDir;
  rmSync(base, { recursive: true, force: true });
});

describe('recent · branchOf 实时分支富化', () => {
  it('普通仓 / linked worktree / 非 Git 目录分别返回当前分支或 null', () => {
    const repo = initRepo('main-repo');
    const wt = join(base, 'wt-a');
    git(repo, ['worktree', 'add', '-q', '-b', 'feat/a', wt]);
    const plain = join(base, 'plain');
    mkdirSync(plain, { recursive: true });

    expect(branchOf(repo)).toBe('main');
    expect(branchOf(wt)).toBe('feat/a');
    expect(branchOf(plain)).toBeNull();
  });

  it('manager.recent 每次动态附带 branch，不落盘且切分支后立即反映', async () => {
    const repo = initRepo('live-repo');
    manager = WorkspaceManager.create({ logger: silentLogger, initialRuntime: null, recordRecent: false });
    await manager.open({ root: repo, projectType: 'ts', recordRecent: true });

    expect(manager.recent()[0]).toMatchObject({ root: resolve(repo), branch: 'main' });
    const rawBefore = JSON.parse(readFileSync(recentWorkspacesFile(), 'utf8')) as Record<string, unknown>[];
    expect(rawBefore[0]?.['branch']).toBeUndefined();

    git(repo, ['checkout', '-q', '-b', 'feat/live']);
    expect(manager.recent()[0]?.branch).toBe('feat/live');
    const rawAfter = JSON.parse(readFileSync(recentWorkspacesFile(), 'utf8')) as Record<string, unknown>[];
    expect(rawAfter[0]?.['branch']).toBeUndefined();
  });
});
