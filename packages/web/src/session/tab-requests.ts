/** 多标签/工作区 HTTP 请求助手：把裸 fetch 从 `useScadaSession` 拆出，便于测试与会话瘦身。 */

import { appendTabParam } from '../drivers/api-url';
import { EMPTY_ACTIVITY } from '../drivers/activity-types';
import type { ApiActivitySnapshot, ApiWorktreeList } from '../drivers/activity-types';
import type {
  ApiJournalEntry,
  ApiRecentWorkspace,
  ApiRefs,
  ApiState,
  ApiTabSummary,
  ApiWorkspaceInfo,
  ApiWorkspaceSpec,
  ApiWorkspaceView,
} from '../drivers/api-types';

export type WorkspaceOpenMode = 'current' | 'new_tab' | 'new_window';

export type WorkspaceOpenInput = Partial<ApiWorkspaceSpec> & {
  readonly root: string;
  /** 新开/切换时顺带激活的方案（收件箱/深链用）。 */
  readonly proposal?: string | null;
  readonly view?: ApiWorkspaceView | null;
  readonly restoreLastProposal?: boolean;
};

export interface TabMutationResponse {
  readonly tab?: ApiTabSummary;
  readonly tabs?: ApiTabSummary[];
  readonly activeTabId?: string | null;
  readonly state?: ApiState;
  readonly windowOpened?: boolean;
  readonly error?: string;
}

export interface RequestResult<T> {
  readonly ok: boolean;
  readonly error?: string;
  readonly body?: T;
}

export async function fetchJson<T>(url: string, init?: RequestInit): Promise<T> {
  const response = await fetch(url, init);
  const body = (await response.json()) as T & { readonly error?: string };
  if (!response.ok) throw new Error(body.error ?? `HTTP ${response.status}`);
  return body;
}

async function postJson<T>(url: string, payload: unknown): Promise<RequestResult<T>> {
  const response = await fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  let body: (T & { readonly error?: string }) | undefined;
  try {
    body = (await response.json()) as T & { readonly error?: string };
  } catch {
    body = undefined;
  }
  if (!response.ok) {
    return { ok: false, error: body?.error ?? `HTTP ${response.status}` };
  }
  return body === undefined ? { ok: true } : { ok: true, body };
}

export async function loadTabSnapshot(tabId: string | null): Promise<{
  readonly workspace: ApiWorkspaceInfo;
  readonly state: ApiState | null;
  readonly empty: boolean;
}> {
  const [workspace, raw] = await Promise.all([
    fetchJson<ApiWorkspaceInfo>('/api/workspace'),
    fetchJson<ApiState | { readonly empty: true }>(appendTabParam('/api/state', tabId)),
  ]);
  const empty = (raw as { readonly empty?: boolean }).empty === true;
  return { workspace, state: empty ? null : (raw as ApiState), empty };
}

export async function loadTabDetails(tabId: string | null): Promise<{
  readonly refs: ApiRefs;
  readonly journal: readonly ApiJournalEntry[];
}> {
  const [refs, journal] = await Promise.all([
    fetchJson<ApiRefs>(appendTabParam('/api/git/refs', tabId)),
    fetchJson<{ readonly entries: ApiJournalEntry[] }>(appendTabParam('/api/journal', tabId)),
  ]);
  return { refs, journal: journal.entries };
}

export async function loadTabActivity(tabId: string): Promise<ApiActivitySnapshot> {
  try {
    const response = await fetch(appendTabParam('/api/activity', tabId));
    if (!response.ok) return EMPTY_ACTIVITY;
    const body = (await response.json()) as Partial<ApiActivitySnapshot>;
    if (
      !Array.isArray(body.leases) ||
      !Array.isArray(body.conflicts) ||
      !Array.isArray(body.recent)
    ) {
      return EMPTY_ACTIVITY;
    }
    return {
      leases: body.leases,
      conflicts: body.conflicts,
      recent: body.recent,
      ...(Array.isArray(body.work) ? { work: body.work } : {}),
    };
  } catch {
    return EMPTY_ACTIVITY;
  }
}

export async function loadTabWorktrees(tabId: string | null): Promise<ApiWorktreeList> {
  return fetchJson<ApiWorktreeList>(appendTabParam('/api/git/worktrees', tabId));
}

export function requestNewTab(
  input: WorkspaceOpenInput,
  mode: 'new_tab' | 'new_window',
): Promise<RequestResult<TabMutationResponse>> {
  return postJson<TabMutationResponse>('/api/tabs', {
    ...input,
    target: 'new_tab',
    activateTab: mode === 'new_tab',
    recordRecent: true,
    openWindow: mode === 'new_window',
    restoreLastProposal: input.restoreLastProposal !== false,
  });
}

export function requestOpenCurrent(
  input: WorkspaceOpenInput,
): Promise<RequestResult<TabMutationResponse>> {
  return postJson<TabMutationResponse>('/api/workspace/open', {
    ...input,
    target: 'current',
    restoreLastProposal: input.restoreLastProposal !== false,
  });
}

export async function requestFocusTab(tabId: string): Promise<void> {
  await fetch(`/api/tabs/${encodeURIComponent(tabId)}/focus`, { method: 'POST' });
}

export async function requestRemoveRecent(root: string): Promise<readonly ApiRecentWorkspace[]> {
  const body = await fetchJson<{ readonly recent: readonly ApiRecentWorkspace[] }>(
    `/api/workspace/recent?root=${encodeURIComponent(root)}`,
    { method: 'DELETE' },
  );
  return body.recent;
}

export async function requestClearRecent(): Promise<readonly ApiRecentWorkspace[]> {
  const body = await fetchJson<{ readonly recent: readonly ApiRecentWorkspace[] }>(
    '/api/workspace/recent?all=1',
    { method: 'DELETE' },
  );
  return body.recent;
}

export async function requestCloseTab(
  tabId: string,
): Promise<RequestResult<Pick<TabMutationResponse, 'tabs' | 'activeTabId'>>> {
  const response = await fetch(`/api/tabs/${encodeURIComponent(tabId)}`, { method: 'DELETE' });
  let body: Pick<TabMutationResponse, 'tabs' | 'activeTabId'> & { readonly error?: string };
  try {
    body = (await response.json()) as Pick<TabMutationResponse, 'tabs' | 'activeTabId'> & {
      readonly error?: string;
    };
  } catch {
    body = { error: `关闭失败（HTTP ${response.status}）` };
  }
  if (!response.ok) return { ok: false, error: body.error ?? `关闭失败（HTTP ${response.status}）` };
  return { ok: true, body };
}

export async function requestResetBaseline(tabId: string | null): Promise<void> {
  await fetch(appendTabParam('/api/baseline/reset', tabId), { method: 'POST' });
}

export async function requestSetTabView(
  tabId: string,
  view: ApiWorkspaceView,
): Promise<void> {
  const response = await fetch(`/api/tabs/${encodeURIComponent(tabId)}/view`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(view),
  });
  if (!response.ok) throw new Error(`保存视图失败（HTTP ${response.status}）`);
}
