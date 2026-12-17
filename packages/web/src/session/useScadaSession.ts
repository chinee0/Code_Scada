/**
 * 与服务端的连接（v0.8-C：多标签 + 只读 + `?tab=` 深链 + 三模式打开）。
 *
 * - 标签列表与焦点来自 `/api/workspace` 与 WS 的 `tabs` 帧；
 * - 本窗口固定查看某个标签（`?tab=` 深链）时用 `/ws?tab=<id>`；缺省跟随服务端焦点；
 * - 绑定的标签被关闭 / URL 指向不存在的标签 → 自动回退到焦点标签并重写 URL；
 * - 只读：所有写动作在本地拒绝，切换视图只走本地；`openWorkspace` 支持 current/new_tab/new_window。
 *
 * 纯 HTTP 细节在 `tab-requests.ts`，WS 生命周期在 `useTabStream.ts`。
 */

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

import type {
  ApiJournalEntry,
  ApiRefs,
  ApiState,
  ApiTabSummary,
  ApiWorkspaceInfo,
} from '../drivers/api-types';
import { buildUrlSearch, readUrlSelection, resolveTabSelection } from './tab-selection';
import { loadTabActivity, loadTabDetails, loadTabSnapshot, requestClearRecent, requestCloseTab, requestFocusTab, requestNewTab, requestOpenCurrent, requestRemoveRecent, requestResetBaseline } from './tab-requests';
import type { WorkspaceOpenInput, WorkspaceOpenMode } from './tab-requests';
import { ActivityStore } from './activity-store';
import { useTabStream } from './useTabStream';

export type { WorkspaceOpenInput, WorkspaceOpenMode } from './tab-requests';

export interface MutableStateRef {
  current: ApiState | null;
}

export interface OpenWorkspaceResult {
  readonly ok: boolean;
  readonly error?: string;
}

export interface ScadaSession {
  readonly state: ApiState | null;
  readonly workspace: ApiWorkspaceInfo | null;
  readonly refs: ApiRefs | null;
  readonly journal: readonly ApiJournalEntry[];
  readonly connected: boolean;
  readonly ready: boolean;
  readonly error: string | null;
  readonly stateRef: MutableStateRef;
  readonly tabs: readonly ApiTabSummary[];
  readonly activeTabId: string | null;
  /** `null` = 跟随服务端焦点标签；非 null = 本窗口固定查看的标签（`?tab=` 深链）。 */
  readonly viewTabId: string | null;
  readonly readonly: boolean;
  readonly activityStore: ActivityStore;
  readonly openWorkspace: (
    input: WorkspaceOpenInput,
    mode?: WorkspaceOpenMode,
  ) => Promise<OpenWorkspaceResult>;
  readonly focusTab: (tabId: string) => Promise<void>;
  readonly closeTab: (tabId: string) => Promise<OpenWorkspaceResult>;
  readonly removeRecent: (root: string) => Promise<OpenWorkspaceResult>;
  readonly clearRecent: () => Promise<OpenWorkspaceResult>;
  readonly resetBaseline: () => void;
}

function initialSelection(): { tabId: string | null; readonly: boolean } {
  if (typeof window === 'undefined') return { tabId: null, readonly: false };
  return readUrlSelection(window.location.search);
}

