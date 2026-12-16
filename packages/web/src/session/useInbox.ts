/** 全局方案收件箱：打开时拉 `GET /api/inbox`，提供过滤外的打开/聚焦动作。 */

import { useCallback, useEffect, useState } from 'react';

import type { ApiInboxItem, ApiInboxResponse } from '../drivers/api-types';

export interface InboxApi {
  readonly items: readonly ApiInboxItem[];
  readonly workspaceCount: number;
  readonly loading: boolean;
  readonly error: string | null;
  readonly open: boolean;
  readonly toggle: () => void;
  readonly close: () => void;
  readonly refresh: () => void;
  readonly openItem: (
    item: ApiInboxItem,
    mode: 'new_tab' | 'new_window',
  ) => Promise<void>;
  readonly focusTab: (tabId: string) => void;
}

export function useInbox(input: {
  readonly onOpenItem: (
    item: ApiInboxItem,
    mode: 'new_tab' | 'new_window',
  ) => Promise<{ readonly ok: boolean; readonly error?: string }>;
  readonly onFocusTab: (tabId: string) => void;
}): InboxApi {
  const [open, setOpen] = useState(false);
  const [items, setItems] = useState<readonly ApiInboxItem[]>([]);
  const [workspaceCount, setWorkspaceCount] = useState(0);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);

  useEffect(() => {
    if (!open) return undefined;
    let cancelled = false;
    setLoading(true);
    void (async () => {
      try {
        const response = await fetch('/api/inbox');
        const body = (await response.json()) as ApiInboxResponse & { readonly error?: string };
        if (cancelled) return;
        if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`);
        setItems(body.items ?? []);
        setWorkspaceCount(body.workspaceCount ?? 0);
        setError(null);
      } catch (cause) {
        if (cancelled) return;
        setError(cause instanceof Error ? cause.message : String(cause));
      } finally {
        if (!cancelled) setLoading(false);
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [open, nonce]);

  const toggle = useCallback(() => setOpen((value) => !value), []);
  const close = useCallback(() => setOpen(false), []);
  const refresh = useCallback(() => setNonce((value) => value + 1), []);
  const openItem = useCallback(
    async (item: ApiInboxItem, mode: 'new_tab' | 'new_window'): Promise<void> => {
      setError(null);
      try {
        const result = await input.onOpenItem(item, mode);
        if (!result.ok) {
          setError(result.error ?? '打开失败');
          return;
        }
        setOpen(false);
        setNonce((value) => value + 1);
      } catch (cause) {
        setError(cause instanceof Error ? cause.message : String(cause));
      }
    },
    [input],
  );
  const focusTab = useCallback(
    (tabId: string): void => {
      input.onFocusTab(tabId);
      setOpen(false);
    },
    [input],
  );

  return {
    items,
    workspaceCount,
    loading,
    error,
    open,
    toggle,
    close,
    refresh,
    openItem,
    focusTab,
  };
}
