/**
 * 子命令分发。
 *
 * 参数解析与 `--root` 校验已拆到 `entry/args.ts`（只为不在 400 行红线上走钢丝）；
 * 用法文本在 `entry/usage.ts`。本文件只做一件事：把已解析的开关交给对应命令。
 *
 * **零门禁提醒**：本文件的非零退出码只表示"用法错"或"内部故障"。
 * 架构告警永远不影响退出码 —— 那是红线 2。
 */

import { MERMAID_DEFAULTS, MERMAID_DIRECTIONS, MERMAID_LEVELS } from '@code-scada/core';
import type { MermaidLevel } from '@code-scada/core';

import { parseLangArg } from '../shared/language-detect.js';
import type { LanguageId } from '../shared/language-detect.js';
import { stderrLogger } from '../shared/log.js';
import type { Logger } from '../shared/log.js';
import { CLI_VERSION } from '../shared/version.js';
import {
  boolFlag,
  listFlag,
  parseArgs,
  parseOptionalPort,
  parsePort,
  resolveRoot,
  scopeFlag,
  stringFlag,
} from './args.js';
import { runActivity } from './commands/activity.js';
import { runDev } from './commands/dev.js';
import { runDiff } from './commands/diff.js';
import { runExport } from './commands/export.js';
import { runMcp } from './commands/mcp.js';
import { runOpen } from './commands/open.js';
import { runPropose } from './commands/propose.js';
import { runReport } from './commands/report.js';
import { runState } from './commands/state.js';
import { USAGE } from './usage.js';

export { parseArgs } from './args.js';
export type { ParsedArgs } from './args.js';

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

  const rootRaw = stringFlag(flags, 'root');
  const rootCheck = resolveRoot(rootRaw, logger);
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

  const shared = {
    root,
    scope,
    tsconfigPath,
    includeTests,
    configPath,
    lang,
    pythonPaths,
    logger,
  };

  try {
    switch (command) {
      case 'dev':
      case 'mcp': {
        const mcp = command === 'mcp' || boolFlag(flags, 'mcp');
        if (mcp) {
          // `code-scada mcp` 且没给 --root：空态启动，绝不扫描 cwd（IDE 常把 cwd 设在用户主目录）。
          const empty = command === 'mcp' && rootRaw === null;
          return await runMcp({ ...shared, root: empty ? null : root });
        }
        return await runDev({
          ...shared,
          port: parsePort(flags),
          open: !boolFlag(flags, 'no-open'),
          mcp: false,
        });
      }

      case 'state': {
        return await runState({ ...shared, json: boolFlag(flags, 'json') });
      }

      case 'diff': {
        const base = positional[0];
        if (base === undefined) {
          logger.error('diff 需要一个 base ref，例如 `code-scada diff HEAD~1`');
          process.stdout.write(USAGE);
          return 2;
        }
        return await runDiff({
          ...shared,
          base,
          head: positional[1] ?? 'workspace',
          json: boolFlag(flags, 'json'),
          verbose: boolFlag(flags, 'verbose'),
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
          ...shared,
          url: stringFlag(flags, 'url'),
          port: parsePort(flags),
          feature,
          measures,
          notes: stringFlag(flags, 'notes'),
          actor: stringFlag(flags, 'actor'),
        });
      }

      case 'activity': {
        return await runActivity({
          ...shared,
          file: stringFlag(flags, 'file'),
          phase: stringFlag(flags, 'phase'),
          stage: stringFlag(flags, 'stage'),
          summary: stringFlag(flags, 'summary'),
          targets: stringFlag(flags, 'targets'),
          session: stringFlag(flags, 'session'),
          actor: stringFlag(flags, 'actor'),
          kind: stringFlag(flags, 'kind'),
          url: stringFlag(flags, 'url'),
          printHook: boolFlag(flags, 'print-hook'),
        });
      }

      case 'open': {
        return await runOpen({
          ...shared,
          proposal: stringFlag(flags, 'proposal'),
          newWindow: boolFlag(flags, 'new-window'),
          independent: boolFlag(flags, 'independent'),
          port: parseOptionalPort(flags),
          readonly: boolFlag(flags, 'readonly'),
          openBrowser: !boolFlag(flags, 'no-open'),
          json: boolFlag(flags, 'json'),
        });
      }

      case 'propose': {
        const file = stringFlag(flags, 'file');
        if (file === null) {
          logger.error('propose 需要 --file <path|->（从文件或 stdin 读 JSON 方案）');
          process.stdout.write(USAGE);
          return 2;
        }
        return await runPropose({
          ...shared,
          file,
          url: stringFlag(flags, 'url'),
          deliver: stringFlag(flags, 'deliver'),
          activate: !boolFlag(flags, 'no-activate'),
          json: boolFlag(flags, 'json'),
          full: boolFlag(flags, 'full') || boolFlag(flags, 'include-raw'),
        });
      }

      case 'export': {
        const format = stringFlag(flags, 'format') ?? 'md';
        if (format !== 'md' && format !== 'json' && format !== 'mmd') {
          logger.error(`--format 只能是 md / json / mmd，收到: ${format}`);
          process.stdout.write(USAGE);
          return 2;
        }
        const baseRef = stringFlag(flags, 'base');
        const current = boolFlag(flags, 'current');
        if (baseRef !== null && !current) {
          logger.error('--base 需配合 --current 使用（导出"当前相对某个 ref 的异变"）');
          return 2;
        }
        const level = (stringFlag(flags, 'level') ?? MERMAID_DEFAULTS.level) as MermaidLevel;
        if (!MERMAID_LEVELS.includes(level)) {
          logger.error(`--level 只能是 ${MERMAID_LEVELS.join(' / ')}，收到: ${level}`);
          return 2;
        }
        const direction = (stringFlag(flags, 'direction') ?? MERMAID_DEFAULTS.direction) as
          | 'LR'
          | 'TB';
        if (!MERMAID_DIRECTIONS.includes(direction)) {
          logger.error(`--direction 只能是 LR 或 TB，收到: ${direction}`);
          return 2;
        }
        const layer = stringFlag(flags, 'layer');
        if (level === 'L2' && (layer === null || layer.trim() === '')) {
          logger.error('--level L2 需要 --layer <层名>（例如 --layer core-delta）');
          return 2;
        }
        const maxRaw = stringFlag(flags, 'max-nodes');
        const maxNodes = maxRaw === null ? MERMAID_DEFAULTS.maxNodes : Number(maxRaw);
        if (!Number.isInteger(maxNodes) || maxNodes < 1) {
          logger.error(`--max-nodes 必须是正整数，收到: ${maxRaw ?? String(maxNodes)}`);
          return 2;
        }
        const proposalRef = stringFlag(flags, 'proposal') ?? 'active';
        if (proposalRef.trim() === '') {
          logger.error('--proposal 只能是 active / none / 方案 id');
          return 2;
        }
        return await runExport({
          ...shared,
          format,
          out: stringFlag(flags, 'out'),
          current,
          baseRef,
          verbose: boolFlag(flags, 'verbose'),
          level,
          layer,
          direction,
          includeTypeOnly: boolFlag(flags, 'include-type-only'),
          includeExternal: boolFlag(flags, 'include-external'),
          includeHeader: !boolFlag(flags, 'no-header'),
          maxNodes,
          proposal: proposalRef,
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
