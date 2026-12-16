/**
 * 右侧「拟修改方案」面板：方案切换 / 导入 JSON / 预演告警 / 变更明细 / 落地对账 / 动作条。
 *
 * 组织原则（ISA-101 同一条）：**红灯置顶，其余按"要不要动手"排序**。
 * 预演新增红灯永远排最前，其次是"消除了哪些旧告警"，然后才是变更明细与进度。
 *
 * 本文件不发网络请求：所有写操作都走 `session/useProposals` 传进来的回调。
 */

import { useEffect, useState } from 'react';

import { appendTabParam } from '../drivers/api-url';
import {
  PLAN_STATUS_LABEL,
  PLAN_STATUS_MARK,
  type ApiActiveProposal,
  type ApiProposalSummary,
  type ProposalNodeStatus,
} from '../drivers/proposal-types';

interface ProposalPanelProps {
  readonly proposals: readonly ApiProposalSummary[];
  readonly active: ApiActiveProposal | null;
  readonly busy: boolean;
  /** 只读观察：导入 / 激活 / 删除 / 退出预览全部禁用。 */
  readonly readonly?: boolean;
  readonly tabId?: string | null;
  readonly error: string | null;
  readonly onActivate: (id: string) => void;
  readonly onDeactivate: () => void;
  readonly onRemove: (id: string) => void;
  readonly onImport: (text: string) => Promise<{ readonly ok: boolean; readonly error?: string }>;
  readonly onCopy: () => Promise<boolean>;
}

const CHANGE_ORDER: readonly ProposalNodeStatus[] = [
  'plan-add',
  'plan-modify',
  'plan-move',
  'plan-remove',
];

function ChangeList({ active }: { readonly active: ApiActiveProposal }) {
  const entries = Object.entries(active.evaluation.overlay.fileStatus);
  if (entries.length === 0) {
    return <p className="empty">这份方案没有文件级变更（可能只改了依赖）。</p>;
  }
  return (
    <ul className="pp-changes">
      {CHANGE_ORDER.map((status) => {
        const paths = entries
          .filter(([, value]) => value === status)
          .map(([path]) => path)
          .sort();
        if (paths.length === 0) return null;
        return paths.map((path) => (
          <li key={`${status}:${path}`} className={`plan-${status}`}>
            <span className="pp-mark">{PLAN_STATUS_MARK[status]}</span>
            <span className="pp-path">{path}</span>
            <span className="pp-tag">{PLAN_STATUS_LABEL[status]}</span>
          </li>
        ));
      })}
    </ul>
  );
}

