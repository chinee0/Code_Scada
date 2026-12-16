/**
 * 活桥端到端（v0.7.2）：Electron 空态启动 → 选仓 → MCP / CLI 自动发现随机端口并热推。
 *
 * 七个场景（按任务书 A–G）：
 * A 自动热推提案并实时到达 WS；B merge 增量合并；C clear_proposal 退出/删除；
 * D report_change 实时推且零双写；E CLI runPropose 无 --url 命中随机端口；
 * F 热切仓防误推 + 关闭注销；G 普通源码保存不刷新注册表 updatedAt。
 *
 * 所有用例都在临时 `CODE_SCADA_STATE_DIR` 下跑，不碰真实 `%LOCALAPPDATA%\code-scada\`。
 */

import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';

import { readActiveServers } from '../drivers/store/active-servers.js';
import { readJournalEntries } from '../drivers/store/journal.js';
import { journalFile } from '../drivers/store/scada-dir.js';
import { silentLogger } from '../shared/log.js';
import { runPropose } from '../entry/commands/propose.js';
import { startServer } from '../entry/http/server.js';
import type { ServerHandle } from '../entry/http/server.js';
import { handleMcpRequest } from '../entry/mcp/handler.js';
import { discoverLiveServers } from './live-bridge.js';
import { WorkspaceManager } from './workspace-manager.js';

const PROPOSAL_OPS = {
  addFiles: [
    { path: 'src/a/fresh.ts', decls: [{ kind: 'const', name: 'fresh', exported: true }] },
  ],
  // beta → alpha 被 forbidden 钉死：预演必然带红灯（顺带验证预演并未影响零门禁）
  addEdges: [{ from: 'src/b/y.ts', to: 'src/a/x.ts' }],
};

interface FrameState {
  readonly localRoot?: string;
  readonly activeProposal?: {
    readonly proposal?: {
      readonly id?: string;
      readonly ops?: { readonly addFiles?: readonly unknown[] };
    };
  } | null;
  readonly proposals?: readonly { readonly id?: string }[];
}

interface Frame {
  readonly type?: string;
  readonly state?: FrameState;
  readonly entry?: { readonly feature?: string };
}

let stateDir = '';
let previousStateDir: string | undefined;
let rootA = '';
let rootB = '';
let fileDir = '';
let handle: ServerHandle | null = null;
let manager: WorkspaceManager;
let mcpManager: WorkspaceManager;
let ws: WebSocket | null = null;
let frames: Frame[] = [];

