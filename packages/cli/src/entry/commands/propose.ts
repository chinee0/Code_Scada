/**
 * `propose`：保存一份拟修改方案并**事前预演**（v0.8-A：默认零抢占 + 显式投送）。
 *
 * - 给了 `--url`：直推该地址（向后兼容）；
 * - 未给 `--url` 且未给 `--deliver`（或 `none`）：纯本地落盘 + 预演，绝不触碰桌面端；
 *   检测到运行中桌面端时只在 stderr 提示可加 `--deliver new-tab`；
 * - `--deliver new-tab|new-window`：先本地预演落盘，再投送到桌面端后台新标签；
 * - `--deliver independent[:port]`：本地预演后在本进程起独立只读观察服务并驻留。
 *
 * 零门禁：预演出红灯不影响退出码。只有"用法错 / 非法 JSON / 方案结构非法 / 服务端 400"
 * 才返回 2 —— 和 `diff` / `export` 的口径一致。
 */

import { readFileSync } from 'node:fs';

import { ProposalError, validateProposalInput } from '@code-scada/core';
import type {
  ArchitectureProposal,
  ProposalEvaluation,
  ProposalProgress,
} from '@code-scada/core';

import type { DeliveryResult } from '../../session/proposal-delivery.js';
import { createRuntime } from '../../session/runtime-factory.js';
import { buildProposeContext } from '../../session/state-summary.js';
import type { ProposeContext } from '../../session/state-summary.js';
import type { LanguageId } from '../../shared/language-detect.js';
import type { Logger } from '../../shared/log.js';
import { parseDeliver, runIndependent, runNewTab, runNone } from './propose-delivery.js';
import { printPreview } from './propose-preview.js';

export interface ProposeOptions {
  readonly root: string;
  /** 方案 JSON 的路径；`-` 表示从 stdin 读。 */
  readonly file: string;
  /** 显式指定大屏地址（跳过自动探测/投送策略）。 */
  readonly url: string | null;
  /** null | 'none' | 'new-tab' | 'new-window' | 'independent' | 'independent:<port>'。 */
  readonly deliver: string | null;
  readonly activate: boolean;
  readonly json: boolean;
  /** --json 默认紧凑摘要；显式 --full / --include-raw 才回传完整 evaluation。 */
  readonly full?: boolean | undefined;
  readonly includeTests: boolean | null;
  readonly configPath: string | null;
  readonly scope: readonly string[];
  readonly tsconfigPath: string | null;
  readonly lang: readonly LanguageId[] | null;
  readonly pythonPaths: readonly string[];
  readonly logger: Logger;
  readonly signal?: AbortSignal;
}

export interface LocalPreview {
  readonly preview: {
    readonly proposal: ArchitectureProposal;
    readonly evaluation: ProposalEvaluation;
    readonly progress: ProposalProgress;
  };
  readonly context: ProposeContext;
}

async function readPayload(file: string): Promise<string> {
  if (file !== '-') return readFileSync(file, 'utf8');
  const chunks: string[] = [];
  for await (const chunk of process.stdin) chunks.push(String(chunk));
  return chunks.join('');
}

function remoteDelivery(url: string): DeliveryResult {
  return {
    target: 'url',
    delivered: true,
    tabId: null,
    url,
    readonlyUrl: null,
    windowOpened: false,
    desktopActiveUnchanged: true,
  };
}

async function pushRemote(
  baseUrl: string,
  proposal: ArchitectureProposal,
  options: ProposeOptions,
): Promise<number> {
  const url = `${baseUrl.replace(/\/+$/, '')}/api/proposals`;
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ proposal, activate: options.activate }),
      signal: AbortSignal.timeout(5000),
    });
    const body = (await response.json()) as Record<string, unknown>;
    if (!response.ok) {
      options.logger.error(`推送被拒绝: ${String(body['error'] ?? `HTTP ${response.status}`)}`);
      return response.status >= 500 ? 1 : 2;
    }
    printPreview(
      {
        proposal: body['proposal'] as ArchitectureProposal,
        evaluation: body['evaluation'] as ProposalEvaluation,
        progress: body['progress'] as ProposalProgress,
        context: (body['context'] as ProposeContext | undefined) ?? null,
        delivery: remoteDelivery(url),
      },
      options,
    );
    options.logger.info(`已热推到大屏: ${url}`);
    return 0;
  } catch (error) {
    options.logger.error(
      `推送到 ${url} 失败: ${error instanceof Error ? error.message : String(error)}`,
    );
    return 1;
  }
}

async function localPreview(
  proposal: ArchitectureProposal,
  options: ProposeOptions,
): Promise<LocalPreview> {
  const runtime = await createRuntime({
    root: options.root,
    includeTests: options.includeTests,
    configPath: options.configPath,
    scope: options.scope,
    tsconfigPath: options.tsconfigPath,
    logger: options.logger,
    lang: options.lang,
    pythonPaths: options.pythonPaths,
  });
  const active = runtime.proposals.upsert(proposal, { activate: options.activate });
  return {
    preview: { proposal: active.proposal, evaluation: active.evaluation, progress: active.progress },
    context: buildProposeContext(runtime.state),
  };
}

export async function runPropose(options: ProposeOptions): Promise<number> {
  const plan = parseDeliver(options.deliver);
  if (plan === null) {
    options.logger.error(
      `--deliver 非法: ${options.deliver ?? ''}（可选 none / new-tab / new-window / independent / independent:<port>）`,
    );
    return 2;
  }

  let text: string;
  try {
    // Windows 记事本 / PowerShell `Set-Content -Encoding UTF8` 会带 UTF-8 BOM；
    // 那是编码前缀，不是内容，先剥掉再解析（否则用户看到的是"看着没问题却说不是 JSON"）。
    text = (await readPayload(options.file)).replace(/^\uFEFF/, '');
  } catch (error) {
    options.logger.error(
      `读不到方案文件: ${error instanceof Error ? error.message : String(error)}`,
    );
    return 2;
  }

  let raw: unknown;
  try {
    raw = JSON.parse(text) as unknown;
  } catch (error) {
    options.logger.error(`方案不是合法 JSON: ${error instanceof Error ? error.message : String(error)}`);
    return 2;
  }

  let proposal: ArchitectureProposal;
  try {
    proposal = validateProposalInput(raw);
  } catch (error) {
    if (error instanceof ProposalError) {
      options.logger.error(`方案不合法: ${error.message}`);
      return 2;
    }
    throw error;
  }

  // 显式 --url：保留 v0.7 的直推行为（向后兼容）。
  if (options.url !== null) return pushRemote(options.url, proposal, options);

  let local: LocalPreview;
  try {
    local = await localPreview(proposal, options);
  } catch (error) {
    if (error instanceof ProposalError) {
      options.logger.error(`方案不合法: ${error.message}`);
      return 2;
    }
    throw error;
  }
  if (plan.kind === 'new-tab' || plan.kind === 'new-window') {
    return runNewTab(local, proposal, plan.kind, options);
  }
  if (plan.kind === 'independent') return runIndependent(local, proposal, plan, options);
  return runNone(local, options);
}
