/**
 * 顶栏「MMD ▾」锚定浮层：跨 AI 审阅的导出面板。
 *
 * 对齐 ISA-101 锚定浮层规范（380px、1px 边框、无霓虹渐变、与 `WorkspaceQuickSwitch`
 * 同款交互）：这里只放**真实生效**的开关，不放占位项——所有开关都进 `MermaidQuery`，
 * 直接改变服务端渲染结果。
 *
 * 本文件不发请求：数据来自 `session/useMermaidExport`，所以 `ui/` 里没有裸 `fetch`。
 */

import { useEffect, useState } from 'react';

import { copyText, fencedMermaid } from '../drivers/clipboard';
import type { MermaidLevel, MermaidPanel } from '../session/useMermaidExport';

interface LevelOption {
  readonly value: MermaidLevel;
  readonly label: string;
  readonly recommended?: boolean;
}

const LEVELS: readonly LevelOption[] = [
  { value: 'impact', label: '影响子图', recommended: true },
  { value: 'L1', label: 'L1 总览' },
  { value: 'L2', label: '当前 L2' },
  { value: 'all', label: '全量' },
];

const HINTS: Readonly<Record<MermaidLevel, string>> = {
  impact: '只画异变 / 告警 / 拟修改及其 1 跳邻居：给审阅 AI 的最小充分上下文。',
  L1: '只画层与层之间谁依赖谁、哪条线红了；改架构方向时用这档。',
  L2: '单层内部按子目录分包，并补上跨界邻居作为边界参考。',
  all: '全量文件按层分包；超过节点上限会按"拟修改 > 红灯 > 异变"裁剪。',
};

export function MermaidPopover({ panel }: { readonly panel: MermaidPanel }) {
  const { query, exported, layers, canvasLayer } = panel;
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);

  useEffect(() => {
    if (!copied) return undefined;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  const choose = (level: MermaidLevel): void => {
    if (level !== 'L2') {
      panel.change({ level });
      return;
    }
    // 画布在 L2/L3 时自动预填该层；在 L1 时退到第一层，保证"直接选层导出"可用。
    panel.change({ level, layer: query.layer ?? canvasLayer ?? layers[0] ?? null });
  };

  const copy = async (): Promise<void> => {
    const ok = await copyText(fencedMermaid(exported.code));
    setCopied(ok);
    setCopyFailed(!ok);
  };

  const preview =
    exported.error !== null
      ? `导出失败：${exported.error}`
      : exported.code !== ''
        ? exported.code
        : exported.loading
          ? '正在生成…'
          : '（尚未生成）';

  const metrics = exported.metrics;

  return (
    <div className="mmd-popover" role="dialog" aria-label="导出 Mermaid">
      <div className="mmd-head">
        <span className="mmd-title">导出 Mermaid（跨 AI 审阅）</span>
        <button type="button" className="mmd-close" onClick={panel.close} title="关闭（Esc）">
          ×
        </button>
      </div>

      <div className="mmd-seg" role="group" aria-label="粒度">
        {LEVELS.map((option) => (
          <button
            key={option.value}
            type="button"
            className={query.level === option.value ? 'active' : ''}
            onClick={() => choose(option.value)}
          >
            {option.label}
            {option.recommended === true ? <span className="mmd-badge">推荐</span> : null}
          </button>
        ))}
      </div>
      <div className="mmd-hint">{HINTS[query.level]}</div>

      {query.level === 'L2' ? (
        <label className="mmd-layer">
          <span>层</span>
          <select
            value={query.layer ?? ''}
            onChange={(event) => panel.change({ layer: event.target.value })}
          >
            {layers.length === 0 ? <option value="">（无可用层）</option> : null}
            {layers.map((name) => (
              <option key={name} value={name}>
                {name}
              </option>
            ))}
          </select>
        </label>
      ) : null}

      <div className="mmd-toggles">
        <label className="mmd-check">
          <input
            type="checkbox"
            checked={query.includeHeader}
            onChange={(event) => panel.change({ includeHeader: event.target.checked })}
          />
          附带顶部 %% 架构摘要与告警头
        </label>
        <label className="mmd-check">
          <input
            type="checkbox"
            checked={query.includeTypeOnly}
            onChange={(event) => panel.change({ includeTypeOnly: event.target.checked })}
          />
          包含纯类型依赖边 (type-only)
        </label>
        <label className="mmd-check">
          <input
            type="checkbox"
            checked={query.includeExternal}
            onChange={(event) => panel.change({ includeExternal: event.target.checked })}
          />
          包含外部模块 (includeExternal)
        </label>
        {panel.hasProposal ? (
          <label className="mmd-check">
            <input
              type="checkbox"
              checked={query.proposal === 'active'}
              onChange={(event) =>
                panel.change({ proposal: event.target.checked ? 'active' : 'none' })
              }
            />
            包含拟修改叠加态（青色虚线 plan 块）
          </label>
        ) : null}
      </div>

      <pre className="mmd-preview">{preview}</pre>

      <div className="mmd-metrics">
        <span className="mono">
          {metrics === null
            ? '—'
            : `${metrics.nodeCount} 节点 · ${metrics.edgeCount} 边 · ${metrics.lineCount} 行 · ≈ ${metrics.estimatedTokens} tokens`}
        </span>
        {metrics?.truncated === true ? (
          <span className="mmd-warn">已截断，省略 {metrics.omittedNodes} 节点</span>
        ) : null}
        <span className="spacer" />
        <button type="button" className="mmd-refresh" onClick={exported.refresh} title="重新生成">
          {exported.loading ? '生成中…' : '刷新'}
        </button>
      </div>

      <div className="mmd-actions">
        <button
          type="button"
          className="mmd-primary"
          onClick={() => void copy()}
          disabled={exported.code === ''}
        >
          {copied ? '✓ 已复制' : copyFailed ? '复制失败，请手动选中' : '一键复制给 AI（含 ```mermaid）'}
        </button>
        <a className="mmd-secondary" href={exported.downloadUrl} download>
          下载 .mmd
        </a>
      </div>
    </div>
  );
}
