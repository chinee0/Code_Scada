/** 版本与跨包绑定。单独成文件是为了避免 `cli.ts ↔ index.ts` 的循环导入。 */

import { CORE_VERSION } from '@code-scada/core';

export const CLI_VERSION = '0.2.0';

/**
 * 运行期绑定的版本对。
 *
 * 它的存在证明两件事真的通了：`workspace:*` 依赖被 pnpm 正确 link，
 * 且 core 的 `exports.types` 能被 NodeNext 解析。
 */
export interface CliBindings {
  readonly cliVersion: string;
  readonly coreVersion: string;
}

export const bindings: CliBindings = Object.freeze({
  cliVersion: CLI_VERSION,
  coreVersion: CORE_VERSION,
});
