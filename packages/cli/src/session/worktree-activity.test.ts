/**
 * v0.10-A 验收：真实双 worktree + monorepo 子项目 + 实时活动路由/摘要/挂载点。
 * 夹具只建一次（真实 git init / worktree add），共享一个 manager + server 按场景跑；
 * 所有运行态都在临时 CODE_SCADA_STATE_DIR，结束后清理；不碰真实用户目录。
 */

import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';

import { readActiveServers } from '../drivers/store/active-servers.js';
import { emitActivityOnce } from '../entry/hook-emit.js';
import { startServer } from '../entry/http/server.js';
import type { ServerHandle } from '../entry/http/server.js';
import { silentLogger } from '../shared/log.js';
import type { TabActivitySummary } from './activity-hub.js';
import { pushActivityToLiveServers } from './live-bridge.js';
import { WorkspaceManager } from './workspace-manager.js';
import { gitCommonDirOf } from './worktree-service.js';

interface WsFrame {
  readonly type?: string;
  readonly tabs?: Readonly<Record<string, TabActivitySummary>>;
}

interface WorktreeEntry {
  readonly name: string;
  readonly worktreeRoot: string;
  readonly mappedRoot: string;
  readonly exists: boolean;
  readonly branch: string | null;
  readonly isMain: boolean;
  readonly isCurrent: boolean;
  readonly openTabId: string | null;
  readonly activeLeases: number;
  readonly conflicts: number;
  readonly inheritedSpec: {
    readonly root: string;
    readonly projectType: string;
    readonly scope: readonly string[];
    readonly configPath: string | null;
    readonly tsconfigPath: string | null;
    readonly includeTests: boolean | null;
    readonly pythonPaths: readonly string[];
  };
}

interface WorktreesBody {
  readonly isRepository: boolean;
  readonly currentWorktreeRoot: string | null;
  readonly subpath: string;
  readonly worktrees: readonly WorktreeEntry[];
}

let base = '';
let stateDir = '';
let mainRepo = '';
let wtA = '';
let wtB = '';
let previousStateDir: string | undefined;
let manager: WorkspaceManager;
let handle: ServerHandle;
let hub: ServerHandle['activityHub'];
let mainTab = '';
let backendTab = '';
let sockets: WebSocket[] = [];

const sleep = (ms: number): Promise<void> => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));

async function waitFor(predicate: () => boolean, timeoutMs = 5000, label = '条件'): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error(`等待${label}超时`);
    await sleep(20);
  }
}

function writeFiles(root: string, files: Record<string, string>): void {
  for (const [rel, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, rel)), { recursive: true });
    writeFileSync(join(root, rel), content, 'utf8');
  }
}

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', [...args], {
    cwd,
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

async function connectWs(url: string): Promise<{ readonly socket: WebSocket; readonly frames: WsFrame[] }> {
  const socket = new WebSocket(`${url.replace(/^http/, 'ws')}/ws`);
  const frames: WsFrame[] = [];
  socket.on('message', (data: unknown) => {
    try {
      frames.push(JSON.parse(String(data)) as WsFrame);
    } catch {
      // 坏帧丢弃
    }
  });
  await new Promise<void>((resolvePromise, reject) => {
    socket.once('open', () => resolvePromise());
    socket.once('error', reject);
  });
  sockets.push(socket);
  return { socket, frames };
}

