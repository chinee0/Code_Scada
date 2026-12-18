import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { WebSocket } from 'ws';

import { WorkspaceManager } from '../../session/workspace-manager.js';
import { WorkspaceRuntime } from '../../session/workspace-session.js';
import { silentLogger } from '../../shared/log.js';
import { startServer } from './server.js';
import type { ServerHandle } from './server.js';

let root = '';
let handle: ServerHandle | null = null;
let runtime: WorkspaceRuntime;

async function getJson(url: string): Promise<Record<string, unknown>> {
  const response = await fetch(url);
  return (await response.json()) as Record<string, unknown>;
}

async function waitForFrame(
  frames: Record<string, unknown>[],
  predicate: (frame: Record<string, unknown>) => boolean,
  timeoutMs = 3000,
): Promise<Record<string, unknown>> {
  const started = Date.now();
  for (;;) {
    const hit = frames.find(predicate);
    if (hit !== undefined) return hit;
    if (Date.now() - started > timeoutMs) throw new Error('等待 WS 帧超时');
    await new Promise<void>((resolvePromise) => setTimeout(resolvePromise, 20));
  }
}

function collectFrames(socket: WebSocket): Record<string, unknown>[] {
  const frames: Record<string, unknown>[] = [];
  socket.on('message', (data: unknown) => {
    try {
      frames.push(JSON.parse(String(data)) as Record<string, unknown>);
    } catch {
      // 坏帧丢弃
    }
  });
  return frames;
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'scada-server-'));
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'src', 'a.ts'), 'export const a = 1;\n');
  runtime = WorkspaceRuntime.create({ root, logger: silentLogger });
  handle = await startServer({ runtime, port: 0, logger: silentLogger });
});

afterEach(async () => {
  if (handle !== null) await handle.close();
  handle = null;
  rmSync(root, { recursive: true, force: true });
});

