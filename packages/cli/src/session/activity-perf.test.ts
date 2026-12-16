/**
 * 实时编辑活动性能与规模硬门禁（v0.9-A）：
 * 零 state 帧污染 + 100ms 合批、零磁盘写入、关闭零定时器泄漏、Hook 实测延迟。
 */

import { execSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';

import { emitActivityOnce } from '../entry/hook-emit.js';
import { startServer } from '../entry/http/server.js';
import type { ServerHandle } from '../entry/http/server.js';
import { silentLogger } from '../shared/log.js';
import { WorkspaceManager } from './workspace-manager.js';
import { WorkspaceRuntime } from './workspace-session.js';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../../..');
const hookPath = resolve(repoRoot, 'packages/cli/dist/entry/hook-emit.js');
const PRIVACY_REPO = 'repo-a';

let base = '';
let root = '';
let stateDir = '';
let previousStateDir: string | undefined;
let handle: ServerHandle | null = null;
let ws: WebSocket | null = null;
let frames: Record<string, unknown>[] = [];

interface ActivityFrame {
  readonly type?: string;
  readonly tabId?: string;
  readonly leases?: readonly { readonly file?: string; readonly sessionId?: string; readonly kind?: string }[];
  readonly conflicts?: readonly { readonly file?: string; readonly sessionIds?: readonly string[] }[];
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms));
}

function spawnHook(
  args: readonly string[],
  env: NodeJS.ProcessEnv,
): Promise<{ status: number | null; elapsedMs: number }> {
  return new Promise((resolvePromise) => {
    const started = performance.now();
    const child = spawn(process.execPath, [hookPath, ...args], {
      cwd: repoRoot,
      env,
      stdio: ['pipe', 'ignore', 'ignore'],
      windowsHide: true,
    });
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) child.kill();
    }, 5000);
    const finish = (status: number | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise({ status, elapsedMs: performance.now() - started });
    };
    child.on('error', () => finish(null));
    child.on('close', (code) => finish(code));
    child.stdin.end();
  });
}

async function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const started = Date.now();
  while (!predicate()) {
    if (Date.now() - started > timeoutMs) throw new Error('等待条件超时');
    await sleep(20);
  }
}

function makeManager(): WorkspaceManager {
  const runtime = WorkspaceRuntime.create({ root, logger: silentLogger });
  return WorkspaceManager.create({
    logger: silentLogger,
    initialRuntime: runtime,
    watch: false,
    recordRecent: false,
  });
}

