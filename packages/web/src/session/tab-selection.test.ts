import { describe, expect, it } from 'vitest';

import { appendTabParam } from '../drivers/api-url';
import type { ApiInboxItem } from '../drivers/api-types';
import { filterInboxItems, groupInboxItems } from '../drivers/inbox';
import {
  buildReadonlyDeepLink,
  buildUrlSearch,
  effectiveReadonly,
  readUrlSelection,
  resolveTabSelection,
} from './tab-selection';

const TABS = [{ tabId: 'tab-1' }, { tabId: 'tab-2' }];

describe('v0.8-B · 多标签 URL 深链与选择回退', () => {
  it('readUrlSelection 解析 tab 与 readonly；空 tab 视为缺省', () => {
    expect(readUrlSelection('?tab=tab-1&readonly=1')).toEqual({
      tabId: 'tab-1',
      readonly: true,
    });
    expect(readUrlSelection('')).toEqual({ tabId: null, readonly: false });
    expect(readUrlSelection('?tab=')).toEqual({ tabId: null, readonly: false });
    expect(readUrlSelection('?tab=tab-2&readonly=0')).toEqual({
      tabId: 'tab-2',
      readonly: false,
    });
  });

  it('buildUrlSearch 生成深链并可往返解析；不丢 readonly', () => {
    expect(buildUrlSearch('tab-1', true)).toBe('?tab=tab-1&readonly=1');
    expect(buildUrlSearch('tab-2', false)).toBe('?tab=tab-2');
    expect(buildUrlSearch(null, true)).toBe('?readonly=1');
    expect(buildUrlSearch(null, false)).toBe('');
    expect(readUrlSelection(buildUrlSearch('tab-1', true))).toEqual({
      tabId: 'tab-1',
      readonly: true,
    });
  });

  it('缺省 tab（pinned=null）跟随焦点，不做回退', () => {
    expect(resolveTabSelection(null, TABS, 'tab-2')).toEqual({ tabId: null, fellBack: false });
    expect(resolveTabSelection(null, [], null)).toEqual({ tabId: null, fellBack: false });
  });

  it('旧 tab 刷新：id 仍存在则保持钉住；已被关闭则回退到焦点标签', () => {
    expect(resolveTabSelection('tab-1', TABS, 'tab-2')).toEqual({
      tabId: 'tab-1',
      fellBack: false,
    });
    // 绑定的标签被关闭（tabs 里已无 tab-1）→ 回退到 activeTabId=tab-2
    expect(resolveTabSelection('tab-1', [{ tabId: 'tab-2' }], 'tab-2')).toEqual({
      tabId: 'tab-2',
      fellBack: true,
    });
    // 焦点标签也不可用 / 全空 → 回到"跟随焦点"的 null
    expect(resolveTabSelection('tab-1', [{ tabId: 'tab-2' }], 'tab-9')).toEqual({
      tabId: null,
      fellBack: true,
    });
    expect(resolveTabSelection('tab-1', [], null)).toEqual({ tabId: null, fellBack: true });
  });

  it('只读合并：服务端只读不可被 URL 解除；URL readonly=1 可锁可写服务', () => {
    expect(effectiveReadonly(true, false)).toBe(true);
    expect(effectiveReadonly(true, true)).toBe(true);
    expect(effectiveReadonly(false, true)).toBe(true);
    expect(effectiveReadonly(false, false)).toBe(false);
  });
});

describe('v0.8-C · 完整深链与只读链接', () => {
  it('readUrlSelection 解析 view / layer / proposal', () => {
    expect(readUrlSelection('?tab=tab-1&view=L2&layer=core&proposal=p1&readonly=1')).toEqual({
      tabId: 'tab-1',
      readonly: true,
      view: 'L2',
      layer: 'core',
      proposal: 'p1',
    });
    expect(readUrlSelection('?tab=tab-1&view=all')).toEqual({
      tabId: 'tab-1',
      readonly: false,
      view: 'all',
    });
    // 非法 view 被忽略（不是合法枚举）
    expect(readUrlSelection('?view=L9&layer=x')).toEqual({ tabId: null, readonly: false, layer: 'x' });
  });

  it('buildReadonlyDeepLink 与 readUrlSelection 往返', () => {
    const link = buildReadonlyDeepLink({
      origin: 'http://127.0.0.1:52870',
      pathname: '/',
      tabId: 'tab-1',
      view: 'L2',
      layer: 'core',
      proposalId: 'p1',
    });
    expect(link).toBe(
      'http://127.0.0.1:52870/?tab=tab-1&readonly=1&view=L2&layer=core&proposal=p1',
    );
    expect(readUrlSelection(new URL(link).search)).toEqual({
      tabId: 'tab-1',
      readonly: true,
      view: 'L2',
      layer: 'core',
      proposal: 'p1',
    });
    const allLink = buildReadonlyDeepLink({
      origin: 'http://127.0.0.1:52870',
      pathname: '/',
      tabId: 'tab-2',
      view: 'all',
      layer: null,
      proposalId: null,
    });
    expect(allLink).toBe('http://127.0.0.1:52870/?tab=tab-2&readonly=1&view=all');
    expect(readUrlSelection(new URL(allLink).search)).toEqual({
      tabId: 'tab-2',
      readonly: true,
      view: 'all',
    });
  });

  it('buildUrlSearch 支持附加 view/layer/proposal 并保留编码', () => {
    expect(
      buildUrlSearch('tab-1', true, { view: 'L2', layer: 'core', proposal: 'p1' }),
    ).toBe('?tab=tab-1&readonly=1&view=L2&layer=core&proposal=p1');
    expect(buildUrlSearch('tab/2', false, { view: 'all', layer: null, proposal: null })).toBe(
      '?tab=tab%2F2&view=all',
    );
    expect(readUrlSelection(buildUrlSearch('t', true, { view: 'L1', layer: null, proposal: null }))).toEqual({
      tabId: 't',
      readonly: true,
      view: 'L1',
    });
  });
});

