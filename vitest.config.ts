import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

/**
 * 单一根配置，覆盖三个包。
 *
 * alias 把 `@code-scada/*` 指向源码而非 dist：这样测试不依赖 `pnpm build` 的产物，
 * 也不会出现"改了 core 忘了重建 dist，cli 测试却还在测旧代码"的假绿。
 * 包间类型解析仍走真实 exports（tsc 侧），两条路各自被验证。
 */
const at = (p: string): string => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      '@code-scada/core': at('./packages/core/src/index.ts'),
      '@code-scada/cli': at('./packages/cli/src/index.ts'),
      '@code-scada/web': at('./packages/web/src/index.ts'),
    },
  },
  test: {
    environment: 'node',
    include: ['packages/*/src/**/*.test.ts'],
    // Step 0 的验收标准是"空跑通过"：某个包还没有测试文件时不应判红。
    passWithNoTests: true,
  },
});
