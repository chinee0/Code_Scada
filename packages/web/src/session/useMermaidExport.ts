/**
 * Mermaid 导出的会话钩子：`GET /api/export?format=mmd&meta=1` 的唯一调用点。
 *
 * 为什么单独一个文件：`ui/` 不许出现裸 `fetch`，而浮层又必须能"实时预览 + 指标条 + 下载"。
 * 所以网络与取消逻辑全部收在这里，浮层只拿 `code / metrics / loading / error / downloadUrl`。
 *
 * 取消必须真做：快速切换四档粒度时，先发的请求很可能后到，
 * 不 abort 就会让预览框闪回上一个粒度的内容。`AbortController` 是唯一解。
 *
 * `useMermaidPanel` 把浮层的 open/query 状态也收进来：装配代码留在 `AppShell` 里
 * 会让它逼近 400 行红线，而"打开浮层时把 type-only 开关对齐画布"这种规则本来就属于会话层。
 */

import { useCallback, useEffect, useMemo, useState } from 'react';

import { appendTabParam } from '../drivers/api-url';
import type { ApiState } from '../drivers/api-types';

export type MermaidLevel = 'L1' | 'L2' | 'all' | 'impact';

/** 导谁的世界：`active` = 预演态（若存在），`none` = 只看真实代码。 */
export type ProposalScope = 'active' | 'none';

/** 渲染参数。`layer` 只在 `level === 'L2'` 时有意义。 */
export interface MermaidQuery {
  readonly level: MermaidLevel;
  readonly layer: string | null;
  readonly direction: 'LR' | 'TB';
  readonly includeTypeOnly: boolean;
  readonly includeExternal: boolean;
  readonly includeHeader: boolean;
  readonly proposal: ProposalScope;
}

export interface MermaidMetrics {
  readonly nodeCount: number;
  readonly edgeCount: number;
  readonly lineCount: number;
  readonly estimatedTokens: number;
  readonly truncated: boolean;
  readonly omittedNodes: number;
  readonly filename: string;
}

export interface MermaidExport {
  readonly code: string;
  readonly metrics: MermaidMetrics | null;
  readonly loading: boolean;
  readonly error: string | null;
  /** 原始 `.mmd` 下载地址（服务端带 attachment 头）。 */
  readonly downloadUrl: string;
  readonly refresh: () => void;
}

/** 顶栏浮层需要的全部状态：AppShell 装配、StatusBar 渲染。 */
export interface MermaidPanel {
  readonly open: boolean;
  readonly exported: MermaidExport;
  readonly query: MermaidQuery;
  readonly layers: readonly string[];
  readonly canvasLayer: string | null;
  /** 有激活方案时才显示"包含拟修改叠加态"开关——没有方案时放个永远无效的开关就是假开关。 */
  readonly hasProposal: boolean;
  readonly toggle: () => void;
  readonly close: () => void;
  readonly change: (patch: Partial<MermaidQuery>) => void;
}

function exportUrl(query: MermaidQuery, meta: boolean, tabId: string | null): string {
  const params = new URLSearchParams({ format: 'mmd', level: query.level });
  params.set('direction', query.direction);
  if (query.level === 'L2' && query.layer !== null && query.layer !== '') {
    params.set('layer', query.layer);
  }
  if (query.includeTypeOnly) params.set('includeTypeOnly', '1');
  if (query.includeExternal) params.set('includeExternal', '1');
  if (!query.includeHeader) params.set('includeHeader', '0');
  if (query.proposal === 'none') params.set('proposal', 'none');
  if (meta) params.set('meta', '1');
  return appendTabParam(`/api/export?${params.toString()}`, tabId);
}

interface MetaBody extends Partial<MermaidMetrics> {
  readonly code?: string;
  readonly error?: string;
}

/**
 * `revision` 是"当前预演态"的指纹（方案 id + 落地进度）。
 * 方案一激活/落码，指纹就变 → 自动重拉预览，不需要用户手点刷新。
 */
