/**
 * Agent 执行动作事件（内存环形轨迹）：读/搜/编辑/命令/测试。
 * Hook 侧只发送工具名、规范化目标、安全命令摘要、状态与可选宿主调用 id；
 * 绝不发送完整命令、输出、环境变量或凭据。
 */

import type { AgentWorkVisibleStage } from './agent-work.js';

export const AGENT_ACTION_STATUSES = ['running', 'ok', 'error', 'unknown'] as const;
export type AgentActionStatus = (typeof AGENT_ACTION_STATUSES)[number];

export interface AgentActionEvent {
  readonly id: string | null;
  readonly tool: string | null;
  readonly status: AgentActionStatus;
  readonly target: string | null;
  readonly commandSummary: string | null;
  readonly durationMs: number | null;
}

export interface AgentActionRecord {
  readonly id: string;
  readonly stage: AgentWorkVisibleStage;
  readonly tool: string | null;
  readonly status: AgentActionStatus;
  readonly target: string | null;
  readonly commandSummary: string | null;
  readonly startedAtMs: number;
  readonly endedAtMs: number | null;
  readonly durationMs: number | null;
}

export const MAX_ACTIONS_PER_SESSION = 20;
export const ACTION_RUNNING_STALE_MS = 30000;
export const MAX_ACTION_TOOL_LENGTH = 64;
export const MAX_ACTION_TARGET_LENGTH = 240;
export const MAX_ACTION_SUMMARY_LENGTH = 160;

function cleanText(value: string, maxLength: number): string | null {
  const text = value.replace(/[\u0000-\u001f\u007f]+/g, ' ').replace(/\s+/g, ' ').trim();
  return text === '' ? null : text.slice(0, maxLength);
}

export function parseAgentActionEvent(value: unknown): AgentActionEvent | null {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('action 必须是对象或 null');
  const record = value as Record<string, unknown>;
  const status = record['status'];
  if (typeof status !== 'string' || !(AGENT_ACTION_STATUSES as readonly string[]).includes(status)) {
    throw new Error('action.status 必须是 running / ok / error / unknown');
  }
  const textField = (key: string, maxLength: number, required = false): string | null => {
    const raw = record[key];
    if (raw === undefined || raw === null) {
      if (required) throw new Error(`action.${key} 必须是字符串`);
      return null;
    }
    if (typeof raw !== 'string') throw new Error(`action.${key} 必须是字符串或 null`);
    const cleaned = cleanText(raw, maxLength);
    if (required && cleaned === null) throw new Error(`action.${key} 不能为空`);
    return cleaned;
  };
  const tool = textField('tool', MAX_ACTION_TOOL_LENGTH);
  const target = textField('target', MAX_ACTION_TARGET_LENGTH);
  const commandSummary = textField('commandSummary', MAX_ACTION_SUMMARY_LENGTH);
  const idRaw = textField('id', 96);
  const durationRaw = record['durationMs'];
  let durationMs: number | null = null;
  if (durationRaw !== undefined && durationRaw !== null) {
    if (
      typeof durationRaw !== 'number' ||
      !Number.isFinite(durationRaw) ||
      durationRaw < 0 ||
      !Number.isInteger(durationRaw)
    ) {
      throw new Error('action.durationMs 必须是非负整数');
    }
    durationMs = durationRaw;
  }
  return {
    id: idRaw,
    tool,
    status: status as AgentActionStatus,
    target,
    commandSummary,
    durationMs,
  };
}

export function isTerminalAction(status: AgentActionStatus): boolean {
  return status !== 'running';
}
