/**
 * `/api/activity` 路由（v0.9-A）：实时编辑活动上报与读取。
 * 只做 JSON 收窄 → ActivityHub 路由；任何磁盘/状态副作用都不在这里发生。
 */

import type { IncomingMessage, ServerResponse } from 'node:http';

import {
  isAgentWorkStage,
  parseAgentTestProgress,
  summarizeWorkText,
} from '../../session/agent-work.js';
import { parseAgentActionEvent } from '../../session/agent-action.js';
import type { AgentActionEvent } from '../../session/agent-action.js';
import type { AgentTestProgress, AgentWorkStage } from '../../session/agent-work.js';
import type { ActivityConflict, ActivityPhase } from '../../session/activity-tracker.js';
import type { ActivityHub, ActivityReportRequest } from '../../session/activity-hub.js';
import type { WorkspaceManager } from '../../session/workspace-manager.js';
import { readJsonBody, sendJson } from './respond.js';
import { resolveTabRuntime } from './tab-routes.js';

export interface ActivityRouteContext {
  readonly manager: WorkspaceManager;
  readonly activityHub: ActivityHub;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function textOf(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function collectConflicts(result: {
  readonly snapshots: Readonly<Record<string, { readonly conflicts: readonly ActivityConflict[] }>>;
}): ActivityConflict[] {
  const byKey = new Map<string, ActivityConflict>();
  for (const snapshot of Object.values(result.snapshots)) {
    for (const conflict of snapshot.conflicts) {
      const key = `${conflict.file}\u0000${conflict.sessionIds.join(',')}`;
      if (!byKey.has(key)) byKey.set(key, conflict);
    }
  }
  return [...byKey.values()];
}

export async function handleActivityRequest(
  request: IncomingMessage,
  response: ServerResponse,
  context: ActivityRouteContext,
): Promise<boolean> {
  const url = new URL(request.url ?? '/', 'http://localhost');
  if (url.pathname !== '/api/activity') return false;
  const method = request.method ?? 'GET';

  if (method === 'GET') {
    const resolved = resolveTabRuntime(context.manager, url, response);
    if (!resolved.ok) return true;
    sendJson(response, 200, {
      tabId: resolved.tabId,
      ...context.activityHub.snapshotFor(resolved.tabId),
    });
    return true;
  }
  if (method !== 'POST') {
    sendJson(response, 405, { error: 'method_not_allowed' });
    return true;
  }

  let body: unknown;
  try {
    body = await readJsonBody(request);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    sendJson(response, 400, { error: `请求体不是合法 JSON：${message}` });
    return true;
  }
  if (!isRecord(body)) {
    sendJson(response, 400, { error: '请求体必须是对象' });
    return true;
  }

  const sessionId = textOf(body['sessionId']);
  const actor = textOf(body['actor']);
  const file = textOf(body['file']);
  const phase = body['phase'];
  const stageRaw = body['stage'];
  let stage: AgentWorkStage | undefined;
  if (stageRaw !== undefined && stageRaw !== null) {
    if (typeof stageRaw !== 'string' || !isAgentWorkStage(stageRaw)) {
      sendJson(response, 400, {
        error: `stage 必须是 thinking / planning / reading / coding / writing-test / running-test / verifying / blocked / done`,
      });
      return true;
    }
    stage = stageRaw;
  }
  if (sessionId === null) {
    sendJson(response, 400, { error: '缺少必填字段: sessionId' });
    return true;
  }
  if (actor === null) {
    sendJson(response, 400, { error: '缺少必填字段: actor' });
    return true;
  }
  if (file === null && stage === undefined) {
    sendJson(response, 400, { error: '缺少必填字段: file' });
    return true;
  }
  let leasePhase: ActivityPhase | undefined;
  if (phase !== undefined && phase !== null) {
    if (phase !== 'editing' && phase !== 'saved' && phase !== 'idle') {
      sendJson(response, 400, { error: 'phase 必须是 editing / saved / idle' });
      return true;
    }
    if (file === null) {
      sendJson(response, 400, { error: 'phase 需要 file' });
      return true;
    }
    leasePhase = phase;
  } else if (file !== null && stage === undefined) {
    sendJson(response, 400, { error: 'phase 必须是 editing / saved / idle' });
    return true;
  }

  const kindRaw = body['kind'];
  const kind = kindRaw === undefined || kindRaw === null ? 'agent' : kindRaw;
  if (kind !== 'agent' && kind !== 'human' && kind !== 'local') {
    sendJson(response, 400, { error: 'kind 必须是 agent / human / local' });
    return true;
  }
  const toolRaw = body['tool'];
  if (toolRaw !== undefined && toolRaw !== null && typeof toolRaw !== 'string') {
    sendJson(response, 400, { error: 'tool 必须是字符串或 null' });
    return true;
  }
  const ttlRaw = body['ttlMs'];
  if (
    ttlRaw !== undefined &&
    ttlRaw !== null &&
    (typeof ttlRaw !== 'number' || !Number.isFinite(ttlRaw) || ttlRaw <= 0)
  ) {
    sendJson(response, 400, { error: 'ttlMs 必须是正数' });
    return true;
  }
  const rootRaw = body['root'];
  if (rootRaw !== undefined && rootRaw !== null && typeof rootRaw !== 'string') {
    sendJson(response, 400, { error: 'root 必须是字符串或 null' });
    return true;
  }

  const tabParam = url.searchParams.get('tab');
  const tabId = tabParam === null || tabParam === '' ? undefined : tabParam;
  const root = textOf(rootRaw);
  let summary: string | null | undefined;
  if (body['summary'] !== undefined) {
    try {
      summary = summarizeWorkText(body['summary']);
    } catch (error) {
      sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
      return true;
    }
  }
  let targets: readonly string[] | undefined;
  if (body['targets'] !== undefined && body['targets'] !== null) {
    if (!Array.isArray(body['targets']) || body['targets'].some((item) => typeof item !== 'string')) {
      sendJson(response, 400, { error: 'targets 必须是字符串数组' });
      return true;
    }
    targets = body['targets'] as string[];
  }
  let test: AgentTestProgress | null | undefined;
  if (body['test'] !== undefined) {
    try {
      test = parseAgentTestProgress(body['test']);
    } catch (error) {
      sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
      return true;
    }
  }
  let action: AgentActionEvent | null | undefined;
  if (body['action'] !== undefined) {
    try {
      action = parseAgentActionEvent(body['action']);
    } catch (error) {
      sendJson(response, 400, { error: error instanceof Error ? error.message : String(error) });
      return true;
    }
  }
  const proposalRaw = body['proposalId'];
  if (proposalRaw !== undefined && proposalRaw !== null && typeof proposalRaw !== 'string') {
    sendJson(response, 400, { error: 'proposalId 必须是字符串或 null' });
    return true;
  }
  const payload: ActivityReportRequest = {
    sessionId: sessionId.trim(),
    actor: actor.trim(),
    kind,
    ...(file === null ? {} : { file }),
    ...(leasePhase === undefined ? {} : { phase: leasePhase }),
    ...(stage === undefined ? {} : { stage }),
    ...(summary === undefined ? {} : { summary }),
    ...(targets === undefined ? {} : { targets }),
    ...(test === undefined ? {} : { test }),
    ...(action === undefined ? {} : { action }),
    ...(typeof proposalRaw === 'string' || proposalRaw === null ? { proposalId: proposalRaw } : {}),
    ...(typeof toolRaw === 'string' || toolRaw === null ? { tool: toolRaw } : {}),
    ...(typeof ttlRaw === 'number' ? { ttlMs: ttlRaw } : {}),
    ...(root === null ? {} : { root }),
    ...(tabId === undefined ? {} : { tabId }),
  };

  try {
    const result = context.activityHub.report(payload);
    if (result.tabIds.length === 0) {
      sendJson(response, 200, { matchedTabs: [], ignored: true });
      return true;
    }
    sendJson(response, 200, { matchedTabs: result.tabIds, conflicts: collectConflicts(result) });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    sendJson(response, 400, { error: message });
  }
  return true;
}
