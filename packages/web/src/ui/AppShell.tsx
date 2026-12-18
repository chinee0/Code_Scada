/**
 * 顶层布局装配：把"数据（session）"和"看哪里（navigation）"拼成界面。
 *
 * 这里**不写 fetch、不写 WebSocket**，也不直接算图——图从 `graph/` 的构建函数来。
 * 横幅组与底部抽屉分别拆在 ShellBanners / DrawerDock，收件箱在 InboxDrawer。
 */

import { useCallback, useMemo, useRef, useState } from 'react';

import type { ApiState } from '../drivers/api-types';
import { resolveHostBridge } from '../drivers/host-bridge';
import { buildAllFilesGraph } from '../graph/build-all';
import { buildLayerGraph } from '../graph/build-l1';
import { buildFileGraph } from '../graph/build-l2';
import { EMPTY_GRAPH } from '../graph/model';
import { buildReadonlyDeepLink } from '../session/tab-selection';
import { useInbox } from '../session/useInbox';
import { useMermaidPanel } from '../session/useMermaidExport';
import { useNavigation } from '../session/useNavigation';
import { useProposals } from '../session/useProposals';
import { useScadaSession } from '../session/useScadaSession';
import type { WorkspaceOpenInput, WorkspaceOpenMode } from '../session/useScadaSession';
import { useTabViewState, tabViewOf } from '../session/useTabViewState';
import { useVersionCompare } from '../session/useVersionCompare';
import { useWorktrees } from '../session/useWorktrees';
import { Canvas } from './Canvas';
import { CanvasOverlay } from './CanvasOverlay';
import { DrawerDock } from './DrawerDock';
import { InboxDrawer } from './InboxDrawer';
import { RightColumn } from './RightColumn';
import { ShellBanners } from './ShellBanners';
import { StatusBar } from './StatusBar';
import { TabBar } from './TabBar';
import { WorkspaceWelcome } from './WorkspaceSwitcher';

