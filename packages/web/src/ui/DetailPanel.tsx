/**
 * 右侧面板：L1/L2 概览 + L3 文件详情 + 编辑器跳转。
 *
 * 告警区按 ISA-101 的口径组织：
 * - **红灯永远置顶且全部展开**——"不允许"比"偏胖"重要，绝不能被几十条 amber 截断淹没；
 * - amber 按规则分组折叠（`largeFile · 41 条`），默认收起，点开才展开；
 * - 任何指向工作区文件的告警都能一键跳到 L3 详情（再点一次就能进编辑器）。
 */

import { useState } from 'react';

import type { ApiAlert, ApiState } from '../drivers/api-types';
import type { HostBridge } from '../drivers/host-bridge';
import type { Level } from '../drivers/level';

interface DetailPanelProps {
  readonly state: ApiState;
  readonly level: Level;
  /** 面板标题由 App 决定：实时 / 全景 / 版本对比 三种语境不同。 */
  readonly title: string;
  readonly bridge: HostBridge;
  readonly onOpenFile: (layer: string, path: string) => void;
}

const AMBER_PREVIEW = 50;

function AlertItem({
  alert,
  state,
  onOpenFile,
}: {
  readonly alert: ApiAlert;
  readonly state: ApiState;
  readonly onOpenFile: (layer: string, path: string) => void;
}) {
  const where = alert.line === null ? alert.from : `${alert.from}:${alert.line}`;
  const layer = state.projection.fileLayer[alert.from];
  return (
    <li className={alert.severity}>
      {layer === undefined ? (
        alert.message
      ) : (
        <button
          type="button"
          className="alert-link"
          title="跳到该文件的 L3 详情"
          onClick={() => onOpenFile(layer, alert.from)}
        >
          {alert.message}
        </button>
      )}
      <span className="where">
        {alert.rule} · {where}
      </span>
    </li>
  );
}

/** 红灯全展示；amber 按规则折叠。 */
function AlertSection({
  state,
  onOpenFile,
}: {
  readonly state: ApiState;
  readonly onOpenFile: (layer: string, path: string) => void;
}) {
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());

  const red = state.alerts.filter((alert) => alert.severity === 'red');
  const amber = state.alerts.filter((alert) => alert.severity === 'amber');

  const groups = new Map<string, ApiAlert[]>();
  for (const alert of amber) {
    const bucket = groups.get(alert.rule);
    if (bucket === undefined) groups.set(alert.rule, [alert]);
    else bucket.push(alert);
  }
  const orderedGroups = [...groups.entries()].sort(
    (a, b) => b[1].length - a[1].length || (a[0] < b[0] ? -1 : 1),
  );

  const toggle = (rule: string): void => {
    setExpanded((previous) => {
      const next = new Set(previous);
      if (next.has(rule)) next.delete(rule);
      else next.add(rule);
      return next;
    });
  };

  if (state.alerts.length === 0) {
    return <p className="empty">没有告警。正常态保持静默就是设计目标。</p>;
  }

  return (
    <>
      {red.length > 0 ? (
        <ul className="alert-list">
          {red.map((alert, index) => (
            <AlertItem
              key={`red-${alert.rule}-${alert.from}-${String(index)}`}
              alert={alert}
              state={state}
              onOpenFile={onOpenFile}
            />
          ))}
        </ul>
      ) : null}

      {orderedGroups.map(([rule, items]) => {
        const open = expanded.has(rule);
        return (
          <div key={rule}>
            <button type="button" className="alert-group" onClick={() => toggle(rule)}>
              {open ? '▾' : '▸'} {rule} · {items.length} 条
            </button>
            {open ? (
              <ul className="alert-list">
                {items.slice(0, AMBER_PREVIEW).map((alert, index) => (
                  <AlertItem
                    key={`amber-${rule}-${alert.from}-${String(index)}`}
                    alert={alert}
                    state={state}
                    onOpenFile={onOpenFile}
                  />
                ))}
              </ul>
            ) : null}
            {open && items.length > AMBER_PREVIEW ? (
              <p className="empty">还有 {items.length - AMBER_PREVIEW} 条未展示。</p>
            ) : null}
          </div>
        );
      })}
    </>
  );
}

