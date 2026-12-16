import { existsSync, mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { recentWorkspacesFile, readRecentWorkspaces } from '../drivers/store/recent-workspaces.js';
import { silentLogger } from '../shared/log.js';
import { WorkspaceManager, WorkspaceSwitchError } from './workspace-manager.js';

let base = '';
let repoA = '';
let repoB = '';
let manager: WorkspaceManager | null = null;
let previousStateDir: string | undefined;

function seedRepo(path: string, file: string): void {
  mkdirSync(join(path, 'src'), { recursive: true });
  writeFileSync(join(path, 'src', file), 'export const value = 1;\n');
  writeFileSync(join(path, 'src', 'a.py'), 'value = 1\n');
}

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'scada-manager-'));
  previousStateDir = process.env['CODE_SCADA_STATE_DIR'];
  process.env['CODE_SCADA_STATE_DIR'] = join(base, 'state');
  repoA = join(base, 'repo-a');
  repoB = join(base, 'repo-b');
  seedRepo(repoA, 'a.ts');
  seedRepo(repoB, 'b.ts');
});

afterEach(() => {
  manager?.close();
  manager = null;
  if (previousStateDir === undefined) delete process.env['CODE_SCADA_STATE_DIR'];
  else process.env['CODE_SCADA_STATE_DIR'] = previousStateDir;
  rmSync(base, { recursive: true, force: true });
});

describe('WorkspaceManager · 空态与热切换', () => {
  it('空态创建后 current 为 null', () => {
    manager = WorkspaceManager.create({ logger: silentLogger });
    expect(manager.current).toBeNull();
    expect(manager.state).toBeNull();
    expect(manager.recent()).toEqual([]);
  });

  it('open 后返回有效快照、写入最近项目且目标仓零写入', async () => {
    manager = WorkspaceManager.create({ logger: silentLogger });
    const state = await manager.open({ root: repoA, projectType: 'ts' });

    expect(state.localRoot).toBe(resolve(repoA));
    expect(state.snapshot.files.map((file) => file.path)).toEqual(['src/a.ts']);
    expect(manager.current).not.toBeNull();
    expect(manager.active?.projectType).toBe('ts');

    expect(existsSync(recentWorkspacesFile())).toBe(true);
    const recent = readRecentWorkspaces();
    expect(recent).toHaveLength(1);
    expect(recent[0]?.root).toBe(resolve(repoA));
    expect(recent[0]?.name).toBe('repo-a');
    expect(recent[0]?.openedAt).not.toBe('');
    expect(existsSync(join(repoA, '.scada'))).toBe(false);
  });

  it('切到 repoB 时订阅者收到新状态，recent 去重且 repoB 置顶', async () => {
    manager = WorkspaceManager.create({ logger: silentLogger });
    await manager.open({ root: repoA, projectType: 'ts' });

    const seen: string[] = [];
    const unsubscribe = manager.onChange((state) => {
      if (state !== null) seen.push(state.localRoot);
    });
    await manager.open({ root: repoB, projectType: 'ts' });
    unsubscribe();

    expect(seen).toEqual([resolve(repoB)]);
    const recent = manager.recent();
    expect(recent[0]?.root).toBe(resolve(repoB));
    expect(recent.filter((item) => item.root === resolve(repoA))).toHaveLength(1);
    expect(recent).toHaveLength(2);
  });

  it('python 类型加载真实适配器，不再有 v0.6 占位提示', async () => {
    manager = WorkspaceManager.create({ logger: silentLogger });
    const state = await manager.open({ root: repoA, projectType: 'python' });

    expect(state.snapshot.files.map((file) => file.path)).toEqual(['src/a.py']);
    expect(state.diagnostics.join('\n')).not.toContain('v0.6');
  });

  it('不存在路径 / 文件路径均抛 WorkspaceSwitchError 且保留原仓', async () => {
    manager = WorkspaceManager.create({ logger: silentLogger });
    await manager.open({ root: repoB, projectType: 'ts' });
    const filePath = join(base, 'not-a-dir.txt');
    writeFileSync(filePath, 'x');

    await expect(manager.open({ root: join(base, 'missing') })).rejects.toThrow(WorkspaceSwitchError);
    await expect(manager.open({ root: filePath })).rejects.toThrow(WorkspaceSwitchError);

    expect(manager.current?.root).toBe(resolve(repoB));
    expect(manager.active?.root).toBe(resolve(repoB));
    expect(manager.state?.localRoot).toBe(resolve(repoB));
  });

  it('已删除的历史目录会被 readRecentWorkspaces 与 manager.recent 自动过滤', async () => {
    manager = WorkspaceManager.create({ logger: silentLogger });
    await manager.open({ root: repoA, projectType: 'ts' });
    await manager.open({ root: repoB, projectType: 'ts' });
    expect(manager.recent()).toHaveLength(2);

    rmSync(repoA, { recursive: true, force: true });
    expect(readRecentWorkspaces().map((item) => item.root)).toEqual([resolve(repoB)]);
    expect(manager.recent().map((item) => item.root)).toEqual([resolve(repoB)]);
  });

  it('最多 8 个标签：第 9 个拒绝且不淘汰旧标签', async () => {
    manager = WorkspaceManager.create({ logger: silentLogger });
    const roots: string[] = [];
    for (let index = 0; index < 8; index += 1) {
      const dir = join(base, `multi-${index}`);
      seedRepo(dir, `f${index}.ts`);
      roots.push(dir);
      await manager.openTab({ root: dir, projectType: 'ts', recordRecent: false });
    }
    expect(manager.tabs()).toHaveLength(8);

    const ninth = join(base, 'multi-8');
    seedRepo(ninth, 'f8.ts');
    await expect(
      manager.openTab({ root: ninth, projectType: 'ts', recordRecent: false }),
    ).rejects.toThrow(WorkspaceSwitchError);
    expect(manager.tabs()).toHaveLength(8);
    expect(manager.tabs().some((tab) => tab.root === resolve(roots[0] ?? ''))).toBe(true);
  });
});