function inboxItem(overrides: Partial<ApiInboxItem> & Pick<ApiInboxItem, 'workspaceId' | 'proposalId' | 'title'>): ApiInboxItem {
  const base: ApiInboxItem = {
    workspaceId: 'ws-1',
    root: '/repo/a',
    label: 'repo · wt (main)',
    branch: 'main',
    configPath: null,
    scope: [],
    projectType: 'ts',
    tsconfigPath: null,
    includeTests: null,
    pythonPaths: [],
    proposalId: 'p-1',
    title: '方案一',
    actor: null,
    updatedAt: '2026-12-16T00:00:00.000Z',
    counts: {
      addFiles: 0,
      removeFiles: 0,
      moveFiles: 0,
      modifyFiles: 0,
      addEdges: 0,
      removeEdges: 0,
    },
    status: 'saved',
    openTabId: null,
    progress: null,
  };
  return { ...base, ...overrides };
}

describe('v0.8-C · Inbox 分组与过滤纯函数', () => {
  const items: readonly ApiInboxItem[] = [
    inboxItem({ workspaceId: 'ws-a', proposalId: 'p-a1', title: '拆分 delta', label: 'host · wt-a (feat/a)', branch: 'feat/a', actor: 'agent-a' }),
    inboxItem({ workspaceId: 'ws-b', proposalId: 'p-b1', title: 'Python 重构', label: 'host · wt-b (agent/fix)', branch: 'agent/fix', actor: 'agent-b' }),
    inboxItem({ workspaceId: 'ws-a', proposalId: 'p-a2', title: '时间线 v0.2', label: 'host · wt-a (feat/a)', branch: 'feat/a', actor: null }),
  ];

  it('按 workspaceId 分组并保持首次出现顺序', () => {
    const groups = groupInboxItems(items);
    expect(groups.map((group) => group.workspaceId)).toEqual(['ws-a', 'ws-b']);
    expect(groups[0]?.label).toBe('host · wt-a (feat/a)');
    expect(groups[0]?.items.map((item) => item.proposalId)).toEqual(['p-a1', 'p-a2']);
    expect(groups[1]?.items.map((item) => item.proposalId)).toEqual(['p-b1']);
  });

  it('关键字过滤匹配标题/工作区 label/分支/actor；空关键字原样返回', () => {
    expect(filterInboxItems(items, '').length).toBe(3);
    expect(filterInboxItems(items, 'delta').map((item) => item.proposalId)).toEqual(['p-a1']);
    expect(filterInboxItems(items, 'agent/fix').map((item) => item.proposalId)).toEqual(['p-b1']);
    expect(filterInboxItems(items, 'agent-a').map((item) => item.proposalId)).toEqual(['p-a1']);
    expect(filterInboxItems(items, 'wt-b').map((item) => item.proposalId)).toEqual(['p-b1']);
    expect(filterInboxItems(items, 'nothing')).toEqual([]);
  });
});

describe('v0.8-B · appendTabParam', () => {
  it('按是否已有查询串选择 ? 或 &，并保留 hash；无 tab 原样返回', () => {
    expect(appendTabParam('/api/state', 'tab-1')).toBe('/api/state?tab=tab-1');
    expect(appendTabParam('/api/diff?base=x', 'tab-1')).toBe('/api/diff?base=x&tab=tab-1');
    expect(appendTabParam('/api/export?format=mmd', 'tab-1')).toBe(
      '/api/export?format=mmd&tab=tab-1',
    );
    expect(appendTabParam('/x?tab=old', 'tab/1')).toBe('/x?tab=old&tab=tab%2F1');
    expect(appendTabParam('/page#frag', 'tab-1')).toBe('/page?tab=tab-1#frag');
    expect(appendTabParam('/api/state', null)).toBe('/api/state');
    expect(appendTabParam('/api/state', '')).toBe('/api/state');
  });
});
