#!/usr/bin/env node
/** 极薄 Hook（v0.9-A）：只依赖 node:fs/os/path/http，零外部依赖、不走重 CLI；异常/超时一律静默 exit 0。 */
import { existsSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { request } from 'node:http';
import { homedir } from 'node:os';
import { dirname, isAbsolute, join, resolve } from 'node:path';
export type HookPhase = 'editing' | 'saved' | 'idle';
export interface HookEmitInput {
  readonly file: string;
  readonly phase?: HookPhase | undefined; readonly sessionId?: string | undefined; readonly actor?: string | undefined;
  readonly kind?: 'agent' | 'human' | undefined; readonly root?: string | undefined; readonly tool?: string | undefined; readonly ttlMs?: number | undefined;
}
export interface HookEmitOptions { readonly env?: NodeJS.ProcessEnv | undefined; readonly timeoutMs?: number | undefined; }
type Flags = Record<string, string | boolean>;
const WRITE_TOOL = /(edit|write|patch|create|replace|str_replace|multiedit)/i;
const FILE_KEYS = ['file_path', 'filePath', 'path', 'Path', 'TargetFile', 'target_file'];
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
    let dir = dirname(resolve(filePath));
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
    if (typeof input.file !== 'string' || input.file.trim() === '') return 0;
    const env = options.env ?? process.env;
    const absFile = isAbsolute(input.file) ? resolve(input.file) : resolve(input.root ?? process.cwd(), input.file);
    const targets = targetUrls(absFile, env);
    if (targets.length === 0) return 0;
    const rawTimeout = options.timeoutMs ?? 150; const timeoutMs = Number.isFinite(rawTimeout) && rawTimeout > 0 ? rawTimeout : 150;
    const kind = input.kind ?? 'agent';
    const payload: Record<string, unknown> = { sessionId: input.sessionId?.trim() || `hook-${process.ppid}`, actor: input.actor?.trim() || (kind === 'human' ? 'human' : 'agent'), kind, file: absFile, phase: input.phase ?? 'editing' };
    if (input.tool !== undefined && input.tool !== '') payload['tool'] = input.tool;
    if (input.ttlMs !== undefined && Number.isFinite(input.ttlMs) && input.ttlMs > 0) payload['ttlMs'] = input.ttlMs;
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
async function runFromArgv(argv: readonly string[]): Promise<void> {
  const flags = parseFlags(argv);
  const phaseRaw = flag(flags, 'phase'); const explicitPhase = phaseRaw === null ? null : phaseOf(phaseRaw);
  if (phaseRaw !== null && explicitPhase === null) return;
  const kindRaw = flag(flags, 'kind'); const kind = kindRaw === null ? 'agent' : kindRaw === 'agent' || kindRaw === 'human' ? kindRaw : null;
  if (kind === null) return;
  const timeoutMs = positive(flag(flags, 'timeout')) ?? 150; const ttlMs = positive(flag(flags, 'ttl'));
  const root = flag(flags, 'root') ?? undefined; const sessionId = flag(flags, 'session') ?? undefined;
  const actor = flag(flags, 'actor') ?? undefined; const tool = flag(flags, 'tool') ?? undefined;
  const fileFlag = flag(flags, 'file');
  if (fileFlag !== null && fileFlag.trim() !== '') {
    await emitActivityOnce({ file: fileFlag, phase: explicitPhase ?? 'editing', kind, root, sessionId, actor, tool, ttlMs }, { timeoutMs });
    return;
  }
  if (process.stdin.isTTY === true) return;
  const raw = await readStdin(40); if (raw.trim() === '') return;
  let parsed: unknown; try { parsed = JSON.parse(raw); } catch { return; }
  const payload = recordOf(parsed); if (payload === null) return;
  const toolName = firstText(payload, ['tool_name', 'toolName']);
  if (explicitPhase === null && (toolName === null || !WRITE_TOOL.test(toolName))) return;
  let file: string | null = null;
  for (const container of [payload, recordOf(payload['tool_input']), recordOf(payload['arguments'])]) {
    if (container === null) continue;
    for (const key of FILE_KEYS) { const candidate = container[key]; if (typeof candidate === 'string' && candidate.trim() !== '') { file = candidate; break; } }
    if (file !== null) break;
  }
  if (file === null) return;
  const eventName = firstText(payload, ['hook_event_name', 'event']);
  let phase: HookPhase = explicitPhase ?? 'editing';
  if (explicitPhase === null && eventName !== null) { if (/pre|before/i.test(eventName)) phase = 'editing'; else if (/post|after/i.test(eventName)) phase = 'saved'; }
  const payloadSession = firstText(payload, ['session_id', 'sessionId']) ?? undefined;
  await emitActivityOnce({ file, phase, kind, root, sessionId: sessionId ?? payloadSession, actor, tool: toolName ?? undefined, ttlMs }, { timeoutMs });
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
