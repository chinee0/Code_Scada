/** 顶部状态栏：仓库热切换胶囊 / 分支 / 心跳 / 三个计数器 / 视图开关 / 导出。 */

import { useEffect, useRef, useState } from 'react';

import type { ApiState, ApiWorkspaceInfo } from '../drivers/api-types';
import type { HostBridge } from '../drivers/host-bridge';
import type { Level } from '../drivers/level';
import type { MermaidPanel } from '../session/useMermaidExport';
import type { ActivityStore } from '../session/activity-store';
import type { WorktreesPanel } from '../session/useWorktrees';
import type { WorkspaceOpenInput, WorkspaceOpenMode } from '../session/useScadaSession';
import { ActivityToggle } from './ActivityToggle';
import { MermaidPopover } from './MermaidPopover';
import { WorktreePopover } from './WorktreePopover';
import { WorkspaceQuickSwitch, workspaceLanguage } from './WorkspaceSwitcher';

interface StatusBarProps {
  readonly state: ApiState;
  readonly workspace: ApiWorkspaceInfo | null;
  readonly bridge: HostBridge;
  readonly onOpenWorkspace: (
    input: WorkspaceOpenInput,
    mode: WorkspaceOpenMode,
  ) => Promise<{ ok: boolean; error?: string }>;
  readonly connected: boolean;
  readonly activityStore: ActivityStore;
  readonly showCursors: boolean;
  readonly onToggleCursors: () => void;
  readonly showCrossWorktree: boolean;
  readonly onToggleCrossWorktree: () => void;
  readonly worktrees: WorktreesPanel;
  readonly onFocusTab: (tabId: string) => void;
  /** 全局方案收件箱入口（打开时由会话钩子拉取 GET /api/inbox）。 */
  readonly inbox: { readonly open: boolean; readonly toggle: () => void };
  /** 只读观察：打开/切换项目与重置基线等写操作禁用。 */
  readonly readonly?: boolean;
  readonly onRemoveRecent?: (root: string) => void;
  readonly onClearRecent?: () => void;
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
  /** 顶栏「MMD ▾」浮层的全部状态（网络逻辑在 session 层）。 */
  readonly mmd: MermaidPanel;
  /** 顶栏「拟修改」入口：有方案时显示数量，激活态亮青色边框。 */
  readonly proposal: {
    readonly count: number;
    readonly active: boolean;
    readonly open: boolean;
    readonly toggle: () => void;
  };
}

function repoName(localRoot: string): string {
  const normalized = localRoot.replace(/\\/g, '/').replace(/\/+$/, '');
  const index = normalized.lastIndexOf('/');
  return index === -1 ? normalized : normalized.slice(index + 1);
}

