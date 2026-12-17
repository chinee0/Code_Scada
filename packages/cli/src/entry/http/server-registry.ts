/**
 * 服务注册表生命周期（`active-servers.json`）：登记 readonly / tabs[]，按轻指纹节流写盘。
 *
 * 从 `server.ts` 拆出只为不让它越过 240 行；普通源码保存只触发 `state` 事件、
 * 指纹不变 → 不写盘，避免频繁刷新 `updatedAt`。
 */

import { randomUUID } from 'node:crypto';

import {
  registerServerInstance,
  unregisterServerInstance,
} from '../../session/live-bridge.js';
import type {
  ActiveServerKind,
  ActiveServerRecord,
  ActiveServerTab,
} from '../../session/live-bridge.js';
import { normalizeRootKey } from '../../session/server-discovery.js';
import type { WorkspaceManager } from '../../session/workspace-manager.js';
import { gitCommonDirOf } from '../../session/worktree-service.js';
import type { Logger } from '../../shared/log.js';

export interface ServerRegistrationInput {
  readonly manager: WorkspaceManager;
  readonly kind: ActiveServerKind;
  readonly readonly: boolean;
  readonly pid: number;
  readonly port: number;
  readonly host: string;
  readonly url: string;
  readonly logger: Logger;
}

function tabsOf(manager: WorkspaceManager): ActiveServerTab[] {
  return manager.tabs().map((tab) => ({
    tabId: tab.tabId,
    localRoot: tab.root,
    configPath: tab.configPath,
    scope: tab.scope,
    activeProposalId: tab.activeProposalId,
    gitCommonDir: gitCommonDirOf(tab.root),
  }));
}

function fingerprintOf(manager: WorkspaceManager): string {
  const tabs = manager
    .tabs()
    .map(
      (tab) =>
        `${tab.tabId}:${normalizeRootKey(tab.root) ?? ''}:${tab.configPath ?? ''}:${tab.activeProposalId ?? ''}`,
    )
    .join('|');
  return `${manager.activeTabId ?? ''}#${tabs}`;
}

/** 登记服务并在标签/焦点/方案变化时按指纹节流更新；返回清理函数（注销并解绑）。 */
export function attachServerRegistration(input: ServerRegistrationInput): () => void {
  const { manager, logger } = input;
  const id = `${input.pid}-${input.port}-${randomUUID().slice(0, 8)}`;
  const startedAt = new Date().toISOString();
  let lastFingerprint = '';
  const recordFor = (): ActiveServerRecord => ({
    id,
    pid: input.pid,
    url: input.url,
    port: input.port,
    host: input.host,
    kind: input.kind,
    localRoot: manager.state?.localRoot ?? null,
    startedAt,
    updatedAt: new Date().toISOString(),
    ...(input.readonly ? { readonly: true } : {}),
    tabs: tabsOf(manager),
  });
  const sync = (): void => {
    const next = fingerprintOf(manager);
    if (next === lastFingerprint) return;
    lastFingerprint = next;
    registerServerInstance(recordFor(), logger);
  };

  sync();
  const unsubscribe = manager.onTabEvent(() => {
    sync();
  });
  const onExit = (): void => {
    unregisterServerInstance(id, logger);
  };
  process.once('exit', onExit);

  return () => {
    unsubscribe();
    process.off('exit', onExit);
    unregisterServerInstance(id, logger);
  };
}
