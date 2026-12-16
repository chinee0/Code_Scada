import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import type { ArchitectureProposal } from '@code-scada/core';

import {
  desktopSessionFile,
  readDesktopSession,
  writeDesktopSession,
} from '../drivers/store/desktop-session.js';
import { readWorkspaceMeta } from '../drivers/store/workspace-meta.js';
import { silentLogger } from '../shared/log.js';
import { TabNotFoundError, WorkspaceManager } from './workspace-manager.js';

const PROPOSAL_A: ArchitectureProposal = {
  id: 'timeline-v0.2-web',
  title: '时间线 v0.2',
  ops: { addFiles: [{ path: 'src/a/timeline.ts' }] },
};
const PROPOSAL_B: ArchitectureProposal = {
  id: 'p-v116-py',
  title: 'v11.6 py 提案',
  ops: { addFiles: [{ path: 'src/b/new_b.ts' }] },
};

let base = '';
let previousStateDir: string | undefined;
let repoA = '';
let repoB = '';
const managers: WorkspaceManager[] = [];

function seedRepo(path: string, file: string): void {
  mkdirSync(join(path, 'src'), { recursive: true });
  writeFileSync(join(path, 'src', file), 'export const value = 1;\n');
}

beforeEach(() => {
  previousStateDir = process.env['CODE_SCADA_STATE_DIR'];
  base = mkdtempSync(join(tmpdir(), 'scada-desktop-session-'));
  process.env['CODE_SCADA_STATE_DIR'] = join(base, 'state');
  repoA = join(base, 'repo-a');
  repoB = join(base, 'repo-b');
  seedRepo(repoA, 'a.ts');
  seedRepo(repoB, 'b.ts');
});

afterEach(() => {
  for (const manager of managers) manager.close();
  managers.length = 0;
  if (previousStateDir === undefined) delete process.env['CODE_SCADA_STATE_DIR'];
  else process.env['CODE_SCADA_STATE_DIR'] = previousStateDir;
  rmSync(base, { recursive: true, force: true });
});

describe('v0.8-C · desktop-session 存储', () => {
  it('写读往返；损坏 / 非法返回 null；逐条过滤不合法标签', () => {
    const specA = {
      root: resolve(repoA),
      projectType: 'ts' as const,
      scope: ['src'],
      configPath: null,
      tsconfigPath: null,
      includeTests: null,
      pythonPaths: [],
    };
    const snapshot = {
      activeIndex: 1,
      tabs: [
        { spec: specA, activeProposalId: 'p1', view: { view: 'L2' as const, layer: 'core' } },
        { spec: { ...specA, root: resolve(repoB) }, activeProposalId: null, view: null },
      ],
      updatedAt: '2026-12-16T00:00:00.000Z',
    };
    writeDesktopSession(snapshot);
    expect(readDesktopSession()).toEqual(snapshot);

    writeFileSync(desktopSessionFile(), '{bad json', 'utf8');
    expect(readDesktopSession()).toBeNull();

    writeFileSync(
      desktopSessionFile(),
      JSON.stringify({
        activeIndex: 9,
        updatedAt: '2026-12-16T00:00:00.000Z',
        tabs: [
          { spec: { root: '' } },
          'bad',
          { spec: { root: '/ok', projectType: 'auto', scope: [] }, activeProposalId: null, view: null },
        ],
      }),
      'utf8',
    );
    const filtered = readDesktopSession();
    expect(filtered?.tabs).toHaveLength(1);
    expect(filtered?.tabs[0]?.spec.root).toBe('/ok');
    expect(filtered?.activeIndex).toBe(0);

    writeFileSync(
      desktopSessionFile(),
      JSON.stringify({ activeIndex: -1, updatedAt: 'x', tabs: [] }),
      'utf8',
    );
    expect(readDesktopSession()).toBeNull();

    rmSync(desktopSessionFile(), { force: true });
    expect(readDesktopSession()).toBeNull();
  });
});

describe('v0.8-C · 重启恢复与退出护栏', () => {
  it('restoreDesktopSession 跳过已删目录并恢复剩余标签各自 activeProposalId 与 view', async () => {
    const warnings: string[] = [];
    const logger = {
      info: silentLogger.info,
      warn: (message: string) => {
        warnings.push(message);
      },
      error: silentLogger.error,
    };
    const first = WorkspaceManager.create({
      logger: silentLogger,
      initialRuntime: null,
      persistSession: true,
    });
    managers.push(first);
    await first.openTab({
      root: repoA,
      projectType: 'ts',
      proposal: PROPOSAL_A,
      view: { view: 'L2', layer: 'alpha' },
      activateTab: true,
      recordRecent: false,
    });
    await first.openTab({
      root: repoB,
      projectType: 'ts',
      proposal: PROPOSAL_B,
      view: { view: 'all', layer: null },
      activateTab: false,
      recordRecent: false,
    });
    expect(readDesktopSession()?.tabs).toHaveLength(2);
    first.close();

    rmSync(repoB, { recursive: true, force: true });
    const second = WorkspaceManager.create({ logger, initialRuntime: null, persistSession: true });
    managers.push(second);
    const restored = await second.restoreDesktopSession();
    expect(restored).toBe(1);
    const tabs = second.tabs();
    expect(tabs).toHaveLength(1);
    expect(tabs[0]?.root).toBe(resolve(repoA));
    expect(tabs[0]?.activeProposalId).toBe(PROPOSAL_A.id);
    expect(tabs[0]?.view).toEqual({ view: 'L2', layer: 'alpha' });
    expect(tabs[0]?.active).toBe(true);
    expect(warnings.join('\n')).toContain('恢复标签失败');
    expect(readWorkspaceMeta(repoA)?.lastView).toEqual({ view: 'L2', layer: 'alpha' });
    expect(readWorkspaceMeta(repoA)?.lastActiveProposalId).toBe(PROPOSAL_A.id);
  });

  it('manager.close() 绝不覆写清空 desktop-session.json（退出护栏）', async () => {
    const manager = WorkspaceManager.create({
      logger: silentLogger,
      initialRuntime: null,
      persistSession: true,
    });
    managers.push(manager);
    await manager.openTab({ root: repoA, projectType: 'ts', recordRecent: false });
    await manager.openTab({
      root: repoB,
      projectType: 'ts',
      activateTab: false,
      recordRecent: false,
    });
    expect(existsSync(desktopSessionFile())).toBe(true);
    const before = readFileSync(desktopSessionFile(), 'utf8');
    manager.close();
    expect(existsSync(desktopSessionFile())).toBe(true);
    expect(readFileSync(desktopSessionFile(), 'utf8')).toBe(before);
    expect(readDesktopSession()?.tabs).toHaveLength(2);
  });

  it('setTabView 更新 workspace-meta 与桌面会话；未知标签抛 TabNotFoundError', async () => {
    const manager = WorkspaceManager.create({
      logger: silentLogger,
      initialRuntime: null,
      persistSession: true,
    });
    managers.push(manager);
    const opened = await manager.openTab({
      root: repoA,
      projectType: 'ts',
      recordRecent: false,
    });
    expect(() => manager.setTabView('tab-missing', { view: 'L1', layer: null })).toThrow(
      TabNotFoundError,
    );
    const summary = manager.setTabView(opened.tab.tabId, { view: 'L2', layer: 'beta' });
    expect(summary.view).toEqual({ view: 'L2', layer: 'beta' });
    expect(readWorkspaceMeta(repoA)?.lastView).toEqual({ view: 'L2', layer: 'beta' });
    expect(readDesktopSession()?.tabs[0]?.view).toEqual({ view: 'L2', layer: 'beta' });
  });
});