export function StatusBar(props: StatusBarProps) {
  const { state, connected, onlyChanged, view, mmd } = props;
  const [switcherOpen, setSwitcherOpen] = useState(false);
  const anchorRef = useRef<HTMLDivElement>(null);
  const mmdRef = useRef<HTMLDivElement>(null);
  const wtRef = useRef<HTMLDivElement>(null);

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

  // 与「切仓胶囊」互斥：两个浮层都要能点空白或 Esc 关闭，且不能同时竖在同一条顶栏上。
  useEffect(() => {
    if (!mmd.open) return undefined;
    const onPointerDown = (event: PointerEvent): void => {
      if (mmdRef.current !== null && !mmdRef.current.contains(event.target as Node)) mmd.close();
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') mmd.close();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [mmd.open, mmd.close]);

  useEffect(() => {
    if (!props.worktrees.open) return undefined;
    const onPointerDown = (event: PointerEvent): void => {
      if (wtRef.current !== null && !wtRef.current.contains(event.target as Node)) {
        props.worktrees.close();
      }
    };
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') props.worktrees.close();
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [props.worktrees.open, props.worktrees.close]);

  const openWorkspace = async (
    input: WorkspaceOpenInput,
    mode: WorkspaceOpenMode,
  ): Promise<{ ok: boolean; error?: string }> => {
    const result = await props.onOpenWorkspace(input, mode);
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

  const readonly = props.readonly === true;
  return (
    <header className={`statusbar${readonly ? ' readonly' : ''}`}>
      <span className="brand">Code SCADA</span>
      {readonly ? <span className="readonly-pill">只读</span> : null}
      <div className="workspace-anchor" ref={anchorRef}>
        <button
          type="button"
          className={`repo-pill${switcherOpen ? ' open' : ''}`}
          disabled={readonly}
          onClick={() => {
            setSwitcherOpen((value) => !value);
            mmd.close();
            props.worktrees.close();
          }}
          title={readonly ? '只读观察模式：不能打开或切换项目' : '切换工作区（热切换，不会重启服务）'}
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
            readonly={readonly}
            onRemoveRecent={props.onRemoveRecent}
            onClearRecent={props.onClearRecent}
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

      <ActivityToggle
        store={props.activityStore}
        enabled={props.showCursors}
        onToggle={props.onToggleCursors}
        showCrossWorktree={props.showCrossWorktree}
      />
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
      <button
        type="button"
        className={`inbox-trigger${props.inbox.open ? ' active' : ''}`}
        onClick={props.inbox.toggle}
        title="全局方案收件箱：扫描所有工作区的拟修改方案（含 Agent worktree）"
        aria-expanded={props.inbox.open}
      >
        收件箱
      </button>
      <button
        type="button"
        className={`proposal-trigger${props.proposal.active ? ' active' : ''}`}
        onClick={props.proposal.toggle}
        title="拟修改：导入方案 JSON、查看预演告警与落地进度（只预览，不改代码）"
        aria-expanded={props.proposal.open}
      >
        拟修改{props.proposal.count > 0 ? ` · ${props.proposal.count}` : ''}
      </button>
      <button type="button" onClick={() => props.onExport('md')} title="下载 Markdown 报告">
        导出 MD
      </button>
      <button type="button" onClick={() => props.onExport('json')} title="下载 JSON 报告">
        JSON
      </button>
      <div className="mmd-anchor" ref={mmdRef}>
        <button
          type="button"
          className={`mmd-trigger${mmd.open ? ' open' : ''}`}
          onClick={() => {
            mmd.toggle();
            setSwitcherOpen(false);
            props.worktrees.close();
          }}
          title="导出 Mermaid 结构图（四档粒度、可一键复制给审阅 AI）"
          aria-expanded={mmd.open}
        >
          MMD <span className="mmd-caret">▾</span>
        </button>
        {mmd.open ? <MermaidPopover panel={mmd} /> : null}
      </div>
      {state.git.isRepository ? (
        <div className="wt-anchor" ref={wtRef}>
          <button
            type="button"
            className={`wt-trigger${props.worktrees.open ? ' open' : ''}`}
            onClick={() => {
              props.worktrees.toggle();
              setSwitcherOpen(false);
              mmd.close();
            }}
            title="Git Worktrees：查看兄弟工作树，一键继承 scope 与配置打开"
            aria-expanded={props.worktrees.open}
          >
            Worktrees <span className="wt-caret">▾</span>
          </button>
          {props.worktrees.open ? (
            <WorktreePopover
              panel={props.worktrees}
              readonly={readonly}
              showCrossWorktree={props.showCrossWorktree}
              onToggleCrossWorktree={props.onToggleCrossWorktree}
              onFocusTab={props.onFocusTab}
            />
          ) : null}
        </div>
      ) : null}
      <button
        type="button"
        className="danger"
        disabled={readonly}
        onClick={props.onResetBaseline}
        title={readonly ? '只读观察模式：不能重置基线' : '把基线顶到当前状态（之后所有异变从这里算）'}
      >
        重置基线
      </button>
      <span className="counter" title={`当前层级 ${props.level.kind}`}>
        <b>{props.level.kind}</b>
      </span>
    </header>
  );
}
