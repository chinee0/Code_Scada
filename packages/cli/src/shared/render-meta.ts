/**
 * 报告头部的公共渲染件（采样边界 / 触及层 / 依赖标签）。
 *
 * 为什么放在 `shared/`：`drivers/store/report-render`（export、HTTP）与
 * `entry/commands/diff`（CLI diff）都要用同一套措辞，而 entry 不能 import drivers。
 * 这两块纯文本逻辑没有 I/O，落在最底层的 shared 里两边都能拿。
 */

import { compareStrings } from '@code-scada/core';
import type { AggregatedEdgeRef, LayerProjection, StructuralDelta } from '@code-scada/core';

import type { SamplingStats } from './sampling.js';
import type { LanguageId } from './language-detect.js';

export interface RenderMeta {
  readonly verbose?: boolean;
  readonly samplingStats?: SamplingStats;
  readonly samplingInclude?: readonly string[];
  readonly languages?: readonly LanguageId[] | undefined;
  readonly projection?: LayerProjection | null;
  readonly baseProjection?: LayerProjection | null;
}

const EDGE_KIND_LABEL: Readonly<Record<AggregatedEdgeRef['kind'], string>> = {
  value: 'value',
  type: 'type',
  'value+type': 'value+type',
};

/** `[value]` / `[type]` / `[value+type]`。 */
export function edgeKindTag(ref: AggregatedEdgeRef): string {
  return `[${EDGE_KIND_LABEL[ref.kind]}]`;
}

/** 跨层标注只在该 `verbose` 时才出现——合法跨层本身不是警报。 */
export function edgeCrossSuffix(ref: AggregatedEdgeRef, verbose: boolean): string {
  if (!verbose || !ref.isCrossLayer) return '';
  return `（跨层 ${ref.fromLayer ?? '?'} → ${ref.toLayer ?? '?'}）`;
}

/** 采样口径行；没有统计也没有 scope 时返回 null（不输出空话）。 */
export function renderSamplingLine(meta: RenderMeta): string | null {
  const stats = meta.samplingStats;
  const include = meta.samplingInclude ?? [];
  const languages = meta.languages ?? [];
  if (stats === undefined && include.length === 0 && languages.length === 0) return null;

  const parts: string[] = [];
  if (languages.length > 0) {
    parts.push(`语言 ${languages.includes('ts') && languages.includes('python') ? 'ts+python' : languages[0] === 'python' ? 'python' : 'ts'}`);
  }
  if (stats !== undefined) parts.push(`${stats.sampled} 文件`);
  if (include.length > 0) parts.push(`scope: ${include.join(', ')}`);
  if (stats !== undefined) {
    if (stats.excludedTests > 0) parts.push(`跳过测试 ${stats.excludedTests} 文件`);
    if (stats.excludedByRule > 0) parts.push(`规则排除 ${stats.excludedByRule} 文件`);
    if (stats.prunedDirs.length > 0) {
      const shown = stats.prunedDirs.slice(0, 6).join('、');
      const tail = stats.prunedDirs.length > 6 ? ` 等共 ${stats.prunedDirs.length} 个` : '';
      parts.push(`剪枝目录：${shown}${tail}`);
    }
  }
  return `- 采样：${parts.join('；')}`;
}

/** 触及层分布：按变动文件数降序、层名升序。 */
export function renderTouchedLayersLine(
  delta: StructuralDelta,
  projection: LayerProjection | null | undefined,
  baseProjection?: LayerProjection | null,
): string | null {
  if (projection === null || projection === undefined) return null;

  const files = new Set<string>([
    ...delta.files.added,
    ...delta.files.changed,
    ...delta.files.removed,
  ]);
  if (files.size === 0) return null;

  const counts = new Map<string, number>();
  for (const path of files) {
    const layer = projection.fileLayer[path] ?? baseProjection?.fileLayer[path] ?? '_unlayered';
    counts.set(layer, (counts.get(layer) ?? 0) + 1);
  }
  const ordered = [...counts.entries()].sort(
    (a, b) => b[1] - a[1] || compareStrings(a[0], b[0]),
  );
  return `- 触及层：${ordered.map(([layer, count]) => `${layer} ${count}`).join(' · ')}（共 ${files.size} 文件）`;
}