export function App() {
  const session = useScadaSession();
  const nav = useNavigation();
  const [tabError, setTabError] = useState<string | null>(null);
  const [showCursors, setShowCursors] = useState(true);
  const [showCrossWorktree, setShowCrossWorktree] = useState(true);

  const compareHook = useVersionCompare({
    state: session.state,
    stateRef: session.stateRef,
    tabId: session.viewTabId,
    onEnter: () => nav.setSelectedId(null),
  });

  // 拟修改：激活/导入时自动退出对比模式并切到「拟修改」面板（与对比严格互斥）。
  const [panelTab, setPanelTab] = useState<'detail' | 'proposal'>('detail');
  const proposals = useProposals({
    state: session.state,
    tabId: session.viewTabId,
    readonly: session.readonly,
    onEnter: () => {
      compareHook.clear();
      setPanelTab('proposal');
    },
  });

  const handleSelectTab = (tabId: string): void => {
    setTabError(null);
    void session.focusTab(tabId);
  };
  const handleCloseTab = (tabId: string): void => {
    setTabError(null);
    void session.closeTab(tabId).then((result) => {
      if (!result.ok) setTabError(result.error ?? '关闭标签失败');
    });
  };
  const handleOpenWorkspace = async (
    input: WorkspaceOpenInput,
    mode: WorkspaceOpenMode = 'new_tab',
  ): Promise<{ ok: boolean; error?: string }> => {
    const result = await session.openWorkspace(input, mode);
    if (result.ok && mode !== 'new_window') {
      compareHook.clear();
      nav.resetToL1();
    }
    return result;
  };
  const worktrees = useWorktrees({
    tabId: session.viewTabId,
    localRoot: session.state?.localRoot ?? null,
    head: session.state?.git.head ?? null,
    onOpenWorkspace: handleOpenWorkspace,
  });
  const inbox = useInbox({
    onOpenItem: (item, mode) =>
      handleOpenWorkspace(
        {
          root: item.root,
          projectType: item.projectType,
          scope: item.scope,
          configPath: item.configPath,
          tsconfigPath: item.tsconfigPath,
          includeTests: item.includeTests,
          pythonPaths: item.pythonPaths,
          proposal: item.proposalId,
          restoreLastProposal: true,
        },
        mode,
      ),
    onFocusTab: handleSelectTab,
  });
  useTabViewState({
    ready: session.ready,
    viewTabId: session.viewTabId,
    activeTabId: session.activeTabId,
    tabs: session.tabs,
    state: session.state,
    readonly: session.readonly,
    nav,
    activeProposalId: proposals.activeId,
    activateProposal: proposals.activate,
  });
  // 画布范围键：对比模式固定全景；否则按导航态算。层名不进依赖（见 useNavigation 注释）。
  const isComparing = compareHook.compare !== null;
  const viewScope =
    isComparing || nav.view === 'all'
      ? 'all'
      : nav.level.kind === 'L1'
        ? 'L1'
        : `layer:${nav.level.layer}`;
  // 对比态优先（对比伪 state 已剥掉 overlay）；否则用预演生效态（未激活时就是真实态）。
  const shown: ApiState | null = isComparing ? compareHook.effectiveState : proposals.effectiveState;
  const shownRef = useRef<ApiState | null>(null);
  shownRef.current = shown;
  const graph = useMemo(() => {
    if (shown === null) return EMPTY_GRAPH;
    const options = { onlyChanged: nav.onlyChanged, includeTypeOnly: nav.showTypeOnly };
    if (viewScope === 'all') return buildAllFilesGraph(shown, options);
    if (viewScope === 'L1') return buildLayerGraph(shown, options);
    return buildFileGraph(shown, viewScope.slice('layer:'.length), options);
  }, [shown, viewScope, nav.onlyChanged, nav.showTypeOnly]);
  const goL1 = useCallback(() => {
    compareHook.clear();
    nav.resetToL1();
  }, [compareHook, nav]);

  const onToggleView = useCallback(() => {
    compareHook.clear();
    nav.toggleView();
  }, [compareHook, nav]);

  const bridge = useMemo(
    () =>
      resolveHostBridge({
        localRoot: session.state?.localRoot ?? '',
        scheme: session.state?.editorScheme ?? 'vscode',
      }),
    [session.state?.localRoot, session.state?.editorScheme],
  );

  /* ---- 顶栏「MMD ▾」浮层：open/query/请求全在 session 钩子里，这里只装配 ---- */
  const canvasLayer = nav.level.kind === 'L1' ? null : nav.level.layer;
  const mmdPanel = useMermaidPanel({
    state: shown,
    canvasLayer,
    showTypeOnly: nav.showTypeOnly,
    hasProposal: proposals.active !== null,
    tabId: session.viewTabId,
    revision: `${proposals.activeId ?? ''}:${proposals.active?.progress.landed ?? 0}`,
  });

  if (!session.ready) {
    return (
      <div className="app">
        <div className="empty">正在连接本地服务…</div>
      </div>
    );
  }

  if (session.state === null) {
    if (session.error !== null) {
      return (
        <div className="app">
          <div className="empty">
            {`连接失败：${session.error}（请确认 code-scada dev 正在运行）`}
          </div>
        </div>
      );
    }
    if (session.readonly) {
      return (
        <div className="app">
          <div className="empty">只读观察模式：当前没有可显示的标签（请用带 ?tab=&lt;id&gt; 的链接打开）</div>
        </div>
      );
    }
    return (
      <WorkspaceWelcome
        bridge={bridge}
        workspace={session.workspace}
        onOpen={handleOpenWorkspace}
        readonly={session.readonly}
        onRemoveRecent={session.removeRecent}
        onClearRecent={session.clearRecent}
      />
    );
  }

  const detailTitle = isComparing
    ? '版本对比 · 全景'
    : nav.view === 'all'
      ? '全景文件'
      : nav.level.kind === 'L1'
        ? 'L1 · 层间态势'
        : nav.level.kind === 'L2'
          ? `L2 · ${nav.level.layer}`
          : 'L3 · 文件详情';

  const emptyGraph = graph.nodes.length === 0;
  const internalEdgeCount =
    shown === null
      ? 0
      : shown.snapshot.edges.filter(
          (edge) => edge.targetKind === 'internal' && edge.confidence === 'certain',
        ).length;
  const noDepsHint = !emptyGraph && graph.level !== 'L1' && internalEdgeCount === 0;

  const viewedTabId = session.viewTabId ?? session.activeTabId;
  const viewedTab = session.tabs.find((tab) => tab.tabId === viewedTabId) ?? null;
  const viewState = tabViewOf(nav.view, nav.level);
  const readonlyLink =
    viewedTabId === null
      ? null
      : buildReadonlyDeepLink({
          origin: window.location.origin,
          pathname: window.location.pathname || '/',
          tabId: viewedTabId,
          view: viewState.view,
          layer: viewState.layer,
          proposalId: proposals.activeId ?? viewedTab?.activeProposalId ?? null,
        });

  return (
    <div className={`app${session.readonly ? ' readonly-mode' : ''}`}>
      <TabBar
        tabs={session.tabs}
        activeTabId={session.activeTabId}
        viewTabId={session.viewTabId}
        readonly={session.readonly}
        readonlyLink={readonlyLink}
        activityStore={session.activityStore}
        onSelect={handleSelectTab}
        onClose={handleCloseTab}
      />

      <ShellBanners
        readonly={session.readonly}
        tabError={tabError}
        onDismissTabError={() => setTabError(null)}
        activeProposal={proposals.active}
        proposalBusy={proposals.busy}
        onCopyProposal={proposals.copyImpactMermaid}
        onExitProposal={proposals.deactivate}
        compare={compareHook.compare}
        onExitCompare={goL1}
      />

      <StatusBar
        state={session.state}
        workspace={session.workspace}
        bridge={bridge}
        onOpenWorkspace={handleOpenWorkspace}
        connected={session.connected}
        readonly={session.readonly}
        onRemoveRecent={session.removeRecent}
        onClearRecent={session.clearRecent}
        activityStore={session.activityStore}
        showCursors={showCursors}
        onToggleCursors={() => setShowCursors((value) => !value)}
        showCrossWorktree={showCrossWorktree}
        onToggleCrossWorktree={() => setShowCrossWorktree((value) => !value)}
        worktrees={worktrees}
        onFocusTab={handleSelectTab}
        inbox={{ open: inbox.open, toggle: inbox.toggle }}
        level={nav.level}
        onlyChanged={nav.onlyChanged}
        view={nav.view}
        direction={nav.direction}
        showTypeOnly={nav.showTypeOnly}
        onToggleOnlyChanged={nav.toggleOnlyChanged}
        onToggleView={onToggleView}
        onToggleDirection={nav.toggleDirection}
        onToggleTypeOnly={nav.toggleTypeOnly}
        onResetBaseline={session.resetBaseline}
        onExport={compareHook.exportReport}
        drawerTab={nav.drawerTab}
        onOpenDrawer={nav.openDrawer}
        mmd={mmdPanel}
        proposal={{
          count: proposals.proposals.length,
          active: proposals.active !== null,
          open: panelTab === 'proposal',
          toggle: () => setPanelTab((value) => (value === 'proposal' ? 'detail' : 'proposal')),
        }}
      />

      <div className="main">
        <div className="canvas-wrap">
          <Canvas
            graph={graph}
            viewKey={`${viewedTabId ?? 'none'}:${viewScope}:${isComparing ? 'compare' : 'live'}`}
            selectedId={nav.selectedId}
            direction={nav.direction}
            onSelectNode={(id) => nav.selectNode(shownRef.current, isComparing, id)}
            onBackground={() => nav.setSelectedId(null)}
            activityStore={session.activityStore}
            showCursors={showCursors}
            showCrossWorktree={showCrossWorktree}
          />
          <CanvasOverlay
            nav={nav}
            compare={compareHook.compare}
            isComparing={isComparing}
            goL1={goL1}
            emptyGraph={emptyGraph}
            noDepsHint={noDepsHint}
            onlyChanged={nav.onlyChanged}
          />
        </div>

        <RightColumn
          panelTab={panelTab}
          setPanelTab={setPanelTab}
          proposals={proposals}
          readonly={session.readonly}
          viewTabId={session.viewTabId}
          shown={shown}
          state={session.state}
          level={nav.level}
          detailTitle={detailTitle}
          bridge={bridge}
          onOpenFile={nav.openFile}
        />
      </div>

      <DrawerDock
        drawerTab={nav.drawerTab}
        journal={session.journal}
        refs={session.refs}
        busy={compareHook.busy}
        diffSummary={compareHook.diffSummary}
        onSetDrawerTab={nav.setDrawerTab}
        onPick={compareHook.pickCommit}
      />

      <InboxDrawer inbox={inbox} readonly={session.readonly} />
    </div>
  );
}