beforeAll(async () => {
  previousStateDir = process.env['CODE_SCADA_STATE_DIR'];
  base = mkdtempSync(join(tmpdir(), 'scada-v010-activity-'));
  stateDir = join(base, 'state');
  mkdirSync(stateDir, { recursive: true });
  process.env['CODE_SCADA_STATE_DIR'] = stateDir;
  mainRepo = join(base, 'main');
  wtA = join(base, 'wt-a');
  wtB = join(base, 'wt-b');
  writeFiles(mainRepo, {
    '.gitignore': '.scada/\n',
    'webapp/scada.yaml': "layers:\n  ui: ['src/ui/']\n  core: ['src/core/']\n",
    'webapp/tsconfig.json': '{"compilerOptions":{}}\n',
    'webapp/src/a.ts': 'export const a = 1;\n',
    'webapp/src/ui/App.tsx': 'export const App = () => null;\n',
    'webapp/src/core/store.ts': 'export const store = 1;\n',
    'backend/app.py': 'def main():\n    return 1\n',
    'README.md': '# fixture\n',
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
  writeFileSync(join(base, 'shared-scada.yaml'), "layers:\n  ui: ['src/ui/']\n", 'utf8');
  manager = WorkspaceManager.create({ logger: silentLogger, initialRuntime: null, recordRecent: false });
  await manager.open({
    root: join(mainRepo, 'webapp'),
    projectType: 'mixed',
    scope: ['src'],
    configPath: 'scada.yaml',
    tsconfigPath: 'tsconfig.json',
    includeTests: true,
    pythonPaths: ['backend'],
    recordRecent: false,
  });
  mainTab = manager.activeTabId ?? '';
  await manager.open({ root: join(mainRepo, 'backend'), target: 'new_tab', recordRecent: false });
  backendTab = manager.activeTabId ?? '';
  handle = await startServer({ manager, port: 0, register: 'desktop', logger: silentLogger });
  hub = handle.activityHub;
});

afterEach(() => {
  for (const socket of sockets) {
    try {
      socket.close();
    } catch {
      // 忽略关闭异常
    }
  }
  sockets = [];
});

afterAll(async () => {
  if (handle !== undefined) await handle.close();
  manager?.close();
  if (previousStateDir === undefined) delete process.env['CODE_SCADA_STATE_DIR'];
  else process.env['CODE_SCADA_STATE_DIR'] = previousStateDir;
  rmSync(base, { recursive: true, force: true });
});

describe('v0.10-A Worktree 原生发现与实时活动路由', () => {
  it('主线透视兄弟 worktree + 新文件归层 ui（BrandNew.tsx 在主线不存在）', () => {
    const file = join(wtA, 'webapp/src/ui/BrandNew.tsx');
    expect(existsSync(file)).toBe(false);
    const input = { sessionId: 'agent-main-view', actor: 'Agent A', kind: 'agent' as const, file };
    const result = hub.report({ ...input, phase: 'editing' });
    expect(result.tabIds).toEqual([mainTab]);
    const lease = hub.snapshotFor(mainTab).leases[0];
    expect(lease).toMatchObject({ file: 'src/ui/BrandNew.tsx', layer: 'ui', worktree: { name: 'wt-a', branch: 'feat/a' } });
    expect(lease?.worktree).toMatchObject({ worktreeRoot: resolve(wtA), mappedRoot: resolve(wtA, 'webapp') });
    expect(hub.tabSummaries()[mainTab]).toEqual({
      leases: 1,
      localLeases: 0,
      crossWorktreeLeases: 1,
      conflicts: 0,
      localConflicts: 0,
      crossWorktreeConflicts: 0,
    });
    hub.report({ ...input, phase: 'idle' });
    expect(hub.snapshotFor(mainTab).leases).toEqual([]);
  });

  it('相对路径 + root 跨 worktree；idle 清影子且不误杀同 sessionId 的本地/其它 worktree 租约', () => {
    const rel = { file: 'src/ui/BrandNew.tsx', root: join(wtA, 'webapp') };
    hub.report({ sessionId: 'rel-1', actor: 'Agent Rel', kind: 'agent', ...rel, phase: 'editing' });
    expect(hub.snapshotFor(mainTab).leases[0]).toMatchObject({ file: 'src/ui/BrandNew.tsx', worktree: { name: 'wt-a' } });
    hub.report({ sessionId: 'rel-1', actor: 'Agent Rel', kind: 'agent', ...rel, phase: 'idle' });
    expect(hub.snapshotFor(mainTab).leases).toEqual([]);

    const localInput = {
      sessionId: 'same-local',
      actor: 'Local Agent',
      kind: 'agent' as const,
      file: join(mainRepo, 'webapp/src/core/store.ts'),
    };
    hub.report({ ...localInput, phase: 'editing' });
    hub.report({
      sessionId: 'same-local',
      actor: 'Old WT',
      kind: 'agent',
      file: 'src/ui/BrandNew.tsx',
      root: join(wtA, 'webapp'),
      phase: 'idle',
    });
    expect(hub.snapshotFor(mainTab).leases[0]).toMatchObject({ sessionId: 'same-local', file: 'src/core/store.ts' });
    expect(hub.snapshotFor(mainTab).leases[0]?.worktree).toBeUndefined();

    const wtInput = { sessionId: 'same-wt', actor: 'Agent A', kind: 'agent' as const, file: join(wtA, 'webapp/src/ui/Cross.tsx') };
    hub.report({ ...wtInput, phase: 'editing' });
    hub.report({ sessionId: 'same-wt', actor: 'Agent B', kind: 'agent', file: join(wtB, 'webapp/src/ui/Other.tsx'), phase: 'idle' });
    expect(hub.snapshotFor(mainTab).leases.find((lease) => lease.sessionId === 'same-wt')?.worktree?.name).toBe('wt-a');
    hub.report({ ...wtInput, phase: 'idle' });
    expect(hub.snapshotFor(mainTab).leases.find((lease) => lease.sessionId === 'same-wt')).toBeUndefined();
    hub.report({ ...localInput, phase: 'idle' });
    expect(hub.snapshotFor(mainTab).leases).toEqual([]);
  });

  it('Monorepo 子项目不串台：wt-a/backend/app.py 只命中 backend 标签，webapp 标签零命中', () => {
    const file = join(wtA, 'backend/app.py');
    const input = { sessionId: 'agent-be', actor: 'Agent BE', kind: 'agent' as const, file };
    const result = hub.report({ ...input, phase: 'editing' });
    expect(result.tabIds).toEqual([backendTab]);
    expect(hub.snapshotFor(mainTab).leases).toEqual([]);
    expect(hub.snapshotFor(backendTab).leases[0]).toMatchObject({
      file: 'app.py',
      worktree: { name: 'wt-a', branch: 'feat/a', mappedRoot: resolve(wtA, 'backend') },
    });
    hub.report({ ...input, phase: 'idle' });
    expect(hub.snapshotFor(backendTab).leases).toEqual([]);
  });

  it('跨 Worktree 冲突：wt-a 影子活跃时主线 applyChanges 仍产出 local-edit 并标 crossWorktree', () => {
    const file = join(wtA, 'webapp/src/a.ts');
    const agentInput = { sessionId: 'agent-wt', actor: 'Agent WT', kind: 'agent' as const, file };
    hub.report({ ...agentInput, phase: 'editing' });
    const runtime = manager.runtimeFor(mainTab);
    expect(runtime).not.toBeNull();
    runtime?.applyChanges(new Map([['src/a.ts', 'export const a = 2;\n']]));
    const snapshot = hub.snapshotFor(mainTab);
    expect(snapshot.leases.find((lease) => lease.sessionId === 'local-edit')).toMatchObject({
      kind: 'local',
      actor: '本地/人工',
      file: 'src/a.ts',
    });
    const conflict = snapshot.conflicts.find((item) => item.file === 'src/a.ts');
    expect(conflict?.crossWorktree).toBe(true);
    expect(conflict?.sessionIds).toEqual(expect.arrayContaining(['agent-wt', 'local-edit']));
    expect(conflict?.actors).toEqual(expect.arrayContaining(['Agent WT', '本地/人工']));
    expect(hub.tabSummaries()[mainTab]).toMatchObject({
      leases: 2,
      localLeases: 1,
      crossWorktreeLeases: 1,
      conflicts: 1,
      localConflicts: 0,
      crossWorktreeConflicts: 1,
    });
    hub.report({ ...agentInput, phase: 'idle' });
    hub.report({
      sessionId: 'local-edit',
      actor: '本地/人工',
      kind: 'local',
      file: join(mainRepo, 'webapp/src/a.ts'),
      phase: 'idle',
    });
    writeFileSync(join(mainRepo, 'webapp/src/a.ts'), 'export const a = 1;\n', 'utf8');
    expect(hub.snapshotFor(mainTab).leases).toEqual([]);
  });

  it('hook-emit / live-bridge 跨 Worktree 命中主仓标签；注册表写入 gitCommonDir', async () => {
    const records = readActiveServers();
    expect(records).toHaveLength(1);
    expect(records[0]?.tabs?.[0]?.gitCommonDir).toBe(gitCommonDirOf(join(mainRepo, 'webapp')));
    expect(records[0]?.tabs?.[0]?.gitCommonDir).not.toBeNull();
    expect(records[0]?.tabs?.some((tab) => resolve(tab.localRoot) === resolve(wtA, 'webapp'))).toBe(false);

    const emitted = await emitActivityOnce(
      {
        file: join(wtA, 'webapp/src/ui/HookNew.tsx'),
        phase: 'editing',
        kind: 'agent',
        sessionId: 'hook-wt',
        actor: 'Hook Agent',
      },
      { timeoutMs: 2000 },
    );
    expect(emitted).toBe(1);
    expect(hub.snapshotFor(mainTab).leases.find((lease) => lease.sessionId === 'hook-wt')).toMatchObject({
      file: 'src/ui/HookNew.tsx',
      layer: 'ui',
      worktree: { name: 'wt-a', branch: 'feat/a' },
    });
    await emitActivityOnce({
      file: join(wtA, 'webapp/src/ui/HookNew.tsx'),
      phase: 'idle',
      kind: 'agent',
      sessionId: 'hook-wt',
      actor: 'Hook Agent',
    });

    const pushed = await pushActivityToLiveServers(join(wtA, 'webapp'), {
      sessionId: 'push-wt',
      actor: 'Push Agent',
      kind: 'agent',
      file: join(wtA, 'webapp/src/core/Pushed.ts'),
      phase: 'editing',
    });
    expect(pushed.matchedTabs).toEqual([mainTab]);
    expect(hub.snapshotFor(mainTab).leases.find((lease) => lease.sessionId === 'push-wt')).toMatchObject({
      file: 'src/core/Pushed.ts',
      layer: 'core',
      worktree: { name: 'wt-a' },
    });
    hub.report({
      sessionId: 'push-wt',
      actor: 'Push Agent',
      kind: 'agent',
      file: join(wtA, 'webapp/src/core/Pushed.ts'),
      phase: 'idle',
    });
  });

  it('GET /api/git/worktrees：完整 inheritedSpec、仓内重基 / 仓外共享保留、只读 200', async () => {
    const externalConfig = join(base, 'shared-scada.yaml');
    const routeFile = join(wtA, 'webapp/src/ui/RouteNew.tsx');
    hub.report({ sessionId: 'route-wt', actor: 'Route Agent', kind: 'agent', file: routeFile, phase: 'editing' });
    const response = await fetch(`${handle.url}/api/git/worktrees?tab=${mainTab}`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as WorktreesBody;
    expect(body.isRepository).toBe(true);
    expect(body.currentWorktreeRoot).toBe(resolve(mainRepo));
    expect(body.subpath).toBe('webapp');
    expect(body.worktrees.map((entry) => entry.name)).toEqual(['main', 'wt-a', 'wt-b']);
    const mainEntry = body.worktrees[0] as WorktreeEntry;
    const wtAEntry = body.worktrees[1] as WorktreeEntry;
    expect(mainEntry).toMatchObject({ mappedRoot: resolve(mainRepo, 'webapp'), exists: true, branch: 'main', isMain: true, isCurrent: true, openTabId: mainTab, activeLeases: 0, conflicts: 0 });
    expect(wtAEntry).toMatchObject({ mappedRoot: resolve(wtA, 'webapp'), exists: true, branch: 'feat/a', isMain: false, isCurrent: false, openTabId: null, activeLeases: 1, conflicts: 0 });
    expect(wtAEntry.inheritedSpec).toEqual({
      root: resolve(wtA, 'webapp'),
      projectType: 'mixed',
      scope: ['src'],
      configPath: resolve(wtA, 'webapp/scada.yaml'),
      tsconfigPath: resolve(wtA, 'webapp/tsconfig.json'),
      includeTests: true,
      pythonPaths: ['backend'],
    });
    expect(body.worktrees[2]?.inheritedSpec.configPath).toBe(resolve(wtB, 'webapp/scada.yaml'));
    const readonly = await fetch(`${handle.url}/api/git/worktrees?tab=${mainTab}&readonly=1`);
    expect(readonly.status).toBe(200);
    expect(await readonly.json()).toEqual(body);

    await manager.open({
      root: join(mainRepo, 'webapp'),
      projectType: 'mixed',
      scope: ['src'],
      configPath: externalConfig,
      tsconfigPath: 'tsconfig.json',
      includeTests: true,
      pythonPaths: ['backend'],
      target: 'new_tab',
      activateTab: false,
      recordRecent: false,
    });
    const extTabId = manager.tabs().at(-1)?.tabId ?? '';
    expect(extTabId).not.toBe(mainTab);
    const extBody = (await (await fetch(`${handle.url}/api/git/worktrees?tab=${extTabId}`)).json()) as WorktreesBody;
    const extA = extBody.worktrees.find((entry) => entry.name === 'wt-a');
    expect(extA?.inheritedSpec.configPath).toBe(externalConfig);
    expect(extA?.inheritedSpec.root).toBe(resolve(wtA, 'webapp'));
    expect(extA?.inheritedSpec.tsconfigPath).toBe(resolve(wtA, 'webapp/tsconfig.json'));
    manager.closeTab(extTabId);
    hub.report({ sessionId: 'route-wt', actor: 'Route Agent', kind: 'agent', file: routeFile, phase: 'idle' });
    expect(hub.snapshotFor(mainTab).leases).toEqual([]);
  });

  it('多标签摘要：影子不污染本地计数、同数量切文件 0 冗余帧、WS 首帧/广播、关标签立即清灯', async () => {
    await manager.open({ root: join(wtA, 'webapp'), target: 'new_tab', activateTab: false, recordRecent: false });
    await manager.open({ root: join(wtB, 'webapp'), target: 'new_tab', activateTab: false, recordRecent: false });
    const tabs = manager.tabs();
    const wtATab = tabs.find((tab) => resolve(tab.root) === resolve(wtA, 'webapp'))?.tabId ?? '';
    const wtBTab = tabs.find((tab) => resolve(tab.root) === resolve(wtB, 'webapp'))?.tabId ?? '';
    expect(new Set([mainTab, backendTab, wtATab, wtBTab]).size).toBe(4);
    const summaryFrames: Record<string, TabActivitySummary>[] = [];
    const off = hub.onSummary((next) => summaryFrames.push(next));

    hub.report({
      sessionId: 'agent-wt',
      actor: 'Agent WT',
      kind: 'agent',
      file: join(wtA, 'webapp/src/ui/BrandNew.tsx'),
      phase: 'editing',
    });
    await waitFor(() => summaryFrames.length === 1, 10000, '首帧摘要');
    const first = hub.tabSummaries();
    expect(first[wtATab]).toMatchObject({ leases: 1, localLeases: 1, crossWorktreeLeases: 0 });
    expect(first[mainTab]).toMatchObject({ leases: 1, localLeases: 0, crossWorktreeLeases: 1 });
    expect(first[wtBTab]).toMatchObject({ leases: 1, localLeases: 0, crossWorktreeLeases: 1 });
    expect(first[backendTab]).toMatchObject({ leases: 0, localLeases: 0, crossWorktreeLeases: 0 });
    expect(manager.tabs()).toHaveLength(4);

    const ws = await connectWs(handle.url);
    await waitFor(() => ws.frames.some((frame) => frame.type === 'activity-summary'), 3000, 'WS 初始摘要帧');
    const initial = ws.frames.find((frame) => frame.type === 'activity-summary');
    expect(initial?.tabs?.[wtATab]).toMatchObject({ leases: 1, localLeases: 1 });
    const beforeFrames = summaryFrames.length;
    const beforeWsSummaries = ws.frames.filter((frame) => frame.type === 'activity-summary').length;
    for (let index = 1; index <= 5; index += 1) {
      hub.report({
        sessionId: 'agent-wt',
        actor: 'Agent WT',
        kind: 'agent',
        file: join(wtA, `webapp/src/ui/File${index}.tsx`),
        phase: 'editing',
      });
      await sleep(130);
    }
    expect(summaryFrames.length).toBe(beforeFrames);
    expect(ws.frames.filter((frame) => frame.type === 'activity-summary').length).toBe(beforeWsSummaries);
    expect(hub.tabSummaries()[wtATab]).toMatchObject({ leases: 1, localLeases: 1, crossWorktreeLeases: 0 });

    hub.report({
      sessionId: 'agent-wt-2',
      actor: 'Agent WT 2',
      kind: 'agent',
      file: join(wtA, 'webapp/src/ui/Second.tsx'),
      phase: 'editing',
    });
    await waitFor(() => summaryFrames.length > beforeFrames, 3000, '第二 Agent 摘要变化');
    await waitFor(
      () => ws.frames.filter((frame) => frame.type === 'activity-summary').length > beforeWsSummaries,
      3000,
      'WS 摘要广播',
    );
    const updated = ws.frames.filter((frame) => frame.type === 'activity-summary').at(-1);
    expect(updated?.tabs?.[wtATab]).toMatchObject({ leases: 2, localLeases: 2 });
    expect(updated?.tabs?.[mainTab]).toMatchObject({ leases: 2, localLeases: 0, crossWorktreeLeases: 2 });

    const beforeClose = summaryFrames.length;
    manager.closeTab(wtATab);
    expect(summaryFrames.length).toBe(beforeClose + 1);
    expect(summaryFrames.at(-1)?.[wtATab]).toBeUndefined();
    expect(hub.tabSummaries()[wtATab]).toBeUndefined();
    manager.closeTab(mainTab);
    manager.closeTab(wtBTab);
    manager.closeTab(backendTab);
    expect(hub.tabSummaries()).toEqual({});
    expect(summaryFrames.at(-1)).toEqual({});
    off();
  }, 20000);

  it('GET /api/git/worktrees：未选仓与非 Git 返回空结构', async () => {
    const localManager = WorkspaceManager.create({ logger: silentLogger, initialRuntime: null, recordRecent: false });
    const localHandle = await startServer({ manager: localManager, port: 0, logger: silentLogger });
    try {
      const empty = (await (await fetch(`${localHandle.url}/api/git/worktrees`)).json()) as WorktreesBody;
      expect(empty).toEqual({ isRepository: false, currentWorktreeRoot: null, subpath: '', worktrees: [] });
      const plain = join(base, 'plain');
      mkdirSync(plain, { recursive: true });
      await localManager.open({ root: plain, recordRecent: false });
      const nonGit = (await (await fetch(`${localHandle.url}/api/git/worktrees`)).json()) as WorktreesBody;
      expect(nonGit).toEqual({ isRepository: false, currentWorktreeRoot: null, subpath: '', worktrees: [] });
    } finally {
      await localHandle.close();
      localManager.close();
    }
  });
});