function makeRepo(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  mkdirSync(join(dir, 'src', 'a'), { recursive: true });
  mkdirSync(join(dir, 'src', 'b'), { recursive: true });
  writeFileSync(join(dir, 'src', 'a', 'x.ts'), 'export const x = 1;\n');
  writeFileSync(join(dir, 'src', 'b', 'y.ts'), 'export const y = 2;\n');
  writeFileSync(
    join(dir, 'scada.yaml'),
    "layers:\n  alpha: ['src/a']\n  beta: ['src/b']\nrules:\n  forbidden:\n    - { from: beta, to: [alpha], reason: '禁止反向' }\n",
  );
  return dir;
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

function jsonOf<T>(response: Record<string, unknown>): T {
  return JSON.parse(textOf(response)) as T;
}

async function getJson<T>(url: string): Promise<T> {
  const response = await fetch(url);
  return (await response.json()) as T;
}

interface TabInfo {
  readonly tabId: string;
  readonly root: string;
  readonly active: boolean;
  readonly activeProposalId: string | null;
}

interface TabsBody {
  readonly activeTabId: string | null;
  readonly tabs: readonly TabInfo[];
}

async function getTabs(serverUrl: string): Promise<TabsBody> {
  return getJson<TabsBody>(`${serverUrl}/api/tabs`);
}

async function wait(ms: number): Promise<void> {
  await new Promise<void>((resolve) => setTimeout(resolve, ms));
}

async function waitForFrame(
  from: number,
  predicate: (frame: Frame) => boolean,
  timeoutMs = 5000,
): Promise<Frame> {
  const started = Date.now();
  for (;;) {
    const hit = frames.slice(from).find(predicate);
    if (hit !== undefined) return hit;
    if (Date.now() - started > timeoutMs) {
      throw new Error(`等待 WS 帧超时（自索引 ${from} 起收到 ${frames.length - from} 帧）`);
    }
    await new Promise<void>((resolve) => setTimeout(resolve, 20));
  }
}

async function connectWs(serverUrl: string): Promise<void> {
  const socket = new WebSocket(`${serverUrl.replace(/^http/, 'ws')}/ws`);
  ws = socket;
  frames = [];
  socket.on('message', (data: unknown) => {
    try {
      frames.push(JSON.parse(String(data)) as Frame);
    } catch {
      // 坏帧丢弃
    }
  });
  await new Promise<void>((resolve, reject) => {
    socket.once('open', () => resolve());
    socket.once('error', (error) => reject(error));
  });
}

async function captureStdout(run: () => Promise<number>): Promise<{ code: number; text: string }> {
  const chunks: string[] = [];
  const original = process.stdout.write;
  const stub = ((chunk: unknown): boolean => {
    chunks.push(String(chunk));
    return true;
  }) as unknown as typeof process.stdout.write;
  process.stdout.write = stub;
  try {
    const code = await run();
    return { code, text: chunks.join('') };
  } finally {
    process.stdout.write = original;
  }
}

beforeEach(async () => {
  previousStateDir = process.env['CODE_SCADA_STATE_DIR'];
  stateDir = mkdtempSync(join(tmpdir(), 'scada-live-state-'));
  process.env['CODE_SCADA_STATE_DIR'] = stateDir;
  fileDir = mkdtempSync(join(tmpdir(), 'scada-live-file-'));
  rootA = makeRepo('scada-live-a-');
  rootB = makeRepo('scada-live-b-');

  manager = WorkspaceManager.create({ logger: silentLogger, initialRuntime: null });
  mcpManager = WorkspaceManager.create({ logger: silentLogger, initialRuntime: null });
  handle = await startServer({
    manager,
    port: 0,
    register: 'desktop',
    logger: silentLogger,
  });
});

afterEach(async () => {
  if (ws !== null) {
    try {
      ws.close();
    } catch {
      // 忽略关闭异常
    }
    ws = null;
  }
  if (handle !== null) {
    await handle.close();
    handle = null;
  }
  if (previousStateDir === undefined) delete process.env['CODE_SCADA_STATE_DIR'];
  else process.env['CODE_SCADA_STATE_DIR'] = previousStateDir;
  for (const dir of [rootA, rootB, stateDir, fileDir]) {
    if (dir !== '') rmSync(dir, { recursive: true, force: true });
  }
});

describe('live-bridge e2e（随机端口桌面端 + MCP/CLI 热推）', () => {
  it('场景 A–D：选仓 → 默认零抢占 + 显式 target 热推提案/合并/清理/上报，全程 WS 实时到达', async () => {
    const serverUrl = handle?.url ?? '';
    await connectWs(serverUrl);
    const fromOpen = frames.length;
    await manager.open({ root: rootA });
    await waitForFrame(fromOpen, (frame) => frame.type === 'state' && frame.state?.localRoot === rootA);
    const firstTab = (await getTabs(serverUrl)).tabs[0];
    expect(firstTab).toBeDefined();
    const tabId = firstTab?.tabId ?? '';

    // ---- 场景 A：MCP open_workspace 会话隔离 + 默认零抢占 + 显式 target 热推 ----
    const opened = await callMcp(mcpManager, 'open_workspace', { root: rootA }, 1);
    const openedPayload = jsonOf<{
      root: string;
      sessionId: string;
      workspaceId: string;
      attachedTo: string | null;
      desktopActiveUnchanged: boolean;
    }>(opened);
    expect(openedPayload.root).toBe(rootA);
    expect(openedPayload.sessionId).toMatch(/^sess-/);
    expect(openedPayload.workspaceId).not.toBe('');
    expect(openedPayload.attachedTo).toBeNull();
    expect(openedPayload.desktopActiveUnchanged).toBe(true);

    // 默认 target='session'：绝不改动桌面端（不产生桌面端 state 帧）
    const fromDefault = frames.length;
    const defaultProposed = await callMcp(
      mcpManager,
      'propose_changes',
      { id: 'p-session-only', title: '仅会话', ops: PROPOSAL_OPS },
      2,
    );
    const defaultPayload = jsonOf<{
      pushedTo: string[];
      delivery: { target: string; delivered: boolean };
    }>(defaultProposed);
    expect(defaultPayload.pushedTo).toEqual([]);
    expect(defaultPayload.delivery.target).toBe('session');
    expect(defaultPayload.delivery.delivered).toBe(false);
    await wait(60);
    expect(frames.slice(fromDefault).some((frame) => frame.type === 'state')).toBe(false);
    expect((await getJson<{ activeId: string | null }>(`${serverUrl}/api/proposals`)).activeId).toBeNull();

    // 显式 target='tab:<id>'：热推到桌面标签
    const fromA = frames.length;
    const proposed = await callMcp(
      mcpManager,
      'propose_changes',
      { id: 'p-live', title: '热推方案', ops: PROPOSAL_OPS, target: `tab:${tabId}` },
      3,
    );
    const proposalPayload = jsonOf<{
      id: string;
      pushedTo: string[];
      delivery: { target: string; delivered: boolean; tabId: string | null };
    }>(proposed);
    expect(proposalPayload.id).toBe('p-live');
    expect(proposalPayload.pushedTo).toContain(serverUrl);
    expect(proposalPayload.delivery.delivered).toBe(true);
    expect(proposalPayload.delivery.tabId).toBe(tabId);

    const stateFrame = await waitForFrame(
      fromA,
      (frame) => frame.type === 'state' && frame.state?.activeProposal?.proposal?.id === 'p-live',
    );
    expect(stateFrame.state?.localRoot).toBe(rootA);
    const listedA = await getJson<{ activeId: string | null; proposals: { id: string }[] }>(
      `${serverUrl}/api/proposals`,
    );
    expect(listedA.activeId).toBe('p-live');

    // ---- 场景 B：MCP mode='merge' 增量合并并热推 ----
    const fromB = frames.length;
    const merged = await callMcp(
      mcpManager,
      'propose_changes',
      {
        id: 'p-live',
        title: '热推方案',
        mode: 'merge',
        target: `tab:${tabId}`,
        ops: {
          addFiles: [
            { path: 'src/a/extra.ts', decls: [{ kind: 'const', name: 'extra', exported: true }] },
          ],
        },
      },
      4,
    );
    const mergePayload = jsonOf<{ pushedTo: string[] }>(merged);
    expect(mergePayload.pushedTo).toContain(serverUrl);
    await waitForFrame(
      fromB,
      (frame) =>
        frame.type === 'state' &&
        frame.state?.activeProposal?.proposal?.id === 'p-live' &&
        (frame.state.activeProposal.proposal.ops?.addFiles?.length ?? 0) === 2,
    );
    const single = await getJson<{ proposal: { ops: { addFiles: unknown[] } } }>(
      `${serverUrl}/api/proposals/p-live`,
    );
    expect(single.proposal.ops.addFiles).toHaveLength(2);

    // ---- 场景 C：MCP clear_proposal 显式 target 同步退出与删除 ----
    const fromClear = frames.length;
    const deactivated = await callMcp(
      mcpManager,
      'clear_proposal',
      { target: `tab:${tabId}` },
      5,
    );
    const deactivatePayload = jsonOf<{ activeId: null; pushedTo: string[] }>(deactivated);
    expect(deactivatePayload.activeId).toBeNull();
    expect(deactivatePayload.pushedTo).toContain(serverUrl);
    await waitForFrame(
      fromClear,
      (frame) => frame.type === 'state' && frame.state?.activeProposal === null,
    );
    expect(
      (await getJson<{ activeId: string | null }>(`${serverUrl}/api/proposals`)).activeId,
    ).toBeNull();

    const fromDelete = frames.length;
    const removed = await callMcp(
      mcpManager,
      'clear_proposal',
      { id: 'p-live', delete: true, target: `tab:${tabId}` },
      6,
    );
    const removePayload = jsonOf<{ deleted: string; pushedTo: string[] }>(removed);
    expect(removePayload.deleted).toBe('p-live');
    expect(removePayload.pushedTo).toContain(serverUrl);
    await waitForFrame(
      fromDelete,
      (frame) =>
        frame.type === 'state' &&
        frame.state?.proposals !== undefined &&
        frame.state.proposals.length === 0,
    );
    expect(
      (await getJson<{ proposals: unknown[] }>(`${serverUrl}/api/proposals`)).proposals,
    ).toEqual([]);

    // ---- 场景 D：MCP report_change 实时推且零双写 ----
    const fromReport = frames.length;
    const reported = await callMcp(
      mcpManager,
      'report_change',
      { feature: '热推日记', measures: '桌面端落盘', actor: 'vitest' },
      7,
    );
    const reportPayload = jsonOf<{ ok: boolean; feature: string; pushedTo: string[] }>(reported);
    expect(reportPayload.ok).toBe(true);
    expect(reportPayload.feature).toBe('热推日记');
    expect(reportPayload.pushedTo).toContain(serverUrl);
    const journalFrame = await waitForFrame(
      fromReport,
      (frame) => frame.type === 'journal' && frame.entry?.feature === '热推日记',
    );
    expect(journalFrame.entry?.feature).toBe('热推日记');
    // 只推首个服务且 MCP 不本地 reportIntent：journal.jsonl 恰为 1 行
    expect(readJournalEntries(rootA)).toHaveLength(1);
    const journalText = existsSync(journalFile(rootA)) ? readFileSync(journalFile(rootA), 'utf8') : '';
    expect(journalText.trim().split('\n').filter((line) => line.trim() !== '')).toHaveLength(1);
  });

  it('场景 E：CLI runPropose 默认零抢占，--deliver new-tab 才后台新开桌面标签', async () => {
    const serverUrl = handle?.url ?? '';
    await manager.open({ root: rootA });
    const tab1 = (await getTabs(serverUrl)).tabs[0];
    expect(tab1).toBeDefined();

    // 默认（deliver 省略）：本地落盘，桌面端标签数不变、焦点不变
    const localPath = join(fileDir, 'proposal-local.json');
    writeFileSync(
      localPath,
      JSON.stringify({ id: 'p-cli-local', title: 'CLI 本地', ops: PROPOSAL_OPS }, null, 2),
      'utf8',
    );
    const local = await captureStdout(() =>
      runPropose({
        root: rootA,
        file: localPath,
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
    expect(local.code).toBe(0);
    expect((await getTabs(serverUrl)).tabs).toHaveLength(1);

    // --deliver new-tab：后台新标签获得该方案，不抢焦点
    const proposalPath = join(fileDir, 'proposal.json');
    writeFileSync(
      proposalPath,
      JSON.stringify({ id: 'p-cli-live', title: 'CLI 热推', ops: PROPOSAL_OPS }, null, 2),
      'utf8',
    );
    const delivered = await captureStdout(() =>
      runPropose({
        root: rootA,
        file: proposalPath,
        url: null,
        deliver: 'new-tab',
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
    expect(delivered.code).toBe(0);
    const after = await getTabs(serverUrl);
    expect(after.tabs).toHaveLength(2);
    expect(after.activeTabId).toBe(tab1?.tabId ?? null);
    const tab2 = after.tabs.find((tab) => tab.tabId !== tab1?.tabId);
    expect(tab2?.root).toBe(rootA);
    expect(tab2?.active).toBe(false);
    expect(tab2?.activeProposalId).toBe('p-cli-live');
    const listed = await getJson<{ activeId: string | null; proposals: { id: string }[] }>(
      `${serverUrl}/api/proposals?tab=${tab2?.tabId ?? ''}`,
    );
    expect(listed.activeId).toBe('p-cli-live');
    expect(listed.proposals.map((item) => item.id)).toContain('p-cli-live');
  });

  it('场景 F：热切仓防误推 + 关闭注销', async () => {
    const serverUrl = handle?.url ?? '';
    await manager.open({ root: rootA });
    await manager.open({ root: rootB });

    const record = readActiveServers().find((item) => item.url === serverUrl);
    expect(record?.localRoot).toBe(rootB);
    expect(await discoverLiveServers(rootA)).not.toContain(serverUrl);
    expect(await discoverLiveServers(rootB)).toContain(serverUrl);

    const opened = await callMcp(mcpManager, 'open_workspace', { root: rootA }, 1);
    expect(jsonOf<{ root: string }>(opened).root).toBe(rootA);
    const proposed = await callMcp(
      mcpManager,
      'propose_changes',
      { id: 'p-other', title: '不该推过去', ops: PROPOSAL_OPS },
      2,
    );
    expect(jsonOf<{ pushedTo: string[] }>(proposed).pushedTo).toEqual([]);

    const listed = await getJson<{ activeId: string | null; proposals: unknown[] }>(
      `${serverUrl}/api/proposals`,
    );
    expect(listed.activeId).toBeNull();
    expect(listed.proposals).toEqual([]);

    await handle?.close();
    handle = null;
    expect(readActiveServers().some((item) => item.url === serverUrl)).toBe(false);
    expect(readActiveServers()).toEqual([]);
  });

  it('场景 G：写盘节流——普通源码保存不刷新注册表 updatedAt', async () => {
    const serverUrl = handle?.url ?? '';
    await manager.open({ root: rootA });
    const before = readActiveServers().find((item) => item.url === serverUrl);
    expect(before).toBeDefined();

    await new Promise<void>((resolve) => setTimeout(resolve, 25));
    const runtime = manager.current;
    expect(runtime).not.toBeNull();
    runtime!.applyChanges(new Map([['src/a/extra.ts', 'export const extra = 1;\n']]));
    runtime!.applyChanges(new Map([['src/b/y.ts', 'export const y = 3;\n']]));
    runtime!.applyChanges(new Map([['src/a/extra.ts', null]]));

    const after = readActiveServers().find((item) => item.url === serverUrl);
    expect(after?.updatedAt).toBe(before?.updatedAt);
    expect(after?.startedAt).toBe(before?.startedAt);
    expect(after?.localRoot).toBe(rootA);
  });
});
