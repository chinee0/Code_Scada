/**
 * 提案/清理的显式投送引擎：`session`（默认，零抢占）/ `tab:<id>` / `new_tab` / `new_window` / `standalone`。
 *
 * 默认零抢占：`session` 不发任何 HTTP；只有调用方显式给出 target 才触碰桌面端。
 * 跨仓 `new_tab` 走 `discoverWritableHosts`（找可写宿主，而不是按仓库过滤）。
 * 本模块不抛错：所有失败都折叠进 `DeliveryResult.reason`，本地落盘永不被打断。
 */

import {
  discoverWritableHosts,
  findServerOwningTab,
  serverBaseUrl,
} from './server-discovery.js';
import type {
  DeliverClearInput,
  DeliverProposalInput,
  DeliveryResult,
} from './delivery-types.js';

export type {
  DeliverClearInput,
  DeliverProposalInput,
  DeliveryResult,
  DeliverySpec,
  StandaloneEndpoint,
} from './delivery-types.js';

const PUSH_TIMEOUT_MS = 2000;
const OPEN_TAB_TIMEOUT_MS = 15000;

function result(target: string, reason?: string): DeliveryResult {
  return {
    target,
    delivered: false,
    tabId: null,
    url: null,
    readonlyUrl: null,
    windowOpened: false,
    desktopActiveUnchanged: true,
    ...(reason === undefined ? {} : { reason }),
  };
}

function tabUrls(base: string, tabId: string): { url: string; readonlyUrl: string } {
  const url = `${base}/?tab=${encodeURIComponent(tabId)}`;
  return { url, readonlyUrl: `${url}&readonly=1` };
}

