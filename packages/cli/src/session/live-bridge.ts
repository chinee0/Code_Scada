/**
 * 热推桥：把提案 / 清理 / 上报同步到"同仓库的运行中服务"（v0.7 起的自动热推，保留兼容）。
 *
 * 发现逻辑已拆到 `server-discovery.ts`（多标签 + 跨仓投送）；本文件只保留
 * 注册表登记、旧版按仓库广播的 push/clear/journal 与类型转出。
 * 所有热推函数永不抛错。
 */

import type { ArchitectureProposal } from '@code-scada/core';
import { isAbsolute, resolve } from 'node:path';

import {
  isPidAlive,
  readActiveServers,
  removeActiveServer,
  upsertActiveServer,
} from '../drivers/store/active-servers.js';
import type { ActiveServerRecord } from '../drivers/store/active-servers.js';
import type { JournalEntry } from '../drivers/store/journal.js';
import type { Logger } from '../shared/log.js';
import { discoverLiveServers, normalizeRoot } from './server-discovery.js';
import type { ActivityConflict } from './activity-tracker.js';
import { gitCommonDirOf } from './worktree-service.js';

export type { ActiveServerKind, ActiveServerRecord, ActiveServerTab } from '../drivers/store/active-servers.js';
export type { JournalEntry };
export { discoverLiveServers, normalizeRootKey } from './server-discovery.js';
export type { DiscoverLiveOptions } from './server-discovery.js';

const PUSH_TIMEOUT_MS = 2000;
const ACTIVITY_PUSH_TIMEOUT_MS = 150;
const containsPath = (rootKey: string, fileKey: string): boolean =>
  fileKey === rootKey || fileKey.startsWith(`${rootKey}/`);

export interface ActivityPushResult {
  readonly matchedTabs: readonly string[];
  readonly conflicts: readonly ActivityConflict[];
}

/**
 * 极短超时（默认 150ms）把活动投送给匹配 root 的运行中可写 desktop/dev 服务。
 * 永远不抛错：服务未起、超时、坏响应都按"未命中"返回，绝不阻塞 Agent。
 */
export async function pushActivityToLiveServers(
  root: string,
  payload: Record<string, unknown>,
  timeoutMs: number = ACTIVITY_PUSH_TIMEOUT_MS,
): Promise<ActivityPushResult> {
  try {
    const rootKey = normalizeRoot(root);
    const fileArg = payload['file'];
    const fileKey = typeof fileArg === 'string' && isAbsolute(fileArg) ? normalizeRoot(fileArg) : null;
    const commonTarget =
      typeof fileArg === 'string' && fileArg.trim() !== ''
        ? (isAbsolute(fileArg) ? resolve(fileArg) : resolve(root, fileArg))
        : root;
    const commonDir = gitCommonDirOf(commonTarget);
    const commonKey = commonDir === null ? null : normalizeRoot(commonDir);
    const urls: string[] = [];
    const seen = new Set<string>();
    for (const record of readActiveServers()) {
      if (record.readonly === true || (record.kind !== 'desktop' && record.kind !== 'dev')) continue;
      if (!isPidAlive(record.pid)) continue;
      const candidates: string[] = [];
      if (record.localRoot !== null) candidates.push(normalizeRoot(record.localRoot));
      for (const tab of record.tabs ?? []) candidates.push(normalizeRoot(tab.localRoot));
      const sameRoot = candidates.some(
        (candidate) => candidate === rootKey || (fileKey !== null && containsPath(candidate, fileKey)),
      );
      const sameWorktree =
        commonKey !== null &&
        (record.tabs ?? []).some(
          (tab) => typeof tab.gitCommonDir === 'string' && normalizeRoot(tab.gitCommonDir) === commonKey,
        );
      if (!sameRoot && !sameWorktree) continue;
      const base = record.url.replace(/\/+$/, '');
      if (seen.has(base)) continue;
      seen.add(base);
      urls.push(base);
    }
    if (urls.length === 0) return { matchedTabs: [], conflicts: [] };
    const hardTimeout =
      Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : ACTIVITY_PUSH_TIMEOUT_MS;
    const matched = new Set<string>();
    const conflicts: ActivityConflict[] = [];
    await Promise.all(
      urls.map(async (base) => {
        try {
          const response = await fetch(`${base}/api/activity`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify(payload),
            signal: AbortSignal.timeout(hardTimeout),
          });
          if (!response.ok) {
            await response.text().catch(() => '');
            return;
          }
          const body: unknown = await response.json();
          if (body === null || typeof body !== 'object' || Array.isArray(body)) return;
          const record = body as { matchedTabs?: unknown; conflicts?: unknown };
          if (Array.isArray(record.matchedTabs)) {
            for (const tabId of record.matchedTabs) {
              if (typeof tabId === 'string') matched.add(tabId);
            }
          }
          if (Array.isArray(record.conflicts)) {
            conflicts.push(...(record.conflicts as ActivityConflict[]));
          }
        } catch {
          // 无抛出约定：单服务失败不影响其它服务与调用方。
        }
      }),
    );
    return { matchedTabs: [...matched].sort(), conflicts };
  } catch {
    return { matchedTabs: [], conflicts: [] };
  }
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
