/**
 * 顶栏「Worktrees ▾」锚定浮层：列出现有 worktrees，并一键继承 spec 打开/切回标签。
 * 本文件不发请求：open/loading/error/data/refresh/openWorktree 都来自 session/useWorktrees。
 */

import type { WorktreesPanel } from '../session/useWorktrees';

export interface WorktreePopoverProps {
  readonly panel: WorktreesPanel;
  readonly readonly: boolean;
  readonly showCrossWorktree: boolean;
  readonly onToggleCrossWorktree: () => void;
  readonly onFocusTab: (tabId: string) => void;
}

export function WorktreePopover({
  panel,
  readonly,
  showCrossWorktree,
  onToggleCrossWorktree,
  onFocusTab,
}: WorktreePopoverProps) {
  const data = panel.data;
  const entries = data?.worktrees ?? [];
  return (
    <div className="wt-popover" role="dialog" aria-label="Git Worktrees">
      <div className="wt-head">
        <span className="wt-title">Git Worktrees</span>
        {data !== null && data.subpath !== '' ? (
          <span className="wt-subpath" title="当前标签位于仓库子目录">
            子目录 {data.subpath}
          </span>
        ) : null}
        <button
          type="button"
          className="wt-refresh"
          onClick={panel.refresh}
          disabled={panel.loading}
          title="重新读取 Worktree 列表"
        >
          {panel.loading ? '刷新中…' : '刷新'}
        </button>
      </div>

      <label className="wt-check">
        <input type="checkbox" checked={showCrossWorktree} onChange={onToggleCrossWorktree} />
        在当前画布显示兄弟 Worktree 实时光标
      </label>

      {panel.error === null ? null : (
        <div className="wt-error" role="alert">
          {panel.error}
        </div>
      )}

      {data === null ? (
        <div className="wt-empty">
          {panel.loading ? '正在读取 Worktrees…' : '展开后读取 Worktree 列表'}
        </div>
      ) : !data.isRepository ? (
        <div className="wt-empty">当前目录不在 Git 仓库中</div>
      ) : entries.length === 0 ? (
        <div className="wt-empty">没有可用的 Worktree</div>
      ) : (
        <div className="wt-list">
          {entries.map((entry) => {
            const openTabId = entry.openTabId;
            return (
              <div
                key={entry.worktreeRoot}
                className={`wt-row${entry.isCurrent ? ' is-current' : ''}`}
              >
                <div className="wt-main">
                  {entry.isMain ? (
                    <span className="wt-badge is-main">主仓</span>
                  ) : (
                    <span className="wt-badge is-branch">{entry.branch ?? 'detached'}</span>
                  )}
                  <span className="wt-name" title={entry.mappedRoot}>
                    {entry.name}
                  </span>
                  {entry.activeLeases > 0 ? (
                    <span className="wt-active">编辑中 {entry.activeLeases}</span>
                  ) : null}
                  {entry.conflicts > 0 ? (
                    <span className="wt-conflict">⚡ 冲突 {entry.conflicts}</span>
                  ) : null}
                </div>
                <div className="wt-actions">
                  {entry.isCurrent ? (
                    <span className="wt-current">当前</span>
                  ) : openTabId !== null ? (
                    <button
                      type="button"
                      className="wt-action"
                      onClick={() => {
                        panel.close();
                        onFocusTab(openTabId);
                      }}
                      title={`切到已打开的标签 ${entry.name}`}
                    >
                      切到标签
                    </button>
                  ) : !entry.exists ? (
                    <button
                      type="button"
                      className="wt-action"
                      disabled
                      title={entry.mappedRoot}
                    >
                      无对应子目录
                    </button>
                  ) : readonly ? (
                    <span className="wt-hint">只读</span>
                  ) : (
                    <>
                      <button
                        type="button"
                        className="wt-action wt-primary"
                        onClick={() => void panel.openWorktree(entry, 'new_tab')}
                        title={`新标签打开 ${entry.mappedRoot}（继承 scope/configPath/tsconfigPath/projectType/pythonPaths）`}
                      >
                        新标签打开
                      </button>
                      <button
                        type="button"
                        className="wt-action"
                        onClick={() => void panel.openWorktree(entry, 'new_window')}
                        title={`新窗口打开 ${entry.mappedRoot}（继承同一份 spec）`}
                      >
                        新窗口
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
