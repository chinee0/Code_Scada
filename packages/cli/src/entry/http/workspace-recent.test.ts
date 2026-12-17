import { mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  readRecentWorkspaces,
  recentWorkspacesFile,
  recordRecentWorkspace,
} from '../../drivers/store/recent-workspaces.js';
import { WorkspaceManager } from '../../session/workspace-manager.js';
import { silentLogger } from '../../shared/log.js';
import { startServer } from './server.js';
import type { ServerHandle } from './server.js';

let base = '';
let repoA = '';
let repoB = '';
let previousStateDir: string | undefined;
let manager: WorkspaceManager | null = null;
let handle: ServerHandle | null = null;

function recentSpec(root: string) {
  return {
    root,
    projectType: 'ts' as const,
    scope: ['src'],
    configPath: null,
    tsconfigPath: null,
    includeTests: false,
    pythonPaths: [],
  };
}

beforeEach(async () => {
  base = mkdtempSync(join(tmpdir(), 'scada-ws-recent-http-'));
  previousStateDir = process.env['CODE_SCADA_STATE_DIR'];
  process.env['CODE_SCADA_STATE_DIR'] = join(base, 'state');
  repoA = join(base, 'repo-a');
  repoB = join(base, 'repo-b');
  mkdirSync(repoA, { recursive: true });
  mkdirSync(repoB, { recursive: true });
  recordRecentWorkspace(recentSpec(repoA));
  recordRecentWorkspace(recentSpec(repoB));
  manager = WorkspaceManager.create({ logger: silentLogger, initialRuntime: null, recordRecent: false });
  handle = await startServer({ manager, port: 0, logger: silentLogger });
});

afterEach(async () => {
  if (handle !== null) await handle.close();
  handle = null;
  manager?.close();
  manager = null;
  if (previousStateDir === undefined) delete process.env['CODE_SCADA_STATE_DIR'];
  else process.env['CODE_SCADA_STATE_DIR'] = previousStateDir;
  rmSync(base, { recursive: true, force: true });
});

describe('HTTP DELETE /api/workspace/recent', () => {
  it('?root= 删除单条并落盘，返回富化后的 recent', async () => {
    const response = await fetch(
      `${handle?.url ?? ''}/api/workspace/recent?root=${encodeURIComponent(repoB)}`,
      { method: 'DELETE' },
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { recent: { root: string; branch: string | null }[] };
    expect(body.recent.map((item) => item.root)).toEqual([resolve(repoA)]);
    expect(body.recent[0]?.branch).toBeNull();
    expect(readRecentWorkspaces().map((item) => item.root)).toEqual([resolve(repoA)]);

    const workspace = await (await fetch(`${handle?.url ?? ''}/api/workspace`)).json() as {
      recent: { root: string }[];
    };
    expect(workspace.recent.map((item) => item.root)).toEqual([resolve(repoA)]);
  });

  it('?all=1 清空为 [] 并落盘空数组', async () => {
    const response = await fetch(`${handle?.url ?? ''}/api/workspace/recent?all=1`, {
      method: 'DELETE',
    });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ recent: [] });
    expect(readRecentWorkspaces()).toEqual([]);
    expect(readFileSync(recentWorkspacesFile(), 'utf8').trim()).toBe('[]');
  });

  it('缺少 root 与 all=1 返回 400 且不改动清单', async () => {
    const response = await fetch(`${handle?.url ?? ''}/api/workspace/recent`, { method: 'DELETE' });
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: '缺少 root 或 all=1 参数' });
    expect(manager?.recent()).toHaveLength(2);
  });

  it('只读服务实例与 ?readonly=1 均返回 403 且不改动清单', async () => {
    const readonly = await startServer({
      manager: manager!,
      port: 0,
      logger: silentLogger,
      readonly: true,
    });
    try {
      const single = await fetch(
        `${readonly.url}/api/workspace/recent?root=${encodeURIComponent(repoB)}`,
        { method: 'DELETE' },
      );
      expect(single.status).toBe(403);
      const all = await fetch(`${readonly.url}/api/workspace/recent?all=1`, { method: 'DELETE' });
      expect(all.status).toBe(403);
    } finally {
      await readonly.close();
    }
    const locked = await fetch(
      `${handle?.url ?? ''}/api/workspace/recent?root=${encodeURIComponent(repoB)}&readonly=1`,
      { method: 'DELETE' },
    );
    expect(locked.status).toBe(403);
    expect(manager?.recent().map((item) => item.root)).toEqual([resolve(repoB), resolve(repoA)]);
  });
});
