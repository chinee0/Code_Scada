/**
 * Mermaid 确定性导出：`core` 里唯一的公开入口。
 *
 * 纯函数，零 I/O，逐字节可复现——同一 `(snapshot, projection, alerts, delta, options)`
 * 永远产出同一串 `.mmd`（因此可以直接用 SHA-256 当"结构指纹"来比对）。
 *
 * 职责切分：
 * - 本文件：选项归一与校验（非法值越早抛越好，宿主据此给 400 / 退出码 2）；
 * - `mermaid-scope.ts`：这一档粒度画哪些节点/边（按层、按子目录、按 1 跳扩散）；
 * - `mermaid-emit.ts`：ID 分配后的字符串排版、转义、`classDef` 与 `linkStyle`。
 *
 * 四档粒度语义（与画布一致）：
 * - `L1` 层间拓扑：跳过 `from === to` 自环；层标签带文件数与红灯数；跨层红灯走 `==>`；
 * - `L2` 指定层：层内按子目录分包（层根散文件归 `（层根）`），并补跨界邻居作边界参考；
 * - `impact`：种子 = 异变 ∪ 告警 ∪ 拟修改，向外扩 1 跳；种子为空时回退 `L1` 并写明原因；
 * - `all`：全量文件；超 `maxNodes` 按"拟修改 > 红灯 > 异变 > 路径升序"裁剪并标注。
 */

import { MERMAID_DEFAULTS, MERMAID_DIRECTIONS, MERMAID_LEVELS, MermaidError } from '../model/mermaid.js';
import type { MermaidInput, MermaidOptions, MermaidResult } from '../model/mermaid.js';
import { collectAll, collectImpact, collectL1, collectL2 } from './mermaid-collect.js';
import { emitMermaid } from './mermaid-emit.js';
import { createScope, finalize } from './mermaid-scope.js';
import type { MermaidModel } from './mermaid-scope.js';

/** 归一选项：缺省补默认值，非法值抛 `MermaidError`（宿主翻成 400 / 退出码 2）。 */
export function resolveMermaidOptions(partial: Partial<MermaidOptions> = {}): MermaidOptions {
  const level = partial.level ?? MERMAID_DEFAULTS.level;
  if (!MERMAID_LEVELS.includes(level)) {
    throw new MermaidError(`非法粒度: ${String(level)}（可选 ${MERMAID_LEVELS.join(' / ')}）`);
  }

  const direction = partial.direction ?? MERMAID_DEFAULTS.direction;
  if (!MERMAID_DIRECTIONS.includes(direction)) {
    throw new MermaidError(`非法方向: ${String(direction)}（可选 ${MERMAID_DIRECTIONS.join(' / ')}）`);
  }

  const maxNodes = partial.maxNodes ?? MERMAID_DEFAULTS.maxNodes;
  if (!Number.isInteger(maxNodes) || maxNodes < 1) {
    throw new MermaidError(`maxNodes 必须是正整数，收到: ${String(maxNodes)}`);
  }

  const raw = partial.layer;
  const layer = raw === undefined || raw.trim() === '' ? null : raw.trim();
  if (level === 'L2' && layer === null) {
    throw new MermaidError('level=L2 必须指定 layer（层名，如 core-delta）');
  }

  return {
    level,
    ...(layer === null ? {} : { layer }),
    direction,
    includeTypeOnly: partial.includeTypeOnly ?? MERMAID_DEFAULTS.includeTypeOnly,
    includeExternal: partial.includeExternal ?? MERMAID_DEFAULTS.includeExternal,
    includeHeader: partial.includeHeader ?? MERMAID_DEFAULTS.includeHeader,
    maxNodes,
  };
}

/** 各档粒度的取材入口。非法 `layer` 由 `collectL2` 抛 `MermaidError`（宿主翻成 400）。 */
export function buildModel(input: MermaidInput, options: MermaidOptions): MermaidModel {
  const scope = createScope(input, options);
  if (options.level === 'L2') collectL2(scope);
  else if (options.level === 'all') collectAll(scope);
  else if (options.level === 'impact') collectImpact(scope);
  else collectL1(scope);
  return finalize(scope);
}

/** 渲染入口。返回值里的 `options` 是"实际生效"的那份（含默认值）。 */
export function renderMermaid(input: MermaidInput): MermaidResult {
  const options = resolveMermaidOptions(input.options);
  return emitMermaid(input, options, buildModel(input, options));
}

export type { ModelEdge, ModelGroup, ModelNode, MermaidModel, EdgeKind } from './mermaid-scope.js';
export { escapeLabel } from './mermaid-emit.js';
