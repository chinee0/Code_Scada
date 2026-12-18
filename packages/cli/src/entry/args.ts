/**
 * 参数解析与入口校验（从 `cli.ts` 拆出来，只为不让它逼近 400 行红线）。
 *
 * 手写解析器的理由：命令一共 7 个、开关 ~20 个，引 commander/yargs 换来的只是
 * 一层需要维护的 DSL。规则也很简单：`--flag`、`--flag=value`、`--flag value`。
 *
 * **零门禁提醒**：本文件只判断"用法错"（返回错误信息），不判架构告警。
 */

import { existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

import { DEFAULT_PORT } from '../shared/constants.js';
import type { Logger } from '../shared/log.js';

const BOOLEAN_FLAGS: ReadonlySet<string> = new Set([
  'help',
  'version',
  'json',
  'mcp',
  'include-tests',
  'include-type-only',
  'include-external',
  'no-header',
  'no-activate',
  'full',
  'include-raw',
  'open',
  'no-open',
  'current',
  'verbose',
  'independent',
  'readonly',
  'new-window',
  'print-hook',
]);

/** 可重复的取值开关：`--scope a --scope b` 等价于 `--scope a,b`。 */
const REPEATABLE_FLAGS: ReadonlySet<string> = new Set(['scope', 'python-path']);

export interface ParsedArgs {
  readonly command: string | null;
  readonly flags: Readonly<Record<string, string | boolean>>;
  readonly positional: readonly string[];
}

export function parseArgs(argv: readonly string[]): ParsedArgs {
  const flags: Record<string, string | boolean> = {};
  const positional: string[] = [];
  let command: string | null = null;

  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index];
    if (token === undefined) continue;

    if (token === '--') {
      positional.push(...argv.slice(index + 1));
      break;
    }

    if (token.startsWith('--')) {
      const body = token.slice(2);
      const equals = body.indexOf('=');
      if (equals !== -1) {
        assignFlag(flags, body.slice(0, equals), body.slice(equals + 1));
        continue;
      }
      if (BOOLEAN_FLAGS.has(body)) {
        flags[body] = true;
        continue;
      }
      const next = argv[index + 1];
      if (next === undefined || next.startsWith('--')) {
        flags[body] = true;
        continue;
      }
      assignFlag(flags, body, next);
      index += 1;
      continue;
    }

    if (command === null && positional.length === 0) {
      command = token;
      continue;
    }
    positional.push(token);
  }

  return { command, flags, positional };
}

export function stringFlag(flags: ParsedArgs['flags'], name: string): string | null {
  const value = flags[name];
  return typeof value === 'string' ? value : null;
}

export function boolFlag(flags: ParsedArgs['flags'], name: string): boolean {
  return flags[name] === true;
}

function assignFlag(flags: Record<string, string | boolean>, name: string, value: string): void {
  if (!REPEATABLE_FLAGS.has(name)) {
    flags[name] = value;
    return;
  }
  const previous = flags[name];
  flags[name] = typeof previous === 'string' && previous !== '' ? `${previous},${value}` : value;
}

/** 子树聚焦参数：`--scope a,b --scope c` 都支持，返回去空后的列表。 */
export function scopeFlag(flags: ParsedArgs['flags']): readonly string[] {
  return listFlag(flags, 'scope');
}

export function listFlag(flags: ParsedArgs['flags'], name: string): readonly string[] {
  const raw = flags[name];
  const text = typeof raw === 'string' ? raw : '';
  if (text.trim() === '') return [];
  return text
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item !== '');
}

export function parsePort(flags: ParsedArgs['flags']): number {
  const raw = stringFlag(flags, 'port');
  if (raw === null) return DEFAULT_PORT;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`--port 非法: ${raw}`);
  }
  return port;
}

/** 可选端口：未传 `--port` 返回 null（调用方自行决定默认值，如独立观察的 `0` 随机端口）。 */
export function parseOptionalPort(flags: ParsedArgs['flags']): number | null {
  const raw = stringFlag(flags, 'port');
  if (raw === null) return null;
  const port = Number(raw);
  if (!Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`--port 非法: ${raw}`);
  }
  return port;
}

/** 远程地址长得像路径但不是路径，先拦住，给一句人话而不是一堆 ENOENT 栈。 */
const REMOTE_LOOKING = /^(https?:\/\/|git@|ssh:\/\/|git:\/\/)/i;

/**
 * 校验 `--root`。
 *
 * 尽早失败：不校验的话，配错路径会一路走到 `fs.watch` 才抛 ENOENT，
 * 用户看到的是一屏栈而不是"这个目录不存在"。
 */
export function resolveRoot(
  raw: string | null,
  logger: Logger,
): { readonly root: string } | { readonly error: string } {
  const candidate = raw ?? '.';
  if (REMOTE_LOOKING.test(candidate.trim())) {
    return {
      error: `--root 只接受本地目录，不支持远程地址：${candidate}\n请先 git clone 到本地，再把 --root 指向克隆出来的目录。`,
    };
  }
  const root = resolve(process.cwd(), candidate);
  if (!existsSync(root)) {
    return { error: `--root 指向的目录不存在：${root}` };
  }
  try {
    if (!statSync(root).isDirectory()) {
      return { error: `--root 必须是一个目录（现在是文件）：${root}` };
    }
  } catch (error) {
    return {
      error: `--root 无法访问：${root}（${error instanceof Error ? error.message : String(error)}）`,
    };
  }
  void logger;
  return { root };
}
