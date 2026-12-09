import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { PassThrough } from 'node:stream';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { readJournalEntries } from '../../drivers/store/journal.js';
import { WorkspaceRuntime } from '../../session/workspace-session.js';
import { silentLogger } from '../../shared/log.js';
import { handleMcpRequest, summarizeState } from './handler.js';
import { serveMcp } from './serve.js';

let root = '';
let runtime: WorkspaceRuntime;

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'scada-mcp-'));
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'src', 'a.ts'), 'export const a = 1;\n');
  runtime = WorkspaceRuntime.create({ root, logger: silentLogger });
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

function callTool(name: string, args: Record<string, unknown>, id = 1): Record<string, unknown> {
  const response = handleMcpRequest(
    { jsonrpc: '2.0', id, method: 'tools/call', params: { name, arguments: args } },
    runtime,
  );
  return response ?? {};
}

function firstText(response: Record<string, unknown>): string {
  const result = response['result'] as { content: { text: string }[] };
  return result.content[0]?.text ?? '';
}

describe('MCP · JSON-RPC 分发（纯函数，不碰 stdout）', () => {
  it('initialize 返回协议版本与 serverInfo', () => {
    const response = handleMcpRequest({ jsonrpc: '2.0', id: 1, method: 'initialize' }, runtime);
    const result = response?.['result'] as Record<string, unknown>;
    expect(result['protocolVersion']).toBe('2024-11-05');
    expect((result['serverInfo'] as { name: string }).name).toBe('code-scada');
  });

  it('通知（无 id）不产生响应', () => {
    expect(handleMcpRequest({ jsonrpc: '2.0', method: 'notifications/initialized' }, runtime)).toBeNull();
  });

  it('tools/list 暴露两个工具', () => {
    const response = handleMcpRequest({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, runtime);
    const tools = (response?.['result'] as { tools: { name: string }[] }).tools;
    expect(tools.map((tool) => tool.name)).toEqual(['report_change', 'get_architecture_state']);
  });

  it('未知方法返回 -32601', () => {
    const response = handleMcpRequest({ jsonrpc: '2.0', id: 3, method: 'no/such' }, runtime);
    expect((response?.['error'] as { code: number }).code).toBe(-32601);
  });

  it('report_change 落盘并回传绑定的异变摘要', () => {
    // 注意：工具调用会先 refresh()，所以必须**写到磁盘**，只改内存会被下一次刷新冲掉。
    writeFileSync(join(root, 'src', 'b.ts'), 'export const b = 2;\n');

    const response = callTool('report_change', {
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

  it('report_change 缺参数时给 isError 而不是抛崩', () => {
    const response = callTool('report_change', { feature: '只有 feature' });
    const result = response['result'] as { isError?: boolean; content: { text: string }[] };
    expect(result.isError).toBe(true);
    expect(result.content[0]?.text).toContain('measures');
  });

  it('get_architecture_state 返回紧凑状态（不含整张快照）', () => {
    const response = callTool('get_architecture_state', {});
    const payload = JSON.parse(firstText(response)) as Record<string, unknown>;

    expect((payload['counts'] as { files: number }).files).toBe(1);
    expect(payload['git']).toMatchObject({ isRepository: false });
    expect(payload['baseline']).toEqual({ label: { kind: 'workspace' }, sha: null });
    // 紧凑：不应把 files[] / edges[] 原样塞进 MCP 上下文
    expect(JSON.stringify(payload)).not.toContain('topLevelDecls');
  });

  it('未知工具返回 -32602', () => {
    const response = callTool('no_such_tool', {});
    expect((response['error'] as { code: number }).code).toBe(-32602);
  });

  it('summarizeState 直接可用', () => {
    const summary = summarizeState(runtime.state);
    expect((summary['counts'] as { layers: number }).layers).toBeGreaterThan(0);
  });
});

describe('MCP · 长驻进程必须看到磁盘最新状态', () => {
  it('get_architecture_state 反映"启动之后"新建的文件', () => {
    const before = JSON.parse(firstText(callTool('get_architecture_state', {}))) as {
      counts: { files: number };
    };
    expect(before.counts.files).toBe(1);

    writeFileSync(join(root, 'src', 'b.ts'), 'export const b = 2;\n');

    const after = JSON.parse(firstText(callTool('get_architecture_state', {}))) as {
      counts: { files: number };
    };
    expect(after.counts.files).toBe(2);
  });

  it('report_change 绑定的是最新异变，不是启动那一刻的', () => {
    writeFileSync(join(root, 'src', 'c.ts'), 'export const c = 3;\n');
    const response = callTool('report_change', { feature: 'f', measures: 'm' });
    const payload = JSON.parse(firstText(response)) as { filesAdded: string[] };
    expect(payload.filesAdded).toContain('src/c.ts');
  });

  it('未知工具在刷新前就被拒，不会白扫一遍磁盘', () => {
    const response = callTool('no_such_tool', {});
    expect((response['error'] as { code: number }).code).toBe(-32602);
  });
});

describe('MCP · stdio 循环只用 JSON 帧', () => {
  it('每个输出行都是可解析的 JSON，通知不回帧', async () => {
    const input = new PassThrough();
    const output = new PassThrough();
    const chunks: string[] = [];
    output.on('data', (chunk: Buffer) => chunks.push(chunk.toString('utf8')));

    const done = serveMcp({ runtime, logger: silentLogger, input, output });

    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize' })}\n`);
    input.write(`${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' })}\n`);
    input.write(`${JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })}\n`);
    input.write('这不是 JSON\n');
    input.end();

    await done;

    const lines = chunks
      .join('')
      .split('\n')
      .filter((line) => line.trim() !== '');

    // initialize + tools/list + parse error = 3 帧；通知不回。
    expect(lines).toHaveLength(3);
    for (const line of lines) {
      expect(() => JSON.parse(line)).not.toThrow();
    }
    const parsed = lines.map((line) => JSON.parse(line) as Record<string, unknown>);
    expect(parsed.some((frame) => (frame['error'] as { code?: number } | undefined)?.code === -32700)).toBe(
      true,
    );
  });
});
