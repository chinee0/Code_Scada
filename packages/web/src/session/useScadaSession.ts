/**
 * 与管理服务的连接：初载、WebSocket 订阅、HEAD 变化后刷新版本轴、重置基线。
 *
 * 组件里不该出现 `fetch` 与 `WebSocket`——`ui/` 只消费这里给出的数据与动作。
 */

import { useCallback, useEffect, useRef, useState } from 'react';

import type { ApiJournalEntry, ApiRefs, ApiState } from '../drivers/api-types';

export interface MutableStateRef {
  current: ApiState | null;
}

export interface ScadaSession {
  readonly state: ApiState | null;
  readonly refs: ApiRefs | null;
  readonly journal: readonly ApiJournalEntry[];
  readonly connected: boolean;
  readonly error: string | null;
  /** 给回调用的最新快照（避免闭包读到旧 state）。 */
  readonly stateRef: MutableStateRef;
  readonly resetBaseline: () => void;
}

export function useScadaSession(): ScadaSession {
  const [state, setState] = useState<ApiState | null>(null);
  const [refs, setRefs] = useState<ApiRefs | null>(null);
  const [journal, setJournal] = useState<readonly ApiJournalEntry[]>([]);
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const stateRef = useRef<ApiState | null>(null);
  stateRef.current = state;

  useEffect(() => {
    let disposed = false;
    let socket: WebSocket | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;

    const load = async (): Promise<void> => {
      try {
        const [nextState, nextRefs, nextJournal] = await Promise.all([
          fetch('/api/state').then((response) => response.json() as Promise<ApiState>),
          fetch('/api/git/refs').then((response) => response.json() as Promise<ApiRefs>),
          fetch('/api/journal').then(
            (response) => response.json() as Promise<{ entries: ApiJournalEntry[] }>,
          ),
        ]);
        if (disposed) return;
        setState(nextState);
        setRefs(nextRefs);
        setJournal(nextJournal.entries);
        setError(null);
      } catch (cause) {
        if (!disposed) setError(cause instanceof Error ? cause.message : String(cause));
      }
    };

    const connect = (): void => {
      const protocol = window.location.protocol === 'https:' ? 'wss' : 'ws';
      const ws = new WebSocket(`${protocol}://${window.location.host}/ws`);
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
            state?: ApiState;
            entry?: ApiJournalEntry;
          };
          if (payload.type === 'state' && payload.state !== undefined) setState(payload.state);
          if (payload.type === 'journal' && payload.entry !== undefined) {
            const entry = payload.entry;
            setJournal((previous) => [...previous, entry]);
          }
        } catch {
          // 帧坏了就丢，不要因为一条消息把整个界面打成错误页
        }
      };
    };

    void load();
    connect();

    return () => {
      disposed = true;
      if (retry !== null) clearTimeout(retry);
      socket?.close();
    };
  }, []);

  const head = state?.git.head ?? null;

  // commit 之后版本轴列表必须跟着刷新，否则用户在抽屉里看到的还是旧时间线。
  useEffect(() => {
    if (head === null) return undefined;
    let cancelled = false;
    void fetch('/api/git/refs')
      .then((response) => response.json() as Promise<ApiRefs>)
      .then((next) => {
        if (!cancelled) setRefs(next);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [head]);

  const resetBaseline = useCallback(() => {
    void fetch('/api/baseline/reset', { method: 'POST' });
  }, []);

  return { state, refs, journal, connected, error, stateRef, resetBaseline };
}
