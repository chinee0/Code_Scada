/**
 * 运行中服务发现：按注册表找"对着同仓库 / 可写 / 持有某标签"的运行中服务。
 * 从 `live-bridge.ts` 拆出（各自 < 250 行）；所有探测函数永不抛错。
 *
 * 多标签口径：一个服务可同时持有多个仓库的标签，因此"对着这个仓库"既匹配顶层
 * `localRoot`，也匹配 `tabs[]` 里任一 `localRoot`；`new_tab` 跨仓投送不能按仓库过滤，
 * 必须通过 `discoverWritableHosts` 找任意可写宿主。
 */

import { resolve } from 'node:path';

import { isPidAlive, readActiveServers } from '../drivers/store/active-servers.js';
import type { ActiveServerRecord } from '../drivers/store/active-servers.js';
import { DEFAULT_PORT, DETECT_TIMEOUT_MS } from '../shared/constants.js';

/** 与 report-client 同口径：绝对化 + 统一斜杠 + 去尾斜杠 + Windows 折小写。 */
export function normalizeRoot(path: string): string {
  const posix = resolve(path).replace(/\\/g, '/').replace(/\/+$/, '');
  return process.platform === 'win32' ? posix.toLowerCase() : posix;
}

/** `localRoot` 的归一化键（null / 空串 → null）；注册表写盘节流用它比较。 */
export function normalizeRootKey(root: string | null): string | null {
  if (root === null || root.trim() === '') return null;
  return normalizeRoot(root);
}

export interface DiscoverLiveOptions {
  /** 固定端口兜底（默认 `DEFAULT_PORT`）；显式 `null` 关闭兜底。 */
  readonly fallbackPort?: number | null;
  readonly timeoutMs?: number;
}

export interface DiscoverWritableOptions {
  readonly timeoutMs?: number;
}

export interface OwningServer {
  readonly url: string;
  readonly activeTabId: string | null;
}

function kindRank(kind: ActiveServerRecord['kind']): number {
  if (kind === 'desktop') return 0;
  if (kind === 'dev') return 1;
  return 2;
}

function baseOf(url: string): string {
  return url.replace(/\/+$/, '');
}

async function getJson(url: string, timeoutMs: number): Promise<unknown | null> {
  try {
    const response = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) return null;
    return (await response.json()) as unknown;
  } catch {
    return null;
  }
}

/** 服务是否真的对着这个仓库：优先 `/api/tabs`（多标签），失败回退老版本 `/api/state`。 */
async function servesRoot(baseUrl: string, targetKey: string, timeoutMs: number): Promise<boolean> {
  const tabsBody = await getJson(`${baseUrl}/api/tabs`, timeoutMs);
  if (tabsBody !== null && typeof tabsBody === 'object') {
    const tabs = (tabsBody as { tabs?: unknown }).tabs;
    if (Array.isArray(tabs)) {
      return tabs.some((tab) => {
        if (tab === null || typeof tab !== 'object') return false;
        const root = (tab as { root?: unknown }).root;
        return typeof root === 'string' && normalizeRoot(root) === targetKey;
      });
    }
  }
  const state = await getJson(`${baseUrl}/api/state`, timeoutMs);
  if (state === null || typeof state !== 'object') return false;
  const localRoot = (state as { localRoot?: unknown }).localRoot;
  return typeof localRoot === 'string' && normalizeRoot(localRoot) === targetKey;
}

function matchesRoot(record: ActiveServerRecord, targetKey: string): boolean {
  if (record.readonly === true) return false;
  if (record.localRoot !== null && normalizeRoot(record.localRoot) === targetKey) return true;
  return (record.tabs ?? []).some((tab) => normalizeRoot(tab.localRoot) === targetKey);
}

