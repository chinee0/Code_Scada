/**
 * 上报通道：把"我干了什么"送到能看见它的地方。
 *
 * 两条路，优先级明确：
 * 1. 探测本机默认端口上是否有**对着同一个仓库**的 `dev`，命中就 POST（会触发大屏实时推送）；
 * 2. 否则直接追加写 `.scada/journal.jsonl`。
 *
 * 探测必须核对 `localRoot`：6205 上很可能挂着另一个项目的 dev，盲投过去会静默污染那边的日志。
 */

import type { LayerProjection, RefLabel, StructuralDelta } from '@code-scada/core';

import { appendJournalEntry, normalizeJournalInput, readJournalEntries } from '../drivers/store/journal.js';
import type { JournalEntry } from '../drivers/store/journal.js';

// 会话层转出：entry 若直接从这里取类型，就会多一条 entry → drivers 的边。
export type { JournalEntry };
import { renderCurrentDelta, renderJournal } from '../drivers/store/report-render.js';
import type { RenderMeta } from '../drivers/store/report-render.js';
import type { SamplingStats } from '../shared/sampling.js';
import type { LanguageId } from '../shared/language-detect.js';
import { DEFAULT_PORT, DETECT_TIMEOUT_MS } from '../shared/constants.js';
import type { Logger } from '../shared/log.js';

export interface ReportPayload {
  readonly feature: string;
  readonly measures: string;
  readonly notes?: string;
  readonly actor?: string;
}

/** 路径比较用：绝对化 + 统一分隔符 + 去掉尾斜杠 + 折大小写（Windows 不区分大小写）。 */
function normalizeRoot(path: string): string {
  return path.replace(/\\/g, '/').replace(/\/+$/, '').toLowerCase();
}

/**
 * 探测本机某端口上是否有**对着同一个仓库**的 `dev` 服务。
 * 只认 `localRoot` 严格相等；拿不到就当作"没有"，不打扰用户。
 */
export async function detectDevServer(
  root: string,
  port: number = DEFAULT_PORT,
  timeoutMs: number = DETECT_TIMEOUT_MS,
): Promise<string | null> {
  const base = `http://127.0.0.1:${port}`;
  try {
    const response = await fetch(`${base}/api/state`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) return null;
    const payload: unknown = await response.json();
    if (payload === null || typeof payload !== 'object') return null;
    const localRoot = (payload as { localRoot?: unknown }).localRoot;
    if (typeof localRoot !== 'string') return null;
    return normalizeRoot(localRoot) === normalizeRoot(root) ? base : null;
  } catch {
    return null;
  }
}

export async function postJournal(
  baseUrl: string,
  payload: ReportPayload,
  logger: Logger,
): Promise<boolean> {
  const url = `${baseUrl.replace(/\/+$/, '')}/api/journal`;
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
      signal: AbortSignal.timeout(2000),
    });
    if (!response.ok) {
      const text = await response.text();
      logger.warn(`服务端返回 ${response.status}: ${text.trim()}`);
      return false;
    }
    await response.text();
    return true;
  } catch (error) {
    logger.warn(`POST ${url} 失败: ${error instanceof Error ? error.message : String(error)}`);
    return false;
  }
}

/**
 * 渲染 journal 存档报告（不需要快照，所以不必建会话）。
 * entry 层要导出存档时调这个，而不是自己去 import `drivers/store`。
 */
export function renderJournalReport(
  root: string,
  format: 'md' | 'json',
  meta: RenderMeta = {},
): string {
  return renderJournal(readJournalEntries(root), format, meta);
}

/**
 * 本地落盘路径：把一条意图与**当刻**的客观异变绑定后追加进 journal。
 *
 * 绑定只在这一处发生——这是双通道唯一的交汇点，别的地方都不许拼这个词。
 */
export function appendIntent(input: {
  readonly root: string;
  readonly raw: unknown;
  readonly base: RefLabel;
  readonly delta: StructuralDelta;
}): JournalEntry {
  const normalized = normalizeJournalInput(input.raw);
  const entry: JournalEntry = {
    at: new Date().toISOString(),
    actor: normalized.actor ?? null,
    feature: normalized.feature,
    measures: normalized.measures,
    notes: normalized.notes ?? null,
    base: input.base,
    head: { kind: 'workspace' },
    delta: input.delta,
  };
  appendJournalEntry(input.root, entry);
  return entry;
}

export interface ReportSource {
  readonly delta: StructuralDelta;
  readonly baselineLabel: RefLabel;
  /** 报告头部要用的元信息（采样边界 / 触及层投影）。 */
  readonly samplingStats: SamplingStats | null;
  readonly samplingInclude: readonly string[];
  readonly languages?: readonly LanguageId[] | undefined;
  readonly projection: LayerProjection | null;
  readJournal(): readonly unknown[];
  computeDiff(options: { readonly baseRef: string; readonly headRef: string }): {
    readonly delta: StructuralDelta;
  };
}

export interface ExportedReport {
  readonly filename: string;
  readonly contentType: string;
  readonly body: string;
}

/**
 * 导出报告：`current` 出当刻异变（可用 `baseRef` 指定对比基准），其余出 journal 存档。
 *
 * 放在这里而不是编排器里，是因为它只做"取数据 → 选模板 → 定文件名"，
 * 与集合差、与监听调度都无关。
 */
export function exportReportFor(
  source: ReportSource,
  options: {
    readonly format: 'md' | 'json';
    readonly scope: 'journal' | 'current';
    readonly baseRef?: string | null;
    readonly verbose?: boolean;
  },
): ExportedReport {
  const contentType =
    options.format === 'json' ? 'application/json; charset=utf-8' : 'text/markdown; charset=utf-8';

  const meta = {
    verbose: options.verbose === true,
    ...(source.samplingStats !== null ? { samplingStats: source.samplingStats } : {}),
    samplingInclude: source.samplingInclude,
    ...(source.languages === undefined ? {} : { languages: source.languages }),
    projection: source.projection,
  };

  if (options.scope === 'current') {
    const baseRef = options.baseRef ?? null;
    const delta =
      baseRef === null || baseRef === ''
        ? source.delta
        : source.computeDiff({ baseRef, headRef: 'workspace' }).delta;
    return {
      filename: `code-scada-current.${options.format}`,
      contentType,
      body: renderCurrentDelta(delta, options.format, meta),
    };
  }

  return {
    filename: `code-scada-journal.${options.format}`,
    contentType,
    body: renderJournal(source.readJournal() as never, options.format, meta),
  };
}
