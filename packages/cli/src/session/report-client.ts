/**
 * 上报通道：把"我干了什么"送到能看见它的地方。
 *
 * 两条路，优先级明确：
 * 1. 探测本机默认端口上是否有**对着同一个仓库**的 `dev`，命中就 POST（会触发大屏实时推送）；
 * 2. 否则直接追加写 `.scada/journal.jsonl`。
 *
 * 探测必须核对 `localRoot`：6205 上很可能挂着另一个项目的 dev，盲投过去会静默污染那边的日志。
 */

import { MermaidError, renderMermaid } from '@code-scada/core';
import type {
  Alert,
  LayerProjection,
  MermaidLevel,
  MermaidResult,
  ProposalEvaluation,
  RefLabel,
  Snapshot,
  StructuralDelta,
} from '@code-scada/core';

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
  /** Mermaid 导出要用的当前快照（异变只描述"变了什么"，画图要的是"现在长什么样"）。 */
  readonly snapshot: Snapshot;
  readonly alerts: readonly Alert[];
  /** 仓名，只进顶部注释；空串表示未命名。 */
  readonly repoName: string;
  /** 报告头部要用的元信息（采样边界 / 触及层投影）。 */
  readonly samplingStats: SamplingStats | null;
  readonly samplingInclude: readonly string[];
  readonly languages?: readonly LanguageId[] | undefined;
  readonly projection: LayerProjection | null;
  /** 拟修改预演（激活或指定方案时给）；`null`/省略表示只导真实代码。 */
  readonly evaluation?: ProposalEvaluation | null;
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

/** Mermaid 导出参数：CLI / HTTP / MCP 三个入口共用同一份形状。 */
export interface MermaidExportOptions {
  readonly level: MermaidLevel;
  readonly layer?: string | null;
  readonly direction: 'LR' | 'TB';
  readonly includeTypeOnly: boolean;
  readonly includeExternal: boolean;
  readonly includeHeader: boolean;
  readonly maxNodes: number;
  /** `active`（默认）| `none` | 方案 id。 */
  readonly proposal?: string;
}

/** md/json 报告导出参数（形态与 v0.6 一致，只是被提到命名类型）。 */
export interface ReportExportOptions {
  readonly format: 'md' | 'json';
  readonly scope: 'journal' | 'current';
  readonly baseRef?: string | null;
  readonly verbose?: boolean;
}

export interface ExportedMermaid {
  readonly filename: string;
  readonly result: MermaidResult;
}

function baselineText(label: RefLabel): string {
  if (label.kind === 'git') return label.ref;
  if (label.kind === 'baseline') return label.name;
  return '工作区';
}

/**
 * 导出 Mermaid：只做"取内存态 → 调 core → 定文件名"。
 *
 * 渲染本身是 core 的纯函数（零 I/O、逐字节确定），所以这里没有任何模板逻辑；
 * 参数非法或层不存在由 `MermaidError` 冒泡，宿主统一翻译成退出码 2 / 400 / `isError`。
 */
export function exportMermaidFor(
  source: ReportSource,
  options: MermaidExportOptions,
): ExportedMermaid {
  // `none` 强制只看真实代码；否则用预演快照（虚拟世界）+ 叠加态标注。
  const evaluation = options.proposal === 'none' ? null : source.evaluation ?? null;
  const snapshot = evaluation === null ? source.snapshot : evaluation.virtualSnapshot;
  const projection = evaluation === null ? source.projection : evaluation.virtualProjection;
  const alerts = evaluation === null ? source.alerts : evaluation.virtualAlerts;
  const delta = evaluation === null ? source.delta : evaluation.delta;
  if (projection === null) {
    throw new MermaidError('当前没有层投影（尚未扫描到任何源文件），无法导出 Mermaid');
  }

  const layer = options.layer ?? null;
  const result = renderMermaid({
    snapshot,
    projection,
    alerts,
    delta,
    repoName: source.repoName,
    baselineLabel: baselineText(source.baselineLabel),
    ...(source.languages === undefined ? {} : { languages: source.languages }),
    ...(evaluation === null ? {} : { proposal: evaluation.overlay }),
    options: {
      level: options.level,
      ...(layer === null || layer === '' ? {} : { layer }),
      direction: options.direction,
      includeTypeOnly: options.includeTypeOnly,
      includeExternal: options.includeExternal,
      includeHeader: options.includeHeader,
      maxNodes: options.maxNodes,
    },
  });
  return { filename: `code-scada-${options.level}.mmd`, result };
}

/**
 * 导出报告：`current` 出当刻异变（可用 `baseRef` 指定对比基准），其余出 journal 存档。
 *
 * 放在这里而不是编排器里，是因为它只做"取数据 → 选模板 → 定文件名"，
 * 与集合差、与监听调度都无关。
 */
export function exportReportFor(
  source: ReportSource,
  options: ReportExportOptions,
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
