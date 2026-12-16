/**
 * 桌面标签组持久化与工作区恢复辅助（从 workspace-manager 拆出，控制管理器行数）。
 *
 * 关键护栏：
 * - 只有显式 `persistSession` 的桌面管理器才写 `desktop-session.json`；
 * - 退出清理 `manager.close()` 绝不写盘（见 workspace-manager）；
 * - `restoreLastProposal` 恢复时，方案已被删除只静默跳过，不阻断工作区打开。
 */

import type { ArchitectureProposal } from '@code-scada/core';

import { readDesktopSession, writeDesktopSession } from '../drivers/store/desktop-session.js';
import type { WorkspaceSpec } from '../drivers/store/recent-workspaces.js';
import { readWorkspaceMeta } from '../drivers/store/workspace-meta.js';
import type { WorkspaceViewState } from '../drivers/store/workspace-meta.js';
import type { Logger } from '../shared/log.js';
import { applyTabProposal } from './workspace-view.js';
import { WorkspaceSwitchError } from './workspace-spec.js';
import type { WorkspaceOpenInput } from './workspace-spec.js';
import type { WorkspaceManager } from './workspace-manager.js';

export interface OpenExtras {
  readonly view: WorkspaceViewState | null;
  readonly proposal: string | ArchitectureProposal | null | undefined;
  readonly restoring: boolean;
}

export function normalizeView(value: unknown): WorkspaceViewState | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) {
    throw new WorkspaceSwitchError('view 必须是 {view:"L1"|"L2"|"all", layer:string|null}');
  }
  const record = value as Record<string, unknown>;
  const view = record['view'];
  const layer = record['layer'] ?? null;
  if (view !== 'L1' && view !== 'L2' && view !== 'all') {
    throw new WorkspaceSwitchError('view 必须是 L1 / L2 / all');
  }
  if (layer !== null && typeof layer !== 'string') {
    throw new WorkspaceSwitchError('layer 必须是字符串或 null');
  }
  if (view === 'L2' && (typeof layer !== 'string' || layer.trim() === '')) {
    throw new WorkspaceSwitchError('L2 视图必须指定 layer');
  }
  return { view, layer: view === 'L2' ? layer : null };
}

export function resolveOpenExtras(root: string, input: WorkspaceOpenInput): OpenExtras {
  if (input.restoreLastProposal !== true) {
    return { view: normalizeView(input.view), proposal: input.proposal, restoring: false };
  }
  const meta = readWorkspaceMeta(root);
  const view =
    input.view !== undefined ? normalizeView(input.view) : normalizeView(meta?.lastView ?? null);
  let proposal = input.proposal;
  let restoring = false;
  if (proposal === undefined && meta?.lastActiveProposalId !== null && meta?.lastActiveProposalId !== undefined) {
    proposal = meta.lastActiveProposalId;
    restoring = true;
  }
  return { view, proposal, restoring };
}

export function applyOpenProposal(
  runtime: Parameters<typeof applyTabProposal>[0],
  extras: OpenExtras,
): void {
  try {
    applyTabProposal(runtime, extras.proposal);
  } catch (error) {
    // 恢复上次方案时方案已被删：静默忽略，工作区照常打开。
    if (extras.restoring && error instanceof WorkspaceSwitchError) return;
    throw error;
  }
}

export interface SessionTabEntry {
  readonly spec: WorkspaceSpec;
  readonly activeProposalId: string | null;
  readonly view: WorkspaceViewState | null;
}

export function persistTabs(input: {
  readonly activeTabId: string | null;
  readonly tabs: readonly (SessionTabEntry & { readonly tabId: string })[];
}): void {
  const index = input.tabs.findIndex((tab) => tab.tabId === input.activeTabId);
  writeDesktopSession({
    activeIndex: index < 0 ? 0 : index,
    tabs: input.tabs.map((tab) => ({
      spec: tab.spec,
      activeProposalId: tab.activeProposalId,
      view: tab.view,
    })),
    updatedAt: new Date().toISOString(),
  });
}

export async function restoreManagerSession(
  manager: WorkspaceManager,
  logger: Logger,
): Promise<number> {
  const snapshot = readDesktopSession();
  if (snapshot === null) return 0;
  const tabIdByIndex = new Map<number, string>();
  for (let index = 0; index < snapshot.tabs.length; index += 1) {
    const tab = snapshot.tabs[index];
    if (tab === undefined) continue;
    const base = {
      ...tab.spec,
      target: 'new_tab' as const,
      view: tab.view,
      activateTab: false,
      recordRecent: false,
    };
    try {
      let opened;
      try {
        opened = await manager.openTab({ ...base, proposal: tab.activeProposalId });
      } catch (error) {
        if (!(error instanceof WorkspaceSwitchError)) throw error;
        // 方案已删除：丢弃方案但保留标签
        opened = await manager.openTab(base);
      }
      tabIdByIndex.set(index, opened.tab.tabId);
    } catch (error) {
      logger.warn(`恢复标签失败（已跳过）: ${String(error)}`);
    }
  }
  const preferred = tabIdByIndex.has(snapshot.activeIndex)
    ? snapshot.activeIndex
    : [...tabIdByIndex.keys()][0];
  if (preferred !== undefined) {
    const tabId = tabIdByIndex.get(preferred);
    if (tabId !== undefined) manager.focusTab(tabId);
  }
  return tabIdByIndex.size;
}
