#!/usr/bin/env node
/** 极薄 Hook（v0.9-A）：只依赖 node:fs/os/path/http，零外部依赖、不走重 CLI；异常/超时一律静默 exit 0。 */
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { request } from 'node:http';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
export type HookPhase = 'editing' | 'saved' | 'idle';
export interface HookActionInput {
  readonly id?: string; readonly tool?: string; readonly status: 'running' | 'ok' | 'error' | 'unknown';
  readonly target?: string; readonly commandSummary?: string; readonly durationMs?: number;
}
export interface HookEmitInput {
  readonly file?: string | undefined;
  readonly routeFile?: string | undefined;
  readonly phase?: HookPhase | undefined; readonly sessionId?: string | undefined; readonly actor?: string | undefined;
  readonly kind?: 'agent' | 'human' | undefined; readonly root?: string | undefined; readonly tool?: string | undefined; readonly ttlMs?: number | undefined;
  readonly stage?: string | undefined; readonly summary?: string | undefined;
  readonly action?: HookActionInput | undefined;
}
export interface HookEmitOptions { readonly env?: NodeJS.ProcessEnv | undefined; readonly timeoutMs?: number | undefined; }
type Flags = Record<string, string | boolean>;
const WRITE_TOOL = /(edit|write|patch|create|replace|str_replace|multiedit)/i;
const READ_TOOL = /(read|grep|glob|search|list|find|view|open)/i;
const SHELL_TOOL = /(bash|shell|exec|command|terminal)/i;
const TEST_FILE = /(?:^|[\\/])(?:__tests__|tests?|spec)(?:[\\/]|$)|\.(?:test|spec)\.[cm]?[jt]sx?$|(?:^|[\\/])test_[^\\/]+\.py$|_test\.py$/i;
const TEST_COMMAND = /(^|[\s;&|])(?:pnpm|npm|yarn|bun|npx)\b.*\b(?:test|vitest|jest)\b|\b(?:pytest|py\.test|vitest|jest|mocha|playwright\s+test|go\s+test|cargo\s+test)\b/i;
const WORK_STAGES: ReadonlySet<string> = new Set(['thinking', 'planning', 'reading', 'coding', 'running', 'writing-test', 'running-test', 'verifying', 'blocked', 'done']);
const FILE_KEYS = ['file_path', 'filePath', 'path', 'Path', 'TargetFile', 'target_file'];
const READ_TARGET_KEYS = ['file_path', 'filePath', 'path', 'Path', 'directory', 'dir'];
const COMMAND_KEYS = ['command', 'cmd', 'script'];
const ACTION_ID_KEYS = ['tool_use_id', 'toolUseId', 'tool_call_id', 'call_id', 'invocationId'];
const VALUE_FLAGS = new Set(['--filter', '-F', '--dir', '-C', '--cwd', '--prefix', '--config', '--reporter', '--project', '--output', '--root', '--workspace', '--scope', '--env-file', '--require', '--loader', '--import', '--testNamePattern', '-t', '-g', '--grep', '--header', '-H', '--data', '--data-raw', '-d', '--request', '-X', '--user', '-u', '--cookie', '-b', '--url', '--form', '--env', '-e']);
const SAFE_WORD = /^[A-Za-z][A-Za-z0-9_-]*$/;

/**
 * 非测试/测试命令安全摘要：剥离前置 KEY=VAL，只保留可执行程序 + 首个非 flag 子命令；
 * flag 及其值、URL、凭据、路径参数全部丢弃。仅用于展示，不保存原始命令。
 */
