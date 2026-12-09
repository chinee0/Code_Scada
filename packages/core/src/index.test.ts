import { describe, expect, it } from 'vitest';

import { CORE_VERSION } from './index.js';

/**
 * Step 0 冒烟测试：证明三件事同时成立——
 * 1. vitest 能发现并运行本包的测试；
 * 2. TypeScript ESM 的 `.js` 后缀相对导入约定能正确解析到源码；
 * 3. 内核对外导出面真实存在（不是空目录假绿）。
 *
 * 业务断言从 Step 1 开始（确定性重放、typeOnly 区分、箭头函数归类等）。
 */
describe('@code-scada/core · Step 0 骨架', () => {
  it('导出 CORE_VERSION 且与 v0.2 规格一致', () => {
    expect(CORE_VERSION).toBe('0.2.0');
  });
});
