/**
 * MCP 三个"会改状态"的工具实现：`open_workspace` / `propose_changes` / `clear_proposal`。
 *
 * 从 handler.ts 拆出（不让它越过 340 行），本文件负责两件 v0.8 新语义：
 * 1. 会话隔离：open_workspace 默认 `recordRecent:false`（不写共享 recent-workspaces.json）；
 * 2. 零抢占默认：propose/clear 默认 `target="session"` 只动本会话；显式 target 才投送。
 */

import { isAbsolute, resolve } from 'node:path';

import { isAgentWorkStage, parseAgentTestProgress } from '../../session/agent-work.js';
import { parseAgentActionEvent } from '../../session/agent-action.js';
import { pushActivityToLiveServers } from '../../session/live-bridge.js';
import { deliverClear, deliverProposal } from '../../session/proposal-delivery.js';
import type { DeliveryResult, DeliverySpec } from '../../session/proposal-delivery.js';
import type { ActiveProposalState, ProposalSession } from '../../session/proposal-session.js';
import { summarizeProposal } from '../../session/proposal-summary.js';
import type { ProposalSummary } from '../../session/proposal-summary.js';
import { buildProposeContext, summarizeState } from '../../session/state-summary.js';
import { workspaceIdOf } from '../../session/workspace-manager.js';
import type {
  WorkspaceManager,
  WorkspaceOpenInput,
  WorkspaceSpec,
} from '../../session/workspace-manager.js';
import type { WorkspaceRuntime } from '../../session/workspace-session.js';
import { typedArg } from './args.js';
import { openStandaloneObserver } from './standalone-pool.js';

function deliverySpecOf(spec: WorkspaceSpec): DeliverySpec {
  return {
    root: spec.root,
    projectType: spec.projectType,
    scope: spec.scope,
    configPath: spec.configPath,
    tsconfigPath: spec.tsconfigPath,
    includeTests: spec.includeTests,
    ...(spec.pythonPaths === undefined ? {} : { pythonPaths: spec.pythonPaths }),
  };
}

/** `pushedTo` 保持"服务基址"口径（兼容 v0.7 的断言）；深链见 `delivery.url`。 */
function pushedOriginOf(delivery: DeliveryResult): string | null {
  if (!delivery.delivered || delivery.url === null) return null;
  try {
    return new URL(delivery.url).origin;
  } catch {
    return delivery.url;
  }
}

/** 兼容 v0.8 MCP 的字符串别名；结构化数组统一在 summary.delta 里。 */
function legacyProposalAliases(summary: ProposalSummary): Record<string, unknown> {
  const delta = summary.delta;
  const alertLine = (alert: { severity: string; rule: string; from: string; to: string | null }): string =>
    `${alert.severity} ${alert.rule}: ${alert.from}${alert.to === null ? '' : ` → ${alert.to}`}`;
  return {
    alertsRaised: delta.alertsRaised.map(alertLine),
    alertsCleared: delta.alertsCleared.map(alertLine),
    cyclesAdded: delta.cyclesAdded.map((cycle) => `${cycle.scope}: ${cycle.members.join(' → ')}`),
    cyclesRemoved: delta.cyclesRemoved.map((cycle) => `${cycle.scope}: ${cycle.members.join(' → ')}`),
  };
}

export async function openWorkspaceTool(
  manager: WorkspaceManager,
  args: Record<string, unknown>,
): Promise<string> {
  const root = typedArg(args, 'root', 'string') as string | undefined;
  if (root === undefined || root.trim() === '') {
    throw new Error('open_workspace 需要 root（项目目录绝对路径）');
  }
  const recordRecent = typedArg(args, 'recordRecent', 'boolean') === true;
  typedArg(args, 'actor', 'string');
  const display = (typedArg(args, 'display', 'string') as string | undefined) ?? 'none';
  if (display !== 'none' && display !== 'new_tab' && display !== 'new_window') {
    throw new Error(`display 只能是 none / new_tab / new_window，收到 ${display}`);
  }

  // 未知字段（actor/display）被 normalizeWorkspaceInput 忽略；显式传 recordRecent。
  const state = await manager.open({
    ...args,
    root,
    recordRecent,
  } as unknown as WorkspaceOpenInput);

  const spec = manager.active;
  const target = display === 'none' ? 'session' : display;
  const delivery: DeliveryResult =
    target === 'session'
      ? await deliverProposal({ target: 'session' })
      : await deliverProposal({
          target,
          ...(spec === null ? {} : { spec: deliverySpecOf(spec) }),
          proposal: null,
          activate: false,
        });

  return JSON.stringify(
    {
      ...summarizeState(state),
      sessionId: manager.sessionId,
      workspaceId: workspaceIdOf(state.localRoot),
      attachedTo: delivery.delivered ? delivery.url : null,
      desktopActiveUnchanged: true,
      delivery,
    },
    null,
    2,
  );
}

