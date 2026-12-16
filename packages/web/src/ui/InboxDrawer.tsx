/**
 * 全局方案收件箱抽屉（v0.8-C）：按工作区分组展示全机所有方案。
 *
 * 只读观察模式：仅保留「切到标签」，不出现新标签/新窗口打开（服务端同样 403）。
 */

import { useState } from 'react';

import { filterInboxItems, groupInboxItems } from '../drivers/inbox';
import type { InboxApi } from '../session/useInbox';

function timeLabel(value: string): string {
  return value.trim() === '' ? '—' : value.slice(0, 19).replace('T', ' ');
}

export function InboxDrawer(props: { readonly inbox: InboxApi; readonly readonly?: boolean }) {
  const inbox = props.inbox;
  const readOnly = props.readonly === true;
  const [query, setQuery] = useState('');
  if (!inbox.open) return null;
  const groups = groupInboxItems(filterInboxItems(inbox.items, query));
  return (
    <aside className="inbox-drawer" role="dialog" aria-label="全局方案收件箱">
      <header className="inbox-head">
        <strong>全局方案收件箱</strong>
        <span className="inbox-count">
          {`${inbox.workspaceCount} 个工作区 · ${inbox.items.length} 个方案`}
        </span>
        <span className="spacer" />
        <button type="button" onClick={inbox.refresh} disabled={inbox.loading}>
          {inbox.loading ? '刷新中…' : '刷新'}
        </button>
        <button type="button" onClick={inbox.close}>
          关闭
        </button>
      </header>
      <div className="inbox-filter">
        <input
          className="ws-input"
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          placeholder="按标题 / 工作区 / 分支 / actor 过滤"
          autoComplete="off"
          spellCheck={false}
        />
        {readOnly ? (
          <span className="inbox-readonly">只读观察模式：仅可切到已打开标签</span>
        ) : null}
      </div>
      {inbox.error === null ? null : <div className="inbox-error">{inbox.error}</div>}
      <div className="inbox-body">
        {groups.length === 0 ? (
          <div className="empty">{inbox.loading ? '正在扫描…' : '没有匹配的方案。'}</div>
        ) : (
          groups.map((group) => (
            <section key={group.workspaceId} className="inbox-group">
              <header className="inbox-group-head">
                <b>{group.label}</b>
                <span className="mono">
                  {`${group.branch ?? '非 Git'} · ${group.root}`}
                </span>
              </header>
              {group.items.map((item) => {
                const counts = item.counts;
                const ops =
                  counts.addFiles +
                  counts.removeFiles +
                  counts.moveFiles +
                  counts.modifyFiles +
                  counts.addEdges +
                  counts.removeEdges;
                const openTabId = item.openTabId;
                return (
                  <div key={`${item.workspaceId}|${item.proposalId}`} className="inbox-item">
                    <div className="inbox-item-main">
                      <div className="inbox-item-title">
                        <span className={`inbox-status ${item.status}`}>
                          {item.status === 'active' ? 'active' : 'saved'}
                        </span>
                        <b>{item.title}</b>
                        <span className="inbox-ops">{`${ops} ops`}</span>
                      </div>
                      <div className="inbox-item-meta">
                        <span>{item.actor ?? '（无 actor）'}</span>
                        <span>{timeLabel(item.updatedAt)}</span>
                        <span className="mono">{item.proposalId}</span>
                        {item.progress === null ? null : (
                          <span>{`进度 ${item.progress.landed}/${item.progress.total}`}</span>
                        )}
                      </div>
                    </div>
                    <div className="inbox-item-actions">
                      {item.status === 'active' && openTabId !== null ? (
                        <button type="button" onClick={() => inbox.focusTab(openTabId)}>
                          切到标签
                        </button>
                      ) : null}
                      {readOnly ? null : (
                        <>
                          <button
                            type="button"
                            onClick={() => void inbox.openItem(item, 'new_tab')}
                          >
                            新标签打开
                          </button>
                          <button
                            type="button"
                            onClick={() => void inbox.openItem(item, 'new_window')}
                          >
                            新窗口打开
                          </button>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </section>
          ))
        )}
      </div>
    </aside>
  );
}
