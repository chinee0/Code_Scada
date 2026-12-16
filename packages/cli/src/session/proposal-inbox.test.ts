import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { ArchitectureProposal } from '@code-scada/core';

import { readRecentWorkspaces } from '../drivers/store/recent-workspaces.js';
import { silentLogger } from '../shared/log.js';
import { startServer } from '../entry/http/server.js';
import { buildTabLabel } from './workspace-spec.js';
import { WorkspaceManager } from './workspace-manager.js';
import type { InboxResponse } from './proposal-inbox.js';

const PROPOSAL_A: ArchitectureProposal = {
  id: 'inbox-a',
  title: '工作区 A 方案',
  actor: 'agent-a',
  updatedAt: '2026-12-16T02:00:00.000Z',
  ops: { addFiles: [{ path: 'src/a/a_new.ts' }] },
};
const PROPOSAL_B: ArchitectureProposal = {
  id: 'inbox-b',
  title: 'Agent worktree 方案 B',
  actor: 'agent-b',
  updatedAt: '2026-12-16T01:00:00.000Z',
  ops: { modifyFiles: [{ path: 'src/a.ts' }] },
};

let base = '';
let previousStateDir: string | undefined;
let repoA = '';
let repoB = '';
let manager: WorkspaceManager | null = null;
const extraManagers: WorkspaceManager[] = [];

function writeFiles(dir: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, rel)), { recursive: true });
    writeFileSync(join(dir, rel), content);
  }
}

function initGitRepo(dir: string, branch: string): void {
  const opts = { cwd: dir, stdio: 'ignore' as const };
  execFileSync('git', ['init'], opts);
  execFileSync('git', ['checkout', '-b', branch], opts);
  execFileSync('git', ['add', '-A'], opts);
  execFileSync(
    'git',
    ['-c', 'user.name=vitest', '-c', 'user.email=vitest@example.com', 'commit', '-m', 'init', '--no-gpg-sign'],
    opts,
  );
}

beforeEach(() => {
  previousStateDir = process.env['CODE_SCADA_STATE_DIR'];
  base = mkdtempSync(join(tmpdir(), 'scada-inbox-'));
  process.env['CODE_SCADA_STATE_DIR'] = join(base, 'state');
  const wtA = join(base, 'wt-a');
  const wtB = join(base, 'wt-b');
  repoA = join(wtA, 'host');
  repoB = join(wtB, 'host');
  writeFiles(repoA, {
    'src/a.ts': 'export const a = 1;\n',
    'scada.yaml': "layers:\n  alpha: ['src']\n",
  });
  writeFiles(repoB, {
    'src/b.ts': 'export const b = 2;\n',
    'scada.yaml': "layers:\n  beta: ['src']\n",
  });
  initGitRepo(repoA, 'feat/web');
  initGitRepo(repoB, 'agent/fix');
});

afterEach(() => {
  manager?.close();
  manager = null;
  for (const item of extraManagers) item.close();
  extraManagers.length = 0;
  if (previousStateDir === undefined) delete process.env['CODE_SCADA_STATE_DIR'];
  else process.env['CODE_SCADA_STATE_DIR'] = previousStateDir;
  rmSync(base, { recursive: true, force: true });
});

describe('v0.8-C · 全局 Proposal Inbox', () => {
  it('扫出已打开仓 + 未进 recent 的 Agent worktree 方案，正确标注 active/saved/openTabId 且不冷扫未打开仓', async () => {
    // 模拟 Agent 会话/worktree：recordRecent:false，只留下 workspace-meta 与方案
    const agent = WorkspaceManager.create({
      logger: silentLogger,
      initialRuntime: null,
      recordRecent: false,
    });
    extraManagers.push(agent);
    await agent.openTab({
      root: repoB,
      projectType: 'ts',
      proposal: PROPOSAL_B,
      activateTab: true,
      recordRecent: false,
    });
    expect(readRecentWorkspaces().some((item) => item.root === resolve(repoB))).toBe(false);
    agent.close();

    manager = WorkspaceManager.create({
      logger: silentLogger,
      initialRuntime: null,
      recordRecent: false,
    });
    const opened = await manager.openTab({
      root: repoA,
      projectType: 'ts',
      proposal: PROPOSAL_A,
      activateTab: true,
      recordRecent: false,
    });
    const server = await startServer({
      manager,
      port: 0,
      logger: silentLogger,
    });
    try {
      const started = Date.now();
      const response = await fetch(`${server.url}/api/inbox`);
      const elapsed = Date.now() - started;
      expect(response.status).toBe(200);
      const body = (await response.json()) as InboxResponse;
      expect(elapsed).toBeLessThan(1000);
      expect(body.workspaceCount).toBe(2);
      expect(body.items).toHaveLength(2);

      const activeItem = body.items.find((item) => item.proposalId === PROPOSAL_A.id);
      const savedItem = body.items.find((item) => item.proposalId === PROPOSAL_B.id);
      expect(activeItem).toBeDefined();
      expect(savedItem).toBeDefined();
      expect(activeItem?.status).toBe('active');
      expect(activeItem?.openTabId).toBe(opened.tab.tabId);
      expect(activeItem?.progress).not.toBeNull();
      expect(activeItem?.actor).toBe('agent-a');
      expect(activeItem?.counts.addFiles).toBe(1);
      expect(activeItem?.label).toBe(
        buildTabLabel({ root: resolve(repoA), branch: 'feat/web', configSource: null }),
      );
      expect(activeItem?.label).toBe('host · wt-a (feat/web)');
      expect(savedItem?.status).toBe('saved');
      expect(savedItem?.openTabId).toBeNull();
      // 未在 manager 打开的工作区：progress 必须为 null（证明没有冷扫磁盘）
      expect(savedItem?.progress).toBeNull();
      expect(savedItem?.label).toBe('host · wt-b (agent/fix)');
      expect(savedItem?.counts.modifyFiles).toBe(1);
      // active 优先排序
      expect(body.items[0]?.status).toBe('active');
    } finally {
      await server.close();
    }
  });

  it('buildTabLabel 去歧义拼装（父目录 + 分支 + 配置文件名）', () => {
    expect(
      buildTabLabel({
        root: 'C:\\work\\wt-a\\host',
        branch: 'feat/web',
        configSource: 'scada.yaml',
      }),
    ).toBe('host · wt-a (feat/web) · scada.yaml');
    expect(
      buildTabLabel({
        root: 'C:\\work\\wt-b\\host',
        branch: 'agent/fix',
        configSource: 'scada.yaml',
      }),
    ).toBe('host · wt-b (agent/fix) · scada.yaml');
  });
});
