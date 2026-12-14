/**
 * 顶层布局装配：把"数据（session）"和"看哪里（navigation）"拼成界面。
 *
 * 这里**不写 fetch、不写 WebSocket**，也不直接算图——图从 `graph/` 的构建函数来。
 * 目标是让本文件只读起来像一张装配图。
 */

import { useCallback, useMemo, useRef, useState } from 'react';

import type { ApiState } from '../drivers/api-types';
import { resolveHostBridge } from '../drivers/host-bridge';
import { buildAllFilesGraph } from '../graph/build-all';
import { buildLayerGraph } from '../graph/build-l1';
import { buildFileGraph } from '../graph/build-l2';
import { EMPTY_GRAPH } from '../graph/model';
import { useMermaidPanel } from '../session/useMermaidExport';
import { useProposals } from '../session/useProposals';
import { useNavigation } from '../session/useNavigation';
import { useScadaSession } from '../session/useScadaSession';
import type { WorkspaceOpenInput } from '../session/useScadaSession';
import { useVersionCompare } from '../session/useVersionCompare';
import { Canvas } from './Canvas';
import { DetailPanel } from './DetailPanel';
import { JournalDrawer, VersionAxis } from './Drawers';
import { ProposalBanner } from './ProposalBanner';
import { PanelTabs, ProposalPanel } from './ProposalPanel';
import { StatusBar } from './StatusBar';
import { WorkspaceWelcome } from './WorkspaceSwitcher';

