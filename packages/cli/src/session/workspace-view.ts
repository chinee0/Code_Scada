/**
 * 多标签管理器的纯视图构造：初始标签规格、逐标签摘要、工作区元数据。
 * 从 workspace-manager.ts 拆出只为不打穿 400 行红线；全部是纯函数，不持有状态。
 */

import type { ArchitectureProposal } from '@code-scada/core';

import type { WorkspaceSpec } from '../drivers/store/recent-workspaces.js';
import type { WorkspaceMeta, WorkspaceViewState } from '../drivers/store/workspace-meta.js';
import { workspaceIdOf } from '../drivers/store/workspace-meta.js';
import type { RuntimeState, WorkspaceRuntime } from './workspace-session.js';
import { WorkspaceSwitchError, buildTabLabel } from './workspace-spec.js';
import type { NormalizedWorkspace, TabSummary } from './workspace-spec.js';

/** 新开标签时顺带激活方案：字符串当方案 id，对象当方案本体 upsert 并激活。 */
export function applyTabProposal(
  runtime: WorkspaceRuntime,
  proposal: string | ArchitectureProposal | null | undefined,
): void {
  if (proposal === undefined || proposal === null) return;
  if (typeof proposal === 'string') {
    if (runtime.proposals.get(proposal) === null) {
      throw new WorkspaceSwitchError(`方案不存在: ${proposal}`);
    }
    runtime.proposals.activate(proposal);
    return;
  }
  runtime.proposals.upsert(proposal, { activate: true });
}

export function initialTabSpec(
  runtime: WorkspaceRuntime,
  given: WorkspaceSpec | null | undefined,
): NormalizedWorkspace {
  if (given !== null && given !== undefined) {
    return {
      root: given.root,
      projectType: given.projectType,
      scope: given.scope,
      configPath: given.configPath,
      tsconfigPath: given.tsconfigPath,
      includeTests: given.includeTests,
      pythonPaths: given.pythonPaths ?? [],
    };
  }
  return {
    root: runtime.root,
    projectType: 'auto',
    scope: runtime.samplingOptions.include ?? [],
    configPath: null,
    tsconfigPath: null,
    includeTests: runtime.samplingOptions.includeTests,
    pythonPaths: runtime.samplingOptions.pythonPaths ?? [],
  };
}

export function summarizeTab(input: {
  readonly tabId: string;
  readonly spec: NormalizedWorkspace;
  readonly state: RuntimeState;
  readonly active: boolean;
  readonly view: WorkspaceViewState | null;
}): TabSummary {
  const { state } = input;
  return {
    tabId: input.tabId,
    label: buildTabLabel({
      root: input.spec.root,
      branch: state.git.branch,
      configSource: state.configSource,
    }),
    root: input.spec.root,
    branch: state.git.branch,
    configSource: state.configSource,
    activeProposalId: state.activeProposal?.proposal.id ?? null,
    active: input.active,
    configPath: input.spec.configPath,
    scope: input.spec.scope,
    view: input.view,
  };
}

export function workspaceMetaOf(
  spec: NormalizedWorkspace,
  state: RuntimeState,
  updatedAt: string,
  view: WorkspaceViewState | null,
): WorkspaceMeta {
  return {
    root: state.localRoot,
    workspaceId: workspaceIdOf(state.localRoot),
    configPath: spec.configPath,
    scope: spec.scope,
    projectType: spec.projectType,
    tsconfigPath: spec.tsconfigPath,
    includeTests: spec.includeTests,
    pythonPaths: spec.pythonPaths,
    branch: state.git.branch,
    lastActiveProposalId: state.activeProposal?.proposal.id ?? null,
    lastView: view,
    updatedAt,
  };
}
