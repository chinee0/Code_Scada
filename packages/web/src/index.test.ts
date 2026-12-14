import { describe, expect, it } from 'vitest';

import { WEB_VERSION } from './index';
import type { EditorScheme, HostBridge } from './index';

/**
 * 前端包的最小骨架测试。
 *
 * 同时验证 `HostBridge` 契约可以被宿主无关地实现——
 * 这里给一个只做记录的最小实现，证明接口没有隐藏的宿主假设。
 */
describe('@code-scada/web · 骨架', () => {
  it('导出 WEB_VERSION', () => {
    expect(WEB_VERSION).toBe('0.2.0');
  });

  it('HostBridge 可被宿主无关地实现', () => {
    const calls: Array<[string, number]> = [];
    const bridge: HostBridge = {
      canPickDirectory: false,
      async pickDirectory() {
        return null;
      },
      openInEditor(relPath, line) {
        calls.push([relPath, line]);
      },
      async getLocalRoot() {
        return 'C:/repo';
      },
    };

    bridge.openInEditor('src/a.ts', 7);

    expect(calls).toEqual([['src/a.ts', 7]]);
    const scheme: EditorScheme = 'vscode';
    expect(scheme).toBe('vscode');
  });
});
