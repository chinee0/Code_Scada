import { afterEach, describe, expect, it } from 'vitest';

import { buildEditorUri, normalizeLocalRoot, resolveHostBridge } from './host-bridge';
import type { NativeHostCapabilities } from './host-bridge';

const HOST_KEY = '__CODE_SCADA_HOST__';

function setNativeHost(value: NativeHostCapabilities | undefined): void {
  (globalThis as unknown as Record<string, NativeHostCapabilities | undefined>)[HOST_KEY] = value;
}

afterEach(() => {
  setNativeHost(undefined);
});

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

describe('HostBridge · 宿主能力解析', () => {
  it('无注入对象时退化为浏览器实现：不能选目录，pickDirectory 返回 null', async () => {
    const bridge = resolveHostBridge({ localRoot: 'C:\\repo', scheme: 'vscode' });
    expect(bridge.canPickDirectory).toBe(false);
    await expect(bridge.pickDirectory()).resolves.toBeNull();
    await expect(bridge.getLocalRoot()).resolves.toBe('C:\\repo');
  });

  it('注入原生能力后委托 pickDirectory 与 openInEditor，并带全参数', async () => {
    const calls: unknown[] = [];
    const host: NativeHostCapabilities = {
      async pickDirectory(): Promise<string | null> {
        calls.push('pick');
        return 'D:\\projects\\picked';
      },
      openInEditor(target): void {
        calls.push(target);
      },
    };
    setNativeHost(host);

    const bridge = resolveHostBridge({ localRoot: 'D:\\projects\\picked', scheme: 'cursor' });
    expect(bridge.canPickDirectory).toBe(true);
    await expect(bridge.pickDirectory()).resolves.toBe('D:\\projects\\picked');

    bridge.openInEditor('src/nested/a.ts', 9);
    expect(calls).toEqual([
      'pick',
      {
        scheme: 'cursor',
        localRoot: 'D:\\projects\\picked',
        relPath: 'src/nested/a.ts',
        line: 9,
      },
    ]);
  });
});
