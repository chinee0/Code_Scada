import { describe, expect, it } from 'vitest';

import { buildNativeEditorUri, isOwnServerUrl, parseInitialRoot } from './desktop-helpers.js';

describe('parseInitialRoot', () => {
  it('支持 --root <dir>', () => {
    expect(parseInitialRoot(['electron', 'main.js', '--root', 'D:\\work\\repo'])).toBe(
      'D:\\work\\repo',
    );
  });

  it('支持 --root=<dir>，缺省返回 null', () => {
    expect(parseInitialRoot(['--root=D:\\work\\repo'])).toBe('D:\\work\\repo');
    expect(parseInitialRoot(['electron', 'main.js'])).toBeNull();
    expect(parseInitialRoot(['--root'])).toBeNull();
    expect(parseInitialRoot(['--root='])).toBeNull();
  });
});

describe('isOwnServerUrl 多窗口深链校验', () => {
  it('只放行本服务 http 源 + 首页路径（可带 ?tab=&readonly=）', () => {
    expect(isOwnServerUrl('http://127.0.0.1:52870/', 'http://127.0.0.1:52870')).toBe(true);
    expect(
      isOwnServerUrl('http://127.0.0.1:52870/?tab=tab-1&readonly=1', 'http://127.0.0.1:52870'),
    ).toBe(true);
    expect(isOwnServerUrl('http://127.0.0.1:52870/index.html?tab=x', 'http://127.0.0.1:52870')).toBe(
      true,
    );
  });

  it('拒绝其它端口/协议、非首页路径与畸形地址', () => {
    expect(isOwnServerUrl('http://127.0.0.1:6205/', 'http://127.0.0.1:52870')).toBe(false);
    expect(isOwnServerUrl('https://127.0.0.1:52870/', 'http://127.0.0.1:52870')).toBe(false);
    expect(isOwnServerUrl('http://example.com/', 'http://127.0.0.1:52870')).toBe(false);
    expect(isOwnServerUrl('http://127.0.0.1:52870/api/state', 'http://127.0.0.1:52870')).toBe(false);
    expect(isOwnServerUrl('not a url', 'http://127.0.0.1:52870')).toBe(false);
    expect(isOwnServerUrl('http://127.0.0.1:52870/', 'not a url')).toBe(false);
  });
});

describe('buildNativeEditorUri', () => {
  it('Windows 盘符路径补前导斜杠', () => {
    expect(
      buildNativeEditorUri({
        scheme: 'vscode',
        localRoot: 'C:\\Users\\dev\\repo',
        relPath: 'src/a.ts',
        line: 12,
      }),
    ).toBe('vscode://file/C:/Users/dev/repo/src/a.ts:12');
  });

  it('POSIX 路径保持绝对路径', () => {
    expect(
      buildNativeEditorUri({
        scheme: 'cursor',
        localRoot: '/home/dev/repo',
        relPath: 'src/a.ts',
        line: 3,
      }),
    ).toBe('cursor://file/home/dev/repo/src/a.ts:3');
  });

  it('行号归一化为正整数', () => {
    expect(
      buildNativeEditorUri({
        scheme: 'idea',
        localRoot: '/repo',
        relPath: 'a.ts',
        line: 3.9,
      }),
    ).toBe('idea://file/repo/a.ts:3');
    expect(buildNativeEditorUri({ scheme: 'vscode', localRoot: '/repo', relPath: 'a.ts', line: 0 })).toBeNull();
  });

  it('拒绝非法 scheme 与路径穿越', () => {
    expect(
      buildNativeEditorUri({
        scheme: 'bash',
        localRoot: '/home/dev/repo',
        relPath: 'a.ts',
        line: 1,
      }),
    ).toBeNull();
    expect(
      buildNativeEditorUri({
        scheme: 'vscode',
        localRoot: '/home/dev/repo',
        relPath: '../../../etc/passwd',
        line: 1,
      }),
    ).toBeNull();
  });
});
