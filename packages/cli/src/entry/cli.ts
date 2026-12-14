/**
 * 参数解析与子命令分发。
 *
 * 手写解析器的理由：一共 4 个命令、~10 个开关，引 commander/yargs 换来的只是
 * 一层需要维护的 DSL。规则也很简单：`--flag`、`--flag=value`、`--flag value`。
 *
 * **零门禁提醒**：本文件的非零退出码只表示"用法错"或"内部故障"。
 * 架构告警永远不影响退出码 —— 那是红线 2。
 */

import { existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

import { DEFAULT_PORT } from '../shared/constants.js';
import { parseLangArg } from '../shared/language-detect.js';
import type { LanguageId } from '../shared/language-detect.js';
import { runDev } from './commands/dev.js';
import { runDiff } from './commands/diff.js';
import { runExport } from './commands/export.js';
import { runReport } from './commands/report.js';
import { stderrLogger } from '../shared/log.js';
import type { Logger } from '../shared/log.js';
import { CLI_VERSION } from '../shared/version.js';

const BOOLEAN_FLAGS: ReadonlySet<string> = new Set([
  'help',
  'version',
  'json',
  'mcp',
  'include-tests',
  'open',
  'no-open',
  'current',
  'verbose',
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

function stringFlag(flags: ParsedArgs['flags'], name: string): string | null {
  const value = flags[name];
  return typeof value === 'string' ? value : null;
}

function boolFlag(flags: ParsedArgs['flags'], name: string): boolean {
  return flags[name] === true;
}

const USAGE = `Code SCADA ${CLI_VERSION} · 软件结构 DSP 监视台（零 LLM / 零门禁）

用量:
  code-scada dev    [--root <dir>] [--lang <auto|ts|python|ts,python>] [--python-path <dir>]... [--scope <dir>]... [--tsconfig <path>] [--port <n>] [--config <path>] [--include-tests] [--no-open] [--mcp]
  code-scada diff   <base> [head] [--root <dir>] [--lang ...] [--python-path <dir>]... [--scope <dir>] [--tsconfig <path>] [--json] [--verbose] [--include-tests]
  code-scada report --feature <s> --measures <s> [--notes <s>] [--actor <s>] [--url <url>] [--root <dir>] [--lang ...] [--python-path <dir>]...
  code-scada export [--format md|json] [--out <file>] [--current [--base <ref>]] [--verbose] [--root <dir>] [--lang ...] [--python-path <dir>]...
  code-scada mcp    [--root <dir>]

说明:
  dev     监听工作区并起本地 HTTP/WS 服务；--mcp 时只跑 MCP(stdio)
  diff    对比两个 Git ref（head 省略时与当前工作区）
  report  上报一条意图，服务端自动绑定当刻结构异变

  大仓用法: --root 指向项目根（保住 tsconfig 的 paths），--scope 限定子树
            --tsconfig 显式指定配置；都不给时会从 --root 逐级向上查找最近的 tsconfig.json
  export  导出 Journal 存档（--current 导出当刻异变）
  mcp     以 MCP stdio 服务运行（stdout 只输出 JSON-RPC 帧）

退出码: 0 成功 / 2 用法错 / 1 内部故障。架构告警**永不**影响退出码。
`;

function assignFlag(flags: Record<string, string | boolean>, name: string, value: string): void {
  if (!REPEATABLE_FLAGS.has(name)) {
    flags[name] = value;
    return;
  }
  const previous = flags[name];
  flags[name] = typeof previous === 'string' && previous !== '' ? `${previous},${value}` : value;
}

/** 子树聚焦参数：`--scope a,b --scope c` 都支持，返回去空后的列表。 */
function scopeFlag(flags: ParsedArgs['flags']): readonly string[] {
  const raw = flags['scope'];
  const text = typeof raw === 'string' ? raw : '';
  if (text.trim() === '') return [];
  return text
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item !== '');
}

function listFlag(flags: ParsedArgs['flags'], name: string): readonly string[] {
  const raw = flags[name];
  const text = typeof raw === 'string' ? raw : '';
  if (text.trim() === '') return [];
  return text
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item !== '');
}

function parsePort(flags: ParsedArgs['flags']): number {
  const raw = stringFlag(flags, 'port');
  if (raw === null) return DEFAULT_PORT;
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
function resolveRoot(raw: string | null, logger: Logger): { readonly root: string } | { readonly error: string } {
  const candidate = raw ?? '.';
  if (REMOTE_LOOKING.test(candidate.trim())) {
    return { error: `--root 只接受本地目录，不支持远程地址：${candidate}\n请先 git clone 到本地，再把 --root 指向克隆出来的目录。` };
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
    return { error: `--root 无法访问：${root}（${error instanceof Error ? error.message : String(error)}）` };
  }
  void logger;
  return { root };
}

export async function main(argv: readonly string[], logger: Logger = stderrLogger): Promise<number> {
  const { command, flags, positional } = parseArgs(argv);

  if (boolFlag(flags, 'version')) {
    process.stdout.write(`code-scada ${CLI_VERSION} (core 0.2.0)\n`);
    return 0;
  }

  if (boolFlag(flags, 'help') || command === null) {
    process.stdout.write(USAGE);
    return boolFlag(flags, 'help') ? 0 : 2;
  }

  const rootCheck = resolveRoot(stringFlag(flags, 'root'), logger);
  if ('error' in rootCheck) {
    logger.error(rootCheck.error);
    return 2;
  }
  const root = rootCheck.root;
  const includeTests = boolFlag(flags, 'include-tests') ? true : null;
  const configPath = stringFlag(flags, 'config');
  const scope = scopeFlag(flags);
  const tsconfigPath = stringFlag(flags, 'tsconfig');
  const pythonPaths = listFlag(flags, 'python-path');
  let lang: readonly LanguageId[] | null;
  try {
    lang = parseLangArg(stringFlag(flags, 'lang'));
  } catch (error) {
    logger.error(error instanceof Error ? error.message : String(error));
    return 2;
  }

  try {
    switch (command) {
      case 'dev':
      case 'mcp': {
        const mcp = command === 'mcp' || boolFlag(flags, 'mcp');
        return await runDev({
          root,
          scope,
          tsconfigPath,
          port: parsePort(flags),
          includeTests,
          configPath,
          open: command === 'dev' && !mcp && !boolFlag(flags, 'no-open'),
          mcp,
          lang,
          pythonPaths,
          logger,
        });
      }

      case 'diff': {
        const base = positional[0];
        if (base === undefined) {
          logger.error('diff 需要一个 base ref，例如 `code-scada diff HEAD~1`');
          process.stdout.write(USAGE);
          return 2;
        }
        return await runDiff({
          root,
          scope,
          tsconfigPath,
          base,
          head: positional[1] ?? 'workspace',
          includeTests,
          configPath,
          json: boolFlag(flags, 'json'),
          verbose: boolFlag(flags, 'verbose'),
          lang,
          pythonPaths,
          logger,
        });
      }

      case 'report': {
        const feature = stringFlag(flags, 'feature');
        const measures = stringFlag(flags, 'measures');
        if (feature === null || measures === null) {
          logger.error('report 需要 --feature 与 --measures（都是非空字符串）');
          process.stdout.write(USAGE);
          return 2;
        }
        return await runReport({
          root,
          scope,
          tsconfigPath,
          url: stringFlag(flags, 'url'),
          port: parsePort(flags),
          feature,
          measures,
          notes: stringFlag(flags, 'notes'),
          actor: stringFlag(flags, 'actor'),
          includeTests,
          configPath,
          lang,
          pythonPaths,
          logger,
        });
      }

      case 'export': {
        const format = stringFlag(flags, 'format') ?? 'md';
        if (format !== 'md' && format !== 'json') {
          logger.error(`--format 只能是 md 或 json，收到: ${format}`);
          process.stdout.write(USAGE);
          return 2;
        }
        const baseRef = stringFlag(flags, 'base');
        const current = boolFlag(flags, 'current');
        if (baseRef !== null && !current) {
          logger.error('--base 需配合 --current 使用（导出"当前相对某个 ref 的异变"）');
          return 2;
        }
        return await runExport({
          root,
          format,
          out: stringFlag(flags, 'out'),
          current,
          baseRef,
          verbose: boolFlag(flags, 'verbose'),
          includeTests,
          configPath,
          scope,
          tsconfigPath,
          lang,
          pythonPaths,
          logger,
        });
      }

      default:
        logger.error(`未知子命令: ${command}`);
        process.stdout.write(USAGE);
        return 2;
    }
  } catch (error) {
    logger.error(error instanceof Error ? (error.stack ?? error.message) : String(error));
    return 1;
  }
}
