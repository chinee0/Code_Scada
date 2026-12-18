import { execSync, spawn } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, rmdirSync, symlinkSync, unlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { Server } from 'node:http';
import { createServer as createTcpServer } from 'node:net';
import type { AddressInfo, Socket } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';

const here = dirname(fileURLToPath(import.meta.url));
const repoRoot = resolve(here, '../../../..');
const hookPath = resolve(repoRoot, 'packages/cli/dist/entry/hook-emit.js');

let root = '';
let stateDir = '';
let previousStateDir: string | undefined;
let captureServer: Server | null = null;
let serverUrl = '';
let requests: Record<string, unknown>[] = [];
let filePath = '';

async function closeCapture(): Promise<void> {
  const server = captureServer;
  captureServer = null;
  if (server === null) return;
  await new Promise<void>((resolvePromise) => {
    server.close(() => resolvePromise());
    server.closeAllConnections?.();
  });
}

async function startCapture(): Promise<void> {
  requests = [];
  captureServer = createServer((req, res) => {
    let body = '';
    req.on('data', (chunk: unknown) => {
      body += String(chunk);
    });
    req.on('end', () => {
      try {
        requests.push(JSON.parse(body) as Record<string, unknown>);
      } catch {
        requests.push({ badBody: body });
      }
      res.writeHead(200, { 'content-type': 'application/json' });
      res.end('{"matchedTabs":["tab-a"],"conflicts":[]}');
    });
  });
  await new Promise<void>((resolvePromise) => {
    captureServer?.listen(0, '127.0.0.1', () => resolvePromise());
  });
  const address = captureServer.address() as AddressInfo;
  serverUrl = `http://127.0.0.1:${address.port}`;
}

