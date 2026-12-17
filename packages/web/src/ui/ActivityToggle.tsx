/** 顶栏协作光标开关（v0.10-B）：独立叶子订阅者，活动帧只重渲染本组件。 */

import { useSyncExternalStore } from 'react';

import type { ApiActivityConflict, ApiActivityLease } from '../drivers/activity-types';
import type { ActivityStore } from '../session/activity-store';

export interface ActivityToggleProps {
  readonly store: ActivityStore;
  readonly enabled: boolean;
  readonly onToggle: () => void;
  readonly showCrossWorktree?: boolean;
}

function branchOf(lease: ApiActivityLease): string | null {
  const origin = lease.worktree;
  if (origin === undefined || origin === null) return null;
  return origin.branch !== null && origin.branch !== '' ? origin.branch : origin.name;
}

function titleOf(
  enabled: boolean,
  leases: readonly ApiActivityLease[],
  conflicts: readonly ApiActivityConflict[],
): string {
  if (!enabled) return '实时协作光标已关闭（点击开启）';
  if (leases.length === 0) return '实时协作光标已开启（暂无活跃编辑，点击关闭）';
  const lines = leases.map((lease) => {
    const branch = branchOf(lease);
    const prefix = branch === null ? '' : `[${branch}] `;
    return `${prefix}${lease.actor} → ${lease.file}`;
  });
  for (const conflict of conflicts) {
    lines.push(
      conflict.crossWorktree === true
        ? `⚡ 跨分支冲突 ${conflict.file}：${conflict.actors.join('、')}`
        : `⚡ 冲突 ${conflict.file}：${conflict.actors.join('、')}`,
    );
  }
  return lines.join('\n');
}

export function ActivityToggle(props: ActivityToggleProps) {
  const { store, enabled, onToggle, showCrossWorktree = true } = props;
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const visibleLeases = showCrossWorktree
    ? snapshot.leases
    : snapshot.leases.filter((lease) => lease.worktree === undefined || lease.worktree === null);
  const visibleConflicts = showCrossWorktree
    ? snapshot.conflicts
    : snapshot.conflicts.filter((conflict) => conflict.crossWorktree !== true);
  const active = enabled && visibleLeases.length > 0;
  const crossLeases = visibleLeases.filter(
    (lease) => lease.worktree !== undefined && lease.worktree !== null,
  ).length;
  const crossConflicts = visibleConflicts.filter((conflict) => conflict.crossWorktree === true).length;
  const localConflicts = visibleConflicts.length - crossConflicts;
  const conflict = active && visibleConflicts.length > 0;
  let text = '光标';
  if (!enabled) text = '光标关';
  else if (active) {
    text = `编辑中 ${visibleLeases.length}`;
    if (crossConflicts > 0) {
      text += ` · ⚡ 跨分支冲突 ${crossConflicts}`;
      if (localConflicts > 0) text += ` · ⚡ 冲突 ${localConflicts}`;
    } else if (localConflicts > 0) {
      text += ` · ⚡ 冲突 ${localConflicts}`;
      if (crossLeases > 0) text += ` · ${crossLeases} 跨分支`;
    } else if (crossLeases > 0) {
      text += ` · ${crossLeases} 跨分支`;
    }
  }
  const className = [
    'activity-toggle',
    !enabled ? 'is-off' : '',
    active ? 'is-active' : '',
    conflict ? 'is-conflict' : '',
  ]
    .filter((part) => part !== '')
    .join(' ');
  return (
    <button
      type="button"
      className={className}
      onClick={onToggle}
      title={titleOf(enabled, visibleLeases, visibleConflicts)}
      aria-pressed={enabled}
    >
      {active ? <span className="activity-dot" /> : null}
      {text}
    </button>
  );
}