function Overview({
  state,
  bridge,
  onOpenFile,
}: {
  readonly state: ApiState;
  readonly bridge: HostBridge;
  readonly onOpenFile: (layer: string, path: string) => void;
}) {
  const { delta } = state;
  // 说清楚"大屏上的异变是相对谁算的"：有 Git 时是 HEAD，不是某个历史提交。
  const baselineLabel = state.baseline.label;
  const baseline =
    baselineLabel.kind === 'git'
      ? `HEAD (${(baselineLabel.ref ?? '').slice(0, 7)}) → 当前工作区`
      : '启动时刻快照 → 当前工作区';

  const changedFiles = [...delta.files.added, ...delta.files.changed];

  const edgeCounts = {
    internal: state.snapshot.edges.filter((edge) => edge.targetKind === 'internal').length,
    external: state.snapshot.edges.filter((edge) => edge.targetKind === 'external').length,
    unresolved: state.snapshot.edges.filter((edge) => edge.confidence === 'maybe').length,
    typeOnly: state.snapshot.edges.filter((edge) => edge.typeOnly).length,
  };
  const redCount = state.alerts.filter((alert) => alert.severity === 'red').length;

  return (
    <div className="body">
      {(state.diagnostics ?? []).length > 0 ? (
        <div
          className="diagnostics"
          style={{
            border: '1px solid var(--amber, #f59e0b)',
            background: 'rgba(245, 158, 11, 0.1)',
            borderRadius: 4,
            padding: '8px 10px',
            marginBottom: 10,
            fontSize: 12,
            lineHeight: 1.5,
            color: '#fcd34d',
          }}
        >
          {(state.diagnostics ?? []).map((text) => (
            <p key={text} style={{ margin: 0 }}>
              ⚠ {text}
            </p>
          ))}
        </div>
      ) : null}

      <dl className="kv">
        <dt>基线</dt>
        <dd>{baseline}</dd>
        <dt>仓库</dt>
        <dd>{state.localRoot}</dd>
        <dt>配置</dt>
        <dd>{state.configSource ?? '零配置（自动推导分层）'}</dd>
        <dt>采样</dt>
        <dd>
          {state.snapshot.files.length} 文件
          {(state.sampling.include ?? []).length > 0
            ? ` · 聚焦 ${(state.sampling.include ?? []).join(', ')}`
            : ''}
          {state.sampling.includeTests ? ' · 含测试' : ''}
        </dd>
        <dt>边</dt>
        <dd>
          内部边 {edgeCounts.internal} · 外部包 {edgeCounts.external} · 未解析{' '}
          {edgeCounts.unresolved}
        </dd>
        <dt>类型边</dt>
        <dd>{edgeCounts.typeOnly} 条（type-only）</dd>
      </dl>

      <div className="diff-summary">{delta.summary}</div>

      {changedFiles.length > 0 ? (
        <>
          <h3 style={{ borderTop: '1px solid var(--border-soft)', marginTop: 8 }}>本次异变</h3>
          <ul className="edge-list">
            {changedFiles.slice(0, 40).map((path) => {
              const layer = state.projection.fileLayer[path] ?? '_';
              return (
                <li key={path}>
                  <button type="button" onClick={() => onOpenFile(layer, path)}>
                    {path}
                  </button>
                </li>
              );
            })}
          </ul>
        </>
      ) : null}

      <h3 style={{ borderTop: '1px solid var(--border-soft)', marginTop: 8 }}>
        告警 {state.alerts.length} 条
        {redCount > 0 ? <span style={{ color: '#ef4444' }}> · 红 {redCount}</span> : null}
      </h3>
      <AlertSection state={state} onOpenFile={onOpenFile} />
      <p className="empty" style={{ paddingLeft: 0 }}>
        在画布上点层钻入文件级子图，再点文件看详情。跳转编辑器由 HostBridge 负责（当前方案：
        {String(bridge.getLocalRoot !== undefined ? '浏览器 vscode://' : '')}）。
      </p>
    </div>
  );
}

