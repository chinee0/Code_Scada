import { describe, expect, it } from 'vitest';

import { bindings, CLI_VERSION } from './index.js';

/**
 * Step 0 冒烟测试：跨包边界是否真的通了。
 *
 * 刻意断言 `bindings.coreVersion` 等于 core 的真实导出值——
 * 如果 pnpm 链接断了、或 core 的 exports 写错，这里会拿到 undefined 而不是 0.2.0。
 */
describe('@code-scada/cli · Step 0 骨架', () => {
  it('自身版本可用', () => {
    expect(CLI_VERSION).toBe('0.2.0');
  });

  it('能通过 workspace 链接读到 core 的导出', () => {
    expect(bindings.coreVersion).toBe('0.2.0');
  });
});
