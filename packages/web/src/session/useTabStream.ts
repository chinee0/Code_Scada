/** WebSocket 生命周期与帧处理（从 useScadaSession 拆出控制行数）。 */

import { useEffect } from 'react';
import type { Dispatch, MutableRefObject, SetStateAction } from 'react';

import type {
  ApiJournalEntry,
  ApiRefs,
  ApiState,
  ApiTabSummary,
} from '../drivers/api-types';
import type { ApiActivitySnapshot, ApiTabActivitySummary } from '../drivers/activity-types';
import type { ActivityStore } from './activity-store';
import { resolveTabSelection } from './tab-selection';

export interface TabStreamOptions {
  readonly pinnedTabId: string | null;
  readonly readonlyRef: MutableRefObject<boolean>;
  readonly setReadonly: (value: boolean) => void;
  readonly setTabs: (tabs: readonly ApiTabSummary[]) => void;
  readonly setActiveTabId: (id: string | null) => void;
  readonly setState: (state: ApiState | null) => void;
  readonly setRefs: (refs: ApiRefs | null) => void;
  readonly setJournal: Dispatch<SetStateAction<readonly ApiJournalEntry[]>>;
  readonly setConnected: (value: boolean) => void;
  readonly setReady: (value: boolean) => void;
  readonly setError: (value: string | null) => void;
  readonly onReadonlyDetected: () => void;
  readonly onPinnedMissing: (tabId: string | null) => void;
  readonly activityStore: ActivityStore;
}

export function useTabStream(options: TabStreamOptions): void {
  const {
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
  } = options;

  useEffect(() => {
    let disposed = false;
    let socket: WebSocket | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;
    const query = pinnedTabId === null ? '' : `?tab=${encodeURIComponent(pinnedTabId)}`;
    const connect = (): void => {
      const protocol = window.location.protocol === 'https:' ? 'wss' : 'ws';
      const ws = new WebSocket(`${protocol}://${window.location.host}/ws${query}`);
      socket = ws;
      ws.onopen = () => {
        if (!disposed) setConnected(true);
      };
      ws.onclose = () => {
        if (disposed) return;
        setConnected(false);
        retry = setTimeout(connect, 1500);
      };
      ws.onmessage = (event: MessageEvent<string>) => {
        try {
          const payload = JSON.parse(event.data) as {
            type?: string;
            tabId?: string | null;
            activeTabId?: string | null;
            tabs?: ApiTabSummary[] | Readonly<Record<string, ApiTabActivitySummary>> | null;
            readonly?: boolean;
            state?: ApiState;
            entry?: ApiJournalEntry;
            leases?: ApiActivitySnapshot['leases']; conflicts?: ApiActivitySnapshot['conflicts']; recent?: ApiActivitySnapshot['recent']; work?: ApiActivitySnapshot['work'];
          };
          if (payload.type === 'tabs' && Array.isArray(payload.tabs)) {
            const nextTabs = payload.tabs;
            const nextActive = typeof payload.activeTabId === 'string' ? payload.activeTabId : null;
            setTabs(nextTabs);
            setActiveTabId(nextActive);
            if (payload.readonly === true && !readonlyRef.current) {
              readonlyRef.current = true;
              setReadonly(true);
              onReadonlyDetected();
            }
            const resolved = resolveTabSelection(pinnedTabId ?? null, nextTabs, nextActive);
            if (resolved.fellBack) onPinnedMissing(resolved.tabId);
            const nextEffective = resolved.fellBack ? (resolved.tabId ?? nextActive) : (pinnedTabId ?? nextActive);
            activityStore.setTab(nextEffective);
          }
          if (payload.type === 'empty') {
            setState(null);
            setRefs(null);
            setJournal([]);
            activityStore.clear();
            activityStore.applyTabSummaries({});
            setReady(true);
            setError(null);
          }
          if (payload.type === 'activity-summary') {
            const summaries = payload.tabs;
            activityStore.applyTabSummaries(
              summaries !== undefined && summaries !== null && !Array.isArray(summaries)
                ? summaries
                : {},
            );
          }
          if (payload.type === 'activity') {
            activityStore.applyFrame(payload.tabId ?? null, {
              leases: payload.leases ?? [],
              conflicts: payload.conflicts ?? [],
              recent: payload.recent ?? [],
              ...(Array.isArray(payload.work) ? { work: payload.work } : {}),
            });
          }
          if (payload.type === 'state' && payload.state !== undefined) {
            if (
              payload.tabId !== undefined &&
              payload.tabId !== null &&
              pinnedTabId !== null &&
              payload.tabId !== pinnedTabId
            ) {
              return;
            }
            setState(payload.state);
            setReady(true);
            setError(null);
          }
          if (payload.type === 'journal' && payload.entry !== undefined) {
            const entry = payload.entry;
            setJournal((previous) => [...previous, entry]);
          }
        } catch {
          // 坏帧丢弃
        }
      };
    };
    connect();
    return () => {
      disposed = true;
      if (retry !== null) clearTimeout(retry);
      socket?.close();
    };
  }, [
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
  ]);
}