function FileDetail({
  state,
  path,
  bridge,
}: {
  readonly state: ApiState;
  readonly path: string;
  readonly bridge: HostBridge;
}) {
  const file = state.snapshot.files.find((item) => item.path === path);
  const layer = state.projection.fileLayer[path] ?? '_';
  const out = state.snapshot.edges.filter((edge) => edge.from === path);
  const inbound = state.snapshot.edges.filter((edge) => edge.to === path);
  const alerts = state.alerts.filter(
    (alert) => alert.from === path || alert.to === path || (alert.members ?? []).includes(path),
  );

  if (file === undefined) {
    // 预演态里点"✕ 拟删"幽灵节点会走到这里：它是**虚拟世界**里已经删掉的文件，
    // 说清楚比报错重要——否则用户会以为画布挂了。
    const planned = state.proposalOverlay?.fileStatus[path];
    if (planned === 'plan-remove') {
      return (
        <div className="body empty">
          拟删除：{path}
          <br />
          这份方案生效后该文件将被删除（尚未真正删除，编辑器里还在）。
        </div>
      );
    }
    return <div className="body empty">文件不在当前快照里：{path}</div>;
  }

  return (
    <div className="body">
      <dl className="kv">
        <dt>路径</dt>
        <dd>{file.path}</dd>
        <dt>层</dt>
        <dd>{layer}</dd>
        <dt>行数</dt>
        <dd>{file.loc}</dd>
        <dt>声明</dt>
        <dd>{file.topLevelDecls.length}</dd>
        <dt>依赖</dt>
        <dd>
          出 {out.length} / 入 {inbound.length}
        </dd>
      </dl>

      <button type="button" onClick={() => bridge.openInEditor(file.path, 1)}>
        在编辑器打开
      </button>

      <h3 style={{ borderTop: '1px solid var(--border-soft)', marginTop: 10 }}>顶层声明</h3>
      {file.topLevelDecls.length === 0 ? (
        <p className="empty">没有顶层声明。</p>
      ) : (
        <ul className="decl-list">
          {file.topLevelDecls.map((decl) => (
            <li key={`${decl.kind}-${decl.name}-${String(decl.line)}`}>
              <span className="kind">{decl.kind}</span>
              <button type="button" onClick={() => bridge.openInEditor(file.path, decl.line)}>
                {decl.name}
              </button>
              <span style={{ color: 'var(--text-mute)' }}>:{decl.line}</span>
            </li>
          ))}
        </ul>
      )}

      <h3 style={{ borderTop: '1px solid var(--border-soft)', marginTop: 8 }}>依赖</h3>
      {out.length === 0 ? (
        <p className="empty">没有出边。</p>
      ) : (
        <ul className="edge-list">
          {out.map((edge) => (
            <li
              key={`${edge.from}-${edge.to}-${String(edge.line)}-${edge.typeOnly ? 't' : 'v'}-${edge.deferred === true ? 'd' : 'n'}`}
            >
              <span
                style={{
                  color: edge.targetKind === 'external' ? 'var(--text-mute)' : 'var(--text-dim)',
                }}
              >
                → {edge.to}
              </span>
              {edge.typeOnly ? (
                <span style={{ color: 'var(--text-mute)' }}>type-only</span>
              ) : null}
              {edge.deferred === true ? (
                <span style={{ color: 'var(--text-mute)' }}>deferred</span>
              ) : null}
            </li>
          ))}
        </ul>
      )}

      <h3 style={{ borderTop: '1px solid var(--border-soft)', marginTop: 8 }}>相关告警</h3>
      {alerts.length === 0 ? (
        <p className="empty">这个文件没有告警。</p>
      ) : (
        <ul className="alert-list">
          {alerts.map((alert, index) => (
            <li key={`${alert.rule}-${String(index)}`} className={alert.severity}>
              {alert.message}
              <span className="where">
                {alert.rule} · {alert.line === null ? alert.from : `${alert.from}:${alert.line}`}
              </span>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export function DetailPanel({ state, level, title, bridge, onOpenFile }: DetailPanelProps) {
  return (
    <aside className="panel">
      <h3>{title}</h3>
      {level.kind === 'L3' ? (
        <FileDetail state={state} path={level.path} bridge={bridge} />
      ) : (
        <Overview state={state} bridge={bridge} onOpenFile={onOpenFile} />
      )}
    </aside>
  );
}
