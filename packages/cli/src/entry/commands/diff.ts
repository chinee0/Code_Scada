/**
 * `diff <base> [head]`：两个版本之间的结构异变。
 *
 * 输出走 `stdout`（这是"命令结果"）；诊断走 `stderr`。
 * 退出码：0 = 算完了（**无论有多少红灯**）。零门禁意味着这里永远不会因为架构问题返回非零。
 */

import { aggregateEdgeChanges } from '@code-scada/core';

import type { RefDiff } from '../../session/snapshot-loader.js';
import type { LanguageId } from '../../shared/language-detect.js';
import type { Logger } from '../../shared/log.js';
import {
  edgeCrossSuffix,
  edgeKindTag,
  renderSamplingLine,
  renderTouchedLayersLine,
} from '../../shared/render-meta.js';
import type { RenderMeta } from '../../shared/render-meta.js';
import { createRuntime } from '../../session/runtime-factory.js';

export interface DiffOptions {
  readonly root: string;
  readonly base: string;
  readonly head: string;
  readonly includeTests: boolean | null;
  readonly configPath: string | null;
  /** 子树聚焦（--scope），与 scada.yaml 的 sampling.include 取并集。 */
  readonly scope: readonly string[];
  /** 显式 tsconfig（--tsconfig）；null 表示从 root 逐级向上查找。 */
  readonly tsconfigPath: string | null;
  readonly json: boolean;
  /** 附上合法跨层的标注（默认不标，避免噪声）。 */
  readonly verbose: boolean;
  readonly lang: readonly LanguageId[] | null;
  readonly pythonPaths: readonly string[];
  readonly logger: Logger;
}

function shortSha(sha: string | null): string {
  return sha === null ? '—' : sha.slice(0, 7);
}

/** 人读版本。刻意按"变了什么"分组，而不是按数据结构罗列。 */
export function renderDiffText(result: RefDiff, meta: RenderMeta = {}): string {
  const { delta } = result;
  const verbose = meta.verbose === true;
  const lines: string[] = [];
  lines.push('Code SCADA · 结构异变');
  lines.push(`  base  ${result.base.ref} (${shortSha(result.base.sha)})`);
  lines.push(`  head  ${result.head.ref} (${shortSha(result.head.sha)})`);
  lines.push('');
  lines.push(delta.summary);
  const sampling = renderSamplingLine(meta);
  if (sampling !== null) lines.push(sampling);
  const touched = renderTouchedLayersLine(delta, meta.projection);
  if (touched !== null) lines.push(touched);
  lines.push('');

  const pushList = (title: string, items: readonly string[]): void => {
    if (items.length === 0) return;
    lines.push(`${title}（${items.length}）`);
    for (const item of items) lines.push(`  ${item}`);
    lines.push('');
  };

  pushList(
    '新增文件',
    delta.files.added.map((path) => `+ ${path}`),
  );
  pushList(
    '删除文件',
    delta.files.removed.map((path) => `- ${path}`),
  );
  pushList(
    '修改文件',
    delta.files.changed.map((path) => `~ ${path}`),
  );
  pushList(
    '新增顶层声明',
    delta.declsAdded.map(
      (decl) => `+ ${decl.path}:${decl.line ?? '?'}  ${decl.kind} ${decl.name}`,
    ),
  );
  pushList(
    '删除顶层声明',
    delta.declsRemoved.map((decl) => `- ${decl.path}  ${decl.kind} ${decl.name}`),
  );
  pushList(
    '新增依赖',
    // 按 (from, to) 聚合：value + type 两条边只算一行。
    aggregateEdgeChanges(delta.edgesAdded).map(
      (ref) => `+ ${ref.from} → ${ref.to}  ${edgeKindTag(ref)}${edgeCrossSuffix(ref, verbose)}`,
    ),
  );
  pushList(
    '移除依赖',
    aggregateEdgeChanges(delta.edgesRemoved).map(
      (ref) => `- ${ref.from} → ${ref.to}  ${edgeKindTag(ref)}${edgeCrossSuffix(ref, verbose)}`,
    ),
  );
  pushList(
    '新增告警（只亮灯，不阻断）',
    delta.alertsRaised.map((alert) => {
      const where = alert.line === null ? alert.from : `${alert.from}:${alert.line}`;
      return `${alert.severity === 'red' ? '✖' : '!'} [${alert.severity}] ${alert.rule} ${where} — ${alert.message}`;
    }),
  );
  pushList(
    '消除告警',
    delta.alertsCleared.map((alert) => `✓ ${alert.rule} ${alert.from}`),
  );
  pushList(
    '新增运行时环',
    delta.cyclesAdded.map((cycle) => `⟳ ${cycle.scope}: ${cycle.members.join(' → ')}`),
  );
  pushList(
    '行数暴涨',
    delta.files.locSurges.map(
      (surge) => `! ${surge.path}  ${surge.from} → ${surge.to} (+${surge.delta})`,
    ),
  );

  return lines.join('\n').trimEnd();
}

export async function runDiff(options: DiffOptions): Promise<number> {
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

  const result = runtime.computeDiff({
    baseRef: options.base,
    headRef: options.head,
  });

  if (options.json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    process.stdout.write(
      `${renderDiffText(result, {
        verbose: options.verbose,
        projection: runtime.state.projection,
        samplingInclude: runtime.state.sampling.include ?? [],
        languages: runtime.state.sampling.languages,
        ...(runtime.state.samplingStats !== null
          ? { samplingStats: runtime.state.samplingStats }
          : {}),
      })}\n`,
    );
  }

  // 零门禁：这里永远返回 0。红灯不是错误，是信息。
  return 0;
}
