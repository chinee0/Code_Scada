/** `propose --deliver` 的三种投送执行（none / new-tab|new-window / independent[:port]）。 */

import { ProposalError } from '@code-scada/core';
import type { ArchitectureProposal } from '@code-scada/core';

import { deliverProposal } from '../../session/proposal-delivery.js';
import type { DeliveryResult } from '../../session/proposal-delivery.js';
import { discoverWritableHosts } from '../../session/server-discovery.js';
import { WorkspaceManager, WorkspaceSwitchError } from '../../session/workspace-manager.js';
import { startServer } from '../http/server.js';
import { waitForShutdown } from '../shutdown.js';
import { projectTypeOf } from './open.js';
import type { LocalPreview, ProposeOptions } from './propose.js';
import { printPreview } from './propose-preview.js';

export type DeliverKind = 'none' | 'new-tab' | 'new-window' | 'independent';
export interface DeliverPlan {
  readonly kind: DeliverKind;
  readonly port: number | null;
}

export function parseDeliver(raw: string | null): DeliverPlan | null {
  if (raw === null || raw === 'none') return { kind: 'none', port: null };
  if (raw === 'new-tab') return { kind: 'new-tab', port: null };
  if (raw === 'new-window') return { kind: 'new-window', port: null };
  if (raw === 'independent') return { kind: 'independent', port: null };
  if (raw.startsWith('independent:')) {
    const port = Number(raw.slice('independent:'.length));
    if (!Number.isInteger(port) || port < 0 || port > 65535) return null;
    return { kind: 'independent', port };
  }
  return null;
}

export async function runNone(local: LocalPreview, options: ProposeOptions): Promise<number> {
  const delivery = await deliverProposal({ target: 'session' });
  const hosts = await discoverWritableHosts();
  if (hosts.length > 0) {
    options.logger.info(
      `检测到运行中的桌面端（${hosts[0]?.url ?? ''}）；如需在大屏打开，可加 --deliver new-tab（或 --deliver new-window）`,
    );
  }
  printPreview({ ...local.preview, context: local.context, delivery }, options);
  return 0;
}

export async function runNewTab(
  local: LocalPreview,
  proposal: ArchitectureProposal,
  kind: 'new-tab' | 'new-window',
  options: ProposeOptions,
): Promise<number> {
  const delivery = await deliverProposal({
    target: kind === 'new-window' ? 'new_window' : 'new_tab',
    spec: {
      root: options.root,
      projectType: projectTypeOf(options.lang),
      scope: options.scope,
      configPath: options.configPath,
      tsconfigPath: options.tsconfigPath,
      includeTests: options.includeTests,
      pythonPaths: options.pythonPaths,
    },
    proposal,
    activate: options.activate,
  });
  printPreview({ ...local.preview, context: local.context, delivery }, options);
  if (!delivery.delivered && delivery.reason !== undefined) {
    options.logger.warn(`未投送: ${delivery.reason}`);
  }
  return 0;
}

export async function runIndependent(
  local: LocalPreview,
  proposal: ArchitectureProposal,
  plan: DeliverPlan,
  options: ProposeOptions,
): Promise<number> {
  const manager = WorkspaceManager.create({
    logger: options.logger,
    watch: false,
    recordRecent: false,
  });
  try {
    const opened = await manager.openTab({
      root: options.root,
      projectType: projectTypeOf(options.lang),
      scope: options.scope,
      configPath: options.configPath,
      tsconfigPath: options.tsconfigPath,
      includeTests: options.includeTests,
      pythonPaths: options.pythonPaths,
      proposal,
      recordRecent: false,
      activateTab: true,
    });
    const server = await startServer({
      manager,
      port: plan.port ?? 0,
      host: '127.0.0.1',
      logger: options.logger,
      register: 'standalone',
      readonly: true,
    });
    const tabId = opened.tab.tabId;
    const url = `${server.url}/?tab=${encodeURIComponent(tabId)}&readonly=1`;
    const delivery: DeliveryResult = {
      target: 'standalone',
      delivered: true,
      tabId,
      url,
      readonlyUrl: url,
      windowOpened: false,
      desktopActiveUnchanged: true,
    };
    printPreview({ ...local.preview, context: local.context, delivery }, options);
    await waitForShutdown(options.signal);
    await server.close();
    manager.close();
    return 0;
  } catch (error) {
    manager.close();
    if (error instanceof ProposalError || error instanceof WorkspaceSwitchError) {
      options.logger.error(error.message);
      return 2;
    }
    throw error;
  }
}
