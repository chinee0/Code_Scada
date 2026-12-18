/**
 * `@code-scada/web` 对外窄端口。
 *
 * 只导出**版本 + 公共契约**：
 * - `HostBridge`：桌面壳 / Tauri / 静态托管换壳时唯一的接触面（SPEC 红线 5）；
 * - `api-types`：宿主与前端之间的数据形状，两端都按它编码；
 * - `GraphModel` 与布局协议：画布可被替换的前提是这两组结构稳定。
 *
 * 具体的构建函数（`build-l1/l2/all`、`fallbackLayout`）属于内部实现，
 * 谁要用就显式写路径——这样"谁依赖了内部细节"在 import 语句里看得见。
 */

export const WEB_VERSION = '0.2.0';

/* ---- HostBridge：前端对宿主的全部依赖面 ---- */
export {
  buildEditorUri,
  createBrowserHostBridge,
  normalizeLocalRoot,
  resolveHostBridge,
} from './drivers/host-bridge';
export type {
  EditorScheme,
  EditorTarget,
  HostBridge,
  NativeHostCapabilities,
} from './drivers/host-bridge';

/* ---- 图模型契约 ---- */
export type { GraphEdge, GraphModel, GraphNode, GraphNodeMeta, GraphOptions } from './graph/model';

/* ---- 布局协议 ---- */
export type {
  LayoutDirection,
  LayoutEdgeInput,
  LayoutNodeInput,
  LayoutRequest,
  LayoutResponse,
} from './graph/layout';

/* ---- API 契约副本 ---- */
export type {
  ApiAlert,
  ApiCommit,
  ApiDelta,
  ApiDisplayNode,
  ApiDisplayTree,
  ApiEdge,
  ApiFile,
  ApiJournalEntry,
  ApiLayer,
  ApiLayerEdge,
  ApiProjection,
  ApiRefs,
  ApiRefEntry,
  ApiInboxItem,
  ApiInboxResponse,
  ApiSnapshot,
  ApiState,
  ApiTabSummary,
  ApiWorkspaceView,
  NodeKind,
  Signal,
} from './drivers/api-types';
export type {
  ApiActivityConflict,
  ApiActivityEvent,
  ApiActivityKind,
  ApiActivityLease,
  ApiActivityPhase,
  ApiActivitySnapshot,
} from './drivers/activity-types';
