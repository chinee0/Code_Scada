import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';

import { WorkspaceManager } from '../../session/workspace-manager.js';
import { WorkspaceRuntime } from '../../session/workspace-session.js';
import { pushActivityToLiveServers } from '../../session/live-bridge.js';
import { silentLogger } from '../../shared/log.js';
import { startServer } from './server.js';
import type { ServerHandle } from './server.js';

let base = '';
let root = '';
let stateDir = '';
let previousStateDir: string | undefined;
let handle: ServerHandle | null = null;
let manager: WorkspaceManager | null = null;
let tabId = '';
let socket: WebSocket | null = null;

function sleep(ms: number): Promise<void> {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

async function post(body: unknown, query = ''): Promise<Response> {
  return fetch(`${handle?.url ?? ''}/api/activity${query}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

async function connect(wsUrl: string): Promise<Record<string, unknown>[]> {
  const frames: Record<string, unknown>[] = [];
  socket = await new Promise<WebSocket>((resolvePromise, reject) => {
    const next = new WebSocket(wsUrl);
    next.on('message', (data: unknown) => {
      try {
        frames.push(JSON.parse(String(data)) as Record<string, unknown>);
      } catch {
        // ignore
      }
    });
    next.once('open', () => resolvePromise(next));
    next.once('error', reject);
  });
  return frames;
}

beforeEach(async () => {
  base = mkdtempSync(join(tmpdir(), 'scada-activity-routes-'));
  root = join(base, 'repo-a');
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'src', 'a.ts'), 'export const a = 1;\n');
  stateDir = join(base, 'state');
  mkdirSync(stateDir, { recursive: true });
  previousStateDir = process.env['CODE_SCADA_STATE_DIR'];
  process.env['CODE_SCADA_STATE_DIR'] = stateDir;
  const runtime = WorkspaceRuntime.create({ root, logger: silentLogger });
  manager = WorkspaceManager.create({
    logger: silentLogger,
    initialRuntime: runtime,
    recordRecent: false,
    watch: false,
  });
  handle = await startServer({ manager, port: 0, logger: silentLogger });
  tabId = manager.activeTabId ?? '';
});

afterEach(async () => {
  if (socket !== null) {
    socket.close();
    socket = null;
  }
  if (handle !== null) {
    await handle.close();
    handle = null;
  }
  manager?.close();
  manager = null;
  if (previousStateDir === undefined) delete process.env['CODE_SCADA_STATE_DIR'];
  else process.env['CODE_SCADA_STATE_DIR'] = previousStateDir;
  rmSync(base, { recursive: true, force: true });
});

describe('HTTP /api/activity', () => {
  it('POST 精准路由 / 绝对路径前缀匹配 / 无关文件静默忽略 / 非法输入 400', async () => {
    const relative = await post(
      { sessionId: 's1', actor: 'agent-a', kind: 'human', file: 'src/a.ts', phase: 'editing' },
      `?tab=${encodeURIComponent(tabId)}`,
    );
    expect(relative.status).toBe(200);
    expect(await relative.json()).toMatchObject({ matchedTabs: [tabId], conflicts: [] });

    const byFile = await post({
      sessionId: 's2',
      actor: 'agent-b',
      file: join(root, 'src', 'a.ts'),
      phase: 'editing',
    });
    expect(byFile.status).toBe(200);
    const body = (await byFile.json()) as { matchedTabs: string[]; conflicts: unknown[] };
    expect(body.matchedTabs).toEqual([tabId]);
    expect(body.conflicts).toHaveLength(1);

    const listed = (await (
      await fetch(`${handle?.url ?? ''}/api/activity?tab=${encodeURIComponent(tabId)}`)
    ).json()) as { tabId: string; leases: { file: string }[]; conflicts: unknown[] };
    expect(listed.tabId).toBe(tabId);
    expect(listed.leases).toHaveLength(2);
    expect(listed.leases.every((lease) => lease.file === 'src/a.ts')).toBe(true);
    expect(listed.conflicts).toHaveLength(1);

    const ignored = await post({
      sessionId: 's1',
      actor: 'agent-a',
      file: join(base, 'other-repo', 'src', 'unrelated.ts'),
      phase: 'editing',
    });
    expect(ignored.status).toBe(200);
    expect(await ignored.json()).toEqual({ matchedTabs: [], ignored: true });

    const missing = await post({ sessionId: 's1', actor: 'agent-a', file: 'src/a.ts' });
    expect(missing.status).toBe(400);
    const badJson = await fetch(`${handle?.url ?? ''}/api/activity`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{ bad',
    });
    expect(badJson.status).toBe(400);
    const outside = await post(
      { sessionId: 's1', actor: 'agent-a', file: join(base, 'outside.ts'), phase: 'editing' },
      `?tab=${encodeURIComponent(tabId)}`,
    );
    expect(outside.status).toBe(400);
    const unknownTab = await fetch(`${handle?.url ?? ''}/api/activity?tab=nope`);
    expect(unknownTab.status).toBe(404);
  });

  it('只读模式：GET 允许、POST 403（即使只带 ?readonly=1）', async () => {
    const postReadonly = await post(
      { sessionId: 's1', actor: 'agent-a', file: 'src/a.ts', phase: 'editing' },
      '?readonly=1',
    );
    expect(postReadonly.status).toBe(403);
    const getReadonly = await fetch(
      `${handle?.url ?? ''}/api/activity?tab=${encodeURIComponent(tabId)}&readonly=1`,
    );
    expect(getReadonly.status).toBe(200);
  });

  it('WS 连接建立时若已有活动，立即补发 activity 帧且不污染 state 帧', async () => {
    const response = await post(
      { sessionId: 's1', actor: 'agent-a', file: 'src/a.ts', phase: 'editing' },
      `?tab=${encodeURIComponent(tabId)}`,
    );
    expect(response.status).toBe(200);
    await response.text();
    await sleep(150);

    const frames = await connect(
      `${(handle?.url ?? '').replace('http', 'ws')}/ws?tab=${encodeURIComponent(tabId)}`,
    );
    await sleep(60);
    const types = frames.map((frame) => frame['type']);
    expect(types).toContain('state');
    const activity = frames.find((frame) => frame['type'] === 'activity');
    expect(activity?.['tabId']).toBe(tabId);
    expect(
      (activity?.['leases'] as { file?: string }[] | undefined)?.some(
        (lease) => lease.file === 'src/a.ts',
      ),
    ).toBe(true);
  });

  it('焦点切换时 /ws 无 tab 绑定连接在 tabs 后同时收到目标标签存量 activity 帧', async () => {
    const opened = await manager!.openTab({
      root,
      projectType: 'ts',
      recordRecent: false,
      activateTab: false,
    });
    const tab2 = opened.tab.tabId;
    const response = await post(
      { sessionId: 'focus-s1', actor: 'agent-focus', kind: 'agent', file: 'src/a.ts', phase: 'editing' },
      `?tab=${encodeURIComponent(tab2)}`,
    );
    expect(response.status).toBe(200);
    await response.text();

    const frames = await connect(`${(handle?.url ?? '').replace('http', 'ws')}/ws`);
    await sleep(80);
    frames.length = 0;

    manager!.focusTab(tab2);
    await sleep(120);
    const tabsFrame = frames.find((frame) => frame['type'] === 'tabs');
    const activityFrame = frames.find((frame) => frame['type'] === 'activity');
    expect(tabsFrame?.['activeTabId']).toBe(tab2);
    expect(activityFrame?.['tabId']).toBe(tab2);
    expect(
      (activityFrame?.['leases'] as { file?: string }[] | undefined)?.some(
        (lease) => lease.file === 'src/a.ts',
      ),
    ).toBe(true);
  });

  it('pushActivityToLiveServers：子目录 root + 绝对文件路径命中打开了仓根的服务', async () => {
    const subRoot = join(root, 'packages', 'web');
    mkdirSync(join(subRoot, 'src'), { recursive: true });
    const subFile = join(subRoot, 'src', 'a.ts');
    writeFileSync(subFile, 'export const sub = 1;\n');
    writeFileSync(
      join(stateDir, 'active-servers.json'),
      JSON.stringify(
        [
          {
            id: 'srv-subdir',
            pid: process.pid,
            url: handle?.url,
            port: handle?.port,
            host: '127.0.0.1',
            kind: 'dev',
            localRoot: root,
            startedAt: new Date().toISOString(),
            updatedAt: new Date().toISOString(),
            readonly: false,
            tabs: [
              {
                tabId,
                localRoot: root,
                configPath: null,
                scope: [],
                activeProposalId: null,
              },
            ],
          },
        ],
        null,
        2,
      ),
      'utf8',
    );
    const result = await pushActivityToLiveServers(subRoot, {
      sessionId: 'push-s1',
      actor: 'agent-push',
      kind: 'agent',
      file: subFile,
      phase: 'editing',
    });
    expect(result.matchedTabs).toEqual([tabId]);
    expect(
      handle?.activityHub.snapshotFor(tabId).leases.some((lease) => lease.file === 'packages/web/src/a.ts'),
    ).toBe(true);
  });

  it('applyChanges 删除文件只通知写入路径，不生成 local-edit 幽灵租约', () => {
    const runtime = manager?.runtimeFor(tabId) ?? null;
    expect(runtime).not.toBeNull();
    runtime?.applyChanges(new Map([['src/a.ts', null]]));
    expect(handle?.activityHub.snapshotFor(tabId).leases).toEqual([]);
  });
});