function writeActive(url: string, readonly = false): void {
  const port = Number(new URL(url).port);
  writeFileSync(
    join(stateDir, 'active-servers.json'),
    JSON.stringify(
      [
        {
          id: 'srv-1',
          pid: process.pid,
          url,
          port,
          host: '127.0.0.1',
          kind: 'desktop',
          localRoot: root,
          startedAt: new Date().toISOString(),
          updatedAt: new Date().toISOString(),
          readonly,
          tabs: [
            {
              tabId: 'tab-a',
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
}

function runScript(
  scriptPath: string,
  args: readonly string[],
  stdin = '',
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ status: number | null; elapsedMs: number; stdout: string; stderr: string }> {
  return new Promise((resolvePromise) => {
    const started = performance.now();
    const child = spawn(process.execPath, [scriptPath, ...args], {
      cwd: repoRoot,
      env,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      child.kill();
    }, 5000);
    const finish = (status: number | null): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolvePromise({
        status,
        elapsedMs: performance.now() - started,
        stdout,
        stderr,
      });
    };
    child.stdout.on('data', (chunk: unknown) => {
      stdout += String(chunk);
    });
    child.stderr.on('data', (chunk: unknown) => {
      stderr += String(chunk);
    });
    child.on('error', () => finish(null));
    child.on('close', (code) => finish(code));
    if (stdin !== '') child.stdin.write(stdin);
    child.stdin.end();
  });
}

function runHook(
  args: readonly string[],
  stdin = '',
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ status: number | null; elapsedMs: number; stdout: string; stderr: string }> {
  return runScript(hookPath, args, stdin, env);
}

beforeAll(() => {
  if (!existsSync(hookPath)) {
    execSync('pnpm --filter @code-scada/cli build', { cwd: repoRoot, stdio: 'ignore' });
  }
});

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'scada-hook-repo-'));
  mkdirSync(join(root, 'src'), { recursive: true });
  filePath = join(root, 'src', 'a.ts');
  writeFileSync(filePath, 'export const a = 1;\n');
  stateDir = mkdtempSync(join(tmpdir(), 'scada-hook-state-'));
  previousStateDir = process.env['CODE_SCADA_STATE_DIR'];
  process.env['CODE_SCADA_STATE_DIR'] = stateDir;
  await startCapture();
});

afterEach(async () => {
  await closeCapture();
  if (previousStateDir === undefined) delete process.env['CODE_SCADA_STATE_DIR'];
  else process.env['CODE_SCADA_STATE_DIR'] = previousStateDir;
  rmSync(root, { recursive: true, force: true });
  rmSync(stateDir, { recursive: true, force: true });
});

describe('hook-emit · 零重依赖红线', () => {
  it('源码只 import Node 内置模块，0 处 core/typescript/ws/业务模块依赖，且首行 shebang', () => {
    const source = readFileSync(join(here, 'hook-emit.ts'), 'utf8');
    expect(source.startsWith('#!/usr/bin/env node')).toBe(true);
    const specs = [...source.matchAll(/(?:from\s+|import\s*\(\s*)['"]([^'"]+)['"]/g)].map(
      (match) => match[1],
    );
    expect(specs.length).toBeGreaterThan(0);
    const allowed = new Set(['node:fs', 'node:os', 'node:path', 'node:http']);
    for (const spec of specs) expect(allowed.has(spec ?? '')).toBe(true);
    expect(source).not.toMatch(
      /@code-scada\/core|from\s+['"]typescript['"]|from\s+['"]ws['"]|from\s+['"]\.\.?\//,
    );
  });
});

describe('hook-emit · 软链入口真身核验', () => {
  it('通过符号链接入口启动时 isDirectRun 仍判定为直跑并 POST', async () => {
    writeActive(serverUrl);
    const linkPath = join(root, 'hook-link');
    let fileLink = false;
    try {
      // 普通文件 symlink 在无管理员权限的 Windows 上会 EPERM；目录 junction 不需要权限，
      // 且同样造成 process.argv[1]（链接路径）与 import.meta.url（真身路径）不一致。
      try {
        symlinkSync(hookPath, linkPath);
        fileLink = true;
      } catch (error) {
        if (process.platform !== 'win32') throw error;
        symlinkSync(dirname(hookPath), linkPath, 'junction');
      }
      const entry = fileLink ? linkPath : join(linkPath, 'hook-emit.js');
      const result = await runScript(entry, [
        '--file',
        filePath,
        '--phase',
        'editing',
        '--session',
        'link-s1',
        '--actor',
        'agent-link',
      ]);
      expect(result.status).toBe(0);
      expect(requests).toHaveLength(1);
      expect(requests[0]).toMatchObject({
        sessionId: 'link-s1',
        actor: 'agent-link',
        file: filePath,
        phase: 'editing',
      });
    } finally {
      if (fileLink || process.platform !== 'win32') {
        if (existsSync(linkPath) || process.platform === 'win32') {
          try {
            unlinkSync(linkPath);
          } catch {
            // 已清理或创建失败
          }
        }
      } else {
        try {
          rmdirSync(linkPath);
        } catch {
          // 创建失败或已清理
        }
      }
    }
  });
});

describe('hook-emit · CLI 参数与 stdin JSON 模式', () => {
  it('CLI 参数模式命中匹配服务并 POST /api/activity', async () => {
    writeActive(serverUrl);
    const result = await runHook([
      '--file',
      filePath,
      '--phase',
      'saved',
      '--session',
      'hook-s1',
      '--actor',
      'agent-h',
      '--kind',
      'agent',
      '--root',
      root,
      '--tool',
      'Edit',
    ]);
    expect(result.status).toBe(0);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      sessionId: 'hook-s1',
      actor: 'agent-h',
      kind: 'agent',
      file: filePath,
      phase: 'saved',
      tool: 'Edit',
    });
  });

  it('测试文件写入自动推断 stage=writing-test；显式 --stage/--summary 原样透传', async () => {
    writeActive(serverUrl);
    const testFile = join(root, 'src', 'a.test.ts');
    const testWrite = await runHook([
      '--file',
      testFile,
      '--phase',
      'editing',
      '--session',
      'hook-test',
      '--root',
      root,
    ]);
    expect(testWrite.status).toBe(0);
    expect(requests[0]).toMatchObject({
      file: testFile,
      phase: 'editing',
      stage: 'writing-test',
    });
    expect(String(requests[0]?.['summary'])).toContain('a.test.ts');

    const thinking = await runHook([
      '--file',
      filePath,
      '--phase',
      'saved',
      '--stage',
      'thinking',
      '--summary',
      '确认根画框为何被包裹',
      '--session',
      'hook-think',
      '--root',
      root,
    ]);
    expect(thinking.status).toBe(0);
    expect(requests[1]).toMatchObject({
      stage: 'thinking',
      summary: '确认根画框为何被包裹',
      file: filePath,
    });
  });

  it('读/搜 Hook 默认关闭；reads 开关上报 reading 动作；commands 开关上报安全摘要与 ok/error', async () => {
    writeActive(serverUrl);
    const readPre = JSON.stringify({
      session_id: 'read-sess',
      tool_name: 'Read',
      tool_use_id: 'read-1',
      hook_event_name: 'PreToolUse',
      tool_input: { file_path: filePath },
      cwd: root,
    });
    await runHook([], readPre, { ...process.env, CODE_SCADA_HOOK_ACTIONS: 'writes' });
    expect(requests).toHaveLength(0);
    const readEnv = { ...process.env, CODE_SCADA_HOOK_ACTIONS: 'reads' };
    await runHook([], readPre, readEnv);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      stage: 'reading',
      action: { id: 'read-1', tool: 'Read', status: 'running', target: filePath },
    });
    expect(requests[0]?.['file']).toBeUndefined();
    expect(requests[0]?.['phase']).toBeUndefined();
    const readPost = JSON.stringify({
      session_id: 'read-sess',
      tool_name: 'Read',
      tool_use_id: 'read-1',
      hook_event_name: 'PostToolUse',
      tool_input: { file_path: filePath },
      tool_response: {},
      cwd: root,
    });
    await runHook([], readPost, readEnv);
    expect(requests[1]).toMatchObject({
      stage: 'reading',
      action: { id: 'read-1', tool: 'Read', status: 'ok', target: filePath },
    });

    requests.length = 0;
    const shellEnv = { ...process.env, CODE_SCADA_HOOK_ACTIONS: 'commands' };
    const command = `TOKEN=secret Authorization="Bearer x" pnpm --filter @scope/web test --run`;
    const shellPre = JSON.stringify({
      session_id: 'shell-sess',
      tool_name: 'Bash',
      tool_use_id: 'cmd-1',
      hook_event_name: 'PreToolUse',
      tool_input: { command },
      cwd: root,
    });
    await runHook([], shellPre, shellEnv);
    expect(requests[0]).toMatchObject({
      stage: 'running-test',
      action: { id: 'cmd-1', tool: 'Bash', status: 'running', commandSummary: 'pnpm test' },
    });
    expect(JSON.stringify(requests)).not.toContain('TOKEN=secret');
    expect(JSON.stringify(requests)).not.toContain('Bearer');
    expect(JSON.stringify(requests)).not.toContain('@scope');
    const shellPost = JSON.stringify({
      session_id: 'shell-sess',
      tool_name: 'Bash',
      tool_use_id: 'cmd-1',
      hook_event_name: 'PostToolUse',
      tool_input: { command },
      tool_response: { exit_code: 1, durationMs: 321 },
      cwd: root,
    });
    await runHook([], shellPost, shellEnv);
    expect(requests[1]).toMatchObject({
      stage: 'running-test',
      action: {
        id: 'cmd-1',
        tool: 'Bash',
        status: 'error',
        commandSummary: 'pnpm test',
        durationMs: 321,
      },
    });
  });

  it('stdin JSON：PreToolUse + edit_file 命中 editing；PostToolUse + write_file 命中 saved', async () => {
    writeActive(serverUrl);
    const pre = JSON.stringify({
      session_id: 'stdin-sess',
      tool_name: 'edit_file',
      hook_event_name: 'PreToolUse',
      tool_input: { file_path: filePath },
    });
    const first = await runHook([], pre);
    expect(first.status).toBe(0);
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({
      sessionId: 'stdin-sess',
      tool: 'edit_file',
      file: filePath,
      phase: 'editing',
    });

    const post = JSON.stringify({
      sessionId: 'stdin-sess-2',
      toolName: 'write_file',
      event: 'PostToolUse',
      arguments: { filePath },
    });
    const second = await runHook([], post);
    expect(second.status).toBe(0);
    expect(requests).toHaveLength(2);
    expect(requests[1]).toMatchObject({
      sessionId: 'stdin-sess-2',
      tool: 'write_file',
      phase: 'saved',
    });
  });

  it('stdin JSON：read_file 读工具直接跳过 0 网络请求并 exit 0', async () => {
    writeActive(serverUrl);
    const read = JSON.stringify({
      session_id: 'reader',
      tool_name: 'read_file',
      hook_event_name: 'PreToolUse',
      tool_input: { file_path: filePath },
    });
    const result = await runHook([], read);
    expect(result.status).toBe(0);
    expect(requests).toHaveLength(0);
  });
});

