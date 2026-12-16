/**
 * 桌面壳的纯函数：命令行入口与原生编辑器 URI 校验。
 * 零 Electron 导入，可在普通 Node / Vitest 环境直接测。
 */

import { posix, relative, resolve, sep } from 'node:path';

const SCHEMES: ReadonlySet<string> = new Set(['vscode', 'cursor', 'idea']);

/**
 * 多窗口深链校验：只允许打开本服务壳自己的 http 源与首页路径（可带 `?tab=&readonly=`）。
 * 防止 `onOpenWindow` 回调被投喂任意外部地址。
 */
export function isOwnServerUrl(url: string, serverUrl: string): boolean {
  try {
    const target = new URL(url);
    const base = new URL(serverUrl);
    if (target.protocol !== 'http:' || base.protocol !== 'http:') return false;
    if (target.origin !== base.origin) return false;
    return target.pathname === '/' || target.pathname === '/index.html';
  } catch {
    return false;
  }
}

/** 支持 `--root <dir>` 与 `--root=<dir>`；缺值或空值返回 null。 */
export function parseInitialRoot(argv: readonly string[]): string | null {
  for (let index = 0; index < argv.length; index += 1) {
    const token = argv[index] ?? '';
    if (token === '--root') {
      const next = argv[index + 1]?.trim() ?? '';
      return next === '' || next.startsWith('--') ? null : next;
    }
    if (token.startsWith('--root=')) {
      const value = token.slice('--root='.length).trim();
      return value === '' ? null : value;
    }
  }
  return null;
}

/** 把渲染进程传来的参数收窄成安全的编辑器 URI；非法输入一律 null。 */
export function buildNativeEditorUri(target: unknown): string | null {
  if (target === null || typeof target !== 'object' || Array.isArray(target)) return null;
  const input = target as Record<string, unknown>;

  const scheme = input['scheme'];
  const localRoot = input['localRoot'];
  const relPath = input['relPath'];
  const line = input['line'];
  if (typeof scheme !== 'string' || !SCHEMES.has(scheme)) return null;
  if (typeof localRoot !== 'string' || localRoot.trim() === '') return null;
  if (typeof relPath !== 'string' || relPath.trim() === '') return null;
  if (typeof line !== 'number' || !Number.isFinite(line) || line < 1) return null;

  const pathApi = localRoot.startsWith('/') && !/^[A-Za-z]:/.test(localRoot) ? posix : { resolve, relative, sep };
  const root = pathApi.resolve(localRoot);
  const absolute = pathApi.resolve(root, relPath);
  if (!absolute.startsWith(root.endsWith(pathApi.sep) ? root : `${root}${pathApi.sep}`)) return null;
  const rel = pathApi.relative(root, absolute).split(pathApi.sep).join('/');
  if (rel === '' || rel.startsWith('../')) return null;

  const normalizedRoot = root.replace(/\\/g, '/').replace(/\/+$/, '');
  const prefixSlash = normalizedRoot.startsWith('/') ? '' : '/';
  const uriPath = `${prefixSlash}${normalizedRoot}/${rel}`.replace(/\/+/g, '/');
  return `${scheme}://file${encodeURI(uriPath)}:${Math.trunc(line)}`;
}
