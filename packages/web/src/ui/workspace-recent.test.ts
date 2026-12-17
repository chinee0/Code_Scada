import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';

import { WorkspaceRecent } from './WorkspaceRecent';
import type { WorkspaceRecentProps } from './WorkspaceRecent';

function props(overrides: Partial<WorkspaceRecentProps> = {}): WorkspaceRecentProps {
  return {
    recent: [
      {
        root: '/work/repo-one',
        name: 'repo-one',
        openedAt: '2026-12-17T00:00:00.000Z',
        projectType: 'ts',
        scope: ['src'],
        configPath: '/shared/config/scada.yaml',
        tsconfigPath: null,
        includeTests: false,
        pythonPaths: [],
        branch: 'feat/recent',
      },
    ],
    compact: false,
    busy: false,
    badgeOf: () => 'TS · scope',
    onReopen: () => undefined,
    onRemoveRecent: () => undefined,
    onClearRecent: () => undefined,
    ...overrides,
  };
}

describe('WorkspaceRecent · v0.10.1', () => {
  it('非空 branch 显示紧凑分支徽标，并与配置文件名徽标并列区分', () => {
    const html = renderToStaticMarkup(createElement(WorkspaceRecent, props()));
    expect(html).toContain('ws-recent-branch mono');
    expect(html).toContain('feat/recent');
    expect(html).toContain('ws-recent-config mono');
    expect(html).toContain('scada.yaml');
    const noBranch = renderToStaticMarkup(
      createElement(WorkspaceRecent, props({
        recent: props().recent.map((item) => ({ ...item, branch: null })),
      })),
    );
    expect(noBranch).not.toContain('ws-recent-branch');
  });

  it('非只读显示逐行 × 移除与标题栏清空；只读隐藏二者', () => {
    const html = renderToStaticMarkup(createElement(WorkspaceRecent, props()));
    expect(html).toContain('ws-recent-remove');
    expect(html).toContain('title="从最近列表移除（不删除本地文件）"');
    expect(html).toContain('ws-recent-clear');
    expect(html).toContain('>清空</button>');

    const readonly = renderToStaticMarkup(
      createElement(WorkspaceRecent, props({ readonly: true })),
    );
    expect(readonly).toContain('ws-recent-branch mono');
    expect(readonly).not.toContain('ws-recent-remove');
    expect(readonly).not.toContain('ws-recent-clear');
  });
});