describe('HTTP 接口', () => {
  it('GET /api/state 返回快照、投影、告警与基线', async () => {
    const state = await getJson(`${handle?.url ?? ''}/api/state`);
    expect(state['localRoot']).toBe(root);
    expect(state['editorScheme']).toBe('vscode');
    expect((state['snapshot'] as { files: unknown[] }).files).toHaveLength(1);
    expect(state['baseline']).toEqual({ label: { kind: 'workspace' }, sha: null });
    expect((state['delta'] as { summary: string }).summary).toBe('无结构变化');
  });

  it('GET /api/git/refs 在非 Git 目录返回 200 + 明确 reason（不是 500）', async () => {
    const response = await fetch(`${handle?.url ?? ''}/api/git/refs`);
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body['isRepository']).toBe(false);
    expect(body['refs']).toEqual([]);
    // Step 3 的版本轴需要这两个字段；非 Git 时必须是空数组 / null，而不是缺字段。
    expect(body['commits']).toEqual([]);
    expect(body['githubUrl']).toBeNull();
    expect(String(body['reason'])).toContain('不在 Git 工作区');
  });

  it('GET /api/diff 的无效 ref 返回 400（用户输入问题，不是服务器故障）', async () => {
    const response = await fetch(`${handle?.url ?? ''}/api/diff?base=no-such-ref`);
    expect(response.status).toBe(400);
    expect(String(((await response.json()) as Record<string, unknown>)['error'])).toContain('no-such-ref');
  });

  it('POST /api/journal 收到非法 JSON 返回 400', async () => {
    const response = await fetch(`${handle?.url ?? ''}/api/journal`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{ 这不是 JSON',
    });
    expect(response.status).toBe(400);
    expect(String(((await response.json()) as Record<string, unknown>)['error'])).toContain('JSON');
  });

  it('POST /api/journal 落盘并自动绑定当刻异变', async () => {
    runtime.applyChanges(new Map([['src/b.ts', 'export const b = 2;\n']]));

    const response = await fetch(`${handle?.url ?? ''}/api/journal`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ feature: '加入 b', measures: '新增 1 个文件', actor: 'test' }),
    });
    expect(response.status).toBe(201);

    const entry = (await response.json()) as Record<string, unknown>;
    expect(entry['feature']).toBe('加入 b');
    expect((entry['delta'] as { files: { added: string[] } }).files.added).toEqual(['src/b.ts']);

    const listed = await getJson(`${handle?.url ?? ''}/api/journal`);
    expect((listed['entries'] as unknown[]).length).toBe(1);
  });

  it('POST /api/journal 收到非法内容返回 400', async () => {
    const response = await fetch(`${handle?.url ?? ''}/api/journal`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ feature: '', measures: '' }),
    });
    expect(response.status).toBe(400);
    expect(String(((await response.json()) as Record<string, unknown>)['error'])).toContain('feature');
  });

  it('POST /api/baseline/reset 把基线顶到当前', async () => {
    runtime.applyChanges(new Map([['src/b.ts', 'export const b = 2;\n']]));
    const response = await fetch(`${handle?.url ?? ''}/api/baseline/reset`, { method: 'POST' });
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect(body['summary']).toBe('无结构变化');
  });

  it('GET /api/diff 缺 base 参数返回 400', async () => {
    const response = await fetch(`${handle?.url ?? ''}/api/diff`);
    expect(response.status).toBe(400);
  });

  it('带未知扩展名的路径返回 404（不会被 SPA 回退吞掉）', async () => {
    const response = await fetch(`${handle?.url ?? ''}/nope.json`);
    expect(response.status).toBe(404);
  });

  it('GET /api/export 导出 journal 存档并带附件头', async () => {
    const response = await fetch(`${handle?.url ?? ''}/api/export?format=md&scope=journal`);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-disposition')).toContain('code-scada-journal.md');
    expect(await response.text()).toContain('Code SCADA');
  });

  it('GET /api/export?scope=current&base=<无效 ref> 返回 400', async () => {
    const response = await fetch(`${handle?.url ?? ''}/api/export?scope=current&base=no-such-ref`);
    expect(response.status).toBe(400);
  });
  it('scope=current 带 base 时导出的是"与该 ref 的对比"，不是默认基线', async () => {
    const repoRoot = mkdtempSync(join(tmpdir(), 'scada-export-'));
    try {
      mkdirSync(join(repoRoot, 'src'), { recursive: true });
      const git = (args: readonly string[]): string =>
        execFileSync('git', [...args], { cwd: repoRoot, encoding: 'utf8' });

      writeFileSync(join(repoRoot, '.gitignore'), '.scada/\n');
      writeFileSync(join(repoRoot, 'src', 'a.ts'), 'export const a = 1;\n');
      git(['init', '-q']);
      git(['add', '-A']);
      git(['-c', 'user.name=t', '-c', 'user.email=t@e', 'commit', '-q', '-m', 'v1']);

      writeFileSync(join(repoRoot, 'src', 'c.ts'), 'export const c = 3;\n');
      git(['add', '-A']);
      git(['-c', 'user.name=t', '-c', 'user.email=t@e', 'commit', '-q', '-m', 'v2']);

      const baseSha = git(['rev-parse', 'HEAD~1']).trim();
      // 工作区再放一个未提交文件：它是"默认基线（HEAD）也能看到"的那个
      writeFileSync(join(repoRoot, 'src', 'd.ts'), 'export const d = 4;\n');

      const repoRuntime = WorkspaceRuntime.create({ root: repoRoot, logger: silentLogger });
      const repoServer = await startServer({ runtime: repoRuntime, port: 0, logger: silentLogger });
      try {
        const withBase = await fetch(
          `${repoServer.url}/api/export?scope=current&format=md&base=${baseSha}`,
        );
        expect(withBase.status).toBe(200);
        expect(withBase.headers.get('content-disposition')).toContain('code-scada-current.md');
        const withBaseText = await withBase.text();
        // HEAD~1 → 现在：c.ts（v2 提交的）与 d.ts（未提交）都算新增
        expect(withBaseText).toContain('src/c.ts');
        expect(withBaseText).toContain('src/d.ts');

        const plain = await fetch(`${repoServer.url}/api/export?scope=current&format=md`);
        const plainText = await plain.text();
        // 默认基线是 HEAD（已含 c.ts），所以只应看到 d.ts
        expect(plainText).toContain('src/d.ts');
        expect(plainText).not.toContain('src/c.ts');
      } finally {
        await repoServer.close();
      }
    } finally {
      rmSync(repoRoot, { recursive: true, force: true });
    }
  });
});

