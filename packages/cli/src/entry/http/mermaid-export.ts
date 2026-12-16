/**
 * `GET /api/export?format=mmd` 的确定性 Mermaid 导出处理（从 routes.ts 拆出，避免越过 400 行红线）。
 *
 * - `meta=1` → `200 application/json`，给浮层做实时预览与指标条；
 * - 默认 → `200 text/plain` + `content-disposition`，浏览器直接落 `.mmd` 文件。
 *
 * 参数一律先校验再渲染：非法 `level` / `L2` 缺 `layer` / 非法 `maxNodes` 都返回 400，
 * 而不是让 core 抛到 500。
 */

import type { ServerResponse } from 'node:http';

import {
  MERMAID_DEFAULTS,
  MERMAID_DIRECTIONS,
  MERMAID_LEVELS,
  MermaidError,
  ProposalError,
} from '@code-scada/core';
import type { MermaidLevel } from '@code-scada/core';

import type { WorkspaceRuntime } from '../../session/workspace-session.js';
import { sendJson } from './respond.js';

export function handleMermaidExport(
  runtime: WorkspaceRuntime,
  params: URLSearchParams,
  response: ServerResponse,
): void {
  const rawLevel = params.get('level');
  const level = (rawLevel ?? MERMAID_DEFAULTS.level) as MermaidLevel;
  if (!MERMAID_LEVELS.includes(level)) {
    sendJson(response, 400, {
      error: `非法 level: ${rawLevel ?? ''}（可选 ${MERMAID_LEVELS.join(' / ')}）`,
    });
    return;
  }

  const rawDirection = params.get('direction');
  const direction = (rawDirection ?? MERMAID_DEFAULTS.direction) as 'LR' | 'TB';
  if (!MERMAID_DIRECTIONS.includes(direction)) {
    sendJson(response, 400, { error: `非法 direction: ${rawDirection ?? ''}（可选 LR / TB）` });
    return;
  }

  const layer = params.get('layer');
  if (level === 'L2' && (layer === null || layer.trim() === '')) {
    sendJson(response, 400, { error: 'level=L2 需要 layer 参数（层名，如 core-delta）' });
    return;
  }

  const rawMax = params.get('maxNodes');
  const maxNodes = rawMax === null ? MERMAID_DEFAULTS.maxNodes : Number(rawMax);
  if (!Number.isInteger(maxNodes) || maxNodes < 1) {
    sendJson(response, 400, { error: `非法 maxNodes: ${rawMax ?? ''}（必须是正整数）` });
    return;
  }

  try {
    const exported = runtime.exportMermaid({
      level,
      layer,
      direction,
      includeTypeOnly: params.get('includeTypeOnly') === '1',
      includeExternal: params.get('includeExternal') === '1',
      includeHeader: params.get('includeHeader') !== '0',
      maxNodes,
      proposal: params.get('proposal') ?? 'active',
    });

    if (params.get('meta') === '1') {
      const result = exported.result;
      sendJson(response, 200, {
        code: result.code,
        nodeCount: result.nodeCount,
        edgeCount: result.edgeCount,
        lineCount: result.lineCount,
        estimatedTokens: result.estimatedTokens,
        truncated: result.truncated,
        omittedNodes: result.omittedNodes,
        filename: exported.filename,
      });
      return;
    }

    response.writeHead(200, {
      'content-type': 'text/plain; charset=utf-8',
      'content-disposition': `attachment; filename="${exported.filename}"`,
      'cache-control': 'no-store',
    });
    response.end(exported.result.code);
  } catch (error) {
    // 层名/方案 id 写错都是用户输入问题 → 400，与 /api/diff 的未知 ref 同一口径。
    if (error instanceof MermaidError || error instanceof ProposalError) {
      sendJson(response, 400, { error: error.message });
      return;
    }
    throw error;
  }
}