async function postActivity(
  tabId: string,
  payload: Record<string, unknown>,
): Promise<Response> {
  return fetch(`${handle?.url ?? ''}/api/activity?tab=${encodeURIComponent(tabId)}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
}

async function openSocket(url: string): Promise<WebSocket> {
  frames = [];
  return new Promise((resolvePromise, reject) => {
    const socket = new WebSocket(url);
    socket.on('message', (data: unknown) => {
      try {
        frames.push(JSON.parse(String(data)) as Record<string, unknown>);
      } catch {
        // 坏帧丢弃
      }
    });
    socket.once('open', () => resolvePromise(socket));
    socket.once('error', reject);
  });
}

function walkFiles(dir: string, prefix = ''): { path: string; mtimeMs: number; size: number }[] {
  const out: { path: string; mtimeMs: number; size: number }[] = [];
  if (!existsSync(dir)) return out;
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const rel = prefix === '' ? entry.name : `${prefix}/${entry.name}`;
    const full = join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkFiles(full, rel));
    else if (entry.isFile()) {
      const stat = statSync(full);
      out.push({ path: rel, mtimeMs: stat.mtimeMs, size: stat.size });
    }
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}

function percentile(values: readonly number[], p: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(p * sorted.length) - 1));
  return sorted[index] ?? 0;
}

function spawnNoop(): Promise<number> {
  return new Promise((resolvePromise) => {
    const started = performance.now();
    const child = spawn(process.execPath, ['-e', ''], {
      stdio: 'ignore',
      windowsHide: true,
    });
    child.on('error', () => resolvePromise(performance.now() - started));
    child.on('close', () => resolvePromise(performance.now() - started));
  });
}

/**
 * 全量测试并发 worker 会抬高 Node 进程启动底噪；等宿主出现安静窗口再测真实 spawn 延迟，
 * 门槛仍按 250ms 硬断言，不调整阈值（单独跑本文件时通常立即进入测量）。
 */
async function waitForCalmHost(): Promise<void> {
  const deadline = Date.now() + 15000;
  let calm = 0;
  for (;;) {
    const probe = await spawnNoop();
    calm = probe <= 130 ? calm + 1 : 0;
    if (calm >= 2 || Date.now() >= deadline) return;
    await sleep(800);
  }
}

beforeAll(() => {
  if (!existsSync(hookPath)) {
    execSync('pnpm --filter @code-scada/cli build', { cwd: repoRoot, stdio: 'ignore' });
  }
});

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'scada-activity-perf-'));
  root = join(base, PRIVACY_REPO);
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'src', 'a.ts'), 'export const a = 1;\n');
  stateDir = join(base, 'state');
  mkdirSync(stateDir, { recursive: true });
  previousStateDir = process.env['CODE_SCADA_STATE_DIR'];
  process.env['CODE_SCADA_STATE_DIR'] = stateDir;
});

afterEach(async () => {
  if (ws !== null) {
    ws.close();
    ws = null;
  }
  if (handle !== null) {
    await handle.close();
    handle = null;
  }
  if (previousStateDir === undefined) delete process.env['CODE_SCADA_STATE_DIR'];
  else process.env['CODE_SCADA_STATE_DIR'] = previousStateDir;
  rmSync(base, { recursive: true, force: true });
});

describe('activity-perf · 零 state 帧污染与 100ms 合批', () => {
  it('连续 50 次 POST：state 帧增量 0、activity 帧 ≤10、最终快照准确', async () => {
    const manager = makeManager();
    handle = await startServer({ manager, port: 0, logger: silentLogger });
    const tabId = manager.activeTabId;
    expect(tabId).not.toBeNull();
    ws = await openSocket(
      `${handle.url.replace('http', 'ws')}/ws?tab=${encodeURIComponent(tabId ?? '')}`,
    );
    await waitFor(() => frames.some((frame) => frame['type'] === 'state'));
    await sleep(30);
    frames.length = 0;

    for (let index = 0; index < 48; index += 1) {
      const response = await postActivity(tabId ?? '', {
        sessionId: 's1',
        actor: 'agent-a',
        kind: 'agent',
        file: `src/f${index}.ts`,
        phase: 'editing',
      });
      expect(response.status).toBe(200);
      await response.text();
    }
    for (const payload of [
      { sessionId: 's1', actor: 'agent-a', kind: 'agent', file: 'src/activity-final.ts', phase: 'editing' },
      { sessionId: 's2', actor: 'agent-b', kind: 'agent', file: 'src/activity-final.ts', phase: 'editing' },
    ]) {
      const response = await postActivity(tabId ?? '', payload);
      expect(response.status).toBe(200);
      await response.text();
    }

    await waitFor(() => frames.some((frame) => frame['type'] === 'activity'));
    await sleep(200);
    const stateFrames = frames.filter((frame) => frame['type'] === 'state');
    const activityFrames = frames.filter(
      (frame) => frame['type'] === 'activity',
    ) as unknown as ActivityFrame[];
    expect(stateFrames).toHaveLength(0);
    expect(activityFrames.length).toBeGreaterThanOrEqual(1);
    expect(activityFrames.length).toBeLessThanOrEqual(10);

    const last = activityFrames[activityFrames.length - 1];
    expect(last?.tabId).toBe(tabId);
    expect(
      last?.leases?.some(
        (lease) => lease.file === 'src/activity-final.ts' && lease.sessionId === 's1',
      ),
    ).toBe(true);
    expect(
      last?.leases?.some(
        (lease) => lease.file === 'src/activity-final.ts' && lease.sessionId === 's2',
      ),
    ).toBe(true);
    expect(
      last?.conflicts?.some(
        (conflict) =>
          conflict.file === 'src/activity-final.ts' &&
          conflict.sessionIds?.join(',') === 's1,s2',
      ),
    ).toBe(true);

    const response = await fetch(
      `${handle.url}/api/activity?tab=${encodeURIComponent(tabId ?? '')}`,
    );
    const snapshot = (await response.json()) as ActivityFrame & { tabId?: string };
    expect(snapshot.tabId).toBe(tabId);
    expect(snapshot.leases?.some((lease) => lease.file === 'src/activity-final.ts')).toBe(true);
    expect(snapshot.conflicts?.some((conflict) => conflict.file === 'src/activity-final.ts')).toBe(true);
  });
});

describe('activity-perf · 零磁盘写入与关闭零泄漏', () => {
  it('50 次 POST 前后临时状态目录文件列表与全部 mtimeMs 完全不变', async () => {
    const manager = makeManager();
    handle = await startServer({
      manager,
      port: 0,
      logger: silentLogger,
      register: 'dev',
    });
    const tabId = manager.activeTabId ?? '';
    const before = walkFiles(stateDir);
    expect(before.some((file) => file.path === 'active-servers.json')).toBe(true);

    for (let index = 0; index < 50; index += 1) {
      const response = await postActivity(tabId, {
        sessionId: index % 2 === 0 ? 's1' : 's2',
        actor: index % 2 === 0 ? 'agent-a' : 'agent-b',
        kind: 'agent',
        file: `src/no-disk-${index % 5}.ts`,
        phase: 'editing',
      });
      expect(response.status).toBe(200);
      await response.text();
    }
    await sleep(200);
    expect(walkFiles(stateDir)).toEqual(before);
  });

  it('server.close() 后 activityHub 活跃定时器数为 0', async () => {
    const manager = makeManager();
    handle = await startServer({ manager, port: 0, logger: silentLogger });
    const tabId = manager.activeTabId ?? '';
    const response = await postActivity(tabId, {
      sessionId: 's1',
      actor: 'agent-a',
      kind: 'agent',
      file: 'src/a.ts',
      phase: 'editing',
    });
    expect(response.status).toBe(200);
    await response.text();
    expect(handle.activityHub.activeTimerCount()).toBeGreaterThan(0);

    const current = handle;
    await current.close();
    handle = null;
    expect(current.activityHub.activeTimerCount()).toBe(0);
  });
});

describe('activity-perf · Hook 实测延迟', () => {
  it('进程内 emitActivityOnce 20 次中位数 <15ms；真实 spawn 无服务/有服务 p50 与 p95 均 <250ms 且 exit 0', async () => {
    await waitForCalmHost();
    const manager = makeManager();
    handle = await startServer({
      manager,
      port: 0,
      logger: silentLogger,
      register: 'dev',
    });
    const file = join(root, 'src', 'a.ts');

    const inProcess: number[] = [];
    for (let index = 0; index < 20; index += 1) {
      const started = performance.now();
      await emitActivityOnce(
        {
          file,
          phase: 'editing',
          sessionId: 'bench-inproc',
          actor: 'bench',
          kind: 'agent',
        },
        { timeoutMs: 150 },
      );
      inProcess.push(performance.now() - started);
    }
    const inProcessMedian = percentile(inProcess, 0.5);
    expect(inProcessMedian).toBeLessThan(15);

    const emptyState = join(base, 'empty-state');
    mkdirSync(emptyState, { recursive: true });
    const spawnTimes = async (env: NodeJS.ProcessEnv): Promise<number[]> => {
      const times: number[] = [];
      for (let index = 0; index < 20; index += 1) {
        const result = await spawnHook(
          [
            '--file',
            file,
            '--phase',
            'saved',
            '--session',
            'hook-bench',
            '--actor',
            'bench',
            '--root',
            root,
          ],
          env,
        );
        expect(result.status).toBe(0);
        times.push(result.elapsedMs);
      }
      return times;
    };

    const noService = await spawnTimes({ ...process.env, CODE_SCADA_STATE_DIR: emptyState });
    const withService = await spawnTimes({ ...process.env });
    const noServiceP50 = percentile(noService, 0.5);
    const noServiceP95 = percentile(noService, 0.95);
    const withServiceP50 = percentile(withService, 0.5);
    const withServiceP95 = percentile(withService, 0.95);
    console.log(
      JSON.stringify({
        hookPerfMs: {
          inProcessMedian: Number(inProcessMedian.toFixed(2)),
          spawnNoServiceP50: Number(noServiceP50.toFixed(2)),
          spawnNoServiceP95: Number(noServiceP95.toFixed(2)),
          spawnWithServiceP50: Number(withServiceP50.toFixed(2)),
          spawnWithServiceP95: Number(withServiceP95.toFixed(2)),
        },
      }),
    );
    expect(noServiceP50).toBeLessThan(250);
    expect(noServiceP95).toBeLessThan(250);
    expect(withServiceP50).toBeLessThan(250);
    expect(withServiceP95).toBeLessThan(250);
  }, 60000);
});
