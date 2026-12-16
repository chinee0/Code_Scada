/**
 * 全局 Proposal Inbox：扫描所有工作区（含未进 recent 的 Agent worktree）的方案。
 *
 * 性能硬约束：未打开的工作区只做 `readProposals(root)` 纯 JSON 读盘，
 * 绝不创建 runtime / 冷扫代码盘（这些工作区 `progress: null`）；
 * 已打开在某标签里的工作区直接取该 runtime 的 `proposals.progress(id)`。
 */

import type { ArchitectureProposal, ProposalOps, ProposalProgress } from '@code-scada/core';

import { readProposals } from '../drivers/store/proposals.js';
import type { ProjectType } from '../drivers/store/recent-workspaces.js';
import { scanAllWorkspaceMetas, workspaceIdOf } from '../drivers/store/workspace-meta.js';
import { buildTabLabel } from './workspace-spec.js';
import type { TabSummary } from './workspace-spec.js';
import type { WorkspaceManager } from './workspace-manager.js';
import { normalizeRootKey } from './server-discovery.js';

export interface InboxProposalCounts {
  readonly addFiles: number;
  readonly removeFiles: number;
  readonly moveFiles: number;
  readonly modifyFiles: number;
  readonly addEdges: number;
  readonly removeEdges: number;
}

export interface InboxProposalItem {
  readonly workspaceId: string;
  readonly root: string;
  readonly label: string;
  readonly branch: string | null;
  readonly configPath: string | null;
  readonly scope: readonly string[];
  readonly projectType: ProjectType;
  readonly tsconfigPath: string | null;
  readonly includeTests: boolean | null;
  readonly pythonPaths: readonly string[];
  readonly proposalId: string;
  readonly title: string;
  readonly actor: string | null;
  readonly updatedAt: string;
  readonly counts: InboxProposalCounts;
  readonly status: 'active' | 'saved';
  readonly openTabId: string | null;
  readonly progress: ProposalProgress | null;
}

export interface InboxResponse {
  readonly items: readonly InboxProposalItem[];
  readonly workspaceCount: number;
}

function countsOf(ops: ProposalOps): InboxProposalCounts {
  return {
    addFiles: ops.addFiles?.length ?? 0,
    removeFiles: ops.removeFiles?.length ?? 0,
    moveFiles: ops.moveFiles?.length ?? 0,
    modifyFiles: ops.modifyFiles?.length ?? 0,
    addEdges: ops.addEdges?.length ?? 0,
    removeEdges: ops.removeEdges?.length ?? 0,
  };
}

interface WorkspaceEntry {
  readonly root: string;
  readonly meta: ReturnType<typeof scanAllWorkspaceMetas>[number] | null;
  readonly tabs: TabSummary[];
}

export function collectProposalInbox(manager: WorkspaceManager): InboxResponse {
  const entries = new Map<string, WorkspaceEntry>();
  for (const meta of scanAllWorkspaceMetas()) {
    const key = normalizeRootKey(meta.root);
    if (key === null || entries.has(key)) continue;
    entries.set(key, { root: meta.root, meta, tabs: [] });
  }
  for (const tab of manager.tabs()) {
    const key = normalizeRootKey(tab.root);
    if (key === null) continue;
    const entry = entries.get(key);
    if (entry === undefined) entries.set(key, { root: tab.root, meta: null, tabs: [tab] });
    else entry.tabs.push(tab);
  }

  const items: InboxProposalItem[] = [];
  let workspaceCount = 0;
  for (const entry of entries.values()) {
    const proposals: ArchitectureProposal[] = readProposals(entry.root);
    if (proposals.length === 0) continue;
    workspaceCount += 1;
    const meta = entry.meta;
    const sample = entry.tabs[0];
    const branch = meta?.branch ?? sample?.branch ?? null;
    const configPath = meta?.configPath ?? sample?.configPath ?? null;
    const label = buildTabLabel({ root: entry.root, branch, configSource: configPath });
    const activeTabByProposal = new Map<string, TabSummary>();
    for (const tab of entry.tabs) {
      if (tab.activeProposalId === null) continue;
      if (!activeTabByProposal.has(tab.activeProposalId)) {
        activeTabByProposal.set(tab.activeProposalId, tab);
      }
    }
    for (const proposal of proposals) {
      const activeTab = activeTabByProposal.get(proposal.id) ?? null;
      const openTabId = activeTab?.tabId ?? sample?.tabId ?? null;
      let progress: ProposalProgress | null = null;
      if (openTabId !== null) {
        const runtime = manager.runtimeFor(openTabId);
        if (runtime !== null) {
          try {
            progress = runtime.proposals.progress(proposal.id);
          } catch {
            progress = null;
          }
        }
      }
      items.push({
        workspaceId: workspaceIdOf(entry.root),
        root: entry.root,
        label,
        branch,
        configPath,
        scope: meta?.scope ?? sample?.scope ?? [],
        projectType: meta?.projectType ?? 'auto',
        tsconfigPath: meta?.tsconfigPath ?? null,
        includeTests: meta?.includeTests ?? null,
        pythonPaths: meta?.pythonPaths ?? [],
        proposalId: proposal.id,
        title: proposal.title,
        actor: proposal.actor ?? null,
        updatedAt: proposal.updatedAt ?? proposal.createdAt ?? meta?.updatedAt ?? '',
        counts: countsOf(proposal.ops),
        status: activeTab === null ? 'saved' : 'active',
        openTabId,
        progress,
      });
    }
  }
  items.sort((left, right) => {
    const activeDelta = (left.status === 'active' ? 0 : 1) - (right.status === 'active' ? 0 : 1);
    if (activeDelta !== 0) return activeDelta;
    const timeDelta = right.updatedAt.localeCompare(left.updatedAt);
    if (timeDelta !== 0) return timeDelta;
    return left.proposalId.localeCompare(right.proposalId);
  });
  return { items, workspaceCount };
}
