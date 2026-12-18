/**
 * 拟修改端到端（Step M2）：会话生命周期 + CLI `propose` / `export` + MCP 链路。
 *
 * 四段串起来验一件事：**同一个方案在三通道里描述的是同一个世界**。
 * 会话级预演 → CLI 落盘预热 → 大屏热推 → MCP 自检 → Mermaid 导出，
 * 每一步都拿同一份 `ops` 得到一致的红灯与进度。
 */

import { mkdtempSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { proposalsFile } from '../drivers/store/proposals.js';
import { WorkspaceRuntime } from '../session/workspace-session.js';
import { silentLogger } from '../shared/log.js';
import { main } from './cli.js';
import { startServer } from './http/server.js';
import type { ServerHandle } from './http/server.js';
import { handleMcpRequest } from './mcp/handler.js';
import { serveMcp } from './mcp/serve.js';
import { PassThrough } from 'node:stream';

const quietLogger = { info() {}, warn() {}, error() {} };

let root = '';
let stateDir = '';
let previousStateDir: string | undefined;
let fileDir = '';
let handle: ServerHandle | null = null;
let runtime: WorkspaceRuntime;

const PROPOSAL = {
  id: 'p-cli',
  title: '拆出 fresh 模块',
  actor: 'vitest',
  ops: {
    addFiles: [
      {
        path: 'src/a/fresh.ts',
        decls: [{ kind: 'const', name: 'fresh', exported: true }],
      },
    ],
    addEdges: [
      { from: 'src/a/fresh.ts', to: 'src/b/y.ts' },
      // beta → alpha 被 forbidden 钉死：预演必须有红灯
      { from: 'src/b/y.ts', to: 'src/a/x.ts' },
    ],
  },
};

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

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'scada-proposal-e2e-'));
  stateDir = mkdtempSync(join(tmpdir(), 'scada-proposal-e2e-state-'));
  fileDir = mkdtempSync(join(tmpdir(), 'scada-proposal-e2e-file-'));
  previousStateDir = process.env['CODE_SCADA_STATE_DIR'];
  process.env['CODE_SCADA_STATE_DIR'] = stateDir;

  mkdirSync(join(root, 'src', 'a'), { recursive: true });
  mkdirSync(join(root, 'src', 'b'), { recursive: true });
  writeFileSync(join(root, 'src', 'a', 'x.ts'), 'export const x = 1;\n');
  writeFileSync(join(root, 'src', 'a', 'z.ts'), "import { y } from '../b/y';\nexport const z = y;\n");
  writeFileSync(join(root, 'src', 'b', 'y.ts'), 'export const y = 2;\n');
  writeFileSync(
    join(root, 'scada.yaml'),
    "layers:\n  alpha: ['src/a']\n  beta: ['src/b']\nrules:\n  forbidden:\n    - { from: beta, to: [alpha], reason: '禁止反向' }\n",
  );
  writeFileSync(join(fileDir, 'proposal.json'), JSON.stringify(PROPOSAL, null, 2));

  runtime = WorkspaceRuntime.create({ root, logger: silentLogger });
});

afterEach(async () => {
  if (handle !== null) await handle.close();
  handle = null;
  if (previousStateDir === undefined) delete process.env['CODE_SCADA_STATE_DIR'];
  else process.env['CODE_SCADA_STATE_DIR'] = previousStateDir;
  for (const dir of [root, stateDir, fileDir]) rmSync(dir, { recursive: true, force: true });
});

/* ------------------------------------------------------------------ */
/* 1. 会话生命周期                                                     */
/* ------------------------------------------------------------------ */

describe('会话：保存 → 预演 → 落码 → 进度跟着涨', () => {
  it('激活后预演有红灯；真写盘后 progress 自动增长', () => {
    const active = runtime.proposals.upsert(PROPOSAL, { activate: true });
    expect(active.proposal.id).toBe('p-cli');
    expect(
      active.evaluation.delta.alertsRaised.some((alert) => alert.rule === 'crossLayerForbidden'),
    ).toBe(true);
    expect(active.progress.total).toBe(3);
    expect(active.progress.landed).toBe(0);

    // Agent 真的把文件写下来（含那条依赖）
    writeFileSync(
      join(root, 'src', 'a', 'fresh.ts'),
      "import { y } from '../b/y';\nexport const fresh = y;\n",
    );
    runtime.refresh();

    const state = runtime.state;
    expect(state.proposals).toHaveLength(1);
    expect(state.proposals[0]?.active).toBe(true);
    const progress = state.activeProposal?.progress;
    expect(progress?.landed).toBeGreaterThanOrEqual(2); // 文件 + 那条已存在的依赖
    expect(progress?.pending).toBeLessThanOrEqual(1);
  });

  it('未激活时 activeProposal 为 null，但 proposals 里仍能看到摘要', () => {
    runtime.proposals.upsert(PROPOSAL, { activate: false });
    const state = runtime.state;
    expect(state.activeProposal).toBeNull();
    expect(state.proposals[0]?.id).toBe('p-cli');
    expect(state.proposals[0]?.active).toBe(false);
  });
});

