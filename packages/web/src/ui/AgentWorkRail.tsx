/**
 * Agent 实时工作带：思考/规划/读代码/写实现/写测试/跑测试/验证/阻塞。
 * 只订阅 ActivityStore；无工作状态时返回 null（0 DOM）。不参与 Canvas 布局与结构告警。
 */
import { useSyncExternalStore } from 'react';
import type { CSSProperties } from 'react';

import type {
  ApiAgentAction,
  ApiAgentTestProgress,
  ApiAgentWorkStage,
  ApiAgentWorkState,
} from '../drivers/activity-types';
import { cursorColor } from '../graph/cursor-layout';
import type { ActivityStore } from '../session/activity-store';

const STAGE_LABEL: Record<ApiAgentWorkStage, string> = {
  thinking: '◌ 思考中',
  planning: '◇ 规划中',
  reading: '▤ 读代码',
  coding: '✎ 写实现',
  running: '▶ 执行命令',
  'writing-test': 'TEST · 写测试',
  'running-test': '▶ 跑测试',
  verifying: '✓ 验证中',
  blocked: '■ 阻塞',
};

export function agentWorkTestBadge(test: ApiAgentTestProgress | null): string | null {
  if (test === null) return null;
  if (test.status === 'passed') {
    const count = test.passed ?? test.total;
    return `✓ ${count === undefined ? '通过' : `${count} passed`}`;
  }
  if (test.status === 'failed') {
    const failed = test.failed === undefined ? '' : `${test.failed} failed`;
    const passed = test.passed === undefined ? '' : `${test.passed} passed`;
    return `✖ ${[failed, passed].filter(Boolean).join(' · ') || '失败'}`;
  }
  const count = test.total ?? test.passed;
  return `… ${count === undefined ? '运行中' : `${count} tests`}`;
}

export function agentWorkStageLabel(stage: ApiAgentWorkStage): string {
  return STAGE_LABEL[stage];
}

const ACTION_STATUS: Record<ApiAgentAction['status'], string> = {
  running: '…',
  ok: '✓',
  error: '✖',
  unknown: '?',
};

export function agentActionText(action: ApiAgentAction): string {
  const target = action.target === null ? '' : ` ${action.target}`;
  if (action.commandSummary !== null) return `${action.commandSummary}${target}`;
  const tool = action.tool === null ? agentWorkStageLabel(action.stage) : action.tool;
  return `${tool}${target}`;
}

export function agentActionStatusGlyph(status: ApiAgentAction['status']): string {
  return ACTION_STATUS[status];
}

function pathLine(work: ApiAgentWorkState): string | null {
  const parts: string[] = [];
  if (work.file !== null) parts.push(work.file);
  for (const target of work.targets) if (target !== work.file) parts.push(target);
  return parts.length === 0 ? null : parts.join('  ·  ');
}

export interface AgentWorkRailProps {
  readonly store: ActivityStore;
  readonly enabled: boolean;
}

export function AgentWorkRail({ store, enabled }: AgentWorkRailProps) {
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const work = snapshot.work ?? [];
  if (!enabled || work.length === 0) return null;
  return (
    <div className="agent-work-rail" role="status" aria-live="polite" aria-label="Agent 实时工作状态">
      {work.map((item) => {
        const badge = agentWorkTestBadge(item.test);
        const path = pathLine(item);
        const actions = item.actions ?? [];
        const style = {
          '--work-color': cursorColor(item.sessionId, item.kind, false),
        } as CSSProperties;
        const badgeClass =
          item.test?.status === 'passed'
            ? ' is-pass'
            : item.test?.status === 'failed'
              ? ' is-fail'
              : ' is-running';
        return (
          <div
            key={item.sessionId}
            className={`agent-work-row stage-${item.stage}${item.stage === 'blocked' ? ' is-blocked' : ''}`}
            style={style}
            data-session={item.sessionId}
            data-stage={item.stage}
          >
            <span className="agent-work-dot" aria-hidden="true" />
            <div className="agent-work-main">
              <div className="agent-work-top">
                <span className="agent-work-actor">{item.actor}</span>
                <span className="agent-work-stage">{agentWorkStageLabel(item.stage)}</span>
                {badge === null ? null : (
                  <span className={`agent-work-test${badgeClass}`}>{badge}</span>
                )}
                {item.proposalId === null ? null : (
                  <span className="agent-work-proposal">方案 {item.proposalId}</span>
                )}
              </div>
              {item.summary === null ? null : (
                <div className="agent-work-summary">{item.summary}</div>
              )}
              {path === null ? null : <div className="agent-work-path">{path}</div>}
              {actions.length === 0 ? null : (
                <details className="agent-work-details">
                  <summary>最近 {actions.length} 步</summary>
                  <div className="agent-action-list">
                    {actions.map((action) => (
                      <div
                        key={action.id}
                        className={`agent-action-row is-${action.status}`}
                        data-status={action.status}
                      >
                        <span className="agent-action-status" aria-label={action.status}>
                          {agentActionStatusGlyph(action.status)}
                        </span>
                        <span className="agent-action-text">{agentActionText(action)}</span>
                        {action.durationMs === null ? null : (
                          <span className="agent-action-duration">{action.durationMs}ms</span>
                        )}
                      </div>
                    ))}
                  </div>
                </details>
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
