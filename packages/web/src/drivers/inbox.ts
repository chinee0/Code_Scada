/** 全局方案收件箱的纯视图函数：过滤与按工作区分组（可单测）。 */

import type { ApiInboxItem } from './api-types';

export interface InboxGroup {
  readonly workspaceId: string;
  readonly label: string;
  readonly root: string;
  readonly branch: string | null;
  readonly configPath: string | null;
  readonly items: readonly ApiInboxItem[];
}

export function filterInboxItems(
  items: readonly ApiInboxItem[],
  query: string,
): readonly ApiInboxItem[] {
  const keyword = query.trim().toLowerCase();
  if (keyword === '') return items;
  return items.filter((item) =>
    [item.title, item.label, item.root, item.branch ?? '', item.actor ?? ''].some((text) =>
      text.toLowerCase().includes(keyword),
    ),
  );
}

export function groupInboxItems(items: readonly ApiInboxItem[]): InboxGroup[] {
  const groups = new Map<string, ApiInboxItem[]>();
  for (const item of items) {
    const bucket = groups.get(item.workspaceId);
    if (bucket === undefined) groups.set(item.workspaceId, [item]);
    else bucket.push(item);
  }
  return [...groups.entries()].map(([workspaceId, groupItems]) => {
    const first = groupItems[0] as ApiInboxItem;
    return {
      workspaceId,
      label: first.label,
      root: first.root,
      branch: first.branch,
      configPath: first.configPath,
      items: groupItems,
    };
  });
}
