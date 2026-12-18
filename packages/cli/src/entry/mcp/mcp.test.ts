/**
 * MCP 层测试（Step M3.5 起 `handleMcpRequest` 为 async：`open_workspace` 要真的扫盘）。
 *
 * 覆盖四件事：
 * 1. JSON-RPC 分发本身（initialize / 通知 / 未知方法 / 未知工具）；
 * 2. 七个工具的真实行为（含拟修改、导出与实时活动）；
 * 3. **动态切仓**：空态 → 开 A → 开 B（Python + pythonPaths）→ 非法目录不拖垮当前仓；
 * 4. stdio 循环：每一行都必须是合法 JSON-RPC 帧，一个字杂音都不能有。
 */

import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { readJournalEntries } from '../../drivers/store/journal.js';
import { WorkspaceManager } from '../../session/workspace-manager.js';
import { WorkspaceRuntime } from '../../session/workspace-session.js';
import { silentLogger } from '../../shared/log.js';
import { handleMcpRequest, summarizeState } from './handler.js';
import { MCP_TOOLS } from './tools.js';
import { serveMcp } from './serve.js';
import { startServer } from '../http/server.js';

let root = '';
let pyRoot = '';
let stateDir = '';
let previousStateDir: string | undefined;
let runtime: WorkspaceRuntime;

beforeEach(() => {
  previousStateDir = process.env['CODE_SCADA_STATE_DIR'];
  stateDir = mkdtempSync(join(tmpdir(), 'scada-mcp-state-'));
  process.env['CODE_SCADA_STATE_DIR'] = stateDir;

  root = mkdtempSync(join(tmpdir(), 'scada-mcp-'));
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'src', 'a.ts'), 'export const a = 1;\n');
  runtime = WorkspaceRuntime.create({ root, logger: silentLogger });

  pyRoot = mkdtempSync(join(tmpdir(), 'scada-mcp-py-'));
  mkdirSync(join(pyRoot, 'src', 'pkg'), { recursive: true });
  writeFileSync(join(pyRoot, 'src', 'pkg', '__init__.py'), '');
  writeFileSync(join(pyRoot, 'src', 'pkg', 'mod.py'), 'def thing():\n    return 1\n');
  writeFileSync(
    join(pyRoot, 'src', 'app.py'),
    'from pkg.mod import thing\n\nprint(thing())\n',
  );
});

afterEach(() => {
  if (previousStateDir === undefined) delete process.env['CODE_SCADA_STATE_DIR'];
  else process.env['CODE_SCADA_STATE_DIR'] = previousStateDir;
  rmSync(stateDir, { recursive: true, force: true });
  rmSync(root, { recursive: true, force: true });
  rmSync(pyRoot, { recursive: true, force: true });
});

async function callTool(
  name: string,
  args: Record<string, unknown>,
  id = 1,
  target: WorkspaceRuntime | WorkspaceManager = runtime,
): Promise<Record<string, unknown>> {
  const response = await handleMcpRequest(
    { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } },
    target,
  );
  return response ?? {};
}

function firstText(response: Record<string, unknown>): string {
  const result = response['result'] as { content: { text: string }[] };
  return result.content[0]?.text ?? '';
}

function isErrorOf(response: Record<string, unknown>): boolean {
  const result = response['result'] as { isError?: boolean } | undefined;
  return result?.isError === true;
}

