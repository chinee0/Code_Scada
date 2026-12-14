/**
 * `export`：导出 Journal 存档、当前结构异变，或 Mermaid 结构图。
 *
 * 默认导出 Journal（人不常驻，存档更重要）；`--current` 导出当刻异变；
 * `--format mmd` 则直接扫描拓扑画图，**不要求 `--current`**（它画的是"现在长什么样"，
 * 不是"变了什么"）。三条路都不直接碰 `drivers/`：存档走 session 的渲染端口，
 * 当前异变与 Mermaid 都走会话对象。
 */

import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { MermaidError, ProposalError } from '@code-scada/core';
import type { MermaidLevel } from '@code-scada/core';

import { renderJournalReport } from '../../session/report-client.js';
import { createRuntime } from '../../session/runtime-factory.js';
import type { LanguageId } from '../../shared/language-detect.js';
import type { Logger } from '../../shared/log.js';

export interface ExportOptions {
  readonly root: string;
  readonly format: 'md' | 'json' | 'mmd';
  readonly out: string | null;
  readonly current: boolean;
  readonly includeTests: boolean | null;
  readonly configPath: string | null;
  /** 子树聚焦（--scope），与 scada.yaml 的 sampling.include 取并集。 */
  readonly scope: readonly string[];
  /** 显式 tsconfig（--tsconfig）；null 表示从 root 逐级向上查找。 */
  readonly tsconfigPath: string | null;
  /** 对比基准（--base，只在 --current 下有意义）。 */
  readonly baseRef: string | null;
  /** 附上合法跨层标注与更详细的列表。 */
  readonly verbose: boolean;
  readonly lang: readonly LanguageId[] | null;
  readonly pythonPaths: readonly string[];
  readonly logger: Logger;
  /* ---- Mermaid 专用（--format mmd 时生效） ---- */
  readonly level: MermaidLevel;
  readonly layer: string | null;
  readonly direction: 'LR' | 'TB';
  readonly includeTypeOnly: boolean;
  readonly includeExternal: boolean;
  readonly includeHeader: boolean;
  readonly maxNodes: number;
  /** `active`（默认）| `none` | 方案 id：决定导出真实世界还是预演世界。 */
  readonly proposal: string;
}

function emit(text: string, out: string | null, logger: Logger): void {
  if (out === null) {
    process.stdout.write(text);
    return;
  }
  const target = resolve(out);
  writeFileSync(target, text, 'utf8');
  logger.info(`已写入 ${target}`);
}

/** `--format mmd`：扫一遍拓扑 → core 纯函数渲染 → 写 `.mmd`（零模板代码）。 */
async function exportMermaid(options: ExportOptions): Promise<number> {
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

  try {
    const exported = runtime.exportMermaid({
      level: options.level,
      layer: options.layer,
      direction: options.direction,
      includeTypeOnly: options.includeTypeOnly,
      includeExternal: options.includeExternal,
      includeHeader: options.includeHeader,
      maxNodes: options.maxNodes,
      proposal: options.proposal,
    });
    if (options.out !== null) options.logger.info(exported.filename);
    if (options.verbose) {
      options.logger.info(
        `${exported.result.nodeCount} 节点 / ${exported.result.edgeCount} 边 / ${exported.result.lineCount} 行 / ≈ ${exported.result.estimatedTokens} tokens`,
      );
    }
    emit(exported.result.code, options.out, options.logger);
    return 0;
  } catch (error) {
    // 层名/方案 id 写错是用法问题，不是崩溃：退出码 2，且不打印栈。
    if (error instanceof MermaidError || error instanceof ProposalError) {
      options.logger.error(error.message);
      return 2;
    }
    throw error;
  }
}

export async function runExport(options: ExportOptions): Promise<number> {
  if (options.format === 'mmd') return exportMermaid(options);

  if (!options.current) {
    // 存档导出不需要快照，避免为了一次导出全量扫仓库。
    emit(
      renderJournalReport(options.root, options.format, { verbose: options.verbose }),
      options.out,
      options.logger,
    );
    return 0;
  }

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
  const report = runtime.exportReport({
    format: options.format,
    scope: 'current',
    baseRef: options.baseRef,
    verbose: options.verbose,
  });
  emit(report.body, options.out, options.logger);
  return 0;
}
