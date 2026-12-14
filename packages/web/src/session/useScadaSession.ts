/**
 * 与管理服务的连接：初载、WebSocket 订阅、工作区热切换、版本轴刷新、重置基线。
 *
 * 组件里不该出现 `fetch` 与 `WebSocket`——`ui/` 只消费这里给出的数据与动作。
 * 空态是**正常状态**：`state === null && ready === true` 表示"还没有打开仓库"，
 * 由欢迎选仓页接管，绝不能落成"连接失败"。
 */

import { useCallback, useEffect, useRef, useState } from 'react';

import type {
  ApiJournalEntry,
  ApiRefs,
  ApiState,
  ApiWorkspaceInfo,
  ApiWorkspaceSpec,
} from '../drivers/api-types';

export interface MutableStateRef {
  current: ApiState | null;
}

export type WorkspaceOpenInput = Partial<ApiWorkspaceSpec> & { readonly root: string };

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
  /** 给回调用的最新快照（避免闭包读到旧 state）。 */
  readonly stateRef: MutableStateRef;
  readonly openWorkspace: (input: WorkspaceOpenInput) => Promise<OpenWorkspaceResult>;
  readonly resetBaseline: () => void;
}

type StateResponse = ApiState | { readonly empty: true };

function isEmptyState(body: StateResponse): body is { readonly empty: true } {
  return (body as { readonly empty?: boolean }).empty === true;
}

async function readJson<T>(response: Response): Promise<T> {
  const body = (await response.json()) as T;
  return body;
}

async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const body = (await response.json()) as T & { readonly error?: string };
  if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`);
  return body;
}

export function useScadaSession(): ScadaSession {
  const [state, setState] = useState<ApiState | null>(null);
  const [workspace, setWorkspace] = useState<ApiWorkspaceInfo | null>(null);
  const [refs, setRefs] = useState<ApiRefs | null>(null);
  const [journal, setJournal] = useState<readonly ApiJournalEntry[]>([]);
  const [connected, setConnected] = useState(false);
  const [ready, setReady] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const stateRef = useRef<ApiState | null>(null);
  stateRef.current = state;

  const refreshDetails = useCallback(async (): Promise<void> => {
    try {
      const [nextRefs, nextJournal] = await Promise.all([
        fetchJson<ApiRefs>('/api/git/refs'),
        fetchJson<{ entries: ApiJournalEntry[] }>('/api/journal'),
      ]);
      setRefs(nextRefs);
      setJournal(nextJournal.entries);
    } catch {
      // 详情拉取失败不推翻已经拿到的快照：主屏仍有内容，版本轴/意图流各自降级。
    }
  }, []);

  useEffect(() => {
    let disposed = false;
    let socket: WebSocket | null = null;
    let retry: ReturnType<typeof setTimeout> | null = null;

    const load = async (): Promise<void> => {
      try {
        const [nextWorkspace, nextState] = await Promise.all([
          fetchJson<ApiWorkspaceInfo>('/api/workspace'),
          fetchJson<StateResponse>('/api/state'),
        ]);
        if (disposed) return;
        setWorkspace(nextWorkspace);
        if (isEmptyState(nextState)) {
          setState(null);
          setRefs(null);
          setJournal([]);
        } else {
          setState(nextState);
        }
        setError(null);
        setReady(true);
        if (!isEmptyState(nextState)) await refreshDetails();
      } catch (cause) {
        if (disposed) return;
        setError(cause instanceof Error ? cause.message : String(cause));
        setReady(true);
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
          if (payload.type === 'empty') {
            setState(null);
            setRefs(null);
            setJournal([]);
            setReady(true);
            setError(null);
          }
          if (payload.type === 'state' && payload.state !== undefined) {
            setState(payload.state);
            setReady(true);
            setError(null);
          }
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
  }, [refreshDetails]);

  // 切换仓库时必须同时看 root 与 head：两个非 Git 仓的 head 都是 null，
  // 只看 head 会让上一个仓的版本轴/意图流残留。
  const localRoot = state?.localRoot ?? null;
  const head = state?.git.head ?? null;

  useEffect(() => {
    if (!ready) return undefined;
    if (state === null) {
      setRefs(null);
      setJournal([]);
      return undefined;
    }
    let cancelled = false;
    void Promise.all([fetchJson<ApiRefs>('/api/git/refs'), fetchJson<{ entries: ApiJournalEntry[] }>('/api/journal')])
      .then(([nextRefs, nextJournal]) => {
        if (cancelled) return;
        setRefs(nextRefs);
        setJournal(nextJournal.entries);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
    // localRoot 故意与 head 并列：见上方注释。
  }, [ready, localRoot, head]);

  const openWorkspace = useCallback(
    async (input: WorkspaceOpenInput): Promise<OpenWorkspaceResult> => {
      try {
        const response = await fetch('/api/workspace/open', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify(input),
        });
        const body = await readJson<
          ApiWorkspaceInfo & { readonly state?: ApiState; readonly error?: string }
        >(response);
        if (!response.ok || body.state === undefined) {
          return { ok: false, error: body.error ?? `打开失败（HTTP ${response.status}）` };
        }
        setState(body.state);
        setWorkspace({ active: body.active, recent: body.recent });
        setReady(true);
        setError(null);
        await refreshDetails();
        return { ok: true };
      } catch (cause) {
        return { ok: false, error: cause instanceof Error ? cause.message : String(cause) };
      }
    },
    [refreshDetails],
  );

  const resetBaseline = useCallback(() => {
    void fetch('/api/baseline/reset', { method: 'POST' });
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
    openWorkspace,
    resetBaseline,
  };
}
