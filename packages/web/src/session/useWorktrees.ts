/** 顶栏 Worktrees ▾ 的状态机：按需拉取（仅打开时/关键上下文变化时），零轮询。 */

import { useCallback, useEffect, useRef, useState } from 'react';

import type { ApiWorktreeEntry, ApiWorktreeList } from '../drivers/activity-types';
import { loadTabWorktrees } from './tab-requests';
import type { WorkspaceOpenInput, WorkspaceOpenMode } from './tab-requests';

export interface WorktreesPanel {
  readonly open: boolean;
  readonly loading: boolean;
  readonly error: string | null;
  readonly data: ApiWorktreeList | null;
  readonly toggle: () => void;
  readonly close: () => void;
  readonly refresh: () => void;
  readonly openWorktree: (
    entry: ApiWorktreeEntry,
    mode: 'new_tab' | 'new_window',
  ) => Promise<{ readonly ok: boolean; readonly error?: string }>;
}

export function useWorktrees(input: {
  readonly tabId: string | null;
  readonly localRoot: string | null;
  readonly head: string | null;
  readonly onOpenWorkspace: (
    input: WorkspaceOpenInput,
    mode: WorkspaceOpenMode,
  ) => Promise<{ readonly ok: boolean; readonly error?: string }>;
}): WorktreesPanel {
  const { tabId, localRoot, head, onOpenWorkspace } = input;
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<ApiWorktreeList | null>(null);
  const [nonce, setNonce] = useState(0);
  const requestSeq = useRef(0);

  useEffect(() => {
    if (!open) return undefined;
    const seq = ++requestSeq.current;
    setLoading(true);
    setError(null);
    void loadTabWorktrees(tabId)
      .then((next) => {
        if (seq !== requestSeq.current) return;
        setData(next);
        setLoading(false);
      })
      .catch((cause: unknown) => {
        if (seq !== requestSeq.current) return;
        setError(cause instanceof Error ? cause.message : String(cause));
        setLoading(false);
      });
    return () => {
      if (requestSeq.current === seq) requestSeq.current += 1;
    };
  }, [open, tabId, localRoot, head, nonce]);

  const toggle = useCallback(() => setOpen((value) => !value), []);
  const close = useCallback(() => setOpen(false), []);
  const refresh = useCallback(() => setNonce((value) => value + 1), []);
  const openWorktree = useCallback(
    async (
      entry: ApiWorktreeEntry,
      mode: 'new_tab' | 'new_window',
    ): Promise<{ readonly ok: boolean; readonly error?: string }> => {
      const result = await onOpenWorkspace(entry.inheritedSpec, mode);
      if (result.ok) setOpen(false);
      else setError(result.error ?? '打开 Worktree 失败');
      return result;
    },
    [onOpenWorkspace],
  );

  return { open, loading, error, data, toggle, close, refresh, openWorktree };
}