describe('hook-emit · 绝对不阻塞编辑', () => {
  it('挂起黑洞 TCP 服务：硬超时中断并 exit 0', async () => {
    const sockets = new Set<Socket>();
    const blackhole = createTcpServer((socket) => {
      sockets.add(socket);
      socket.on('close', () => sockets.delete(socket));
    });
    await new Promise<void>((resolvePromise) => {
      blackhole.listen(0, '127.0.0.1', () => resolvePromise());
    });
    const port = (blackhole.address() as AddressInfo).port;
    try {
      writeActive(`http://127.0.0.1:${port}`);
      const result = await runHook([
        '--file',
        filePath,
        '--phase',
        'editing',
        '--session',
        'hang-s',
        '--actor',
        'a',
      ]);
      expect(result.status).toBe(0);
      expect(result.elapsedMs).toBeLessThan(1500);
      expect(requests).toHaveLength(0);
    } finally {
      for (const socket of sockets) socket.destroy();
      await new Promise<void>((resolvePromise) => {
        blackhole.close(() => resolvePromise());
      });
    }
  });

  it('服务未起 / 坏 active-servers JSON / 坏 stdin JSON / 只读服务：全部 exit 0 且 0 请求', async () => {
    const missing = await runHook(['--file', filePath, '--phase', 'editing']);
    expect(missing.status).toBe(0);
    expect(requests).toHaveLength(0);

    writeFileSync(join(stateDir, 'active-servers.json'), '{ bad json', 'utf8');
    const badFile = await runHook(['--file', filePath, '--phase', 'editing']);
    expect(badFile.status).toBe(0);
    expect(requests).toHaveLength(0);

    writeActive(serverUrl);
    const badStdin = await runHook([], '{ bad stdin');
    expect(badStdin.status).toBe(0);
    expect(requests).toHaveLength(0);

    writeActive(serverUrl, true);
    const readonly = await runHook(['--file', filePath, '--phase', 'editing']);
    expect(readonly.status).toBe(0);
    expect(requests).toHaveLength(0);
  });
});