describe('MCP · JSON-RPC 分发', () => {
  it('initialize 返回协议版本与 serverInfo', async () => {
    const response = await handleMcpRequest(
      { jsonrpc: '2.0', id: 1, method: 'initialize' },
      runtime,
    );
    const result = response?.['result'] as Record<string, unknown>;
    expect(result['protocolVersion']).toBe('2024-11-05');
    expect((result['serverInfo'] as { name: string }).name).toBe('code-scada');
  });

  it('通知（无 id）不产生响应', async () => {
    expect(
      await handleMcpRequest({ jsonrpc: '2.0', method: 'notifications/initialized' }, runtime),
    ).toBeNull();
  });

  it('tools/list 暴露七个工具（含 open_workspace / report_activity）', async () => {
    const response = await handleMcpRequest({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, runtime);
    const tools = (response?.['result'] as { tools: { name: string }[] }).tools;
    expect(tools.map((tool) => tool.name)).toEqual([
      'report_change',
      'get_architecture_state',
      'export_mermaid',
      'propose_changes',
      'clear_proposal',
      'open_workspace',
      'report_activity',
    ]);
  });

  it('未知方法返回 -32601', async () => {
    const response = await handleMcpRequest(
      { jsonrpc: '2.0', id: 3, method: 'no/such' },
      runtime,
    );
    expect((response?.['error'] as { code: number }).code).toBe(-32601);
  });
});

describe('MCP · 既有工具（async 化后行为不变）', () => {
  it('report_change 落盘并回传绑定的异变摘要', async () => {
    writeFileSync(join(root, 'src', 'b.ts'), 'export const b = 2;\n');
    const response = await callTool('report_change', {
      feature: '加 b',
      measures: '新增 src/b.ts',
      actor: 'vitest',
    });
    const payload = JSON.parse(firstText(response)) as Record<string, unknown>;

    expect(payload['ok']).toBe(true);
    expect(String(payload['summary'])).toContain('新增 1 个文件');
    expect(payload['filesAdded']).toEqual(['src/b.ts']);
    expect(readJournalEntries(root)).toHaveLength(1);
  });

  it('report_change 缺参数时给 isError 而不是抛崩', async () => {
    const response = await callTool('report_change', { feature: '只有 feature' });
    expect(isErrorOf(response)).toBe(true);
    expect(firstText(response)).toContain('measures');
  });

  it('report_activity 无运行中服务时静默返回 ok:true + matchedTabs:[]，并署名为 MCP 会话', async () => {
    const manager = WorkspaceManager.create({
      logger: silentLogger,
      initialRuntime: runtime,
      recordRecent: false,
    });
    const response = await callTool(
      'report_activity',
      { file: 'src/a.ts', phase: 'editing' },
      7,
      manager,
    );
    const payload = JSON.parse(firstText(response)) as {
      ok: boolean;
      sessionId: string;
      matchedTabs: string[];
      conflicts: unknown[];
    };
    expect(payload.ok).toBe(true);
    expect(payload.sessionId).toBe(manager.sessionId);
    expect(payload.matchedTabs).toEqual([]);
    expect(payload.conflicts).toEqual([]);
  });

  it('report_activity 投送到同仓库运行中的 desktop 服务并返回 matchedTabs', async () => {
    const manager = WorkspaceManager.create({
      logger: silentLogger,
      initialRuntime: runtime,
      recordRecent: false,
    });
    const server = await startServer({
      manager,
      port: 0,
      logger: silentLogger,
      register: 'desktop',
    });
    try {
      const response = await callTool(
        'report_activity',
        { file: 'src/a.ts', phase: 'editing', actor: 'mcp-agent' },
        8,
        manager,
      );
      const payload = JSON.parse(firstText(response)) as {
        ok: boolean;
        sessionId: string;
        matchedTabs: string[];
        conflicts: unknown[];
      };
      expect(payload.ok).toBe(true);
      expect(payload.sessionId).toBe(manager.sessionId);
      expect(payload.matchedTabs).toEqual([manager.activeTabId]);
      expect(payload.conflicts).toEqual([]);

      const listed = (await (
        await fetch(`${server.url}/api/activity?tab=${encodeURIComponent(manager.activeTabId ?? '')}`)
      ).json()) as {
        leases: { sessionId: string; actor: string; file: string }[];
      };
      expect(listed.leases[0]).toMatchObject({
        sessionId: manager.sessionId,
        actor: 'mcp-agent',
        file: 'src/a.ts',
      });
    } finally {
      await server.close();
      manager.close();
    }
  });

  it('report_activity 支持无 file 的 stage + summary/test，schema 暴露新字段，非法 stage 返回 isError', async () => {
    const manager = WorkspaceManager.create({
      logger: silentLogger,
      initialRuntime: runtime,
      recordRecent: false,
    });
    const server = await startServer({
      manager,
      port: 0,
      logger: silentLogger,
      register: 'desktop',
    });
    try {
      const response = await callTool(
        'report_activity',
        {
          stage: 'thinking',
          summary: '确认包裹块颜色来源',
          targets: ['src/a.ts'],
          proposalId: 'p-color',
        },
        9,
        manager,
      );
      const payload = JSON.parse(firstText(response)) as { ok: boolean; matchedTabs: string[] };
      expect(payload.ok).toBe(true);
      expect(payload.matchedTabs).toEqual([manager.activeTabId]);
      await new Promise((resolve) => setTimeout(resolve, 180));
      const listed = (await (
        await fetch(`${server.url}/api/activity?tab=${encodeURIComponent(manager.activeTabId ?? '')}`)
      ).json()) as {
        leases: unknown[];
        work?: { stage?: string; summary?: string; file?: string | null; targets?: string[]; proposalId?: string }[];
      };
      expect(listed.leases).toEqual([]);
      expect(listed.work?.[0]).toMatchObject({
        stage: 'thinking',
        summary: '确认包裹块颜色来源',
        file: null,
        targets: ['src/a.ts'],
        proposalId: 'p-color',
      });

      const tools = await handleMcpRequest({ jsonrpc: '2.0', id: 10, method: 'tools/list' }, runtime);
      const tool = (tools?.['result'] as { tools: { name: string; inputSchema: { properties: Record<string, unknown>; required?: string[] } }[] }).tools.find(
        (item) => item.name === 'report_activity',
      );
      expect(tool?.inputSchema.properties['stage']).toBeDefined();
      expect(tool?.inputSchema.properties['summary']).toBeDefined();
      expect(tool?.inputSchema.properties['test']).toBeDefined();
      expect(tool?.inputSchema.properties['action']).toBeDefined();
      expect(tool?.inputSchema.required).toEqual([]);
      const bad = await callTool('report_activity', { stage: 'dance' }, 11, manager);
      expect(isErrorOf(bad)).toBe(true);
    } finally {
      await server.close();
      manager.close();
    }
  });

  it('get_architecture_state 同时给出存量告警分项与诊断', async () => {
    const payload = JSON.parse(
      firstText(await callTool('get_architecture_state', {})),
    ) as {
      counts: { files: number; alertsRed: number; alertsByRule: Record<string, number> };
      diagnostics: string[];
    };

    expect(payload.counts.files).toBe(1);
    expect(payload.counts.alertsRed).toBe(0);
    // 干净仓：{} 而不是缺字段——"没告诉你有多少"是上一版的坑
    expect(payload.counts.alertsByRule).toEqual({});
    expect(payload.diagnostics).toEqual([]);
    expect(JSON.stringify(payload)).not.toContain('topLevelDecls');
  });

  it('未知工具返回 -32602；summarizeState 仍可直接调用', async () => {
    const response = await callTool('no_such_tool', {});
    expect((response['error'] as { code: number }).code).toBe(-32602);

    const summary = summarizeState(runtime.state);
    expect((summary['counts'] as { layers: number }).layers).toBeGreaterThan(0);
    expect(summary['proposalCount']).toBe(0);
    expect(summary['activeProposalId']).toBeNull();
  });

  it('export_mermaid 返回纯 .mmd；拟修改两件套仍可用', async () => {
    const text = firstText(await callTool('export_mermaid', { level: 'L1' }));
    expect(text).toContain('flowchart LR');

    const created = JSON.parse(
      firstText(
        await callTool('propose_changes', {
          id: 'p-a',
          title: '加文件',
          ops: { addFiles: [{ path: 'src/new.ts' }] },
        }),
      ),
    ) as { id: string; progress: { total: number } };
    expect(created.id).toBe('p-a');
    expect(created.progress.total).toBe(1);

    const cleared = JSON.parse(firstText(await callTool('clear_proposal', {}))) as {
      activeId: null;
    };
    expect(cleared.activeId).toBeNull();
  });
});

describe('MCP · open_workspace 动态切仓', () => {
  async function emptyManager(): Promise<WorkspaceManager> {
    return WorkspaceManager.create({ logger: silentLogger, initialRuntime: null });
  }

  it('空态下调其它工具 → isError 并指路 open_workspace', async () => {
    const manager = await emptyManager();
    const response = await callTool('get_architecture_state', {}, 1, manager);
    expect(isErrorOf(response)).toBe(true);
    expect(firstText(response)).toContain('尚未打开工作区');
    expect(firstText(response)).toContain('open_workspace');
  });

  it('空态 → 开 A（TS）→ 开 B（Python + pythonPaths）→ 非法目录不拖垮 B', async () => {
    const manager = await emptyManager();

    const openedA = JSON.parse(
      firstText(await callTool('open_workspace', { root }, 2, manager)),
    ) as { root: string; diagnostics: string[]; counts: { alertsByRule: Record<string, number> } };
    expect(openedA.root).toBe(root);
    expect(Array.isArray(openedA.diagnostics)).toBe(true);
    expect(openedA.counts.alertsByRule).toEqual({});
    expect(manager.current?.root).toBe(root);

    const openedB = JSON.parse(
      firstText(
        await callTool(
          'open_workspace',
          { root: pyRoot, projectType: 'python', pythonPaths: ['src'] },
          3,
          manager,
        ),
      ),
    ) as { root: string; counts: { files: number }; sampling: { languages: string[] } };
    expect(openedB.root).toBe(pyRoot);
    expect(openedB.counts.files).toBe(3);
    expect(openedB.sampling.languages).toContain('python');

    const mermaid = firstText(await callTool('export_mermaid', { level: 'all' }, 4, manager));
    expect(mermaid).toContain('src/app.py');

    const bad = await callTool('open_workspace', { root: join(root, 'missing-dir') }, 5, manager);
    expect(isErrorOf(bad)).toBe(true);
    expect(firstText(bad)).toContain('不存在');
    // 旧仓必须还活着
    expect(manager.current?.root).toBe(pyRoot);
    const stillB = JSON.parse(
      firstText(await callTool('get_architecture_state', {}, 6, manager)),
    ) as { root: string };
    expect(stillB.root).toBe(pyRoot);
  });
});

describe('MCP · stdio 循环只用 JSON 帧', () => {
  it('initialize → open_workspace → get_architecture_state 每行都可解析', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const chunks: string[] = [];
    output.on('data', (chunk: Buffer) => chunks.push(chunk.toString('utf8')));

    const manager = WorkspaceManager.create({ logger: silentLogger, initialRuntime: null });
    const done = serveMcp({ manager, logger: silentLogger, input, output });

    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' })}\n`);
    input.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
    input.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 2,
        method: 'tools/call',
        params: { name: 'open_workspace', arguments: { root } },
      })}\n`,
    );
    input.write(
      `${JSON.stringify({
        jsonrpc: '2.0',
        id: 3,
        method: 'tools/call',
        params: { name: 'get_architecture_state', arguments: {} },
      })}\n`,
    );
    input.write('这不是 JSON\n');
    input.end();

    await done;

    const lines = chunks
      .join('')
      .split('\n')
      .filter((line) => line.trim() !== '');

    // initialize + open_workspace + get_architecture_state + parse error = 4 帧；通知不回。
    expect(lines).toHaveLength(4);
    for (const line of lines) expect(() => JSON.parse(line)).not.toThrow();

    const frames = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(frames.some((frame) => (frame['error'] as { code?: number } | undefined)?.code === -32700)).toBe(
      true,
    );
    const openedFrame = frames.find((frame) => frame['id'] === 2);
    expect((openedFrame?.['result'] as { isError?: boolean }).isError).toBeUndefined();
  });

  it('工具清单稳定（schema 数量 = 工具数量）', () => {
    expect(MCP_TOOLS).toHaveLength(7);
    for (const tool of MCP_TOOLS) {
      expect(tool.inputSchema.type).toBe('object');
    }
  });
});
