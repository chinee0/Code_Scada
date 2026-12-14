/**
 * 会话层的数据契约（纯类型，零运行时代码）。
 *
 * 单独成文件的理由：`RuntimeState` 这类"对外广播的形状"被 entry（HTTP/MCP）、
 * 测试、以及 session 自身同时引用，塞在编排器里会让编排器凭空多出 60 行。
 * 把**形状**和**行为**分开，`workspace-session.ts` 才能只讲"怎么变"。
 */

import type { Alert, LayerProjection, LanguageAdapter, PythonResolveOptions, RefLabel, Snapshot, StructuralDelta } from '@code-scada/core';

import type { GitStatus } from '../drivers/git/repo.js';
import type { LanguageId } from '../shared/language-detect.js';
import type { Logger } from '../shared/log.js';
import type { SamplingOptions, SamplingStats } from '../shared/sampling.js';
import type { ActiveProposalState, ProposalSummary } from './proposal-session.js';

export interface SessionOptions {
  /** 采样根绝对路径。 */
  readonly root: string;
  /** `null`/`undefined` 表示"跟随 scada.yaml"；true/false 表示被 `--include-tests` 之类强制。 */
  readonly includeTests?: boolean | null;
  readonly configPath?: string | null;
  /** 子树聚焦：只采样这些相对前缀（`--scope`）。 */
  readonly scope?: readonly string[];
  /** 显式指定的 tsconfig 路径（`--tsconfig`）；null/undefined 时从 root 逐级向上查找。 */
  readonly tsconfigPath?: string | null;
  readonly logger: Logger;
  readonly editorScheme?: string;
  /** 本次会话生效的语言；缺省 `['ts']`，保持旧同步调用兼容。 */
  readonly languages?: readonly LanguageId[];
  readonly adapters?: readonly LanguageAdapter[];
  /** 工作区当前配置解析出的 Python 源码根。 */
  readonly pythonOptions?: PythonResolveOptions | null;
  /** 显式 `--python-path` 原值，供 Git 历史重新合并配置。 */
  readonly pythonPaths?: readonly string[];
}

export interface BaselineInfo {
  readonly label: RefLabel;
  readonly sha: string | null;
}

export interface SessionState {
  readonly localRoot: string;
  readonly editorScheme: string;
  /** 运行期观测时刻。**只在 API 响应里**，不写进 Snapshot。 */
  readonly observedAtMs: number;
  readonly git: GitStatus;
  readonly configSource: string | null;
  readonly sampling: SamplingOptions;
  readonly snapshot: Snapshot;
  readonly projection: LayerProjection;
  readonly alerts: readonly Alert[];
  readonly delta: StructuralDelta;
  readonly baseline: BaselineInfo;
  /** 采样/解析层面的可操作提示（如“疑似路径别名未加载”）。空数组表示一切正常。 */
  readonly diagnostics: readonly string[];
  /** 采样边界统计（report 头部用）；老服务工作区缺省 null。 */
  readonly samplingStats: SamplingStats | null;
  /** 已保存的拟修改方案摘要（顶栏胶囊 / `GET /api/proposals` 用）。 */
  readonly proposals: readonly ProposalSummary[];
  /** 激活态的完整预演；未激活为 null。 */
  readonly activeProposal: ActiveProposalState | null;
}

export type StateListener = (state: SessionState) => void;
