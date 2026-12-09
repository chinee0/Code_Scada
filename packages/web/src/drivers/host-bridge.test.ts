import { describe, expect, it } from 'vitest';

import { buildEditorUri, normalizeLocalRoot } from './host-bridge';

describe('HostBridge · 编辑器 URI 组装', () => {
  it('Windows 盘符路径：盘符前必须补一个斜杠', () => {
    expect(
      buildEditorUri({
        scheme: 'vscode',
        localRoot: 'C:\\Users\\dev\\repo',
        relPath: 'src/a.ts',
        line: 12,
      }),
    ).toBe('vscode://file/C:/Users/dev/repo/src/a.ts:12');
  });

  it('POSIX 路径不加多余前缀', () => {
    expect(
      buildEditorUri({
        scheme: 'vscode',
        localRoot: '/home/dev/repo',
        relPath: 'src/a.ts',
        line: 3,
      }),
    ).toBe('vscode://file/home/dev/repo/src/a.ts:3');
  });

  it('空格与中文被百分号编码', () => {
    expect(
      buildEditorUri({
        scheme: 'vscode',
        localRoot: 'C:\\Users\\dev\\my repo',
        relPath: 'src/中文.ts',
        line: 1,
      }),
    ).toBe('vscode://file/C:/Users/dev/my%20repo/src/%E4%B8%AD%E6%96%87.ts:1');
  });

  it('relPath 里的反斜杠与 ./ 前缀会被归一', () => {
    expect(
      buildEditorUri({
        scheme: 'cursor',
        localRoot: 'C:\\repo',
        relPath: '.\\src\\nested\\b.ts',
        line: 7,
      }),
    ).toBe('cursor://file/C:/repo/src/nested/b.ts:7');
  });

  it('行号非法时兜底为 1', () => {
    expect(
      buildEditorUri({ scheme: 'vscode', localRoot: '/repo', relPath: 'a.ts', line: 0 }),
    ).toBe('vscode://file/repo/a.ts:1');
    expect(
      buildEditorUri({ scheme: 'vscode', localRoot: '/repo', relPath: 'a.ts', line: 3.9 }),
    ).toBe('vscode://file/repo/a.ts:3');
  });

  it('没有 localRoot 时退化为仓库相对路径', () => {
    expect(
      buildEditorUri({ scheme: 'vscode', localRoot: '', relPath: 'src/a.ts', line: 2 }),
    ).toBe('vscode://file/src/a.ts:2');
  });

  it('normalizeLocalRoot 统一分隔符并去掉尾斜杠', () => {
    expect(normalizeLocalRoot('C:\\Users\\dev\\repo\\')).toBe('C:/Users/dev/repo');
    expect(normalizeLocalRoot('/home/dev/repo///')).toBe('/home/dev/repo');
  });
});
