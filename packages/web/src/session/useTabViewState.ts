/**
 * 标签视图状态的双向同步（v0.8-C）：
 * - 读取 URL 深链 `view/layer/proposal`，否则按 `TabSummary.view` 恢复该标签持久化视图；
 * - 层名不在当前快照层列表时安全回退 L1；
 * - 可写模式且 URL 带 `proposal=<id>` 且尚未激活时自动激活（只读模式不发写请求）；
 * - 可写模式下用户切换 L1 / L2 / 全景时节流上报 `POST /api/tabs/:tabId/view`。
 */

import { useEffect, useRef } from 'react';

import type { ApiState, ApiTabSummary, ApiWorkspaceView } from '../drivers/api-types';
import { readUrlSelection } from './tab-selection';
import { requestSetTabView } from './tab-requests';
import type { Navigation } from './useNavigation';

export function tabViewOf(
  view: Navigation['view'],
  level: Navigation['level'],
): ApiWorkspaceView {
  if (view === 'all') return { view: 'all', layer: null };
  if (level.kind === 'L1') return { view: 'L1', layer: null };
  return { view: 'L2', layer: level.layer };
}

function applyView(
  nav: Navigation,
  target: ApiWorkspaceView | null,
  layers: readonly string[],
): void {
  if (target !== null && target.view === 'all') {
    nav.setView('all');
    return;
  }
  if (
    target !== null &&
    target.view === 'L2' &&
    target.layer !== null &&
    layers.includes(target.layer)
  ) {
    nav.setView('layered');
    nav.setLevel({ kind: 'L2', layer: target.layer });
    return;
  }
  nav.setView('layered');
}

export function useTabViewState(input: {
  readonly ready: boolean;
  readonly viewTabId: string | null;
  readonly activeTabId: string | null;
  readonly tabs: readonly ApiTabSummary[];
  readonly state: ApiState | null;
  readonly readonly: boolean;
  readonly nav: Navigation;
  readonly activeProposalId: string | null;
  readonly activateProposal: (id: string) => Promise<void>;
}): void {
  const lastKey = useRef<string | null>(null);
  const viewedTabId = input.viewTabId ?? input.activeTabId;
  const tab = input.tabs.find((item) => item.tabId === viewedTabId) ?? null;
  const layersKey =
    input.state === null
      ? ''
      : input.state.projection.layers.map((layer) => layer.name).join('\u0001');
  const setNavView = input.nav.setView;
  const setNavLevel = input.nav.setLevel;

  useEffect(() => {
    if (!input.ready || input.state === null) return;
    const selection = readUrlSelection(
      typeof window === 'undefined' ? '' : window.location.search,
    );
    const layers = input.state.projection.layers.map((layer) => layer.name);
    const target: ApiWorkspaceView | null =
      selection.view !== undefined && selection.view !== null
        ? { view: selection.view, layer: selection.layer ?? null }
        : (tab?.view ?? null);
    const key = [
      viewedTabId ?? '',
      tab?.view?.view ?? '',
      tab?.view?.layer ?? '',
      selection.view ?? '',
      selection.layer ?? '',
      selection.proposal ?? '',
      layersKey,
    ].join('|');
    if (lastKey.current === key) return;
    lastKey.current = key;
    applyView(input.nav, target, layers);
    if (
      selection.proposal !== undefined &&
      selection.proposal !== null &&
      !input.readonly &&
      selection.proposal !== input.activeProposalId
    ) {
      void input.activateProposal(selection.proposal);
    }
  }, [
    input.ready,
    input.state,
    viewedTabId,
    tab?.view?.view,
    tab?.view?.layer,
    input.readonly,
    input.activeProposalId,
    input.activateProposal,
    layersKey,
    setNavView,
    setNavLevel,
  ]);

  const viewState = tabViewOf(input.nav.view, input.nav.level);
  const viewKey = `${viewState.view}|${viewState.layer ?? ''}`;
  const hasState = input.state !== null;
  useEffect(() => {
    if (!input.ready || input.readonly || viewedTabId === null || !hasState) return undefined;
    const tabId = viewedTabId;
    const timer = setTimeout(() => {
      void requestSetTabView(tabId, viewState).catch(() => undefined);
    }, 300);
    return () => clearTimeout(timer);
  }, [viewKey, viewedTabId, input.ready, input.readonly, hasState]);
}
