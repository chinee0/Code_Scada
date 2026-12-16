/** 前端 URL 工具：把 `tab` 查询参数透传到按标签隔离的 API（纯函数，可单测）。 */

export function appendTabParam(url: string, tabId: string | null | undefined): string {
  if (tabId === null || tabId === undefined || tabId === '') return url;
  const hashIndex = url.indexOf('#');
  const hash = hashIndex === -1 ? '' : url.slice(hashIndex);
  const base = hashIndex === -1 ? url : url.slice(0, hashIndex);
  const separator = base.includes('?') ? '&' : '?';
  return `${base}${separator}tab=${encodeURIComponent(tabId)}${hash}`;
}