async function request(
  url: string,
  method: 'GET' | 'POST' | 'DELETE',
  body: unknown,
  timeoutMs: number,
): Promise<Response | null> {
  try {
    return await fetch(url, {
      method,
      ...(body === undefined
        ? {}
        : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch {
    return null;
  }
}

async function errorText(response: Response): Promise<string> {
  try {
    const text = await response.text();
    return text.trim().slice(0, 200);
  } catch {
    return '';
  }
}

export async function deliverProposal(input: DeliverProposalInput): Promise<DeliveryResult> {
  const target = input.target;
  if (target === 'session') return result(target);

  if (target.startsWith('tab:')) {
    const tabId = target.slice(4);
    if (tabId === '') return result(target, '目标标签 id 不能为空');
    const owner = await findServerOwningTab(tabId, input.timeoutMs);
    if (owner === null) return result(target, `未找到持有标签 ${tabId} 的运行中服务`);
    const timeout = input.timeoutMs ?? PUSH_TIMEOUT_MS;
    const response = await request(
      `${owner.url}/api/proposals?tab=${encodeURIComponent(tabId)}`,
      'POST',
      { ...(input.proposal === undefined ? {} : { proposal: input.proposal }), activate: input.activate !== false },
      timeout,
    );
    const failure = await rejectResponse(response, owner.url, target);
    if (failure !== null) return failure;
    await response?.text().catch(() => '');
    return {
      target,
      delivered: true,
      tabId,
      ...tabUrls(owner.url, tabId),
      windowOpened: false,
      desktopActiveUnchanged: owner.activeTabId !== tabId,
    };
  }

  if (target === 'new_tab' || target === 'new_window') {
    if (input.spec === undefined) return result(target, '缺少工作区规格 spec');
    const hosts = await discoverWritableHosts(
      input.timeoutMs === undefined ? {} : { timeoutMs: input.timeoutMs },
    );
    const host = hosts[0];
    if (host === undefined) {
      return result(target, '未找到运行中的桌面端 / dev 服务（可加 --deliver independent 用独立观察窗口）');
    }
    const base = serverBaseUrl(host.url);
    const body = {
      ...input.spec,
      ...(input.proposal === undefined ? {} : { proposal: input.proposal }),
      activateTab: false,
      recordRecent: false,
      openWindow: target === 'new_window',
    };
    const response = await request(
      `${base}/api/tabs`,
      'POST',
      body,
      input.timeoutMs ?? OPEN_TAB_TIMEOUT_MS,
    );
    const failure = await rejectResponse(response, base, target);
    if (failure !== null) return failure;
    let payload: unknown = null;
    try {
      payload = await response?.json();
    } catch {
      payload = null;
    }
    const tabId = (payload as { tab?: { tabId?: unknown } } | null)?.tab?.tabId;
    if (typeof tabId !== 'string' || tabId === '') return result(target, '投送响应缺少 tab.tabId');
    const windowOpened = (payload as { windowOpened?: unknown } | null)?.windowOpened === true;
    return {
      target,
      delivered: true,
      tabId,
      ...tabUrls(base, tabId),
      windowOpened,
      desktopActiveUnchanged: true,
    };
  }

  if (target === 'standalone') {
    if (input.openStandalone === undefined) return result(target, '当前进程未注入独立观察池');
    try {
      const endpoint = await input.openStandalone(input.proposal ?? null, input.activate !== false);
      return {
        target,
        delivered: true,
        tabId: endpoint.tabId,
        url: endpoint.url,
        readonlyUrl: endpoint.readonlyUrl,
        windowOpened: false,
        desktopActiveUnchanged: true,
      };
    } catch (error) {
      return result(target, `独立观察实例启动失败: ${error instanceof Error ? error.message : String(error)}`);
    }
  }

  return result(target, `未知投送目标: ${target}`);
}

/** 清理投送：`session`（默认）零 HTTP；`tab:<id>` 在指定桌面标签上同步退出/删除。 */
export async function deliverClear(input: DeliverClearInput): Promise<DeliveryResult> {
  const target = input.target;
  if (target === 'session') return result(target);
  if (!target.startsWith('tab:')) {
    return result(target, `只支持 target=session 或 tab:<id>，收到 ${target}`);
  }
  const tabId = target.slice(4);
  if (tabId === '') return result(target, '目标标签 id 不能为空');
  const owner = await findServerOwningTab(tabId, input.timeoutMs);
  if (owner === null) return result(target, `未找到持有标签 ${tabId} 的运行中服务`);
  const base = owner.url;
  const query = `tab=${encodeURIComponent(tabId)}`;
  const timeout = input.timeoutMs ?? PUSH_TIMEOUT_MS;
  const okResult = (): DeliveryResult => ({
    target,
    delivered: true,
    tabId,
    ...tabUrls(base, tabId),
    windowOpened: false,
    desktopActiveUnchanged: owner.activeTabId !== tabId,
  });

  let response: Response | null;
  if (input.id === undefined) {
    response = await request(`${base}/api/proposals/deactivate?${query}`, 'POST', undefined, timeout);
  } else if (input.delete === true) {
    response = await request(
      `${base}/api/proposals/${encodeURIComponent(input.id)}?${query}`,
      'DELETE',
      undefined,
      timeout,
    );
    if (response !== null && response.status === 404) {
      await response.text().catch(() => '');
      return { ...okResult(), delivered: false, reason: '桌面端已不存在该方案' };
    }
  } else {
    const listed = await request(`${base}/api/proposals?${query}`, 'GET', undefined, timeout);
    if (listed === null || !listed.ok) {
      return result(target, `读取标签 ${tabId} 的方案失败`);
    }
    let activeId: unknown = null;
    try {
      activeId = ((await listed.json()) as { activeId?: unknown }).activeId;
    } catch {
      activeId = null;
    }
    if (activeId !== input.id) {
      return {
        ...okResult(),
        delivered: false,
        reason: `方案 ${input.id} 未在该标签激活`,
      };
    }
    response = await request(`${base}/api/proposals/deactivate?${query}`, 'POST', undefined, timeout);
  }
  const failure = await rejectResponse(response, base, target);
  if (failure !== null) return failure;
  await response?.text().catch(() => '');
  return okResult();
}

async function rejectResponse(
  response: Response | null,
  base: string,
  target: string,
): Promise<DeliveryResult | null> {
  if (response === null) {
    return result(target, `投送到 ${base} 失败（网络错误或超时）`);
  }
  if (!response.ok) {
    const text = await errorText(response);
    return result(target, `投送到 ${base} 被拒绝 (${response.status}): ${text}`);
  }
  return null;
}
