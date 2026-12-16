/**
 * 热推桥：`cli-entry` / MCP 侧发现"同仓库的运行中服务"并实时推送。
 *
 * 为什么放 session：`cli-entry` 不能 import `cli-drivers`，注册表读写必须经这里转出。
 * 发现口径：注册表里 pid 存活 && `localRoot` 与目标一致（路径归一化后比较），
 * 再保留固定端口 `6205` 兜底（兼容老 dev）；每个候选都真打一次 `/api/state`
 * 核对 `localRoot`，防端口复用与切仓竞态。所有热推函数永不抛错。
 */

import { resolve } from 'node:path';

import type { ArchitectureProposal } from '@code-scada/core';

import {
  isPidAlive,
  readActiveServers,
  removeActiveServer,
  upsertActiveServer,
} from '../drivers/store/active-servers.js';
import type { ActiveServerKind, ActiveServerRecord } from '../drivers/store/active-servers.js';
import type { JournalEntry } from '../drivers/store/journal.js';
import { DEFAULT_PORT, DETECT_TIMEOUT_MS } from '../shared/constants.js';
import type { Logger } from '../shared/log.js';

export type { ActiveServerKind, ActiveServerRecord, JournalEntry };

const PUSH_TIMEOUT_MS = 2000;

/** 与 report-client 同口径：绝对化 + 统一斜杠 + 去尾斜杠 + Windows 折小写。 */
function normalizeRoot(path: string): string {
  const posix = resolve(path).replace(/\\/g, '/').replace(/\/+$/, '');
  return process.platform === 'win32' ? posix.toLowerCase() : posix;
}

/** `localRoot` 的归一化键（null / 空串 → null）；server 注册表写盘节流用它比较。 */
export function normalizeRootKey(root: string | null): string | null {
  if (root === null || root.trim() === '') return null;
  return normalizeRoot(root);
}

