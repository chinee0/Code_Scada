/**
 * `open` 命令入口：解析参数与可选方案文件，分发到"投送桌面端新标签"或"独立观察实例"。
 *
 * - 投送模式（默认，`open-delivery.ts`）：找可写桌面端 / dev，后台新开标签（零抢占）；
 *   无运行中桌面端时退出码 2，并提示加 `--independent`。
 * - `--independent`（`open-independent.ts`）：本进程起 `register:'standalone'` 的 HTTP 服务，
 *   `--readonly` 时全接口只读；驻留至 Ctrl+C（测试可传 AbortSignal）。
 */

import { existsSync, readFileSync, statSync } from 'node:fs';

import { ProposalError, validateProposalInput } from '@code-scada/core';
import type { ArchitectureProposal } from '@code-scada/core';

import type { ProjectType } from '../../session/workspace-manager.js';
import type { LanguageId } from '../../shared/language-detect.js';
import type { Logger } from '../../shared/log.js';
import { runDelivery } from './open-delivery.js';
import { runIndependent } from './open-independent.js';

export interface OpenOptions {
  readonly root: string;
  readonly configPath: string | null;
  readonly scope: readonly string[];
  readonly tsconfigPath: string | null;
  readonly lang: readonly LanguageId[] | null;
  readonly pythonPaths: readonly string[];
  readonly includeTests: boolean | null;
  readonly proposal: string | null;
  readonly newWindow: boolean;
  readonly independent: boolean;
  readonly port: number | null;
  readonly readonly: boolean;
  readonly openBrowser: boolean;
  readonly json: boolean;
  readonly logger: Logger;
  readonly signal?: AbortSignal;
}

export type ProposalRef = string | ArchitectureProposal | null;

export interface OpenSpecFields {
  readonly root: string;
  readonly projectType: ProjectType;
  readonly scope: readonly string[];
  readonly configPath: string | null;
  readonly tsconfigPath: string | null;
  readonly includeTests: boolean | null;
  readonly pythonPaths: readonly string[];
}

/** `--lang` 投影成工作区 `projectType`（open 不单独暴露 project-type 开关）。 */
export function projectTypeOf(lang: readonly LanguageId[] | null): ProjectType {
  if (lang === null) return 'auto';
  const ts = lang.includes('ts');
  const python = lang.includes('python');
  if (ts && python) return 'mixed';
  if (ts) return 'ts';
  if (python) return 'python';
  return 'auto';
}

export function specFieldsOf(options: OpenOptions): OpenSpecFields {
  return {
    root: options.root,
    projectType: projectTypeOf(options.lang),
    scope: options.scope,
    configPath: options.configPath,
    tsconfigPath: options.tsconfigPath,
    includeTests: options.includeTests,
    pythonPaths: options.pythonPaths,
  };
}

function resolveProposal(
  input: string | null,
  logger: Logger,
): { readonly ok: true; readonly value: ProposalRef } | { readonly ok: false } {
  if (input === null) return { ok: true, value: null };
  let isFile = false;
  try {
    isFile = existsSync(input) && statSync(input).isFile();
  } catch {
    isFile = false;
  }
  // 不存在的字符串按"方案 id"处理（供已存在的 proposals.json 激活）。
  if (!isFile) return { ok: true, value: input };
  try {
    const text = readFileSync(input, 'utf8').replace(/^\uFEFF/, '');
    return { ok: true, value: validateProposalInput(JSON.parse(text)) };
  } catch (error) {
    if (error instanceof ProposalError) {
      logger.error(`方案文件不合法: ${error.message}`);
      return { ok: false };
    }
    logger.error(`读不到方案文件: ${error instanceof Error ? error.message : String(error)}`);
    return { ok: false };
  }
}

export async function runOpen(options: OpenOptions): Promise<number> {
  const resolved = resolveProposal(options.proposal, options.logger);
  if (!resolved.ok) return 2;
  if (options.independent) return runIndependent(options, specFieldsOf(options), resolved.value);
  return runDelivery(options, specFieldsOf(options), resolved.value);
}
