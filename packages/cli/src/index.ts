/**
 * `@code-scada/cli` 对外公共端口。
 *
 * **只导出真正对外的东西**：版本、CLI 入口、会话对象，以及它们的数据形状。
 * 内部模块（`entry/*`、`drivers/*`、`shared/*`、`session/*` 的其余文件）一律不裸导出——
 * 单测直接 import 被测模块本身，别人想用内部实现时也必须显式写下那个路径，
 * 这样"谁依赖了内部细节"在 import 语句里一眼可见。
 *
 * 分层约束由目录强制（entry → session → drivers → shared），本文件是唯一允许
 * 触达各层的 Facade。
 */

/* ---- 版本 ---- */
export { CLI_VERSION, bindings } from './shared/version.js';
export type { CliBindings } from './shared/version.js';

/* ---- 入口 ---- */
export { main } from './entry/cli.js';
export type { ParsedArgs } from './entry/cli.js';
export { startServer } from './entry/http/server.js';
export type { ServerHandle, ServerOptions } from './entry/http/server.js';

/* ---- 会话 ---- */
export { WorkspaceRuntime } from './session/workspace-session.js';
export type {
  BaselineInfo,
  ExportedReport,
  GitRefsInfo,
  RuntimeOptions,
  RuntimeState,
} from './session/workspace-session.js';
export { WorkspaceManager, TabNotFoundError, WorkspaceSwitchError } from './session/workspace-manager.js';
export type {
  EnrichedRecentWorkspace,
  ManagerEvent,
  ProjectType,
  RecentWorkspace,
  TabSummary,
  WorkspaceSpec,
  WorkspaceViewState,
} from './session/workspace-manager.js';
export type {
  InboxProposalItem,
  InboxResponse,
} from './session/proposal-inbox.js';

/* ---- 会话产出的数据结构（消费方需要它来读 journal） ---- */
export type { JournalEntry } from './session/report-client.js';