export function safeCommandSummary(raw: string): string | null {
  const tokens: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  let escaped = false;
  const chars = [...raw];
  for (let charIndex = 0; charIndex < chars.length; charIndex += 1) {
    const char = chars[charIndex]!;
    if (escaped) { current += char; escaped = false; continue; }
    if (quote !== null) {
      if (char === '\\' && quote === '"' && ['"', '\\'].includes(chars[charIndex + 1] ?? '')) {
        current += chars[charIndex + 1] ?? '';
        charIndex += 1;
        continue;
      }
      if (char === quote) quote = null;
      else current += char;
      continue;
    }
    if (char === '\\') { escaped = true; continue; }
    if (char === '"' || char === "'") { quote = char; continue; }
    if (/\s/.test(char)) {
      if (current !== '') { tokens.push(current); current = ''; }
      continue;
    }
    current += char;
  }
  if (current !== '') tokens.push(current);
  let index = 0;
  while (index < tokens.length && /^[A-Za-z_][A-Za-z0-9_]*=/.test(tokens[index] ?? '')) index += 1;
  const executableRaw = tokens[index];
  if (executableRaw === undefined) return null;
  const base = executableRaw.replace(/\\/g, '/').split('/').at(-1) ?? '';
  const executable = base.replace(/\.(exe|cmd|bat)$/i, '');
  if (!/^[A-Za-z0-9._-]+$/.test(executable)) return null;
  index += 1;
  for (; index < tokens.length; index += 1) {
    const token = tokens[index] ?? '';
    if (token === '--') break;
    if (token.startsWith('-')) {
      if (!token.includes('=') && VALUE_FLAGS.has(token)) index += 1;
      continue;
    }
    if (!SAFE_WORD.test(token)) return executable;
    return `${executable} ${token}`;
  }
  return executable;
}

