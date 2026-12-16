/**
 * 多标签选择与 HTTP 深链的纯函数：URL 读写、`?tab=` 失效回退、只读合并。
 *
 * 边界契约：
 * - 缺省 `tab` → 跟随服务端当前焦点标签（`pinned = null`）；
 * - `?tab=` 指向已不存在的标签 → 回退到 `activeTabId`（若也没有则 null），并由调用方重写 URL；
 * - 只读 = 服务端只读 || URL `readonly=1`（服务端只读不可被解除）。
 */

export interface UrlSelection {
  readonly tabId: string | null;
  readonly readonly: boolean;
  readonly view?: 'L1' | 'L2' | 'all' | null;
  readonly layer?: string | null;
  readonly proposal?: string | null;
}

export function readUrlSelection(search: string): UrlSelection {
  const params = new URLSearchParams(search);
  const tab = params.get('tab');
  const view = params.get('view');
  const layer = params.get('layer');
  const proposal = params.get('proposal');
  return {
    tabId: tab === null || tab.trim() === '' ? null : tab,
    readonly: params.get('readonly') === '1',
    ...(view === 'L1' || view === 'L2' || view === 'all' ? { view } : {}),
    ...(layer !== null && layer !== '' ? { layer } : {}),
    ...(proposal !== null && proposal !== '' ? { proposal } : {}),
  };
}

export interface UrlExtras {
  readonly view?: 'L1' | 'L2' | 'all' | null;
  readonly layer?: string | null;
  readonly proposal?: string | null;
}

export function buildUrlSearch(
  tabId: string | null,
  readonly: boolean,
  extras: UrlExtras = {},
): string {
  const params = new URLSearchParams();
  if (tabId !== null && tabId !== '') params.set('tab', tabId);
  if (readonly) params.set('readonly', '1');
  if (extras.view !== undefined && extras.view !== null) params.set('view', extras.view);
  if (extras.layer !== undefined && extras.layer !== null && extras.layer !== '') {
    params.set('layer', extras.layer);
  }
  if (extras.proposal !== undefined && extras.proposal !== null && extras.proposal !== '') {
    params.set('proposal', extras.proposal);
  }
  const text = params.toString();
  return text === '' ? '' : `?${text}`;
}

/** 复制只读深链：`?tab=<id>&readonly=1[&view=...][&layer=...][&proposal=...]`。 */
export function buildReadonlyDeepLink(input: {
  readonly origin: string;
  readonly pathname: string;
  readonly tabId: string;
  readonly view: 'L1' | 'L2' | 'all' | null;
  readonly layer: string | null;
  readonly proposalId: string | null;
}): string {
  const params = new URLSearchParams();
  params.set('tab', input.tabId);
  params.set('readonly', '1');
  if (input.view !== null) params.set('view', input.view);
  if (input.layer !== null && input.layer !== '') params.set('layer', input.layer);
  if (input.proposalId !== null && input.proposalId !== '') params.set('proposal', input.proposalId);
  const path = input.pathname === '' ? '/' : input.pathname;
  return `${input.origin}${path}?${params.toString()}`;
}

export interface TabRef {
  readonly tabId: string;
}

export interface ResolvedTabSelection {
  readonly tabId: string | null;
  readonly fellBack: boolean;
}

/** `pinnedTabId === null` 表示不固定、跟随焦点（不做校验也不回退）。 */
export function resolveTabSelection(
  pinnedTabId: string | null,
  tabs: readonly TabRef[],
  activeTabId: string | null,
): ResolvedTabSelection {
  if (pinnedTabId === null) return { tabId: null, fellBack: false };
  if (tabs.some((tab) => tab.tabId === pinnedTabId)) return { tabId: pinnedTabId, fellBack: false };
  const fallback =
    activeTabId !== null && tabs.some((tab) => tab.tabId === activeTabId) ? activeTabId : null;
  return { tabId: fallback, fellBack: true };
}

export function effectiveReadonly(serverReadonly: boolean, urlReadonly: boolean): boolean {
  return serverReadonly || urlReadonly;
}