export function useMermaidExport(
  enabled: boolean,
  query: MermaidQuery,
  revision = '',
  tabId: string | null = null,
): MermaidExport {
  const [code, setCode] = useState('');
  const [metrics, setMetrics] = useState<MermaidMetrics | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  const metaUrl = useMemo(
    () => exportUrl(query, true, tabId),
    [
      query.level,
      query.layer,
      query.direction,
      query.includeTypeOnly,
      query.includeExternal,
      query.includeHeader,
      query.proposal,
      tabId,
    ],
  );
  const downloadUrl = useMemo(
    () => exportUrl(query, false, tabId),
    [
      query.level,
      query.layer,
      query.direction,
      query.includeTypeOnly,
      query.includeExternal,
      query.includeHeader,
      query.proposal,
      tabId,
    ],
  );

  useEffect(() => {
    if (!enabled) return undefined;
    const controller = new AbortController();
    setLoading(true);

    void (async (): Promise<void> => {
      try {
        const response = await fetch(metaUrl, { signal: controller.signal });
        const body = (await response.json()) as MetaBody;
        if (controller.signal.aborted) return;
        if (!response.ok || typeof body.code !== 'string') {
          throw new Error(body.error ?? `HTTP ${response.status}`);
        }
        setCode(body.code);
        setMetrics({
          nodeCount: body.nodeCount ?? 0,
          edgeCount: body.edgeCount ?? 0,
          lineCount: body.lineCount ?? 0,
          estimatedTokens: body.estimatedTokens ?? 0,
          truncated: body.truncated === true,
          omittedNodes: body.omittedNodes ?? 0,
          filename: body.filename ?? 'code-scada.mmd',
        });
        setError(null);
      } catch (cause) {
        if (controller.signal.aborted) return;
        setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    })();

    return () => controller.abort();
  }, [enabled, metaUrl, nonce, revision]);

  const refresh = useCallback(() => setNonce((value) => value + 1), []);

  return { code, metrics, loading, error, downloadUrl, refresh };
}

const DEFAULT_QUERY: MermaidQuery = {
  level: 'impact',
  layer: null,
  direction: 'LR',
  includeTypeOnly: false,
  includeExternal: false,
  includeHeader: true,
  proposal: 'active',
};

/** 顶栏 `MMD ▾` 浮层的完整状态机（open + query + 请求 + 派生数据）。 */
export function useMermaidPanel(input: {
  readonly state: ApiState | null;
  readonly canvasLayer: string | null;
  readonly showTypeOnly: boolean;
  readonly hasProposal: boolean;
  /** 正在查看的标签（`?tab=`）；缺省为服务端焦点标签。 */
  readonly tabId?: string | null;
  /** 预演态指纹：变化即重拉（方案切换 / 落码推进）。 */
  readonly revision?: string;
}): MermaidPanel {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState<MermaidQuery>(DEFAULT_QUERY);

  const layers = useMemo(
    () => (input.state === null ? [] : input.state.projection.layers.map((layer) => layer.name)),
    [input.state],
  );

  // L2 必须有层：优先用画布当前层，其次第一层——保证"在 L1 也能直接选层导出"。
  const effective = useMemo<MermaidQuery>(
    () => ({
      ...query,
      layer:
        query.level === 'L2' ? (query.layer ?? input.canvasLayer ?? layers[0] ?? null) : null,
    }),
    [query, input.canvasLayer, layers],
  );

  const exported = useMermaidExport(open, effective, input.revision ?? '', input.tabId ?? null);

  const toggle = useCallback(() => {
    // 首次展开时把 type-only 开关对齐画布当前口径（"默认跟随 showTypeOnly"）。
    if (!open) setQuery((value) => ({ ...value, includeTypeOnly: input.showTypeOnly }));
    setOpen(!open);
  }, [open, input.showTypeOnly]);

  const close = useCallback(() => setOpen(false), []);
  const change = useCallback(
    (patch: Partial<MermaidQuery>) => setQuery((value) => ({ ...value, ...patch })),
    [],
  );

  return {
    open,
    exported,
    query: effective,
    layers,
    canvasLayer: input.canvasLayer,
    hasProposal: input.hasProposal,
    toggle,
    close,
    change,
  };
}
