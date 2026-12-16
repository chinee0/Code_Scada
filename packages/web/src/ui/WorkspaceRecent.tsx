/** 最近项目列表（欢迎页与顶栏浮窗共用：去歧义信息 + 新标签/新窗口快捷按钮）。 */

import type { ApiRecentWorkspace } from '../drivers/api-types';
import type { WorkspaceOpenMode } from '../session/useScadaSession';

function configFileName(configPath: string | null): string | null {
  if (configPath === null || configPath.trim() === '') return null;
  const normalized = configPath.replace(/\\/g, '/').replace(/\/+$/, '');
  const index = normalized.lastIndexOf('/');
  return index === -1 ? normalized : normalized.slice(index + 1);
}

export function WorkspaceRecent(props: {
  readonly recent: readonly ApiRecentWorkspace[];
  readonly compact: boolean;
  readonly busy: boolean;
  readonly badgeOf: (item: Pick<ApiRecentWorkspace, 'projectType' | 'scope'>) => string;
  readonly onReopen: (item: ApiRecentWorkspace, mode?: WorkspaceOpenMode) => void;
}) {
  if (props.recent.length === 0) return null;
  return (
    <div className="ws-recent">
      <div className="ws-divider" />
      <div className="ws-recent-title">最近项目</div>
      <div className="ws-recent-list">
        {props.recent.slice(0, props.compact ? 5 : 10).map((item) => (
          <div key={`${item.root}|${item.openedAt}`} className="ws-recent-row">
            <button
              type="button"
              className="ws-recent-main"
              onClick={() => props.onReopen(item)}
              disabled={props.busy}
              title={`${item.root}\n点击按默认模式（新标签）打开`}
            >
              <span className="ws-recent-name">
                <b>{item.name}</b>
                {configFileName(item.configPath) === null ? null : (
                  <span className="ws-recent-config mono">{configFileName(item.configPath)}</span>
                )}
              </span>
              <span className="ws-recent-path mono">{item.root}</span>
              <span className="ws-recent-tags">
                <span className="ws-tag">{props.badgeOf(item)}</span>
                {item.scope.map((scope) => (
                  <span key={scope} className="ws-scope-badge mono">
                    {scope}
                  </span>
                ))}
              </span>
            </button>
            <span className="ws-recent-actions">
              <button
                type="button"
                className="ws-mini"
                disabled={props.busy}
                onClick={() => props.onReopen(item, 'new_tab')}
                title="新标签打开"
              >
                新标签
              </button>
              <button
                type="button"
                className="ws-mini"
                disabled={props.busy}
                onClick={() => props.onReopen(item, 'new_window')}
                title="新窗口打开"
              >
                新窗口
              </button>
            </span>
          </div>
        ))}
      </div>
    </div>
  );
}
