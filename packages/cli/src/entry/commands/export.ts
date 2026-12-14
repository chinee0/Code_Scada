/**
 * `export`：导出 Journal 存档或当前结构异变。
 *
 * 默认导出 Journal（人不常驻，存档更重要）；`--current` 导出当刻异变。
 * 两条路都不直接碰 `drivers/`：存档走 session 的渲染端口，当前异变走会话对象。
 */

import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { renderJournalReport } from '../../session/report-client.js';
import { createRuntime } from '../../session/runtime-factory.js';
import type { LanguageId } from '../../shared/language-detect.js';
import type { Logger } from '../../shared/log.js';

export interface ExportOptions {
  readonly root: string;
  readonly format: 'md' | 'json';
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

export async function runExport(options: ExportOptions): Promise<number> {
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