function validateProposeTarget(target: string): void {
  if (
    target === 'session' ||
    target === 'new_tab' ||
    target === 'new_window' ||
    target === 'standalone'
  ) {
    return;
  }
  if (target.startsWith('tab:') && target.slice(4).trim() !== '') return;
  throw new Error(`target 非法: ${target}（可选 session / new_tab / new_window / standalone / tab:<id>）`);
}

export async function proposeChangesTool(
  runtime: WorkspaceRuntime,
  manager: WorkspaceManager,
  args: Record<string, unknown>,
): Promise<string> {
  const title = typedArg(args, 'title', 'string') as string | undefined;
  const ops = args['ops'];
  const idArg = typedArg(args, 'id', 'string') as string | undefined;
  const actor = typedArg(args, 'actor', 'string') as string | undefined;
  const summary = typedArg(args, 'summary', 'string') as string | undefined;
  const mode = typedArg(args, 'mode', 'string') as string | undefined;
  const activate = typedArg(args, 'activate', 'boolean') !== false;
  const target = (typedArg(args, 'target', 'string') as string | undefined) ?? 'session';
  const includeRaw = typedArg(args, 'includeRaw', 'boolean') === true;

  validateProposeTarget(target);
  if (title === undefined) throw new Error('propose_changes 需要 title');
  if (ops === undefined) throw new Error('propose_changes 需要 ops');

  const payload: Record<string, unknown> = { title, ops };
  if (idArg !== undefined) payload['id'] = idArg;
  if (actor !== undefined) payload['actor'] = actor;
  if (summary !== undefined) payload['summary'] = summary;

  const session: ProposalSession = runtime.proposals;
  let active: ActiveProposalState;
  if (mode === 'merge') {
    if (idArg === undefined) throw new Error('mode=merge 需要 id（合并到哪份方案）');
    active = session.patch(idArg, payload, { activate });
  } else {
    active = session.upsert(payload, { activate });
  }

  let delivery: DeliveryResult;
  if (target === 'session') {
    delivery = await deliverProposal({ target: 'session' });
  } else if (target === 'standalone') {
    const spec = manager.active;
    if (spec === null) throw new Error('尚未打开工作区');
    delivery = await deliverProposal({
      target: 'standalone',
      proposal: active.proposal,
      activate,
      openStandalone: (proposal, shouldActivate) =>
        openStandaloneObserver({
          spec: { ...deliverySpecOf(spec) },
          proposal: proposal ?? active.proposal,
          activate: shouldActivate,
        }),
    });
  } else if (target === 'new_tab' || target === 'new_window') {
    const spec = manager.active;
    if (spec === null) throw new Error('尚未打开工作区');
    delivery = await deliverProposal({
      target,
      spec: deliverySpecOf(spec),
      proposal: active.proposal,
      activate,
    });
  } else {
    delivery = await deliverProposal({
      target,
      proposal: active.proposal,
      activate,
    });
  }

  const origin = pushedOriginOf(delivery);
  const pushedTo = origin === null ? [] : [origin];
  const resultSummary = summarizeProposal(active);
  return JSON.stringify(
    {
      ...resultSummary,
      ...legacyProposalAliases(resultSummary),
      activeProposalId: active.proposal.id,
      context: buildProposeContext(runtime.state),
      delivery,
      pushedTo,
      // 显式 opt-in：恢复完整旧结构（含 virtualSnapshot / virtualProjection / overlay）。
      ...(includeRaw ? { evaluation: active.evaluation } : {}),
    },
    null,
    2,
  );
}

