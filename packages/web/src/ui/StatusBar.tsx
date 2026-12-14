/** 顶部状态栏：仓库热切换胶囊 / 分支 / 心跳 / 三个计数器 / 视图开关 / 导出。 */

import { useEffect, useRef, useState } from 'react';

import type { ApiState, ApiWorkspaceInfo } from '../drivers/api-types';
import type { HostBridge } from '../drivers/host-bridge';
import type { Level } from '../drivers/level';
import type { WorkspaceOpenInput } from '../session/useScadaSession';
import { WorkspaceQuickSwitch, workspaceLanguage } from './WorkspaceSwitcher';

interface StatusBarProps {
  readonly state: ApiState;
  readonly workspace: ApiWorkspaceInfo | null;
  readonly bridge: HostBridge;
  readonly onOpenWorkspace: (input: WorkspaceOpenInput) => Promise<{ ok: boolean; error?: string }>;
  readonly connected: boolean;
  readonly level: Level;
  readonly onlyChanged: boolean;
  readonly view: 'layered' | 'all';
  readonly direction: 'RIGHT' | 'DOWN';
  readonly showTypeOnly: boolean;
  readonly onToggleOnlyChanged: () => void;
  readonly onToggleView: () => void;
  readonly onToggleDirection: () => void;
  readonly onToggleTypeOnly: () => void;
  readonly onResetBaseline: () => void;
  readonly onOpenDrawer: (tab: 'journal' | 'version') => void;
  readonly onExport: (format: 'md' | 'json') => void;
  readonly drawerTab: 'journal' | 'version' | null;
}

function repoName(localRoot: string): string {
  const normalized = localRoot.replace(/\\/g, '/').replace(/\/+$/, '');
  const index = normalized.lastIndexOf('/');
  return index === -1 ? normalized : normalized.slice(index + 1);
}

export function StatusBar(props: StatusBarProps) {
  const { state, connected, onlyChanged, view } = props;
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const anchorRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!switcherOpen) return undefined;
    const onPointerDown = (event: PointerEvent): void => {
      if (anchorRef.current !== null && !anchorRef.current.contains(event.target as Node)) {
        setSwitcherOpen(false);
      }
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') setSwitcherOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [switcherOpen]);

  const openWorkspace = async (
    input: WorkspaceOpenInput,
  ): Promise<{ ok: boolean; error?: string }> => {
    const result = await props.onOpenWorkspace(input);
    if (result.ok) setSwitcherOpen(false);
    return result;
  };

  const red = state.alerts.filter((alert) => alert.severity === 'red').length;
  const amber = state.alerts.filter((alert) => alert.severity === 'amber').length;
  const changed =
    state.delta.files.added.length +
    state.delta.files.removed.length +
    state.delta.files.changed.length;

  const branch =
    state.git.isRepository && state.git.branch !== null
      ? `${state.git.branch} @ ${state.git.head === null ? '—' : state.git.head.slice(0, 7)}`
      : (state.git.reason ?? '非 Git 仓库');

  return (
    <header className="statusbar">
      <span className="brand">Code SCADA</span>
      <div className="workspace-anchor" ref={anchorRef}>
        <button
          type="button"
          className={`repo-pill${switcherOpen ? ' open' : ''}`}
          onClick={() => setSwitcherOpen((value) => !value)}
          title="切换工作区（热切换，不会重启服务）"
          aria-expanded={switcherOpen}
        >
          <span className="repo-name">{repoName(state.localRoot)}</span>
          <span className="repo-sep">·</span>
          <span className="repo-lang">{workspaceLanguage(state, props.workspace?.active ?? null)}</span>
          <span className="repo-caret">▾</span>
        </button>
        {switcherOpen ? (
          <WorkspaceQuickSwitch
            bridge={props.bridge}
            workspace={props.workspace}
            onOpen={openWorkspace}
          />
        ) : null}
      </div>
      <span className="git">{branch}</span>
      <span
        className={`heartbeat${connected ? '' : ' stale'}`}
        title={connected ? '实时监听中' : '与本地服务断开了'}
      />

      <span className="spacer" />

      <span className="counter">
        <b>{state.snapshot.files.length}</b>文件
      </span>
      <span className={`counter${changed > 0 ? ' changed' : ''}`}>
        <b>{changed}</b>变更
      </span>
      <span className={`counter${red > 0 ? ' red' : ''}`}>
        <b>{red}</b>红灯
      </span>
      <span className={`counter${amber > 0 ? ' amber' : ''}`}>
        <b>{amber}</b>提示
      </span>

      <span className="spacer" />

      <button
        type="button"
        className={view === 'all' ? 'active' : ''}
        onClick={props.onToggleView}
        title="全景文件图：画全部文件与跨层依赖，用来看具体哪两个文件违连"
      >
        全景
      </button>
      <button
        type="button"
        onClick={props.onToggleDirection}
        title="布局方向：横向流水线（LR）或纵向（TB）"
      >
        {props.direction === 'RIGHT' ? 'LR' : 'TB'}
      </button>
      <button
        type="button"
        className={props.showTypeOnly ? 'active' : ''}
        onClick={props.onToggleTypeOnly}
        title="显示纯 type-only 边（虚线）。默认关闭，避免类型引用淹没运行时主干"
      >
        类型边
      </button>
      <button
        type="button"
        className={onlyChanged ? 'active' : ''}
        onClick={props.onToggleOnlyChanged}
        title="只显示有红灯 / 黄灯 / 本次异变的节点"
      >
        仅看异变
      </button>
      <button
        type="button"
        onClick={() => props.onOpenDrawer('journal')}
        className={props.drawerTab === 'journal' ? 'active' : ''}
      >
        意图流
      </button>
      <button
        type="button"
        onClick={() => props.onOpenDrawer('version')}
        className={props.drawerTab === 'version' ? 'active' : ''}
      >
        版本轴
      </button>
      <button type="button" onClick={() => props.onExport('md')} title="下载 Markdown 报告">
        导出 MD
      </button>
      <button type="button" onClick={() => props.onExport('json')} title="下载 JSON 报告">
        JSON
      </button>
      <button
        type="button"
        className="danger"
        onClick={props.onResetBaseline}
        title="把基线顶到当前状态（之后所有异变从这里算）"
      >
        重置基线
      </button>
      <span className="counter" title={`当前层级 ${props.level.kind}`}>
        <b>{props.level.kind}</b>
      </span>
    </header>
  );
}
