/**
 * 活动快照外部存储（v0.9-B）：独立于 React 状态，只服务 `useSyncExternalStore` 的叶子订阅者。
 *
 * 绝不进入 `useScadaSession` 的 `useState`，因此 WS `activity` 帧不会引起 AppShell / Canvas 重渲染。
 */

import { EMPTY_ACTIVITY } from '../drivers/activity-types';
import type { ApiActivitySnapshot, ApiTabActivitySummary } from '../drivers/activity-types';

const EMPTY_TAB_SUMMARIES: Readonly<Record<string, ApiTabActivitySummary>> = Object.freeze({});

function isEmpty(snapshot: ApiActivitySnapshot): boolean {
  return (
    snapshot.leases.length === 0 &&
    snapshot.conflicts.length === 0 &&
    snapshot.recent.length === 0 &&
    (snapshot.work?.length ?? 0) === 0
  );
}

export class ActivityStore {
  currentTabId: string | null = null;
  private snapshot: ApiActivitySnapshot = EMPTY_ACTIVITY;
  private serialized = JSON.stringify(EMPTY_ACTIVITY);
  private hasLiveFrame = false;
  private readonly listeners = new Set<() => void>();
  private tabSummaries: Readonly<Record<string, ApiTabActivitySummary>> = EMPTY_TAB_SUMMARIES;
  private tabSummariesSerialized = '{}';
  private readonly summaryListeners = new Set<() => void>();

  readonly getSnapshot = (): ApiActivitySnapshot => this.snapshot;

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  /** 独立多标签摘要通道：单标签 activity 快照与全局 activity-summary 互不触发。 */
  readonly getTabSummaries = (): Readonly<Record<string, ApiTabActivitySummary>> => this.tabSummaries;

  readonly subscribeSummaries = (listener: () => void): (() => void) => {
    this.summaryListeners.add(listener);
    return () => {
      this.summaryListeners.delete(listener);
    };
  };

  readonly applyTabSummaries = (tabs: Readonly<Record<string, ApiTabActivitySummary>>): void => {
    const serialized = JSON.stringify(tabs);
    if (serialized === this.tabSummariesSerialized) return;
    this.tabSummaries = serialized === '{}' ? EMPTY_TAB_SUMMARIES : tabs;
    this.tabSummariesSerialized = serialized;
    for (const listener of [...this.summaryListeners]) {
      try {
        listener();
      } catch {
        // 单个摘要订阅者异常不能打断其它订阅者。
      }
    }
  };

  /** 切换标签：立刻丢弃旧标签快照，防止标签 1 的光标残留在标签 2。 */
  readonly setTab = (tabId: string | null): void => {
    if (this.currentTabId === tabId) return;
    this.hasLiveFrame = false;
    this.currentTabId = tabId;
    if (isEmpty(this.snapshot)) return;
    this.snapshot = EMPTY_ACTIVITY;
    this.serialized = JSON.stringify(EMPTY_ACTIVITY);
    this.notify();
  };

  /** 应用 WS 活动帧；非当前标签的帧静默忽略，同内容/空态不重复通知。 */
  readonly applyFrame = (tabId: string | null, snapshot: ApiActivitySnapshot): void => {
    if (tabId !== null && this.currentTabId !== null && tabId !== this.currentTabId) return;
    this.hasLiveFrame = true;
    this.update(snapshot);
  };

  /** 专供 HTTP 首次水合：WS 实时帧已到或标签不匹配时静默忽略，绝不把 hasLiveFrame 置 true。 */
  readonly applyInitial = (tabId: string | null, snapshot: ApiActivitySnapshot): void => {
    if (this.hasLiveFrame) return;
    if (tabId !== null && this.currentTabId !== null && tabId !== this.currentTabId) return;
    this.update(snapshot);
  };

  private update(snapshot: ApiActivitySnapshot): void {
    if (isEmpty(snapshot)) {
      if (isEmpty(this.snapshot)) return;
      this.snapshot = EMPTY_ACTIVITY;
      this.serialized = JSON.stringify(EMPTY_ACTIVITY);
      this.notify();
      return;
    }
    const serialized = JSON.stringify(snapshot);
    if (serialized === this.serialized) return;
    this.snapshot = snapshot;
    this.serialized = serialized;
    this.notify();
  }

  readonly clear = (): void => {
    this.hasLiveFrame = false;
    if (isEmpty(this.snapshot)) return;
    this.snapshot = EMPTY_ACTIVITY;
    this.serialized = JSON.stringify(EMPTY_ACTIVITY);
    this.notify();
  };

  private notify(): void {
    for (const listener of [...this.listeners]) {
      try {
        listener();
      } catch {
        // 单个订阅者异常不能打断其它订阅者。
      }
    }
  }
}
