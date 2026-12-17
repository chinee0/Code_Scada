/**
 * 顶部多标签栏（v0.8-B）：显示服务端多标签宿主的全部标签。
 *
 * - 点标签：本窗口固定查看并（可写时）让服务端把该标签设为焦点；
 * - 标签被其它窗口关闭：由 session 钩子根据 `tabs` 帧自动回退，这里只负责画；
 * - 只读观察模式：不显示关闭按钮，切换只走本地查看（不发 focus 写请求）。
 */

import { useEffect, useState, useSyncExternalStore } from 'react';

import type { ApiTabSummary } from '../drivers/api-types';
import { copyText } from '../drivers/clipboard';
import type { ActivityStore } from '../session/activity-store';

interface TabBarProps {
  readonly tabs: readonly ApiTabSummary[];
  readonly activeTabId: string | null;
  readonly viewTabId: string | null;
  readonly readonly: boolean;
  /** 当前标签的只读深链（含视图与激活方案）；无标签时为 null。 */
  readonly readonlyLink: string | null;
  readonly activityStore: ActivityStore;
  readonly onSelect: (tabId: string) => void;
  readonly onClose: (tabId: string) => void;
}

/** 极薄叶子：只订阅全局摘要通道；仅本标签实干才亮，跨 worktree 影子不污染其它标签。 */
function TabActivityDot({ store, tabId }: { readonly store: ActivityStore; readonly tabId: string }) {
  const summaries = useSyncExternalStore(store.subscribeSummaries, store.getTabSummaries);
  const summary = summaries[tabId];
  if (summary === undefined) return null;
  if (summary.localConflicts > 0) {
    return (
      <span
        className="tab-activity-dot is-conflict"
        title={`本工作区并发冲突 ${summary.localConflicts}`}
      />
    );
  }
  if (summary.localLeases > 0) {
    return (
      <span className="tab-activity-dot is-editing" title={`本工作区编辑中 ${summary.localLeases}`} />
    );
  }
  return null;
}

export function TabBar({
  tabs,
  activeTabId,
  viewTabId,
  readonly,
  readonlyLink,
  activityStore,
  onSelect,
  onClose,
}: TabBarProps) {
  const [copied, setCopied] = useState(false);
  useEffect(() => {
    if (!copied) return undefined;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);
  if (tabs.length === 0) return null;
  const viewed = viewTabId ?? activeTabId;
  const copyLink = async (): Promise<void> => {
    if (readonlyLink === null) return;
    if (await copyText(readonlyLink)) setCopied(true);
  };
  return (
    <div className="tabbar" role="tablist" aria-label="工作区标签">
      {tabs.map((tab) => {
        const selected = tab.tabId === viewed;
        const isFocused = tab.tabId === activeTabId;
        return (
          <div
            key={tab.tabId}
            className={`tab-chip${selected ? ' active' : ''}${isFocused ? ' focused' : ''}`}
            role="presentation"
          >
            <button
              type="button"
              role="tab"
              aria-selected={selected}
              className="tab-main"
              title={`${tab.label}\n${tab.root}`}
              onClick={() => onSelect(tab.tabId)}
            >
              <span className="tab-label">{tab.label}</span>
              <TabActivityDot store={activityStore} tabId={tab.tabId} />
              {tab.activeProposalId === null ? null : (
                <span className="tab-proposal" title={`激活方案 ${tab.activeProposalId}`}>
                  ✦
                </span>
              )}
            </button>
            {readonly ? null : (
              <button
                type="button"
                className="tab-close"
                aria-label={`关闭 ${tab.label}`}
                title="关闭标签"
                onClick={() => onClose(tab.tabId)}
              >
                ×
              </button>
            )}
          </div>
        );
      })}
      <span className="tabbar-spacer" />
      {readonlyLink === null ? null : (
        <button
          type="button"
          className="tab-copy-link"
          onClick={() => void copyLink()}
          title="复制当前标签的只读深链（含当前视图与激活方案）"
        >
          {copied ? '✓ 已复制' : '复制只读链接'}
        </button>
      )}
    </div>
  );
}