export function registerServerInstance(record: ActiveServerRecord, logger: Logger): void {
  try {
    upsertActiveServer(record);
  } catch (error) {
    logger.warn(`服务注册失败（不影响运行）: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export function unregisterServerInstance(id: string, logger: Logger): void {
  try {
    removeActiveServer(id);
  } catch (error) {
    logger.warn(`服务注销失败（已忽略）: ${error instanceof Error ? error.message : String(error)}`);
  }
}

export interface DiscoverLiveOptions {
  /** 固定端口兜底（默认 `DEFAULT_PORT`）；显式 `null` 关闭兜底。 */
  readonly fallbackPort?: number | null;
  readonly timeoutMs?: number;
}

async function servesRoot(baseUrl: string, targetKey: string, timeoutMs: number): Promise<boolean> {
  try {
    const response = await fetch(`${baseUrl}/api/state`, { signal: AbortSignal.timeout(timeoutMs) });
    if (!response.ok) return false;
    const payload: unknown = await response.json();
    if (payload === null || typeof payload !== 'object') return false;
    const localRoot = (payload as { localRoot?: unknown }).localRoot;
    return typeof localRoot === 'string' && normalizeRoot(localRoot) === targetKey;
  } catch {
    return false;
  }
}

/** 发现所有"真正对着这个仓库"的运行中服务 URL（按 updatedAt 降序，同刻 desktop 在前）。 */
export async function discoverLiveServers(
  root: string,
  options: DiscoverLiveOptions = {},
): Promise<string[]> {
  const targetKey = normalizeRoot(root);
  const timeoutMs = options.timeoutMs ?? DETECT_TIMEOUT_MS;
  const listed = readActiveServers()
    .filter(
      (item) =>
        isPidAlive(item.pid) &&
        item.localRoot !== null &&
        normalizeRoot(item.localRoot) === targetKey,
    )
    .sort((left, right) => {
      const byTime = right.updatedAt.localeCompare(left.updatedAt);
      if (byTime !== 0) return byTime;
      if (left.kind === right.kind) return 0;
      return left.kind === 'desktop' ? -1 : 1;
    })
    .map((item) => item.url.replace(/\/+$/, ''));

  const candidates = [...listed];
  const fallbackPort = options.fallbackPort === undefined ? DEFAULT_PORT : options.fallbackPort;
  if (fallbackPort !== null) candidates.push(`http://127.0.0.1:${fallbackPort}`);
  const urls = [...new Set(candidates)];

  const verified = await Promise.all(
    urls.map(async (url) => ((await servesRoot(url, targetKey, timeoutMs)) ? url : null)),
  );
  return verified.filter((url): url is string => url !== null);
}

async function request(
  url: string,
  method: 'GET' | 'POST' | 'DELETE',
  body?: unknown,
): Promise<Response | null> {
  try {
    return await fetch(url, {
      method,
      ...(body === undefined
        ? {}
        : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(PUSH_TIMEOUT_MS),
    });
  } catch {
    return null;
  }
}

/** 把一份方案推到所有匹配服务（POST 是幂等 upsert，不依赖桌面端是否已有该 id）。 */
export async function pushProposalToLiveServers(
  root: string,
  proposal: ArchitectureProposal,
  activate: boolean,
): Promise<string[]> {
  const urls = await discoverLiveServers(root);
  const pushed: string[] = [];
  await Promise.all(
    urls.map(async (url) => {
      const response = await request(`${url}/api/proposals`, 'POST', { proposal, activate });
      if (response === null) return;
      await response.text();
      if (response.ok) pushed.push(url);
    }),
  );
  return pushed.sort();
}

async function deactivateOn(url: string): Promise<boolean> {
  const response = await request(`${url}/api/proposals/deactivate`, 'POST');
  if (response === null) return false;
  await response.text();
  return response.ok;
}

async function deleteProposalOn(url: string, id: string): Promise<boolean> {
  const response = await request(`${url}/api/proposals/${encodeURIComponent(id)}`, 'DELETE');
  if (response === null) return false;
  await response.text();
  return response.ok;
}

/** 退出预览 / 删除方案，按本地动作同步到所有匹配服务。 */
export async function clearProposalOnLiveServers(
  root: string,
  options: { readonly id?: string; readonly delete?: boolean },
): Promise<string[]> {
  const urls = await discoverLiveServers(root);
  const pushed: string[] = [];
  await Promise.all(
    urls.map(async (url) => {
      if (options.id === undefined) {
        if (await deactivateOn(url)) pushed.push(url);
        return;
      }
      if (options.delete === true) {
        // 404 = 桌面上本来就没有这条（或已被别的入口删掉）：静默忽略。
        if (await deleteProposalOn(url, options.id)) pushed.push(url);
        return;
      }
      // 只给 id 且不删除：仅当该方案在桌面上正激活时才退出预览。
      const listed = await request(`${url}/api/proposals`, 'GET');
      if (listed === null) return;
      let activeId: unknown;
      try {
        activeId = ((await listed.json()) as { activeId?: unknown }).activeId;
      } catch {
        return;
      }
      if (activeId === options.id && (await deactivateOn(url))) pushed.push(url);
    }),
  );
  return pushed.sort();
}

function isJournalEntry(value: unknown): value is JournalEntry {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record['at'] === 'string' &&
    typeof record['feature'] === 'string' &&
    typeof record['measures'] === 'string' &&
    record['delta'] !== null &&
    typeof record['delta'] === 'object'
  );
}

/**
 * 只推首个可用服务（避免多服务各自 `reportIntent` 向同一份 `journal.jsonl` 重复追加）。
 * 返回 `null` 时调用方回退本地落盘。
 */
export async function pushJournalToPrimaryLiveServer(
  root: string,
  payload: unknown,
): Promise<{ readonly url: string; readonly entry: JournalEntry } | null> {
  const urls = await discoverLiveServers(root);
  for (const url of urls) {
    const response = await request(`${url}/api/journal`, 'POST', payload);
    if (response === null) continue;
    if (response.status !== 201) {
      await response.text();
      continue;
    }
    let body: unknown;
    try {
      body = await response.json();
    } catch {
      continue;
    }
    const wrapped =
      body !== null && typeof body === 'object' && !Array.isArray(body)
        ? (body as { entry?: unknown }).entry
        : undefined;
    const candidate =
      wrapped !== undefined && wrapped !== null && typeof wrapped === 'object' ? wrapped : body;
    if (isJournalEntry(candidate)) return { url, entry: candidate };
  }
  return null;
}
