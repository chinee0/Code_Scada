/**
 * `mcp`：MCP stdio 服务（唯一允许 stdout 只写 JSON-RPC 帧的入口）。
 *
 * 两种启动形态，差别只在"一开始有没有仓"：
 * - `code-scada mcp`（**不带** `--root`）→ 空态启动，一个字节都不扫。
 *   这不是洁癖：IDE/编辑器常把 `cwd` 设在用户主目录，真去扫会卡死几十秒；
 *   而多项目、多 git worktree 共享同一个 MCP 实例才是常态——靠 `open_workspace` 切就好。
 * - `code-scada mcp --root <dir>` / `dev --mcp` → 启动即打开该目录，之后仍可随时切仓。
 */

import { WorkspaceManager } from '../../session/workspace-manager.js';
import { createRuntime } from '../../session/runtime-factory.js';
import type { LanguageId } from '../../shared/language-detect.js';
import type { Logger } from '../../shared/log.js';
import { serveMcp } from '../mcp/serve.js';

export interface McpCommandOptions {
  /** `null` = 空态启动（不扫任何目录）。 */
  readonly root: string | null;
  readonly scope: readonly string[];
  readonly tsconfigPath: string | null;
  readonly configPath: string | null;
  readonly includeTests: boolean | null;
  readonly lang: readonly LanguageId[] | null;
  readonly pythonPaths: readonly string[];
  readonly logger: Logger;
}

export async function runMcp(options: McpCommandOptions): Promise<number> {
  const runtime =
    options.root === null
      ? null
      : await createRuntime({
          root: options.root,
          includeTests: options.includeTests,
          configPath: options.configPath,
          scope: options.scope,
          tsconfigPath: options.tsconfigPath,
          logger: options.logger,
          lang: options.lang,
          pythonPaths: options.pythonPaths,
        });

  const manager = WorkspaceManager.create({
    logger: options.logger,
    initialRuntime: runtime,
    recordRecent: false,
  });

  options.logger.info(
    runtime === null
      ? 'MCP stdio 模式：空态启动（未扫描任何目录）。请先调用 open_workspace 传入项目目录 root。'
      : `MCP stdio 模式：已打开 ${options.root}；可随时用 open_workspace 切到其它项目或 worktree。`,
  );
  options.logger.info('stdout 只输出 JSON-RPC 帧，诊断全部走 stderr');

  await serveMcp({ manager, logger: options.logger });
  return 0;
}