function actionScopes(env: NodeJS.ProcessEnv): ReadonlySet<string> {
  const raw = env['CODE_SCADA_HOOK_ACTIONS']?.trim().toLowerCase() ?? '';
  if (raw === '' || raw === 'writes') return new Set(['writes']);
  if (raw === 'all') return new Set(['writes', 'reads', 'commands']);
  return new Set(raw.split(/[\s,]+/).filter((item) => item !== ''));
}
const stateDir = (env: NodeJS.ProcessEnv): string => { const explicit = env['CODE_SCADA_STATE_DIR']; if (explicit !== undefined && explicit.trim() !== '') return resolve(explicit); const base = process.platform === 'win32' ? (env['LOCALAPPDATA'] ?? join(homedir(), '.cache')) : (env['XDG_CACHE_HOME'] ?? join(homedir(), '.cache')); return join(base, 'code-scada'); };
const norm = (path: string): string => { const p = resolve(path).replace(/\\/g, '/').replace(/\/+$/, ''); return process.platform === 'win32' ? p.toLowerCase() : p; };
const inside = (root: string, file: string): boolean => { const base = norm(root); const target = norm(file); return target === base || target.startsWith(`${base}/`); };
function rootsOf(record: Record<string, unknown>): string[] {
  const roots: string[] = [];
  if (typeof record['localRoot'] === 'string') roots.push(record['localRoot']);
  for (const tab of Array.isArray(record['tabs']) ? record['tabs'] : []) {
    if (tab !== null && typeof tab === 'object') { const root = (tab as Record<string, unknown>)['localRoot']; if (typeof root === 'string') roots.push(root); }
  }
  return roots.filter((root) => root.trim() !== '');
}
/** 从文件所在目录向上找 `.git`，解析链接 worktree 的 commondir；全异常容错。 */
export function findGitCommonDir(filePath: string): string | null {
  try {
    const start = resolve(filePath);
    let dir = dirname(start);
    try { if (statSync(start).isDirectory()) dir = start; } catch { /* 目标文件尚未落盘时从父目录向上找 */ }
    for (let depth = 0; depth < 16; depth += 1) {
      const dot = join(dir, '.git');
      if (existsSync(dot)) {
        const stats = statSync(dot);
        if (stats.isDirectory()) return norm(dot);
        if (!stats.isFile()) return null;
        const match = /^gitdir:\s*(.+)$/m.exec(readFileSync(dot, 'utf8'));
        if (match === null) return null;
        const gitDir = resolve(dir, (match[1] ?? '').trim());
        const common = join(gitDir, 'commondir');
        return existsSync(common) ? norm(resolve(gitDir, readFileSync(common, 'utf8').trim())) : norm(gitDir);
      }
      const parent = dirname(dir);
      if (parent === dir) return null;
      dir = parent;
    }
  } catch { /* 异常静默：发现失败等同未命中 */ }
  return null;
}
function commonDirsOf(record: Record<string, unknown>): string[] {
  const dirs: string[] = [];
  const push = (value: unknown): void => { if (typeof value === 'string' && value.trim() !== '') dirs.push(norm(value)); };
  push(record['gitCommonDir']);
  for (const tab of Array.isArray(record['tabs']) ? record['tabs'] : []) {
    if (tab !== null && typeof tab === 'object') push((tab as Record<string, unknown>)['gitCommonDir']);
  }
  return dirs;
}
function targetUrls(file: string, env: NodeJS.ProcessEnv): string[] {
  try {
    const parsed: unknown = JSON.parse(readFileSync(join(stateDir(env), 'active-servers.json'), 'utf8'));
    if (!Array.isArray(parsed)) return [];
    const urls = new Set<string>();
    const fileCommonDir = findGitCommonDir(file);
    for (const item of parsed) {
      if (item === null || typeof item !== 'object' || Array.isArray(item)) continue;
      const record = item as Record<string, unknown>;
      if (record['readonly'] === true) continue;
      const url = record['url'];
      if (typeof url !== 'string' || !/^http:\/\//i.test(url)) continue;
      const commonHit = fileCommonDir !== null && commonDirsOf(record).includes(fileCommonDir);
      if (!rootsOf(record).some((root) => inside(root, file)) && !commonHit) continue;
      urls.add(url.replace(/\/+$/, ''));
    }
    return [...urls];
  } catch { return []; }
}
function postOne(url: string, body: string, timeoutMs: number): Promise<void> {
  return new Promise((resolvePromise) => {
    let done = false; let timer: ReturnType<typeof setTimeout> | null = null;
    const finish = (): void => { if (done) return; done = true; if (timer !== null) clearTimeout(timer); resolvePromise(); };
    let req: ReturnType<typeof request>;
    try { req = request(url, { method: 'POST', headers: { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) } }); } catch { finish(); return; }
    timer = setTimeout(() => { finish(); req.destroy(); }, timeoutMs);
    req.on('response', (res) => { res.destroy(); finish(); });
    req.on('error', finish);
    req.end(body);
  });
}
/** 进程内可测/可基准函数：未匹配服务或文件为空 → 零网络请求直接返回。 */
export async function emitActivityOnce(input: HookEmitInput, options: HookEmitOptions = {}): Promise<number> {
  try {
    const env = options.env ?? process.env;
    const fileInput = typeof input.file === 'string' && input.file.trim() !== '' ? input.file : null;
    const routeInput = input.routeFile ?? fileInput ?? input.root;
    if (routeInput === undefined || routeInput.trim() === '') return 0;
    const routePath = isAbsolute(routeInput) ? resolve(routeInput) : resolve(input.root ?? process.cwd(), routeInput);
    const absFile = fileInput === null ? null : isAbsolute(fileInput) ? resolve(fileInput) : resolve(input.root ?? process.cwd(), fileInput);
    const targets = targetUrls(routePath, env);
    if (targets.length === 0) return 0;
    const rawTimeout = options.timeoutMs ?? 150; const timeoutMs = Number.isFinite(rawTimeout) && rawTimeout > 0 ? rawTimeout : 150;
    const kind = input.kind ?? 'agent';
    const phase = input.phase ?? 'editing';
    let stage = input.stage !== undefined && WORK_STAGES.has(input.stage) ? input.stage : undefined;
    let summary = input.summary;
    if (stage === undefined && absFile !== null && phase !== 'idle' && TEST_FILE.test(absFile)) {
      stage = 'writing-test';
      const baseName = absFile.replace(/\\/g, '/').split('/').at(-1) ?? absFile;
      summary = summary ?? `${phase === 'saved' ? '已保存' : '正在写'}测试文件 ${baseName}`;
    }
    const payload: Record<string, unknown> = { sessionId: input.sessionId?.trim() || `hook-${process.ppid}`, actor: input.actor?.trim() || (kind === 'human' ? 'human' : 'agent'), kind };
    if (absFile !== null) { payload['file'] = absFile; payload['phase'] = phase; }
    else if (input.root !== undefined && input.root.trim() !== '') payload['root'] = resolve(input.root);
    if (stage !== undefined) payload['stage'] = stage;
    if (summary !== undefined && summary.trim() !== '') payload['summary'] = summary;
    if (input.tool !== undefined && input.tool !== '') payload['tool'] = input.tool;
    if (input.ttlMs !== undefined && Number.isFinite(input.ttlMs) && input.ttlMs > 0) payload['ttlMs'] = input.ttlMs;
    if (input.action !== undefined) {
      const action: Record<string, unknown> = { status: input.action.status };
      for (const key of ['id', 'tool', 'target', 'commandSummary', 'durationMs'] as const) {
        const value = input.action[key];
        if (value !== undefined && value !== '') action[key] = value;
      }
      payload['action'] = action;
    }
    await Promise.all(targets.map((url) => postOne(`${url}/api/activity`, JSON.stringify(payload), timeoutMs)));
    return targets.length;
  } catch { return 0; }
}
function parseFlags(argv: readonly string[]): Flags {
  const flags: Flags = {};
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined || !token.startsWith('--')) continue;
    const body = token.slice(2); const equals = body.indexOf('=');
    if (equals !== -1) { flags[body.slice(0, equals)] = body.slice(equals + 1); continue; }
    const next = argv[index + 1];
    if (next === undefined || next.startsWith('--')) flags[body] = true; else { flags[body] = next; index += 1; }
  }
  return flags;
}
const flag = (flags: Flags, name: string): string | null => { const value = flags[name]; return typeof value === 'string' ? value : null; };
const positive = (value: string | null): number | undefined => { if (value === null) return undefined; const n = Number(value); return Number.isFinite(n) && n > 0 ? n : undefined; };
const phaseOf = (value: string | null): HookPhase | null => (value === 'editing' || value === 'saved' || value === 'idle' ? value : null);
const recordOf = (value: unknown): Record<string, unknown> | null => (value !== null && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : null);
const firstText = (record: Record<string, unknown>, keys: readonly string[]): string | null => { for (const key of keys) { const value = record[key]; if (typeof value === 'string' && value.trim() !== '') return value.trim(); } return null; };
async function readStdin(timeoutMs = 40): Promise<string> {
  return new Promise((resolvePromise) => {
    let text = ''; let settled = false;
    const finish = (): void => { if (settled) return; settled = true; clearTimeout(timer); try { process.stdin.pause(); process.stdin.destroy(); } catch { /* ignore */ } resolvePromise(text); };
    const timer = setTimeout(finish, timeoutMs);
    try {
      process.stdin.setEncoding('utf8');
      process.stdin.on('data', (chunk: unknown) => { text += String(chunk); });
      process.stdin.on('end', finish); process.stdin.on('error', finish); process.stdin.resume();
    } catch { finish(); }
  });
}
function firstInContainers(payload: Record<string, unknown>, keys: readonly string[]): string | null {
  for (const container of [payload, recordOf(payload['tool_input']), recordOf(payload['arguments'])]) {
    if (container === null) continue;
    const value = firstText(container, keys);
    if (value !== null) return value;
  }
  return null;
}
function hookErrorOf(payload: Record<string, unknown>): boolean {
  const eventName = firstText(payload, ['hook_event_name', 'event']);
  if (eventName !== null && /fail|error/i.test(eventName)) return true;
  for (const container of [payload, recordOf(payload['tool_response']), recordOf(payload['tool_result'])]) {
    if (container === null) continue;
    if (container['is_error'] === true || container['isError'] === true || container['success'] === false) return true;
    if (typeof container['error'] === 'string' && container['error'].trim() !== '') return true;
    const exitCode = container['exit_code'] ?? container['exitCode'];
    if (typeof exitCode === 'number' && exitCode !== 0) return true;
    if (typeof exitCode === 'string' && /^[1-9]\d*$/.test(exitCode)) return true;
  }
  return false;
}
function hookDurationOf(payload: Record<string, unknown>): number | undefined {
  for (const container of [payload, recordOf(payload['tool_response']), recordOf(payload['tool_result'])]) {
    if (container === null) continue;
    const raw = container['durationMs'] ?? container['duration_ms'];
    if (typeof raw === 'number' && Number.isFinite(raw) && raw >= 0) return Math.floor(raw);
  }
  return undefined;
}
function baseNameOf(file: string): string {
  return file.replace(/\\/g, '/').split('/').at(-1) ?? file;
}
async function runFromArgv(argv: readonly string[]): Promise<void> {
  const flags = parseFlags(argv);
  const phaseRaw = flag(flags, 'phase'); const explicitPhase = phaseRaw === null ? null : phaseOf(phaseRaw);
  if (phaseRaw !== null && explicitPhase === null) return;
  const kindRaw = flag(flags, 'kind'); const kind = kindRaw === null ? 'agent' : kindRaw === 'agent' || kindRaw === 'human' ? kindRaw : null;
  if (kind === null) return;
  const timeoutMs = positive(flag(flags, 'timeout')) ?? 150; const ttlMs = positive(flag(flags, 'ttl'));
  const root = flag(flags, 'root') ?? undefined; const sessionId = flag(flags, 'session') ?? undefined;
  const actor = flag(flags, 'actor') ?? undefined; const tool = flag(flags, 'tool') ?? undefined;
  const stage = flag(flags, 'stage') ?? undefined; const summary = flag(flags, 'summary') ?? undefined;
  if (stage !== undefined && !WORK_STAGES.has(stage)) return;
  const fileFlag = flag(flags, 'file');
  if (fileFlag !== null && fileFlag.trim() !== '') {
    await emitActivityOnce({ file: fileFlag, phase: explicitPhase ?? 'editing', kind, root, sessionId, actor, tool, ttlMs, stage, summary }, { timeoutMs });
    return;
  }
  if (process.stdin.isTTY === true) return;
  const raw = await readStdin(40); if (raw.trim() === '') return;
  let parsed: unknown; try { parsed = JSON.parse(raw); } catch { return; }
  const payload = recordOf(parsed); if (payload === null) return;
  const toolName = firstText(payload, ['tool_name', 'toolName']);
  const scopes = actionScopes(process.env);
  const writeTool = toolName !== null && WRITE_TOOL.test(toolName);
  const readTool = toolName !== null && !writeTool && READ_TOOL.test(toolName);
  const shellTool = toolName !== null && !writeTool && !readTool && SHELL_TOOL.test(toolName);
  const allowed = explicitPhase !== null || writeTool || (readTool && scopes.has('reads')) || (shellTool && scopes.has('commands'));
  if (!allowed) return;
  const file = firstInContainers(payload, FILE_KEYS);
  const readTarget = readTool ? firstInContainers(payload, READ_TARGET_KEYS) : null;
  const commandRaw = shellTool ? firstInContainers(payload, COMMAND_KEYS) : null;
  if (writeTool && file === null) return;
  const eventName = firstText(payload, ['hook_event_name', 'event']);
  let phase: HookPhase = explicitPhase ?? 'editing';
  if (explicitPhase === null && eventName !== null) { if (/pre|before/i.test(eventName)) phase = 'editing'; else if (/post|after/i.test(eventName)) phase = 'saved'; }
  const isPost = phase === 'saved';
  const eventRoot = root ?? firstInContainers(payload, ['cwd', 'workspace_root', 'workspaceRoot', 'project_dir']) ?? process.cwd();
  let actionStage = stage;
  let actionSummary = summary;
  let commandSummary: string | undefined;
  if (writeTool && file !== null) {
    const testFile = TEST_FILE.test(file);
    actionStage = actionStage ?? (testFile ? 'writing-test' : 'coding');
    if (actionSummary === undefined) actionSummary = `${phase === 'saved' ? '已保存' : '正在编辑'}${testFile ? '测试文件' : '文件'} ${baseNameOf(file)}`;
  } else if (readTool) {
    actionStage = actionStage ?? 'reading';
    if (actionSummary === undefined) actionSummary = `读取 ${readTarget !== null ? baseNameOf(readTarget) : toolName ?? '代码'}`;
  } else if (shellTool) {
    const testCommand = commandRaw !== null && TEST_COMMAND.test(commandRaw);
    actionStage = actionStage ?? (testCommand ? 'running-test' : 'running');
    commandSummary = commandRaw !== null ? safeCommandSummary(commandRaw) ?? undefined : undefined;
    if (actionSummary === undefined) actionSummary = commandSummary !== undefined ? `${testCommand ? '运行测试' : '运行命令'} ${commandSummary}` : '运行命令';
  }
  const actionId = firstText(payload, ACTION_ID_KEYS) ?? undefined;
  const captureAction = explicitPhase === null && (writeTool || (readTool && scopes.has('reads')) || (shellTool && scopes.has('commands')));
  const actionStatus: HookActionInput['status'] = isPost ? (hookErrorOf(payload) ? 'error' : 'ok') : 'running';
  const actionDuration = isPost ? hookDurationOf(payload) : undefined;
  const action: HookActionInput | undefined =
    captureAction && phase !== 'idle' && (actionId !== undefined || isPost)
      ? {
          ...(actionId === undefined ? {} : { id: actionId }),
          ...(toolName === null ? {} : { tool: toolName }),
          status: actionStatus,
          ...(writeTool && file !== null ? { target: file } : {}),
          ...(readTool && readTarget !== null ? { target: readTarget } : {}),
          ...(commandSummary === undefined ? {} : { commandSummary }),
          ...(actionDuration === undefined ? {} : { durationMs: actionDuration }),
        }
      : undefined;
  const payloadSession = firstText(payload, ['session_id', 'sessionId']) ?? undefined;
  const baseInput: HookEmitInput = {
    kind,
    root: eventRoot,
    sessionId: sessionId ?? payloadSession,
    actor,
    tool: toolName ?? undefined,
    ttlMs,
    ...(actionStage === undefined ? {} : { stage: actionStage }),
    ...(actionSummary === undefined ? {} : { summary: actionSummary }),
    ...(action === undefined ? {} : { action }),
  };
  if (writeTool && file !== null) {
    await emitActivityOnce({ ...baseInput, file, phase }, { timeoutMs });
    return;
  }
  await emitActivityOnce({ ...baseInput, routeFile: readTarget ?? undefined }, { timeoutMs });
}
async function main(): Promise<void> {
  try { await runFromArgv(process.argv.slice(2)); } catch { /* 红线：异常静默吞掉 */ }
  process.exitCode = 0;
}
function isDirectRun(): boolean {
  const entry = process.argv[1]; if (entry === undefined) return false;
  const real = (p: string): string => { try { return realpathSync(p); } catch { return resolve(p); } };
  try {
    let selfPath = decodeURIComponent(new URL(import.meta.url).pathname);
    if (/^\/[A-Za-z]:/.test(selfPath)) selfPath = selfPath.slice(1);
    const left = real(entry); const right = real(selfPath);
    return process.platform === 'win32' ? left.toLowerCase() === right.toLowerCase() : left === right;
  } catch { return false; }
}
if (isDirectRun()) void main();
