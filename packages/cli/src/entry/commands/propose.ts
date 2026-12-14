/**
 * `propose`：保存一份拟修改方案并**事前预演**。
 *
 * 两条路，行为刻意一致：
 * 1. 探测到同仓库运行中的 `dev` / Desktop → `POST /api/proposals` 热推大屏（立刻看到预演态）；
 * 2. 否则本地建一个临时运行时，落盘 + 预演 + 打印（CI / Agent 离线也能自检）。
 *
 * 零门禁：预演出红灯**不影响退出码**。只有"用法错 / 非法 JSON / 方案结构非法 / 服务端 400"
 * 才返回 2 —— 和 `diff` / `export` 的口径一致。
 */

import { readFileSync } from 'node:fs';

import { ProposalError, validateProposalInput } from '@code-scada/core';
import type { ArchitectureProposal, ProposalEvaluation, ProposalProgress } from '@code-scada/core';

import { detectDevServer } from '../../session/report-client.js';
import { createRuntime } from '../../session/runtime-factory.js';
import { DEFAULT_PORT } from '../../shared/constants.js';
import type { LanguageId } from '../../shared/language-detect.js';
import type { Logger } from '../../shared/log.js';

export interface ProposeOptions {
  readonly root: string;
  /** 方案 JSON 的路径；`-` 表示从 stdin 读。 */
  readonly file: string;
  /** 显式指定大屏地址（跳过自动探测）。 */
  readonly url: string | null;
  readonly activate: boolean;
  readonly json: boolean;
  readonly includeTests: boolean | null;
  readonly configPath: string | null;
  readonly scope: readonly string[];
  readonly tsconfigPath: string | null;
  readonly lang: readonly LanguageId[] | null;
  readonly pythonPaths: readonly string[];
  readonly logger: Logger;
}

/** 本模块只关心这三块；在线/离线两条路的响应形状相同。 */
interface PreviewPayload {
  readonly proposal: ArchitectureProposal;
  readonly evaluation: ProposalEvaluation;
  readonly progress: ProposalProgress;
}

async function readPayload(file: string): Promise<string> {
  if (file !== '-') return readFileSync(file, 'utf8');
  const chunks: string[] = [];
  for await (const chunk of process.stdin) chunks.push(String(chunk));
  return chunks.join('');
}

function printPreview(payload: PreviewPayload, options: ProposeOptions): void {
  if (options.json === true) {
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    return;
  }

  const ops = payload.proposal.ops;
  const delta = payload.evaluation.delta;
  const progress = payload.progress;
  const lines: string[] = [];
  lines.push(`方案 ${payload.proposal.id}「${payload.proposal.title}」已保存${options.activate ? '（已激活预览）' : ''}`);
  lines.push(
    `  操作: 新增文件 ${ops.addFiles?.length ?? 0} / 删除 ${ops.removeFiles?.length ?? 0} / 移动 ${
      ops.moveFiles?.length ?? 0
    } / 修改 ${ops.modifyFiles?.length ?? 0} / 增边 ${ops.addEdges?.length ?? 0} / 删边 ${
      ops.removeEdges?.length ?? 0
    }`,
  );
  lines.push(`  预演: ${delta.summary}`);

  const reds = delta.alertsRaised.filter((alert) => alert.severity === 'red');
  const ambers = delta.alertsRaised.filter((alert) => alert.severity === 'amber');
  lines.push(`  预演新增红灯 ${reds.length}${reds.length === 0 ? '' : ':'}`);
  for (const alert of reds) {
    const target = alert.to === null ? '' : ` → ${alert.to}`;
    const layers =
      alert.layerFrom === null || alert.layerTo === null ? '' : `（${alert.layerFrom} → ${alert.layerTo}）`;
    lines.push(`    - ${alert.rule}: ${alert.from}${target}${layers}`);
  }
  lines.push(`  预演新增提示 ${ambers.length}`);
  if (delta.alertsCleared.length > 0) {
    lines.push(`  预演消除既有告警 ${delta.alertsCleared.length}`);
  }
  if (delta.cyclesAdded.length > 0) {
    lines.push(`  预演新环 ${delta.cyclesAdded.length}:`);
    for (const cycle of delta.cyclesAdded) {
      lines.push(`    - ${cycle.scope}: ${cycle.members.join(' → ')}`);
    }
  }
  if (payload.evaluation.warnings.length > 0) {
    lines.push(`  自检警告 ${payload.evaluation.warnings.length}:`);
    for (const warning of payload.evaluation.warnings) lines.push(`    - ${warning}`);
  }
  lines.push(
    `  落地进度: ${progress.landed} / ${progress.total} 已落地（${Math.round(progress.ratio * 100)}%）`,
  );
  if (progress.unplanned.length > 0) {
    // 只列前 8 条：真仓里"计划外改动"可能几十个，全铺出来会淹没上面的红灯。
    const head = progress.unplanned.slice(0, 8);
    const more = progress.unplanned.length - head.length;
    lines.push(
      `  计划外改动 ${progress.unplanned.length}: ${head.join(', ')}${more > 0 ? ` …另有 ${more} 个` : ''}`,
    );
  }
  process.stdout.write(`${lines.join('\n')}\n`);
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
    printPreview(body as unknown as PreviewPayload, options);
    options.logger.info(`已热推到大屏: ${url}`);
    return 0;
  } catch (error) {
    options.logger.error(
      `推送到 ${url} 失败: ${error instanceof Error ? error.message : String(error)}`,
    );
    return 1;
  }
}

export async function runPropose(options: ProposeOptions): Promise<number> {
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

  // 探测同仓库的 dev/Desktop：命中就热推，让大屏立刻切到预演态。
  const baseUrl = options.url ?? (await detectDevServer(options.root, DEFAULT_PORT));
  if (baseUrl !== null) return pushRemote(baseUrl, proposal, options);

  try {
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
    printPreview(
      { proposal: active.proposal, evaluation: active.evaluation, progress: active.progress },
      options,
    );
    return 0;
  } catch (error) {
    if (error instanceof ProposalError) {
      options.logger.error(`方案不合法: ${error.message}`);
      return 2;
    }
    throw error;
  }
}
