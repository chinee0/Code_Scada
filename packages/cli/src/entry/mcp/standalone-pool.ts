/**
 * MCP 进程内的独立观察实例池：`propose_changes(target="standalone")` 用。
 *
 * 同一工作区 root 复用同一个只读服务（随机空闲端口，`register:'standalone'`，`readonly:true`），
 * 重复调用只更新该实例的激活方案；服务是进程内的 HTTP server，进程退出即释放，绝不留孤儿进程。
 * 测试可调 `closeStandaloneObservers()` 主动清理并断言注册表无残留。
 */

import type { ArchitectureProposal } from '@code-scada/core';

import { startServer } from '../http/server.js';
import type { ServerHandle } from '../http/server.js';
import { silentLogger } from '../../shared/log.js';
import { WorkspaceManager } from '../../session/workspace-manager.js';
import type { WorkspaceOpenInput } from '../../session/workspace-manager.js';

export interface StandaloneOpenInput {
  readonly spec: WorkspaceOpenInput;
  readonly proposal: ArchitectureProposal;
  readonly activate: boolean;
}

export interface StandaloneEndpointResult {
  readonly url: string;
  readonly readonlyUrl: string;
  readonly tabId: string;
}

interface Entry {
  readonly manager: WorkspaceManager;
  readonly server: ServerHandle;
  readonly tabId: string;
  readonly url: string;
}

const entries = new Map<string, Entry>();

export async function openStandaloneObserver(
  input: StandaloneOpenInput,
): Promise<StandaloneEndpointResult> {
  const key = input.spec.root;
  const existing = entries.get(key);
  if (existing !== undefined) {
    const runtime = existing.manager.runtimeFor(existing.tabId);
    if (runtime !== null) runtime.proposals.upsert(input.proposal, { activate: input.activate });
    return { url: existing.url, readonlyUrl: existing.url, tabId: existing.tabId };
  }
  const manager = WorkspaceManager.create({ logger: silentLogger, watch: false, recordRecent: false });
  const opened = await manager.openTab({
    ...input.spec,
    proposal: input.proposal,
    recordRecent: false,
    activateTab: true,
  });
  const tabId = opened.tab.tabId;
  const server = await startServer({
    manager,
    port: 0,
    host: '127.0.0.1',
    logger: silentLogger,
    register: 'standalone',
    readonly: true,
  });
  const url = `${server.url}/?tab=${encodeURIComponent(tabId)}&readonly=1`;
  entries.set(key, { manager, server, tabId, url });
  return { url, readonlyUrl: url, tabId };
}

export async function closeStandaloneObservers(): Promise<void> {
  const all = [...entries.values()];
  entries.clear();
  for (const entry of all) {
    await entry.server.close();
    entry.manager.close();
  }
}

export function standaloneObserverCount(): number {
  return entries.size;
}