function ChangeAlerts({ active }: { readonly active: ApiActiveProposal }) {
  const delta = active.evaluation.delta;
  const red = delta.alertsRaised.filter((alert) => alert.severity === 'red');
  const amber = delta.alertsRaised.filter((alert) => alert.severity === 'amber');
  const warnings = active.evaluation.warnings;
  const cleared = delta.alertsCleared ?? [];

  return (
    <>
      {red.length > 0 ? (
        <ul className="alert-list">
          {red.map((alert, index) => (
            <li key={`red-${alert.rule}-${String(index)}`} className="red">
              ✖ 预演新增红灯 · {alert.message}
              <span className="where">
                {alert.rule} ·{' '}
                {alert.layerFrom === null || alert.layerTo === null
                  ? alert.from
                  : `${alert.layerFrom} → ${alert.layerTo}`}
              </span>
            </li>
          ))}
        </ul>
      ) : (
        <p className="empty">预演没有新增红灯。</p>
      )}

      {amber.length > 0 ? (
        <p className="pp-dim">另有 {amber.length} 条预演新增提示（amber，不阻断）。</p>
      ) : null}

      {cleared.length > 0 ? (
        <p className="pp-cleared">✓ 预演消除 {cleared.length} 条现有告警</p>
      ) : null}

      {warnings.length === 0 ? (
        <p className="pp-cleared">✓ 补丁自检通过 · 无不存在路径</p>
      ) : (
        <ul className="alert-list">
          {warnings.map((warning, index) => (
            <li key={`warn-${String(index)}`} className="amber">
              ⚠ {warning}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function ProgressSection({ active }: { readonly active: ApiActiveProposal }) {
  const [open, setOpen] = useState(false);
  const progress = active.progress;
  const percent = Math.round(progress.ratio * 100);

  return (
    <div className="proposal-progress">
      <div
        className="pp-bar"
        role="progressbar"
        aria-valuenow={progress.landed}
        aria-valuemax={progress.total === 0 ? 1 : progress.total}
      >
        <span style={{ width: `${percent}%` }} />
      </div>
      <div className="pp-line">
        已落地 <b>{progress.landed}</b> / {progress.total} · 待落码 {progress.pending} · 计划外{' '}
        {progress.unplanned.length}
      </div>
      <button type="button" className="pp-toggle" onClick={() => setOpen((value) => !value)}>
        {open ? '收起核对项' : '展开核对项'}
      </button>
      {open ? (
        <>
          <ul className="pp-items">
            {progress.items.map((item, index) => (
              <li key={`${item.kind}-${String(index)}`} className={item.landed ? 'landed' : ''}>
                {item.landed ? '✓' : '·'} {item.label}
              </li>
            ))}
          </ul>
          {progress.unplanned.length > 0 ? (
            <>
              <div className="pp-subtitle">计划外改动（不在方案里）</div>
              <ul className="pp-items">
                {progress.unplanned.map((path) => (
                  <li key={path}>? {path}</li>
                ))}
              </ul>
            </>
          ) : null}
        </>
      ) : null}
    </div>
  );
}

export function PanelTabs({
  tab,
  proposalCount,
  onChange,
}: {
  readonly tab: 'detail' | 'proposal';
  readonly proposalCount: number;
  readonly onChange: (tab: 'detail' | 'proposal') => void;
}) {
  return (
    <div className="right-tabs" role="tablist" aria-label="右侧面板">
      {(['detail', 'proposal'] as const).map((value) => (
        <button
          key={value}
          type="button"
          role="tab"
          aria-selected={tab === value}
          className={tab === value ? 'active' : ''}
          onClick={() => onChange(value)}
        >
          {value === 'detail'
            ? '详情'
            : `拟修改${proposalCount > 0 ? ` · ${proposalCount}` : ''}`}
        </button>
      ))}
    </div>
  );
}

export function ProposalPanel(props: ProposalPanelProps) {
  const { proposals, active, busy, error } = props;
  const readonly = props.readonly === true;
  const tabId = props.tabId ?? null;
  const [importOpen, setImportOpen] = useState(proposals.length === 0);
  const [text, setText] = useState('');
  const [localError, setLocalError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return undefined;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  const submit = async (): Promise<void> => {
    setLocalError(null);
    const result = await props.onImport(text);
    if (!result.ok) {
      setLocalError(result.error ?? '导入失败');
      return;
    }
    setText('');
    setImportOpen(false);
  };

  const copy = async (): Promise<void> => {
    setCopied(await props.onCopy());
  };

  const shownError = localError ?? error;

  return (
    <aside className="panel proposal-panel">
      <h3>拟修改方案</h3>

      <div className="pp-plans">
        {proposals.map((proposal) => (
          <button
            key={proposal.id}
            type="button"
            className={proposal.active ? 'active' : ''}
            title={`${proposal.title}（点击切换预演）`}
            onClick={() => props.onActivate(proposal.id)}
            disabled={busy || readonly}
          >
            {proposal.title}
          </button>
        ))}
        {readonly ? null : (
          <button
            type="button"
            className="pp-import-toggle"
            onClick={() => setImportOpen((value) => !value)}
          >
            {importOpen ? '收起' : '+ 导入 JSON'}
          </button>
        )}
      </div>

      {importOpen && !readonly ? (
        <div className="proposal-import">
          <textarea
            className="mono"
            value={text}
            rows={8}
            spellCheck={false}
            placeholder='粘贴方案 JSON，例如 {"title":"拆分 delta","ops":{"removeFiles":["…"]}}'
            onChange={(event) => setText(event.target.value)}
          />
          <div className="pp-import-actions">
            <button
              type="button"
              className="primary"
              onClick={() => void submit()}
              disabled={busy || text.trim() === ''}
            >
              提交预演
            </button>
            <button
              type="button"
              onClick={() => {
                setText('');
                setLocalError(null);
              }}
            >
              清空
            </button>
          </div>
        </div>
      ) : null}

      {shownError === null ? null : <div className="pp-error">{shownError}</div>}

      {active === null ? (
        <p className="empty">
          {readonly
            ? '只读观察模式：当前标签没有激活的方案（方案操作已禁用）。'
            : '还没有激活的方案。粘一份 JSON 进来，或点上面的方案名切换预演——预演只影响这张图，不会改你的代码。'}
        </p>
      ) : (
        <>
          <div className="pp-summary">{active.evaluation.delta.summary}</div>

          <h3 className="pp-h">预演告警</h3>
          <ChangeAlerts active={active} />

          <h3 className="pp-h">变更明细</h3>
          <ChangeList active={active} />

          <h3 className="pp-h">落地对账（Plan vs. Reality）</h3>
          <ProgressSection active={active} />

          <div className="pp-actions">
            <button type="button" className="primary" onClick={() => void copy()} disabled={busy}>
              {copied ? '✓ 已复制' : '复制影响子图 MMD'}
            </button>
            <a
              className="pp-download"
              href={appendTabParam('/api/export?format=mmd&level=impact&proposal=active', tabId)}
              download
            >
              下载 .mmd
            </a>
            <button
              type="button"
              className="danger"
              disabled={busy || readonly}
              onClick={() => props.onRemove(active.proposal.id)}
            >
              删除方案
            </button>
            <button
              type="button"
              disabled={busy || readonly}
              onClick={props.onDeactivate}
            >
              退出预览
            </button>
          </div>
        </>
      )}
    </aside>
  );
}