export async function clearProposalTool(
  runtime: WorkspaceRuntime,
  args: Record<string, unknown>,
): Promise<string> {
  const target = (typedArg(args, 'target', 'string') as string | undefined) ?? 'session';
  if (target !== 'session' && !(target.startsWith('tab:') && target.slice(4).trim() !== '')) {
    throw new Error(`target 非法: ${target}（可选 session / tab:<id>）`);
  }
  const clearId = typedArg(args, 'id', 'string') as string | undefined;
  const shouldDelete = typedArg(args, 'delete', 'boolean') === true;
  const session = runtime.proposals;

  let localResult: Record<string, unknown>;
  if (clearId === undefined) {
    session.deactivate();
    localResult = { activeId: null };
  } else if (shouldDelete) {
    localResult = { ...session.remove(clearId) } as Record<string, unknown>;
  } else {
    const wasActive = session.activeIdOf() === clearId;
    if (wasActive) session.deactivate();
    localResult = { activeId: session.activeIdOf(), deactivated: wasActive };
  }

  const delivery = await deliverClear({
    target,
    ...(clearId === undefined ? {} : { id: clearId }),
    ...(shouldDelete ? { delete: true } : {}),
  });
  const origin = pushedOriginOf(delivery);
  const pushedTo = origin === null ? [] : [origin];
  return JSON.stringify({ ...localResult, delivery, pushedTo }, null, 2);
}

export async function reportActivityTool(
  runtime: WorkspaceRuntime,
  manager: WorkspaceManager,
  args: Record<string, unknown>,
): Promise<string> {
  const fileArg = typedArg(args, 'file', 'string') as string | undefined;
  const stageArg = typedArg(args, 'stage', 'string') as string | undefined;
  if (stageArg !== undefined && !isAgentWorkStage(stageArg)) {
    throw new Error(`stage 非法: ${stageArg}`);
  }
  const hasFile = fileArg !== undefined && fileArg.trim() !== '';
  if (!hasFile && stageArg === undefined) {
    throw new Error('report_activity 需要 file 或 stage');
  }
  const phaseArg = typedArg(args, 'phase', 'string') as string | undefined;
  if (phaseArg !== undefined && phaseArg !== 'editing' && phaseArg !== 'saved' && phaseArg !== 'idle') {
    throw new Error(`phase 只能是 editing / saved / idle，收到 ${phaseArg}`);
  }
  const actorArg = typedArg(args, 'actor', 'string') as string | undefined;
  const ttlMs = typedArg(args, 'ttlMs', 'number') as number | undefined;
  if (ttlMs !== undefined && (!Number.isFinite(ttlMs) || ttlMs <= 0)) {
    throw new Error('ttlMs 必须是正数');
  }
  const tool = typedArg(args, 'tool', 'string') as string | undefined;
  const summaryArg = typedArg(args, 'summary', 'string') as string | undefined;
  const proposalArg = typedArg(args, 'proposalId', 'string') as string | undefined;
  let targetsArg: string[] | undefined;
  if (args['targets'] !== undefined) {
    if (!Array.isArray(args['targets']) || args['targets'].some((item) => typeof item !== 'string')) {
      throw new Error('targets 必须是字符串数组');
    }
    targetsArg = args['targets'] as string[];
  }
  const testArg = args['test'] === undefined ? undefined : parseAgentTestProgress(args['test']);
  const actionArg = args['action'] === undefined ? undefined : parseAgentActionEvent(args['action']);
  const file = hasFile
    ? isAbsolute(fileArg as string)
      ? resolve(fileArg as string)
      : resolve(runtime.root, fileArg as string)
    : undefined;
  const actor = actorArg !== undefined && actorArg.trim() !== '' ? actorArg.trim() : manager.sessionId;
  const payload: Record<string, unknown> = {
    sessionId: manager.sessionId,
    actor,
    kind: 'agent',
    root: runtime.root,
    ...(file === undefined ? {} : { file }),
    ...(file !== undefined && (phaseArg !== undefined || stageArg === undefined)
      ? { phase: phaseArg ?? 'editing' }
      : {}),
    ...(stageArg === undefined ? {} : { stage: stageArg }),
  };
  if (summaryArg !== undefined) payload['summary'] = summaryArg;
  if (targetsArg !== undefined) payload['targets'] = targetsArg;
  if (testArg !== undefined && testArg !== null) payload['test'] = testArg;
  if (actionArg !== undefined && actionArg !== null) payload['action'] = actionArg;
  if (proposalArg !== undefined && proposalArg.trim() !== '') payload['proposalId'] = proposalArg;
  if (ttlMs !== undefined) payload['ttlMs'] = ttlMs;
  if (tool !== undefined && tool !== '') payload['tool'] = tool;
  const result = await pushActivityToLiveServers(runtime.root, payload);
  return JSON.stringify(
    {
      ok: true,
      sessionId: manager.sessionId,
      matchedTabs: result.matchedTabs,
      conflicts: result.conflicts,
    },
    null,
    2,
  );
}
