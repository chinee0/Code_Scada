/** 顶栏协作光标开关（v0.9-B）：独立叶子订阅者，活动帧只重渲染本组件。 */

import { useSyncExternalStore } from 'react';

import type { ApiActivityConflict, ApiActivityLease } from '../drivers/activity-types';
import type { ActivityStore } from '../session/activity-store';

export interface ActivityToggleProps {
  readonly store: ActivityStore;
  readonly enabled: boolean;
  readonly onToggle: () => void;
}

function titleOf(
  enabled: boolean,
  leases: readonly ApiActivityLease[],
  conflicts: readonly ApiActivityConflict[],
): string {
  if (!enabled) return '实时协作光标已关闭（点击开启）';
  if (leases.length === 0) return '实时协作光标已开启（暂无活跃编辑，点击关闭）';
  const lines = leases.map((lease) => `${lease.actor} → ${lease.file}`);
  for (const conflict of conflicts) {
    lines.push(`⚡ 冲突 ${conflict.file}：${conflict.actors.join('、')}`);
  }
  return lines.join('\n');
}

export function ActivityToggle(props: ActivityToggleProps) {
  const { store, enabled, onToggle } = props;
  const snapshot = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const active = enabled && snapshot.leases.length > 0;
  const conflict = active && snapshot.conflicts.length > 0;
  let text = '光标';
  if (!enabled) text = '光标关';
  else if (conflict) text = `编辑中 ${snapshot.leases.length} · ⚡ 冲突 ${snapshot.conflicts.length}`;
  else if (active) text = `编辑中 ${snapshot.leases.length}`;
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
      title={titleOf(enabled, snapshot.leases, snapshot.conflicts)}
      aria-pressed={enabled}
    >
      {active ? <span className="activity-dot" /> : null}
      {text}
    </button>
  );
}