export function useScadaSession(): ScadaSession {
  const initial = initialSelection();
  const [pinnedTabId, setPinnedTabId] = useState<string | null>(initial.tabId);
  const [readonly, setReadonly] = useState(initial.readonly);
  const [tabs, setTabs] = useState<readonly ApiTabSummary[]>([]);
  const [activeTabId, setActiveTabId] = useState<string | null>(null);
  const [state, setState] = useState<ApiState | null>(null);
  const [workspace, setWorkspace] = useState<ApiWorkspaceInfo | null>(null);
  const [refs, setRefs] = useState<ApiRefs | null>(null);
  const [journal, setJournal] = useState<readonly ApiJournalEntry[]>([]);
  const [connected, setConnected] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const stateRef = useRef<ApiState | null>(null);
  stateRef.current = state;
  const pinnedRef = useRef<string | null>(pinnedTabId);
  pinnedRef.current = pinnedTabId;
  const readonlyRef = useRef(readonly);
  readonlyRef.current = readonly;
  const activityStore = useMemo(() => new ActivityStore(), []); const effectiveTabId = pinnedTabId ?? activeTabId;
  useEffect(() => {
    activityStore.setTab(effectiveTabId);
    if (effectiveTabId === null) return undefined;
    let cancelled = false;
    void loadTabActivity(effectiveTabId).then((snapshot) => { if (!cancelled) activityStore.applyInitial(effectiveTabId, snapshot); });
    return () => { cancelled = true; };
  }, [effectiveTabId, activityStore]);

  const syncUrl = useCallback(
    (tabId: string | null, ro: boolean, preserveExtras = false): void => {
      if (typeof window === 'undefined') return;
      const current = preserveExtras ? readUrlSelection(window.location.search) : null;
      const extras =
        current === null
          ? {}
          : {
              view: current.view ?? null,
              layer: current.layer ?? null,
              proposal: current.proposal ?? null,
            };
      const search = buildUrlSearch(tabId, ro, extras);
      window.history.replaceState(
        null,
        '',
        `${window.location.pathname}${search}${window.location.hash}`,
      );
    },
    [],
  );

  const updatePinned = useCallback(
    (next: string | null): void => {
      pinnedRef.current = next;
      setPinnedTabId(next);
      syncUrl(next, readonlyRef.current);
    },
    [syncUrl],
  );

  const onReadonlyDetected = useCallback((): void => {
    syncUrl(pinnedRef.current, true, true);
  }, [syncUrl]);

  const onPinnedMissing = useCallback(
    (tabId: string | null): void => {
      updatePinned(tabId);
    },
    [updatePinned],
  );

  const refreshDetails = useCallback(async (tabId: string | null): Promise<void> => {
    try {
      const details = await loadTabDetails(tabId);
      setRefs(details.refs);
      setJournal(details.journal);
    } catch {
      // 详情失败不推翻快照：主屏仍有内容，版本轴/意图流各自降级
    }
  }, []);

  // 加载当前查看标签（首次、切换标签、深链失效回退后的重载）。
  useEffect(() => {
    let cancelled = false;
    void (async () => {
      try {
        const snapshot = await loadTabSnapshot(pinnedTabId);
        if (cancelled) return;
        const nextWorkspace = snapshot.workspace;
        setWorkspace(nextWorkspace);
        const nextTabs = nextWorkspace.tabs ?? [];
        const nextActive = nextWorkspace.activeTabId ?? null;
        setTabs(nextTabs);
        setActiveTabId(nextActive);
        if (nextWorkspace.readonly === true) {
          if (!readonlyRef.current) {
            readonlyRef.current = true;
            setReadonly(true);
            syncUrl(pinnedRef.current, true, true);
          } else {
            setReadonly(true);
          }
        }
        const resolved = resolveTabSelection(pinnedRef.current, nextTabs, nextActive);
        if (resolved.fellBack) {
          updatePinned(resolved.tabId);
          return;
        }
        if (snapshot.empty || snapshot.state === null) {
          setState(null);
          setRefs(null);
          setJournal([]);
        } else {
          setState(snapshot.state);
          await refreshDetails(pinnedTabId);
        }
        setError(null);
        setReady(true);
      } catch (cause) {
        if (cancelled) return;
        setError(cause instanceof Error ? cause.message : String(cause));
        setReady(true);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [pinnedTabId, readonly, refreshDetails, syncUrl, updatePinned]);

  useTabStream({
    pinnedTabId,
    readonlyRef,
    setReadonly,
    setTabs,
    setActiveTabId,
    setState,
    setRefs,
    setJournal,
    setConnected,
    setReady,
    setError,
    onReadonlyDetected,
    onPinnedMissing,
    activityStore,
  });

  const localRoot = state?.localRoot ?? null;
  const head = state?.git.head ?? null;
  useEffect(() => {
    if (!ready || state === null) return undefined;
    void refreshDetails(pinnedRef.current);
    return undefined;
    // localRoot/head/pinnedTabId 变化都要补拉版本轴与意图流。
  }, [ready, localRoot, head, pinnedTabId, refreshDetails]);

  const openWorkspace = useCallback(
    async (
      input: WorkspaceOpenInput,
      mode: WorkspaceOpenMode = 'new_tab',
    ): Promise<OpenWorkspaceResult> => {
      if (readonlyRef.current) return { ok: false, error: '只读观察模式禁止修改操作' };
      try {
        const response =
          mode === 'current' ? await requestOpenCurrent(input) : await requestNewTab(input, mode);
        if (!response.ok) return { ok: false, error: response.error ?? '打开失败' };
        const body = response.body;
        if (body === undefined || body.state === undefined) {
          return { ok: false, error: '打开失败：服务端未返回状态' };
        }
        setTabs(body.tabs ?? []);
        setActiveTabId(body.activeTabId ?? body.tab?.tabId ?? null);
        setError(null);
        if (mode !== 'new_window') {
          setState(body.state);
          setReady(true);
          if (body.tab !== undefined) updatePinned(body.tab.tabId);
        }
        return { ok: true };
      } catch (cause) {
        return { ok: false, error: cause instanceof Error ? cause.message : String(cause) };
      }
    },
    [updatePinned],
  );

  const focusTab = useCallback(
    async (tabId: string): Promise<void> => {
      if (pinnedRef.current !== tabId) updatePinned(tabId);
      if (readonlyRef.current) return;
      try {
        await requestFocusTab(tabId);
      } catch {
        // 网络失败不影响本地查看：WS 仍按标签续流
      }
    },
    [updatePinned],
  );

  const closeTab = useCallback(
    async (tabId: string): Promise<OpenWorkspaceResult> => {
      if (readonlyRef.current) return { ok: false, error: '只读观察模式禁止修改操作' };
      try {
        const response = await requestCloseTab(tabId);
        if (!response.ok || response.body === undefined) {
          return { ok: false, error: response.error ?? '关闭失败' };
        }
        const nextTabs = response.body.tabs ?? [];
        const nextActive = response.body.activeTabId ?? null;
        setTabs(nextTabs);
        setActiveTabId(nextActive);
        const resolved = resolveTabSelection(pinnedRef.current, nextTabs, nextActive);
        if (resolved.fellBack) updatePinned(resolved.tabId);
        return { ok: true };
      } catch (cause) {
        return { ok: false, error: cause instanceof Error ? cause.message : String(cause) };
      }
    },
    [updatePinned],
  );

  const removeRecent = useCallback(async (root: string): Promise<OpenWorkspaceResult> => {
    if (readonlyRef.current) return { ok: false, error: '只读观察模式禁止修改操作' };
    try {
      const recent = await requestRemoveRecent(root);
      setWorkspace((prev) => (prev === null ? prev : { ...prev, recent }));
      return { ok: true };
    } catch (cause) {
      return { ok: false, error: cause instanceof Error ? cause.message : String(cause) };
    }
  }, []);

  const clearRecent = useCallback(async (): Promise<OpenWorkspaceResult> => {
    if (readonlyRef.current) return { ok: false, error: '只读观察模式禁止修改操作' };
    try {
      const recent = await requestClearRecent();
      setWorkspace((prev) => (prev === null ? prev : { ...prev, recent }));
      return { ok: true };
    } catch (cause) {
      return { ok: false, error: cause instanceof Error ? cause.message : String(cause) };
    }
  }, []);

  const resetBaseline = useCallback(() => {
    if (readonlyRef.current) return;
    void requestResetBaseline(pinnedRef.current).catch(() => undefined);
  }, []);

  return {
    state,
    workspace,
    refs,
    journal,
    connected,
    ready,
    error,
    stateRef,
    tabs,
    activeTabId,
    viewTabId: pinnedTabId,
    readonly,
    activityStore,
    openWorkspace,
    focusTab,
    closeTab,
    removeRecent,
    clearRecent,
    resetBaseline,
  };
}