/* ------------------------------------------------------------------ */
/* 2. CLI propose                                                      */
/* ------------------------------------------------------------------ */

describe('CLI propose', () => {
  it('离线落盘：预演有红灯但退出码仍为 0，且目标仓库零新增', async () => {
    const before = readdirSync(root).sort();
    const { code, text } = await captureStdout(() =>
      main(['propose', '--file', join(fileDir, 'proposal.json'), '--root', root], quietLogger),
    );

    expect(code).toBe(0);
    // 零门禁：预演里有红灯也照样 exit 0，只是把红灯打出来
    expect(text).toMatch(/预演新增红灯 [1-9]/);
    expect(text).toContain('crossLayerForbidden');
    expect(text).toContain('落地进度');
    expect(readdirSync(root).sort()).toEqual(before);
    expect(JSON.parse(readFileSync(proposalsFile(root), 'utf8'))).toHaveLength(1);
  });

  it('--json 默认输出机器可读的摘要（不含原始 evaluation）', async () => {
    const { code, text } = await captureStdout(() =>
      main(
        ['propose', '--file', join(fileDir, 'proposal.json'), '--root', root, '--json'],
        quietLogger,
      ),
    );
    expect(code).toBe(0);
    const payload = JSON.parse(text) as {
      proposal: { id: string };
      delta: { alertsRaised: { rule: string }[] };
      progress: { total: number };
      evaluation?: unknown;
    };
    expect(payload.proposal.id).toBe('p-cli');
    expect(payload.delta.alertsRaised[0]?.rule).toBe('crossLayerForbidden');
    expect(payload.progress.total).toBe(3);
    expect(payload.evaluation).toBeUndefined();

    const full = await captureStdout(() =>
      main(
        ['propose', '--file', join(fileDir, 'proposal.json'), '--root', root, '--json', '--full'],
        quietLogger,
      ),
    );
    expect(full.code).toBe(0);
    const legacy = JSON.parse(full.text) as {
      proposal: { id: string };
      evaluation: { delta: { alertsRaised: { rule: string }[] }; virtualSnapshot: unknown };
      progress: { total: number };
    };
    expect(legacy.proposal.id).toBe('p-cli');
    expect(legacy.evaluation.delta.alertsRaised[0]?.rule).toBe('crossLayerForbidden');
    expect(legacy.evaluation.virtualSnapshot).toBeDefined();
    expect(legacy.progress.total).toBe(3);
  });

  it('非法 JSON / 缺 --file 返回 2；带 UTF-8 BOM 的文件仍能解析', async () => {
    const broken = join(fileDir, 'broken.json');
    writeFileSync(broken, '{ not json');
    const first = await captureStdout(() =>
      main(['propose', '--file', broken, '--root', root], quietLogger),
    );
    expect(first.code).toBe(2);

    const second = await captureStdout(() => main(['propose', '--root', root], quietLogger));
    expect(second.code).toBe(2);

    // Windows 记事本/Set-Content 常见 BOM：必须当成编码前缀剥掉，不能判成 JSON 非法
    const bomFile = join(fileDir, 'bom.json');
    writeFileSync(bomFile, `\uFEFF${JSON.stringify({ ...PROPOSAL, id: 'p-bom' })}`);
    const third = await captureStdout(() =>
      main(['propose', '--file', bomFile, '--root', root, '--json'], quietLogger),
    );
    expect(third.code).toBe(0);
    expect((JSON.parse(third.text) as { proposal: { id: string } }).proposal.id).toBe('p-bom');
  });

  it('探测到同仓库服务时热推，服务端立刻是激活态', async () => {
    handle = await startServer({ runtime, port: 0, logger: silentLogger });
    const { code, text } = await captureStdout(() =>
      main(
        [
          'propose',
          '--file',
          join(fileDir, 'proposal.json'),
          '--root',
          root,
          '--url',
          handle?.url ?? '',
        ],
        quietLogger,
      ),
    );

    expect(code).toBe(0);
    expect(text).toContain('已激活预览');
    expect(runtime.proposals.activeIdOf()).toBe('p-cli');
  });
});

/* ------------------------------------------------------------------ */
/* 3. CLI export --proposal                                            */
/* ------------------------------------------------------------------ */

describe('CLI export --proposal', () => {
  it('--proposal <id> 导预演态（青色 planAdd + 红色违规边），none 只导真实代码', async () => {
    runtime.proposals.upsert(PROPOSAL, { activate: false });

    const preview = await captureStdout(() =>
      main(
        ['export', '--format', 'mmd', '--level', 'all', '--proposal', 'p-cli', '--root', root],
        quietLogger,
      ),
    );
    expect(preview.code).toBe(0);
    expect(preview.text).toContain(':::planAdd');
    expect(preview.text).toContain('-. "+plan" .->');
    expect(preview.text).toContain('== "✖ 违规" ==>');

    const plain = await captureStdout(() =>
      main(
        ['export', '--format', 'mmd', '--level', 'all', '--proposal', 'none', '--root', root],
        quietLogger,
      ),
    );
    expect(plain.code).toBe(0);
    expect(plain.text).not.toContain(':::planAdd');
    expect(plain.text).not.toContain('==>');
  });

  it('--proposal <不存在的 id> 返回 2', async () => {
    const { code } = await captureStdout(() =>
      main(['export', '--format', 'mmd', '--proposal', 'nope', '--root', root], quietLogger),
    );
    expect(code).toBe(2);
  });
});