/** 发现所有"真正对着这个仓库"的运行中可写服务 URL（按 updatedAt 降序，同刻 desktop 在前）。 */
export async function discoverLiveServers(
  root: string,
  options: DiscoverLiveOptions = {},
): Promise<string[]> {
  const targetKey = normalizeRoot(root);
  const timeoutMs = options.timeoutMs ?? DETECT_TIMEOUT_MS;
  const listed = readActiveServers()
    .filter((item) => isPidAlive(item.pid) && matchesRoot(item, targetKey))
    .sort((left, right) => {
      const byTime = right.updatedAt.localeCompare(left.updatedAt);
      if (byTime !== 0) return byTime;
      return kindRank(left.kind) - kindRank(right.kind);
    })
    .map((item) => baseOf(item.url));

  const candidates = [...listed];
  const fallbackPort = options.fallbackPort === undefined ? DEFAULT_PORT : options.fallbackPort;
  if (fallbackPort !== null) candidates.push(`http://127.0.0.1:${fallbackPort}`);
  const urls = [...new Set(candidates)];
  const verified = await Promise.all(
    urls.map(async (url) => ((await servesRoot(url, targetKey, timeoutMs)) ? url : null)),
  );
  return verified.filter((url): url is string => url !== null);
}

/**
 * 所有存活、非只读、`/api/health` 健康运行的可写宿主（desktop > dev，再按 updatedAt 降序）。
 * `target="new_tab"` 跨仓投送靠它：桌面正看着仓库 A 时，把仓库 B 的新标签投进这个宿主。
 */
export async function discoverWritableHosts(
  options: DiscoverWritableOptions = {},
): Promise<ActiveServerRecord[]> {
  const timeoutMs = options.timeoutMs ?? DETECT_TIMEOUT_MS;
  const seen = new Set<string>();
  const records = readActiveServers()
    .filter((item) => isPidAlive(item.pid) && item.readonly !== true)
    .sort((left, right) => {
      const byKind = kindRank(left.kind) - kindRank(right.kind);
      return byKind !== 0 ? byKind : right.updatedAt.localeCompare(left.updatedAt);
    })
    .filter((item) => {
      const base = baseOf(item.url);
      if (seen.has(base)) return false;
      seen.add(base);
      return true;
    });
  const verified = await Promise.all(
    records.map(async (record) => {
      const body = await getJson(`${baseOf(record.url)}/api/health`, timeoutMs);
      if (body === null || typeof body !== 'object') return null;
      const health = body as { ok?: unknown; readonly?: unknown };
      if (health.ok !== true || health.readonly === true) return null;
      return record;
    }),
  );
  return verified.filter((record): record is ActiveServerRecord => record !== null);
}

/** 精确找到持有某标签的可写服务（注册表 `tabs[]` 命中的候选优先探测，再实测 `/api/tabs`）。 */
export async function findServerOwningTab(
  tabId: string,
  timeoutMs: number = DETECT_TIMEOUT_MS,
): Promise<OwningServer | null> {
  const alive = readActiveServers().filter((item) => isPidAlive(item.pid) && item.readonly !== true);
  const ownsByRegistry = (item: ActiveServerRecord): boolean =>
    (item.tabs ?? []).some((tab) => tab.tabId === tabId);
  const ordered = [
    ...alive.filter(ownsByRegistry),
    ...alive.filter((item) => !ownsByRegistry(item)),
  ];
  const seen = new Set<string>();
  for (const record of ordered) {
    const base = baseOf(record.url);
    if (seen.has(base)) continue;
    seen.add(base);
    const body = await getJson(`${base}/api/tabs`, timeoutMs);
    if (body === null || typeof body !== 'object') continue;
    const tabs = (body as { tabs?: unknown }).tabs;
    if (!Array.isArray(tabs)) continue;
    const owns = tabs.some(
      (tab) => tab !== null && typeof tab === 'object' && (tab as { tabId?: unknown }).tabId === tabId,
    );
    if (!owns) continue;
    const activeTabId = (body as { activeTabId?: unknown }).activeTabId;
    return { url: base, activeTabId: typeof activeTabId === 'string' ? activeTabId : null };
  }
  return null;
}

/** 旧名字保留给调用方（`discoverLiveServers` 内部也用它）。 */
export { baseOf as serverBaseUrl };
