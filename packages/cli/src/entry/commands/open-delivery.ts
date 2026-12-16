/** `open` 投送模式：把仓库 + 可选方案投到运行中的可写桌面端 / dev 的新标签（后台，零抢占）。 */

import { discoverWritableHosts } from '../../session/server-discovery.js';
import type { OpenOptions, OpenSpecFields, ProposalRef } from './open.js';

export async function runDelivery(
  options: OpenOptions,
  spec: OpenSpecFields,
  proposal: ProposalRef,
): Promise<number> {
  const hosts = await discoverWritableHosts();
  const host = hosts[0];
  if (host === undefined) {
    const reason = '未找到运行中的桌面端 / dev 服务；可加 --independent 启动独立观察实例';
    if (options.json) {
      process.stdout.write(`${JSON.stringify({ mode: 'delivery', delivered: false, reason }, null, 2)}\n`);
    }
    options.logger.error(reason);
    return 2;
  }
  const base = host.url.replace(/\/+$/, '');
  const body = {
    ...spec,
    ...(proposal === null ? {} : { proposal }),
    activateTab: false,
    recordRecent: false,
    openWindow: options.newWindow,
  };
  let payload: Record<string, unknown> | null = null;
  let failure: string | null = null;
  try {
    const response = await fetch(`${base}/api/tabs`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(15000),
    });
    const text = await response.text();
    if (!response.ok) {
      failure = `桌面端拒绝投送 (${response.status}): ${text.trim().slice(0, 200)}`;
    } else {
      payload = JSON.parse(text) as Record<string, unknown>;
    }
  } catch (error) {
    failure = `投送到 ${base} 失败: ${error instanceof Error ? error.message : String(error)}`;
  }
  if (failure !== null || payload === null) {
    const reason = failure ?? '投送响应为空';
    if (options.json) {
      process.stdout.write(`${JSON.stringify({ mode: 'delivery', delivered: false, reason }, null, 2)}\n`);
    }
    options.logger.error(reason);
    return 2;
  }
  const tab = payload['tab'] as { readonly tabId?: unknown; readonly activeProposalId?: unknown } | null;
  const tabId = typeof tab?.tabId === 'string' ? tab.tabId : null;
  const url =
    typeof payload['url'] === 'string'
      ? payload['url']
      : tabId === null
        ? base
        : `${base}/?tab=${encodeURIComponent(tabId)}`;
  const readonlyUrl =
    typeof payload['readonlyUrl'] === 'string'
      ? payload['readonlyUrl']
      : `${url}${url.includes('?') ? '&' : '?'}readonly=1`;
  const windowOpened = payload['windowOpened'] === true;
  const activeProposalId =
    typeof tab?.activeProposalId === 'string' ? tab.activeProposalId : null;

  if (options.json) {
    process.stdout.write(
      `${JSON.stringify(
        {
          mode: 'delivery',
          host: base,
          delivered: true,
          tabId,
          url,
          readonlyUrl,
          windowOpened,
          activeProposalId,
        },
        null,
        2,
      )}\n`,
    );
  } else {
    const lines = [
      `已投送到桌面端后台新标签${windowOpened ? '（新窗口已打开）' : ''}`,
      `  消息      ${url}`,
      `  只读链接  ${readonlyUrl}`,
      ...(activeProposalId === null ? [] : [`  方案      ${activeProposalId}`]),
    ];
    process.stdout.write(`${lines.join('\n')}\n`);
  }
  return 0;
}
