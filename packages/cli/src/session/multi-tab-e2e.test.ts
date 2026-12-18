/**
 * v0.8-A 验收：多标签内核 + 会话隔离 + 显式投送 + 独立只读观察 + `propose --json` 自包含。
 *
 * 五条验收场景（对应需求 v0.8 §4 双轨现场）各自独立用例：
 * 1. 会话隔离 + 零污染 recent；2. 跨仓 new_tab 零抢占 + WS 隔离；
 * 3. 独立观察实例 + 只读 403；4. `propose --json` 自包含 + 纯 modifyFiles 提示；
 * 5. `workspace-meta.json` 落盘扫描 + MCP standalone 复用与关闭。
 *
 * 所有用例都在临时 `CODE_SCADA_STATE_DIR` 下跑，不碰真实 `%LOCALAPPDATA%\code-scada\`。
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';

import type { ArchitectureProposal } from '@code-scada/core';

import { readActiveServers } from '../drivers/store/active-servers.js';
import { readDesktopSession } from '../drivers/store/desktop-session.js';
import { readRecentWorkspaces } from '../drivers/store/recent-workspaces.js';
import {
  scanAllWorkspaceMetas,
  workspaceIdOf,
  workspaceMetaFile,
} from '../drivers/store/workspace-meta.js';
import { silentLogger } from '../shared/log.js';
import { runOpen } from '../entry/commands/open.js';
import { runPropose } from '../entry/commands/propose.js';
import { startServer } from '../entry/http/server.js';
import type { ServerHandle } from '../entry/http/server.js';
import { handleMcpRequest } from '../entry/mcp/handler.js';
import {
  closeStandaloneObservers,
  standaloneObserverCount,
} from '../entry/mcp/standalone-pool.js';
import { WorkspaceManager } from './workspace-manager.js';

const PROPOSAL_A: ArchitectureProposal = {
  id: 'timeline-v0.2-web',
  title: '时间线 v0.2',
  ops: {
    addFiles: [{ path: 'src/a/timeline.ts', decls: [{ kind: 'const', name: 'timeline', exported: true }] }],
    addEdges: [{ from: 'src/b/y.ts', to: 'src/a/x.ts' }],
  },
};
const PROPOSAL_B: ArchitectureProposal = {
  id: 'p-backend-refactor',
  title: 'backend 重构提案',
  ops: {
    addFiles: [{ path: 'src/a/new_b.ts', decls: [{ kind: 'const', name: 'newB', exported: true }] }],
  },
};

interface Frame {
  readonly type?: string;
  readonly tabId?: string | null;
  readonly state?: {
    readonly localRoot?: string;
    readonly activeProposal?: { readonly proposal?: { readonly id?: string; readonly ops?: { readonly addFiles?: readonly unknown[] } } } | null;
  };
}

interface TabsBody {
  readonly activeTabId: string | null;
  readonly tabs: readonly {
    readonly tabId: string;
    readonly label: string;
    readonly root: string;
    readonly active: boolean;
    readonly activeProposalId: string | null;
  }[];
}

interface WsCollector {
  readonly frames: Frame[];
  close(): void;
}

let base = '';
let stateDir = '';
let previousStateDir: string | undefined;
let repoA = '';
let repoB = '';
let handle: ServerHandle | null = null;
let desktop: WorkspaceManager | null = null;
let mcp: WorkspaceManager | null = null;
let wsList: WsCollector[] = [];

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
  execFileSync('git', ['-c', 'user.name=vitest', '-c', 'user.email=vitest@example.com', 'commit', '-m', 'init', '--no-gpg-sign'], opts);
}

async function getJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  return (await response.json()) as T;
}

async function getTabs(serverUrl: string): Promise<TabsBody> {
  return getJson<TabsBody>(`${serverUrl}/api/tabs`);
}

async function waitFor(predicate: () => boolean, timeoutMs = 5000, label = '条件'): Promise<void> {
  const started = Date.now();
  for (;;) {
    if (predicate()) return;
    if (Date.now() - started > timeoutMs) throw new Error(`等待${label}超时`);
    await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 20));
  }
}

async function connectWs(serverUrl: string, query: string): Promise<WsCollector> {
  const socket = new WebSocket(`${serverUrl.replace(/^http/, 'ws')}/ws${query}`);
  const frames: Frame[] = [];
  socket.on('message', (data: unknown) => {
    try {
      frames.push(JSON.parse(String(data)) as Frame);
    } catch {
      // 坏帧丢弃
    }
  });
  await new Promise<void>((resolvePromise, reject) => {
    socket.once('open', () => resolvePromise());
    socket.once('error', (error) => reject(error));
  });
  const collector: WsCollector = { frames, close: () => socket.close() };
  wsList.push(collector);
  return collector;
}

async function callMcp(
  target: WorkspaceManager,
  name: string,
  args: Record<string, unknown>,
  id = 1,
): Promise<Record<string, unknown>> {
  const response = await handleMcpRequest(
    { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } },
    target,
  );
  return response ?? {};
}

function textOf(response: Record<string, unknown>): string {
  const result = response['result'] as { content: { text: string }[] };
  return result.content[0]?.text ?? '';
}

function firstText(response: Record<string, unknown>): string {
  return textOf(response);
}

function captureStdout(run: () => Promise<number>): {
  readonly chunks: string[];
  readonly done: Promise<{ readonly code: number; readonly text: string }>;
} {
  const chunks: string[] = [];
  const original = process.stdout.write;
  const stub = ((chunk: unknown): boolean => {
    chunks.push(String(chunk));
    return true;
  }) as unknown as typeof process.stdout.write;
  process.stdout.write = stub;
  const done = (async () => {
    try {
      const code = await run();
      return { code, text: chunks.join('') };
    } finally {
      process.stdout.write = original;
    }
  })();
  return { chunks, done };
}

async function startDesktop(activateProposal = true): Promise<{ serverUrl: string; tab1: string }> {
  desktop = WorkspaceManager.create({ logger: silentLogger, initialRuntime: null });
  if (activateProposal) {
    await desktop.open({ root: repoA, projectType: 'ts', proposal: PROPOSAL_A, recordRecent: true });
  } else {
    await desktop.open({ root: repoA, projectType: 'ts', recordRecent: true });
  }
  handle = await startServer({ manager: desktop, port: 0, register: 'desktop', logger: silentLogger });
  const serverUrl = handle.url;
  const tabs = await getTabs(serverUrl);
  return { serverUrl, tab1: tabs.tabs[0]?.tabId ?? '' };
}

beforeEach(() => {
  previousStateDir = process.env['CODE_SCADA_STATE_DIR'];
  base = mkdtempSync(join(tmpdir(), 'scada-v08-multitab-'));
  stateDir = join(base, 'state');
  process.env['CODE_SCADA_STATE_DIR'] = stateDir;

  repoA = join(base, 'repo-a');
  writeFiles(repoA, {
    'src/a/x.ts': 'export const x = 1;\n',
    'src/b/y.ts': 'export const y = 2;\n',
    'scada.yaml':
      "layers:\n  alpha: ['src/a']\n  beta: ['src/b']\nrules:\n  forbidden:\n    - { from: beta, to: [alpha], reason: '禁止反向' }\n",
  });

  repoB = join(base, 'worktree-feat-b', 'backend');
  writeFiles(repoB, {
    'src/a/x.ts': 'export const x = 1;\n',
    'src/b/y.ts': 'export const y = 2;\n',
    'scada.yaml': "layers:\n  alpha: ['src/a']\n  beta: ['src/b']\n",
  });
  initGitRepo(repoB, 'feat/worktree-b');

  mcp = WorkspaceManager.create({ logger: silentLogger, initialRuntime: null, recordRecent: false });
});

afterEach(async () => {
  for (const collector of wsList) {
    try {
      collector.close();
    } catch {
      // 忽略关闭异常
    }
  }
  wsList = [];
  await closeStandaloneObservers();
  mcp?.close();
  mcp = null;
  if (handle !== null) {
    await handle.close();
    handle = null;
  }
  desktop?.close();
  desktop = null;
  if (previousStateDir === undefined) delete process.env['CODE_SCADA_STATE_DIR'];
  else process.env['CODE_SCADA_STATE_DIR'] = previousStateDir;
  rmSync(base, { recursive: true, force: true });
});

describe('v0.8-A 验收 1：会话隔离 + 零污染 recent', () => {
  it('MCP open_workspace 不抢桌面焦点、不写 recent；显式 recordRecent 才写', async () => {
    const { serverUrl, tab1 } = await startDesktop();
    const before = await getJson<{ active: { root: string }; activeTabId: string; tabs: TabsBody['tabs'] }>(
      `${serverUrl}/api/workspace`,
    );
    expect(before.active.root).toBe(resolve(repoA));
    expect(before.activeTabId).toBe(tab1);

    const opened = await callMcp(mcp!, 'open_workspace', { root: repoB, display: 'none' }, 1);
    const payload = JSON.parse(firstText(opened)) as {
      root: string;
      sessionId: string;
      workspaceId: string;
      attachedTo: string | null;
      desktopActiveUnchanged: boolean;
    };
    expect(payload.root).toBe(resolve(repoB));
    expect(payload.sessionId).toMatch(/^sess-/);
    expect(payload.workspaceId).toBe(workspaceIdOf(repoB));
    expect(payload.attachedTo).toBeNull();
    expect(payload.desktopActiveUnchanged).toBe(true);

    const after = await getJson<{ active: { root: string }; activeTabId: string; tabs: TabsBody['tabs'] }>(
      `${serverUrl}/api/workspace`,
    );
    expect(after.active.root).toBe(resolve(repoA));
    expect(after.activeTabId).toBe(tab1);
    expect(after.tabs).toHaveLength(1);
    expect(after.tabs[0]?.root).toBe(resolve(repoA));
    expect(after.tabs[0]?.activeProposalId).toBe('timeline-v0.2-web');

    const recentRoots = readRecentWorkspaces().map((item) => item.root);
    expect(recentRoots).toContain(resolve(repoA));
    expect(recentRoots).not.toContain(resolve(repoB));

    // 显式 recordRecent:true 才写入 recent
    const openedAgain = await callMcp(mcp!, 'open_workspace', { root: repoB, recordRecent: true }, 2);
    expect(JSON.parse(firstText(openedAgain))['root']).toBe(resolve(repoB));
    expect(readRecentWorkspaces().map((item) => item.root)).toContain(resolve(repoB));
  });
});

describe('v0.8-A 验收 2：跨仓 new_tab 零抢占 + WS 隔离', () => {
  it('MCP propose target=new_tab 后台新开标签；旧焦点不变；WS 按标签过滤', async () => {
    const { serverUrl, tab1 } = await startDesktop();
    await callMcp(mcp!, 'open_workspace', { root: repoB, configPath: 'scada.yaml' }, 1);

    const proposed = await callMcp(
      mcp!,
      'propose_changes',
      { id: 'p-backend-refactor', title: 'backend 重构提案', ops: PROPOSAL_B.ops, target: 'new_tab' },
      2,
    );
    const payload = JSON.parse(firstText(proposed)) as {
      pushedTo: string[];
      delivery: {
        target: string;
        delivered: boolean;
        tabId: string | null;
        url: string | null;
      };
    };
    expect(payload.delivery.delivered).toBe(true);
    expect(payload.delivery.target).toBe('new_tab');
    expect(payload.pushedTo).toContain(serverUrl);
    const tab2 = payload.delivery.tabId ?? '';
    expect(tab2).not.toBe('');
    expect(tab2).not.toBe(tab1);

    const workspace = await getJson<{
      active: { root: string };
      activeTabId: string | null;
      tabs: TabsBody['tabs'];
    }>(`${serverUrl}/api/workspace`);
    expect(workspace.tabs).toHaveLength(2);
    expect(workspace.activeTabId).toBe(tab1);
    expect(workspace.active.root).toBe(resolve(repoA));
    const tab2Info = workspace.tabs.find((tab) => tab.tabId === tab2);
    expect(tab2Info?.active).toBe(false);
    expect(tab2Info?.root).toBe(resolve(repoB));
    expect(tab2Info?.activeProposalId).toBe('p-backend-refactor');
    expect(tab2Info?.label).toContain('backend');
    expect(tab2Info?.label).toContain('worktree-feat-b');
    expect(tab2Info?.label).toContain('feat/worktree-b');
    expect(tab2Info?.label).toContain('scada.yaml');

    // 桌面端焦点仍是 tab1 的 repoA + timeline 方案
    const activeState = await getJson<{ localRoot: string; activeProposal: { proposal: { id: string } } | null }>(
      `${serverUrl}/api/state`,
    );
    expect(activeState.localRoot).toBe(resolve(repoA));
    expect(activeState.activeProposal?.proposal.id).toBe('timeline-v0.2-web');

    // 两个标签的 /api/proposals 各自独立
    const listed1 = await getJson<{ activeId: string | null; proposals: { id: string }[] }>(
      `${serverUrl}/api/proposals?tab=${tab1}`,
    );
    expect(listed1.activeId).toBe('timeline-v0.2-web');
    expect(listed1.proposals.map((item) => item.id)).not.toContain('p-backend-refactor');
    const listed2 = await getJson<{ activeId: string | null; proposals: { id: string }[] }>(
      `${serverUrl}/api/proposals?tab=${tab2}`,
    );
    expect(listed2.activeId).toBe('p-backend-refactor');
    expect(listed2.proposals.map((item) => item.id)).toContain('p-backend-refactor');

    // WS 绑定：tab1 与 tab2 各自连接
    const ws1 = await connectWs(serverUrl, `?tab=${tab1}`);
    const ws2 = await connectWs(serverUrl, `?tab=${tab2}`);
    await waitFor(
      () =>
        ws1.frames.some((frame) => frame.type === 'state' && frame.state?.localRoot === resolve(repoA)) &&
        ws2.frames.some(
          (frame) =>
            frame.type === 'state' &&
            frame.tabId === tab2 &&
            frame.state?.activeProposal?.proposal?.id === 'p-backend-refactor',
        ),
      5000,
      '初始 state 帧',
    );
    const mark1 = ws1.frames.length;
    const mark2 = ws2.frames.length;

    // 触发 tab2 的状态变化（merge 追加一个文件）
    await callMcp(
      mcp!,
      'propose_changes',
      {
        id: 'p-backend-refactor',
        title: 'backend 重构提案',
        mode: 'merge',
        target: `tab:${tab2}`,
        ops: {
          addFiles: [{ path: 'src/a/extra.ts', decls: [{ kind: 'const', name: 'extra', exported: true }] }],
        },
      },
      3,
    );
    await waitFor(
      () =>
        ws2.frames
          .slice(mark2)
          .some(
            (frame) =>
              frame.type === 'state' &&
              frame.tabId === tab2 &&
              frame.state?.activeProposal?.proposal?.id === 'p-backend-refactor' &&
              (frame.state.activeProposal.proposal.ops?.addFiles?.length ?? 0) === 2,
          ),
      5000,
      'tab2 的 merge state 帧',
    );
    // 绑定 tab1 的连接绝不能收到 tab2 的 state 覆盖
    await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 80));
    const leaked = ws1.frames
      .slice(mark1)
      .filter((frame) => frame.type === 'state' && frame.tabId === tab2);
    expect(leaked).toEqual([]);
    const last1 = ws1.frames.filter((frame) => frame.type === 'state').at(-1);
    expect(last1?.state?.localRoot).toBe(resolve(repoA));
    expect(last1?.state?.activeProposal?.proposal?.id).toBe('timeline-v0.2-web');
  });
});

describe('v0.8-A 验收 3：独立观察实例 + 只读 403', () => {
  it('open --independent --readonly 随机端口；写请求 403；桌面端不受影响', async () => {
    const { serverUrl, tab1 } = await startDesktop();
    await callMcp(mcp!, 'open_workspace', { root: repoB }, 1);
    await callMcp(
      mcp!,
      'propose_changes',
      { id: 'p-backend-refactor', title: 'backend 重构提案', ops: PROPOSAL_B.ops },
      2,
    );

    const controller = new AbortController();
    const capture = captureStdout(() =>
      runOpen({
        root: repoB,
        configPath: 'scada.yaml',
        scope: [],
        tsconfigPath: null,
        lang: null,
        pythonPaths: [],
        includeTests: null,
        proposal: 'p-backend-refactor',
        newWindow: false,
        independent: true,
        port: null,
        readonly: true,
        openBrowser: false,
        json: true,
        logger: silentLogger,
        signal: controller.signal,
      }),
    );
    await waitFor(() => capture.chunks.join('').trim().endsWith('}'), 5000, '独立实例 URL 输出');
    const launched = JSON.parse(capture.chunks.join('')) as {
      mode: string;
      url: string;
      readonlyUrl: string;
      pid: number;
      tabId: string;
      activeProposalId: string | null;
      readonly: boolean;
    };
    expect(launched.mode).toBe('independent');
    expect(launched.readonly).toBe(true);
    expect(launched.url).toContain('readonly=1');
    expect(launched.readonlyUrl).toBe(launched.url);
    expect(launched.activeProposalId).toBe('p-backend-refactor');
    const origin = new URL(launched.url).origin;
    expect(new URL(launched.url).port).not.toBe('6205');
    expect(launched.url).toContain(`?tab=${launched.tabId}`);

    const stateRes = await fetch(`${origin}/api/state?tab=${launched.tabId}`);
    expect(stateRes.status).toBe(200);
    expect(((await stateRes.json()) as { localRoot: string }).localRoot).toBe(resolve(repoB));
    const proposalsRes = await fetch(`${origin}/api/proposals?tab=${launched.tabId}`);
    expect(proposalsRes.status).toBe(200);
    expect(((await proposalsRes.json()) as { activeId: string | null }).activeId).toBe('p-backend-refactor');

    // 服务端只读：所有写请求 403
    const postProposal = await fetch(`${origin}/api/proposals?tab=${launched.tabId}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ proposal: PROPOSAL_B, activate: true }),
    });
    expect(postProposal.status).toBe(403);
    const delTab = await fetch(`${origin}/api/tabs/${launched.tabId}`, { method: 'DELETE' });
    expect(delTab.status).toBe(403);
    const resetBaseline = await fetch(`${origin}/api/baseline/reset`, { method: 'POST' });
    expect(resetBaseline.status).toBe(403);
    // 只读实例以服务端为最终裁决：传 x-scada-readonly:0 / ?readonly=0 也不能解除
    const resetBypass = await fetch(`${origin}/api/baseline/reset?readonly=0`, {
      method: 'POST',
      headers: { 'x-scada-readonly': '0' },
    });
    expect(resetBypass.status).toBe(403);

    // 可写桌面端带 ?readonly=1 / 头 x-scada-readonly:1 也一律 403
    const roQuery = await fetch(`${serverUrl}/api/proposals?readonly=1`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ proposal: PROPOSAL_A, activate: true }),
    });
    expect(roQuery.status).toBe(403);
    const roHeader = await fetch(`${serverUrl}/api/baseline/reset`, {
      method: 'POST',
      headers: { 'x-scada-readonly': '1' },
    });
    expect(roHeader.status).toBe(403);

    // 桌面端未被改动：仍是 tab1 + timeline 焦点
    const workspace = await getJson<{
      active: { root: string };
      activeTabId: string | null;
      tabs: TabsBody['tabs'];
    }>(`${serverUrl}/api/workspace`);
    expect(workspace.tabs).toHaveLength(1);
    expect(workspace.activeTabId).toBe(tab1);
    expect(workspace.active.root).toBe(resolve(repoA));

    controller.abort();
    const finished = await capture.done;
    expect(finished.code).toBe(0);
  });
});

describe('v0.8-A 验收 4：propose --json 摘要自包含 + 纯 modifyFiles 提示', () => {
  it('本地默认零抢占：JSON 摘要含 proposal/delta/progress/context/delivery 且无 raw evaluation', async () => {
    const file = join(base, 'proposal-a.json');
    writeFileSync(file, JSON.stringify(PROPOSAL_A, null, 2), 'utf8');
    const capture = captureStdout(() =>
      runPropose({
        root: repoA,
        file,
        url: null,
        deliver: 'none',
        activate: true,
        json: true,
        includeTests: null,
        configPath: null,
        scope: [],
        tsconfigPath: null,
        lang: null,
        pythonPaths: [],
        logger: silentLogger,
      }),
    );
    const { code, text } = await capture.done;
    expect(code).toBe(0);
    const payload = JSON.parse(text) as {
      proposal: { id: string };
      delta: { summary: string };
      progress: { total: number };
      virtualAlertsByRule: Record<string, number>;
      warnings: string[];
      annotations: { fileStatus: Record<string, string> };
      evaluation?: unknown;
      context: {
        root: string;
        configSource: string | null;
        sampling: unknown;
        counts: { files: number; edges: number; layers: number; alertsRed: number; alertsAmber: number; alertsByRule: Record<string, number> };
        diagnostics: unknown[];
      };
      delivery: { target: string; delivered: boolean; desktopActiveUnchanged: boolean };
    };
    expect(payload.proposal.id).toBe('timeline-v0.2-web');
    expect(payload.delta.summary).not.toBe('');
    expect(payload.evaluation).toBeUndefined();
    expect(typeof payload.virtualAlertsByRule).toBe('object');
    expect(Array.isArray(payload.warnings)).toBe(true);
    expect(typeof payload.annotations.fileStatus).toBe('object');
    expect(payload.progress.total).toBeGreaterThan(0);
    expect(payload.context.root).toBe(resolve(repoA));
    expect(payload.context.sampling).toBeDefined();
    expect(payload.context.counts.files).toBeGreaterThanOrEqual(2);
    expect(payload.context.counts.layers).toBe(2);
    expect(typeof payload.context.counts.alertsByRule).toBe('object');
    expect(Array.isArray(payload.context.diagnostics)).toBe(true);
    expect(payload.delivery.target).toBe('session');
    expect(payload.delivery.delivered).toBe(false);
    expect(payload.delivery.desktopActiveUnchanged).toBe(true);
  });

  it('纯 modifyFiles 文本输出附带口径说明', async () => {
    const file = join(base, 'proposal-mod.json');
    writeFileSync(
      file,
      JSON.stringify({
        id: 'p-mod-only',
        title: '纯修改',
        ops: { modifyFiles: [{ path: 'src/a/x.ts', note: '改一下' }] },
      }),
      'utf8',
    );
    const capture = captureStdout(() =>
      runPropose({
        root: repoA,
        file,
        url: null,
        deliver: null,
        activate: true,
        json: false,
        includeTests: null,
        configPath: null,
        scope: [],
        tsconfigPath: null,
        lang: null,
        pythonPaths: [],
        logger: silentLogger,
      }),
    );
    const { code, text } = await capture.done;
    expect(code).toBe(0);
    expect(text).toContain('纯 modifyFiles 1 个');
    expect(text).toContain('结构性进度仅追踪新增/删除/移动文件与依赖边');
  });
});

describe('v0.8-A 验收 5：workspace-meta 扫描 + MCP standalone 复用与关闭', () => {
  it('recordRecent:false 仍可扫出全部工作区元数据；standalone 复用并 close 后注册表无残留', async () => {
    await callMcp(mcp!, 'open_workspace', { root: repoA }, 1);
    await callMcp(mcp!, 'open_workspace', { root: repoB }, 2);

    expect(readRecentWorkspaces().map((item) => item.root)).not.toContain(resolve(repoB));
    const metas = scanAllWorkspaceMetas();
    const rootKeys = metas.map((meta) => resolve(meta.root));
    expect(rootKeys).toContain(resolve(repoA));
    expect(rootKeys).toContain(resolve(repoB));
    const metaA = metas.find((meta) => resolve(meta.root) === resolve(repoA));
    const metaB = metas.find((meta) => resolve(meta.root) === resolve(repoB));
    expect(metaA?.workspaceId).toBe(workspaceIdOf(repoA));
    expect(metaB?.workspaceId).toBe(workspaceIdOf(repoB));
    expect(metaB?.branch).toBe('feat/worktree-b');
    expect(metaB?.updatedAt).not.toBe('');
    expect(workspaceMetaFile(repoB)).toContain('workspace-meta.json');

    const first = await callMcp(
      mcp!,
      'propose_changes',
      { id: 'p-standalone', title: '独立观察', ops: PROPOSAL_B.ops, target: 'standalone' },
      3,
    );
    const firstPayload = JSON.parse(firstText(first)) as {
      delivery: { target: string; delivered: boolean; url: string | null; readonlyUrl: string | null; tabId: string | null };
    };
    expect(firstPayload.delivery.target).toBe('standalone');
    expect(firstPayload.delivery.delivered).toBe(true);
    expect(firstPayload.delivery.url).toContain('readonly=1');
    const origin = new URL(firstPayload.delivery.url ?? '').origin;
    const tabId = firstPayload.delivery.tabId ?? '';
    expect(tabId).not.toBe('');
    expect(
      readActiveServers().some(
        (item) => item.kind === 'standalone' && item.readonly === true && item.url === origin,
      ),
    ).toBe(true);

    // 同工作区复用同一实例（不新起端口），只更新激活方案
    const second = await callMcp(
      mcp!,
      'propose_changes',
      { id: 'p-standalone-2', title: '独立观察 2', ops: PROPOSAL_B.ops, target: 'standalone' },
      4,
    );
    const secondPayload = JSON.parse(firstText(second)) as {
      delivery: { delivered: boolean; url: string | null; tabId: string | null };
    };
    expect(new URL(secondPayload.delivery.url ?? '').origin).toBe(origin);
    expect(secondPayload.delivery.tabId).toBe(tabId);
    expect(standaloneObserverCount()).toBe(1);
    const proposals = await getJson<{ activeId: string | null }>(
      `${origin}/api/proposals?tab=${tabId}`,
    );
    expect(proposals.activeId).toBe('p-standalone-2');
    const roWrite = await fetch(`${origin}/api/proposals?tab=${tabId}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ proposal: PROPOSAL_B, activate: true }),
    });
    expect(roWrite.status).toBe(403);

    await closeStandaloneObservers();
    expect(standaloneObserverCount()).toBe(0);
    expect(readActiveServers().filter((item) => item.kind === 'standalone')).toEqual([]);
  });
});

describe('v0.8-B 契约：onOpenWindow 接线与降级', () => {
  it('返回 true → windowOpened:true；未注入或抛错 → 仍建标签且 windowOpened:false', async () => {
    const calls: { readonly url: string; readonly tabId: string }[] = [];
    const managerA = WorkspaceManager.create({ logger: silentLogger, initialRuntime: null });
    const serverA = await startServer({
      manager: managerA,
      port: 0,
      logger: silentLogger,
      onOpenWindow: (url, tabId) => {
        calls.push({ url, tabId });
        return true;
      },
    });
    try {
      const response = await fetch(`${serverA.url}/api/tabs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          root: repoA,
          activateTab: false,
          recordRecent: false,
          openWindow: true,
        }),
      });
      expect(response.status).toBe(201);
      const body = (await response.json()) as {
        tab?: { tabId: string };
        windowOpened?: boolean;
        url?: string;
      };
      expect(body.windowOpened).toBe(true);
      expect(body.tab?.tabId).toBeDefined();
      expect(calls).toEqual([{ url: body.url, tabId: body.tab?.tabId }]);
    } finally {
      await serverA.close();
      managerA.close();
    }

    const managerB = WorkspaceManager.create({ logger: silentLogger, initialRuntime: null });
    const serverB = await startServer({ manager: managerB, port: 0, logger: silentLogger });
    try {
      const response = await fetch(`${serverB.url}/api/tabs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          root: repoA,
          activateTab: false,
          recordRecent: false,
          openWindow: true,
        }),
      });
      expect(response.status).toBe(201);
      const body = (await response.json()) as { windowOpened?: boolean; tabs?: unknown[] };
      expect(body.windowOpened).toBe(false);
      expect(body.tabs).toHaveLength(1);
    } finally {
      await serverB.close();
      managerB.close();
    }

    const managerC = WorkspaceManager.create({ logger: silentLogger, initialRuntime: null });
    const serverC = await startServer({
      manager: managerC,
      port: 0,
      logger: silentLogger,
      onOpenWindow: () => {
        throw new Error('boom');
      },
    });
    try {
      const response = await fetch(`${serverC.url}/api/tabs`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          root: repoA,
          activateTab: false,
          recordRecent: false,
          openWindow: true,
        }),
      });
      expect(response.status).toBe(201);
      const body = (await response.json()) as {
        windowOpened?: boolean;
        tab?: { tabId: string };
        tabs?: unknown[];
      };
      expect(body.windowOpened).toBe(false);
      expect(body.tab?.tabId).toBeDefined();
      expect(body.tabs).toHaveLength(1);
    } finally {
      await serverC.close();
      managerC.close();
    }
  });
});

describe('v0.8-C 接口：POST /api/tabs/:id/view 与只读限制', () => {
  it('非法 view 400、未知标签 404、合法 200 更新 tabs；只读实例 403 且 GET /api/inbox 允许', async () => {
    const m = WorkspaceManager.create({
      logger: silentLogger,
      initialRuntime: null,
      persistSession: false,
    });
    const s = await startServer({ manager: m, port: 0, logger: silentLogger });
    try {
      const opened = await m.openTab({ root: repoA, projectType: 'ts', recordRecent: false });
      const url = `${s.url}/api/tabs/${opened.tab.tabId}/view`;
      const bad = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ view: 'L9', layer: null }),
      });
      expect(bad.status).toBe(400);
      const noLayer = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ view: 'L2', layer: null }),
      });
      expect(noLayer.status).toBe(400);
      const missing = await fetch(`${s.url}/api/tabs/tab-missing/view`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ view: 'L1', layer: null }),
      });
      expect(missing.status).toBe(404);
      const ok = await fetch(url, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ view: 'L2', layer: 'ui' }),
      });
      expect(ok.status).toBe(200);
      const body = (await ok.json()) as {
        readonly tab?: { readonly view?: unknown };
        readonly tabs?: readonly { readonly view?: unknown }[];
      };
      expect(body.tab?.view).toEqual({ view: 'L2', layer: 'ui' });
      expect(body.tabs?.[0]?.view).toEqual({ view: 'L2', layer: 'ui' });
    } finally {
      await s.close();
      m.close();
    }

    const ro = WorkspaceManager.create({ logger: silentLogger, initialRuntime: null });
    const roServer = await startServer({
      manager: ro,
      port: 0,
      logger: silentLogger,
      readonly: true,
    });
    try {
      const opened = await ro.openTab({ root: repoA, projectType: 'ts', recordRecent: false });
      const denied = await fetch(`${roServer.url}/api/tabs/${opened.tab.tabId}/view`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ view: 'L1', layer: null }),
      });
      expect(denied.status).toBe(403);
      const inbox = await fetch(`${roServer.url}/api/inbox`);
      expect(inbox.status).toBe(200);
    } finally {
      await roServer.close();
      ro.close();
    }
  });
});

describe('v0.8-C 验收场景 5：桌面重启恢复标签组（各自方案 + 视图）', () => {
  it('实例 1 → server/manager 关闭 → 实例 2 restoreDesktopSession 恢复两标签互不覆盖；重开仓仍恢复上次方案与视图', async () => {
    const m1 = WorkspaceManager.create({
      logger: silentLogger,
      initialRuntime: null,
      persistSession: true,
    });
    const s1 = await startServer({ manager: m1, port: 0, logger: silentLogger });
    try {
      await m1.openTab({
        root: repoA,
        projectType: 'ts',
        proposal: PROPOSAL_A,
        view: { view: 'L2', layer: 'ui' },
        activateTab: true,
        recordRecent: false,
      });
      await m1.openTab({
        root: repoB,
        projectType: 'ts',
        proposal: PROPOSAL_B,
        view: { view: 'L2', layer: 'core' },
        activateTab: false,
        recordRecent: false,
      });
      const tabsBody = await getJson<{
        readonly tabs: readonly { readonly view?: { view: string; layer: string | null } | null }[];
      }>(`${s1.url}/api/tabs`);
      expect(tabsBody.tabs).toHaveLength(2);
      expect(tabsBody.tabs[0]?.view).toEqual({ view: 'L2', layer: 'ui' });
      expect(tabsBody.tabs[1]?.view).toEqual({ view: 'L2', layer: 'core' });
    } finally {
      await s1.close();
      m1.close();
    }
    // close() 不能把已保存的标签组清空
    expect(readDesktopSession()?.tabs).toHaveLength(2);

    const m2 = WorkspaceManager.create({
      logger: silentLogger,
      initialRuntime: null,
      persistSession: true,
    });
    try {
      const restored = await m2.restoreDesktopSession();
      expect(restored).toBe(2);
      const tabs = m2.tabs();
      expect(tabs).toHaveLength(2);
      const tabA = tabs.find((tab) => tab.root === resolve(repoA));
      const tabB = tabs.find((tab) => tab.root === resolve(repoB));
      expect(tabA?.activeProposalId).toBe(PROPOSAL_A.id);
      expect(tabA?.view).toEqual({ view: 'L2', layer: 'ui' });
      expect(tabB?.activeProposalId).toBe(PROPOSAL_B.id);
      expect(tabB?.view).toEqual({ view: 'L2', layer: 'core' });
      expect(m2.activeTabId).toBe(tabA?.tabId);
      expect(tabB).toBeDefined();
      if (tabB === undefined) return;

      // 关闭 repoB 标签后，以 restoreLastProposal:true 重开仍恢复其上次方案与视图
      m2.closeTab(tabB.tabId);
      const reopened = await m2.openTab({
        root: repoB,
        projectType: 'ts',
        restoreLastProposal: true,
        recordRecent: false,
      });
      expect(reopened.tab.activeProposalId).toBe(PROPOSAL_B.id);
      expect(reopened.tab.view).toEqual({ view: 'L2', layer: 'core' });
    } finally {
      m2.close();
    }
  });
});