/* ------------------------------------------------------------------ */
/* 4. MCP 链路                                                         */
/* ------------------------------------------------------------------ */

async function callTool(
  name: string,
  args: Record<string, unknown>,
  id = 1,
): Promise<Record<string, unknown>> {
  return (
    (await handleMcpRequest(
      { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } },
      runtime,
    )) ?? {}
  );
}

function firstText(response: Record<string, unknown>): string {
  const result = response['result'] as { content: { text: string }[] };
  return result.content[0]?.text ?? '';
}

describe('MCP · propose_changes → export_mermaid → clear_proposal', () => {
  it('落码前自检：预演红灯 + 新环 + 进度都能读到', async () => {
    const response = await callTool('propose_changes', {
      id: 'p-mcp',
      title: 'MCP 提案',
      actor: 'agent',
      ops: PROPOSAL.ops,
    });
    const payload = JSON.parse(firstText(response)) as {
      id: string;
      alertsRaised: string[];
      warnings: string[];
      progress: { total: number; landed: number };
      ops: Record<string, unknown>;
      delta: { alertsRaised: { rule: string }[] };
      virtualAlertsByRule: Record<string, number>;
      annotations: { fileStatus: Record<string, string> };
      evaluation?: unknown;
    };

    expect(payload.id).toBe('p-mcp');
    expect(payload.alertsRaised.some((line) => line.includes('crossLayerForbidden'))).toBe(true);
    expect(payload.delta.alertsRaised.some((alert) => alert.rule === 'crossLayerForbidden')).toBe(true);
    expect(payload.virtualAlertsByRule['crossLayerForbidden']).toBeGreaterThan(0);
    expect(payload.ops).toEqual(PROPOSAL.ops);
    expect(payload.annotations.fileStatus['src/a/fresh.ts']).toBe('plan-add');
    expect(payload.evaluation).toBeUndefined();
    expect(payload.warnings).toEqual([]);
    expect(payload.progress.total).toBe(3);
    expect(payload.progress.landed).toBe(0);
  });

  it('export_mermaid 默认吃激活预演；clear_proposal 后恢复真实代码', async () => {
    await callTool('propose_changes', { id: 'p-mcp', title: 'MCP 提案', ops: PROPOSAL.ops });

    const preview = firstText(await callTool('export_mermaid', { level: 'all' }));
    expect(preview).toContain(':::planAdd');
    expect(preview).toContain('== "✖ 违规" ==>');

    const cleared = JSON.parse(firstText(await callTool('clear_proposal', {}))) as { activeId: null };
    expect(cleared.activeId).toBeNull();

    const plain = firstText(await callTool('export_mermaid', { level: 'all' }));
    expect(plain).not.toContain(':::planAdd');
    expect(plain).not.toContain('==>');
  });

  it('mode=merge 增量合并；delete=true 连同方案一起删掉', async () => {
    await callTool('propose_changes', { id: 'p-mcp', title: 'MCP 提案', ops: PROPOSAL.ops });
    const merged = JSON.parse(
      firstText(
        await callTool('propose_changes', {
          id: 'p-mcp',
          title: 'MCP 提案',
          mode: 'merge',
          ops: { removeFiles: ['src/a/z.ts'] },
        }),
      ),
    ) as { progress: { total: number } };
    // 原来 3 条 + 1 条删除
    expect(merged.progress.total).toBe(4);

    const removed = JSON.parse(firstText(await callTool('clear_proposal', { id: 'p-mcp', delete: true }))) as {
      deleted: string;
      activeId: null;
    };
    expect(removed.deleted).toBe('p-mcp');
    expect(runtime.state.proposals).toEqual([]);
  });

  it('非法参数给 isError，且 stdout 仍只有合法 JSON-RPC 帧', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const chunks: string[] = [];
    output.on('data', (chunk: Buffer) => chunks.push(chunk.toString('utf8')));
    const done = serveMcp({ runtime, logger: silentLogger, input, output });

    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' })}\n`);
    input.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'propose_changes', arguments: { title: '缺 ops' } },
      })}\n`,
    );
    input.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'propose_changes', arguments: { title: 'x', ops: { removeFiles: ['../逃逸.ts'] } } },
      })}\n`,
    );
    input.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 4,
        method: 'tools/call',
        params: { name: 'export_mermaid', arguments: { proposal: 'nope' } },
      })}\n`,
    );
    input.end();

    await done;

    const lines = chunks
      .join('')
      .split('\n')
      .filter((line) => line.trim() !== '');
    expect(lines).toHaveLength(4);
    for (const line of lines) expect(() => JSON.parse(line)).not.toThrow();

    const frames = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    for (const id of [2, 3, 4]) {
      const frame = frames.find((item) => item['id'] === id);
      expect((frame?.['result'] as { isError?: boolean }).isError, `id=${id}`).toBe(true);
    }
  });
});