describe('GET /api/export?format=mmd（Web 浮层的数据源）', () => {
  it('meta=1 返回 JSON 指标，lineCount 可由 code 反算', async () => {
    const response = await fetch(`${handle?.url ?? ''}/api/export?format=mmd&level=L1&meta=1`);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('application/json');

    const body = (await response.json()) as Record<string, unknown>;
    expect(String(body['code'])).toContain('flowchart LR');
    for (const key of [
      'nodeCount',
      'edgeCount',
      'lineCount',
      'estimatedTokens',
      'truncated',
      'omittedNodes',
      'filename',
    ]) {
      expect(Object.keys(body)).toContain(key);
    }
    expect(body['filename']).toBe('code-scada-L1.mmd');
    const code = String(body['code']);
    expect(body['lineCount']).toBe(code.split('\n').length - 1);
    expect(body['estimatedTokens']).toBe(Math.ceil(code.length / 3.5));
  });

  it('默认返回 text/plain + 附件头（浏览器直接落 .mmd）', async () => {
    const response = await fetch(`${handle?.url ?? ''}/api/export?format=mmd&level=all`);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toContain('text/plain');
    expect(response.headers.get('content-disposition')).toContain('attachment');
    expect(response.headers.get('content-disposition')).toContain('code-scada-all.mmd');
    expect(await response.text()).toContain('flowchart');
  });

  it('L2 指定层导出；根画框不输出 subgraph，includeHeader=0 时没有 %% 头', async () => {
    const response = await fetch(
      `${handle?.url ?? ''}/api/export?format=mmd&level=L2&layer=src&includeHeader=0&meta=1`,
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    const code = String(body['code']);
    expect(code).not.toContain('subgraph');
    expect(code).toContain('a.ts');
    expect(code.startsWith('flowchart')).toBe(true);
  });

  it('非法参数一律 400（不是 500）', async () => {
    const cases: readonly string[] = [
      'level=L9',
      'level=L2',
      'level=L2&layer=nope',
      'maxNodes=0',
      'maxNodes=abc',
      'direction=RL',
    ];
    for (const query of cases) {
      const response = await fetch(`${handle?.url ?? ''}/api/export?format=mmd&${query}`);
      expect(response.status, query).toBe(400);
      const body = (await response.json()) as Record<string, unknown>;
      expect(typeof body['error'], query).toBe('string');
    }
  });
});

describe('WebSocket 推送', () => {
  it('连上先收全量，再收变更推送', async () => {
    const url = `${handle?.url ?? ''}`.replace('http', 'ws');
    const socket = new WebSocket(`${url}/ws`);

    const frames = collectFrames(socket);
    await new Promise<void>((resolvePromise, reject) => {
      socket.once('open', () => resolvePromise());
      socket.once('error', reject);
    });
    const tabsFrame = await waitForFrame(frames, (frame) => frame['type'] === 'tabs');
    expect(tabsFrame['type']).toBe('tabs');
    const initial = await waitForFrame(frames, (frame) => frame['type'] === 'state');
    expect((initial['state'] as { snapshot: { files: unknown[] } }).snapshot.files).toHaveLength(1);

    runtime.applyChanges(new Map([['src/b.ts', 'export const b = 2;\n']]));
    const pushed = await waitForFrame(
      frames,
      (frame) =>
        frame['type'] === 'state' &&
        ((frame['state'] as { delta?: { files?: { added?: string[] } } }).delta?.files?.added ?? []).includes(
          'src/b.ts',
        ),
    );
    const delta = (pushed['state'] as { delta: { files: { added: string[] } } }).delta;
    expect(delta.files.added).toEqual(['src/b.ts']);

    socket.close();
  });
});

describe('空态启动与工作区热切换', () => {
  let manager: WorkspaceManager | null = null;
  let stateDir = '';
  let previousStateDir: string | undefined;

  beforeEach(async () => {
    // 顶层 beforeEach 已经起了一个"有仓"服务；本组要的是真正的空态，先关掉它。
    if (handle !== null) await handle.close();
    handle = null;

    stateDir = mkdtempSync(join(tmpdir(), 'scada-server-state-'));
    previousStateDir = process.env['CODE_SCADA_STATE_DIR'];
    process.env['CODE_SCADA_STATE_DIR'] = stateDir;

    manager = WorkspaceManager.create({ logger: silentLogger });
    handle = await startServer({ manager, port: 0, logger: silentLogger });
  });

  afterEach(async () => {
    if (handle !== null) await handle.close();
    handle = null;
    manager?.close();
    manager = null;
    if (previousStateDir === undefined) delete process.env['CODE_SCADA_STATE_DIR'];
    else process.env['CODE_SCADA_STATE_DIR'] = previousStateDir;
    rmSync(stateDir, { recursive: true, force: true });
  });

  it('空态 GET /api/state 返回 { empty: true }，workspace 的 active 为 null', async () => {
    const state = await getJson(`${handle?.url ?? ''}/api/state`);
    expect(state).toEqual({ empty: true });

    const workspace = await getJson(`${handle?.url ?? ''}/api/workspace`);
    expect(workspace['active']).toBeNull();
    expect(workspace['recent']).toEqual([]);

    const refs = await getJson(`${handle?.url ?? ''}/api/git/refs`);
    expect(refs['reason']).toBe('尚未打开工作区');
  });

  it('POST /api/workspace/open 后状态变为该仓快照，WS 收到 state 推送', async () => {
    const wsUrl = `${handle?.url ?? ''}`.replace('http', 'ws');
    const socket = new WebSocket(`${wsUrl}/ws`);

    const frames = collectFrames(socket);
    await new Promise<void>((resolvePromise, reject) => {
      socket.once('open', () => resolvePromise());
      socket.once('error', reject);
    });
    const tabsFrame = await waitForFrame(frames, (frame) => frame['type'] === 'tabs');
    expect(tabsFrame['type']).toBe('tabs');
    const initial = await waitForFrame(frames, (frame) => frame['type'] === 'empty');
    expect(initial['type']).toBe('empty');

    const response = await fetch(`${handle?.url ?? ''}/api/workspace/open`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ root, projectType: 'ts' }),
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as Record<string, unknown>;
    expect((body['active'] as { root: string }).root).toBe(root);
    expect((body['recent'] as unknown[]).length).toBe(1);
    expect((body['state'] as { localRoot: string }).localRoot).toBe(root);

    const state = await getJson(`${handle?.url ?? ''}/api/state`);
    expect(state['localRoot']).toBe(root);
    expect((state['snapshot'] as { files: unknown[] }).files).toHaveLength(1);

    const pushed = await waitForFrame(
      frames,
      (frame) =>
        frame['type'] === 'state' &&
        (frame['state'] as { localRoot?: string } | undefined)?.localRoot === root,
    );
    expect(pushed['type']).toBe('state');
    expect((pushed['state'] as { localRoot: string }).localRoot).toBe(root);

    socket.close();
  });

  it('POST /api/workspace/open 传非法目录返回 400', async () => {
    const response = await fetch(`${handle?.url ?? ''}/api/workspace/open`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ root: join(root, 'missing-dir'), projectType: 'auto' }),
    });
    expect(response.status).toBe(400);
    expect(String(((await response.json()) as Record<string, unknown>)['error'])).toContain('不存在');
  });
});
