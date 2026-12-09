/** 底部抽屉：意图流（journal）与版本轴（commits）两个标签页。 */

import type { ApiCommit, ApiJournalEntry, ApiRefs } from '../drivers/api-types';

interface JournalDrawerProps {
  readonly entries: readonly ApiJournalEntry[];
}

export function JournalDrawer({ entries }: JournalDrawerProps) {
  if (entries.length === 0) {
    return <p className="empty">还没有上报。Agent 或你自己通过 `POST /api/journal`、`cli report` 或 MCP 上报后会出现在这里。</p>;
  }
  return (
    <div>
      {entries
        .slice()
        .reverse()
        .map((entry) => (
          <div className="entry" key={`${entry.at}-${entry.feature}`}>
            <div className="head">
              <span className="feature">{entry.feature}</span>
              <span className="time">{new Date(entry.at).toLocaleString()}</span>
              <span className="time">{entry.actor ?? '未署名'}</span>
            </div>
            <div className="measures">{entry.measures}</div>
            {/* 并排展示"我说的"和"实际变的"——这是双通道模型的意义所在。 */}
            <div className="summary">系统抓到：{entry.delta.summary}</div>
          </div>
        ))}
    </div>
  );
}

interface VersionAxisProps {
  readonly refs: ApiRefs | null;
  readonly busy: boolean;
  readonly diffSummary: { readonly title: string; readonly summary: string } | null;
  readonly onPick: (commit: ApiCommit) => void;
}

export function VersionAxis({ refs, busy, diffSummary, onPick }: VersionAxisProps) {
  if (refs === null) return <p className="empty">正在读取 Git 信息…</p>;

  if (!refs.isRepository) {
    return (
      <p className="empty">
        版本轴不可用：{refs.reason ?? '当前目录不是 Git 仓库'}
        <br />
        实时监听与意图上报不受影响。
      </p>
    );
  }

  return (
    <div>
      {refs.githubUrl === null ? null : (
        <div className="diff-summary">
          <a className="linkish" href={refs.githubUrl} target="_blank" rel="noreferrer">
            {refs.githubUrl}
          </a>
        </div>
      )}
      {busy ? <div className="diff-summary">正在对比…</div> : null}
      {diffSummary === null ? null : (
        <div className="diff-summary">
          {diffSummary.title}：{diffSummary.summary}
        </div>
      )}
      {refs.commits.map((commit) => (
        <div
          className="commit"
          key={commit.sha}
          onClick={() => onPick(commit)}
          role="button"
          tabIndex={0}
          onKeyDown={(event) => {
            if (event.key === 'Enter') onPick(commit);
          }}
        >
          <span className="sha">{commit.shortSha}</span>
          <span className="subject">{commit.subject}</span>
          <span className="date">{commit.date.slice(0, 10)}</span>
        </div>
      ))}
      {refs.refs.length === 0 ? null : (
        <div className="empty">
          分支/标签：{refs.refs.map((ref) => `${ref.kind === 'tag' ? '🏷' : '⑂'} ${ref.name}`).join('  ')}
        </div>
      )}
    </div>
  );
}
