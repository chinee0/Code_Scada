import { describe, expect, it } from 'vitest';

import { safeCommandSummary } from './hook-emit.js';

describe('Hook 安全命令摘要（P1 约束 3）', () => {
  it('剥离前置 KEY=VAL（含引号值），跳过 flag 与 flag 值，只留可执行程序 + 首个安全子命令', () => {
    expect(
      safeCommandSummary(
        `TOKEN=secret Authorization="Bearer x" pnpm --filter @scope/web test --run`,
      ),
    ).toBe('pnpm test');
    expect(safeCommandSummary('/opt/tools/bin/cargo test -- --nocapture')).toBe('cargo test');
    expect(safeCommandSummary('FOO=bar npx vitest run tests/a.test.ts --reporter=dot')).toBe(
      'npx vitest',
    );
  });

  it('URL、凭据、flag 与路径参数全部丢弃；失败时退化为仅程序名或 null', () => {
    expect(
      safeCommandSummary(
        `FOO=bar curl -H 'Authorization: Bearer abc' https://user:pass@example.test/x?token=abc`,
      ),
    ).toBe('curl');
    expect(safeCommandSummary('node --require tsx/cjs scripts/test.js --token=abc')).toBe('node');
    expect(safeCommandSummary('TOKEN=secret')).toBeNull();
    expect(safeCommandSummary('   ')).toBeNull();
    const weird = safeCommandSummary('TOKEN=x /weird/path/with spaces');
    expect(weird ?? '').not.toContain('/weird');
    expect(weird ?? '').not.toContain('TOKEN');
  });

  it('Windows 可执行后缀与引号/转义正确处理', () => {
    expect(safeCommandSummary('"C:\\Program Files\\nodejs\\pnpm.cmd" --filter foo test')).toBe(
      'pnpm test',
    );
    expect(safeCommandSummary(`KEY="a b" EMAIL=x@y.test pnpm test`)).toBe('pnpm test');
  });
});