export function App() {
  const session = useScadaSession();
  const nav = useNavigation();

  const compareHook = useVersionCompare({
    state: session.state,
    stateRef: session.stateRef,
    onEnter: () => nav.setSelectedId(null),
  });

  // 拟修改：激活/导入时自动退出对比模式并切到「拟修改」面板（与对比严格互斥）。
  const [panelTab, setPanelTab] = useState<'detail' | 'proposal'>('detail');
  const proposals = useProposals({
    state: session.state,
    onEnter: () => {
      compareHook.clear();
      setPanelTab('proposal');
    },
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
    // 版本对比固定全景，才能看到"那一版的结构长什么样 + 这次变了什么"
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

  const handleOpenWorkspace = async (
    input: WorkspaceOpenInput,
  ): Promise<{ ok: boolean; error?: string }> => {
    const result = await session.openWorkspace(input);
    if (result.ok) {
      compareHook.clear();
      nav.resetToL1();
    }
    return result;
  };

  /* ---- 顶栏「MMD ▾」浮层：open/query/请求全在 session 钩子里，这里只装配 ---- */
  const canvasLayer = nav.level.kind === 'L1' ? null : nav.level.layer;
  const mmdPanel = useMermaidPanel({
    state: shown,
    canvasLayer,
    showTypeOnly: nav.showTypeOnly,
    hasProposal: proposals.active !== null,
    // 方案切换或落码推进时指纹变化 → 浮层预览自动重拉，不需要手点刷新。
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
    return (
      <WorkspaceWelcome
        bridge={bridge}
        workspace={session.workspace}
        onOpen={handleOpenWorkspace}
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

  // 闭包里读不到 JSX 里的类型收窄，先取出来。
  const currentLayer = nav.level.kind === 'L1' ? null : nav.level.layer;
  const currentPath = nav.level.kind === 'L3' ? nav.level.path : null;

  const internalEdgeCount =
    shown === null
      ? 0
      : shown.snapshot.edges.filter(
          (edge) => edge.targetKind === 'internal' && edge.confidence === 'certain',
        ).length;

  return (
    <div className="app">
      <StatusBar
        state={session.state}
        workspace={session.workspace}
        bridge={bridge}
        onOpenWorkspace={handleOpenWorkspace}
        connected={session.connected}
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

      {proposals.active === null ? null : (
        <ProposalBanner
          active={proposals.active}
          busy={proposals.busy}
          onCopy={proposals.copyImpactMermaid}
          onExit={proposals.deactivate}
        />
      )}

      {compareHook.compare === null ? null : (
        <div className="compare-banner">
          <strong>版本对比模式</strong>
          <span className="mono">{compareHook.compare.ref} → workspace</span>
          <span className="mono dim">{compareHook.compare.summary}</span>
          <span className="spacer" />
          <button type="button" onClick={goL1}>
            返回实时监听
          </button>
        </div>
      )}

      <div className="main">
        <div className="canvas-wrap">
          <Canvas
            graph={graph}
            selectedId={nav.selectedId}
            direction={nav.direction}
            onSelectNode={(id) => nav.selectNode(shownRef.current, isComparing, id)}
            onBackground={() => nav.setSelectedId(null)}
          />
          <div className="breadcrumb">
            <button type="button" onClick={goL1}>
              实时 L1
            </button>
            {compareHook.compare === null ? null : (
              <>
                <span className="seg">›</span>
                <span className="seg">对比 {compareHook.compare.ref}</span>
              </>
            )}
            {compareHook.compare !== null || nav.view === 'all' ? (
              <>
                <span className="seg">›</span>
                <span className="seg">全景文件</span>
              </>
            ) : null}
            {!isComparing && nav.view === 'layered' && currentLayer !== null ? (
              <>
                <span className="seg">›</span>
                <button
                  type="button"
                  onClick={() => {
                    nav.setLevel({ kind: 'L2', layer: currentLayer });
                    nav.setSelectedId(null);
                  }}
                >
                  {currentLayer}
                </button>
              </>
            ) : null}
            {!isComparing && nav.view === 'layered' && currentPath !== null ? (
              <>
                <span className="seg">›</span>
                <span className="seg">{currentPath.slice(currentPath.lastIndexOf('/') + 1)}</span>
              </>
            ) : null}
          </div>
          {graph.nodes.length === 0 ? (
            <div className="canvas-hint">
              {nav.onlyChanged ? '没有变化，也没有告警 —— 这就是稳态。' : '没有可显示的结构。'}
            </div>
          ) : graph.level !== 'L1' && internalEdgeCount === 0 ? (
            <div className="canvas-hint">未发现文件间 ES import 依赖，仅检测到外部包或未解析引用。</div>
          ) : null}
        </div>

        <div className="right-col">
          <PanelTabs tab={panelTab} proposalCount={proposals.proposals.length} onChange={setPanelTab} />

          {panelTab === 'proposal' ? (
            <ProposalPanel
              proposals={proposals.proposals}
              active={proposals.active}
              busy={proposals.busy}
              error={proposals.error}
              onActivate={(id) => void proposals.activate(id)}
              onDeactivate={() => void proposals.deactivate()}
              onRemove={(id) => void proposals.remove(id)}
              onImport={proposals.importJson}
              onCopy={proposals.copyImpactMermaid}
            />
          ) : (
            <DetailPanel
              state={shown ?? session.state}
              level={nav.level}
              title={detailTitle}
              bridge={bridge}
              onOpenFile={nav.openFile}
            />
          )}
        </div>
      </div>

      {nav.drawerTab === null ? (
        <div className="drawer" style={{ maxHeight: 0, borderTop: '1px solid var(--border)' }} />
      ) : (
        <div className="drawer">
          <div className="drawer-tabs">
            <button
              type="button"
              className={nav.drawerTab === 'journal' ? 'active' : ''}
              onClick={() => nav.setDrawerTab('journal')}
            >
              意图流 {session.journal.length}
            </button>
            <button
              type="button"
              className={nav.drawerTab === 'version' ? 'active' : ''}
              onClick={() => nav.setDrawerTab('version')}
            >
              版本轴
            </button>
            <span className="spacer" />
            <button type="button" onClick={() => nav.setDrawerTab(null)}>
              收起
            </button>
          </div>
          {nav.drawerTab === 'journal' ? (
            <JournalDrawer entries={session.journal} />
          ) : (
            <VersionAxis
              refs={session.refs}
              busy={compareHook.busy}
              diffSummary={compareHook.diffSummary}
              onPick={compareHook.pickCommit}
            />
          )}
        </div>
      )}
    </div>
  );
}
