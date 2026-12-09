/**
 * 会话层的数据契约（纯类型，零运行时代码）。
 *
 * 单独成文件的理由：`RuntimeState` 这类"对外广播的形状"被 entry（HTTP/MCP）、
 * 测试、以及 session 自身同时引用，塞在编排器里会让编排器凭空多出 60 行。
 * 把**形状**和**行为**分开，`workspace-session.ts` 才能只讲"怎么变"。
 */

import type { Alert, LayerProjection, RefLabel, Snapshot, StructuralDelta } from '@code-scada/core';

import type { GitStatus } from '../drivers/git/repo.js';
import type { Logger } from '../shared/log.js';
import type { SamplingOptions } from '../shared/sampling.js';

export interface SessionOptions {
  /** 采样根绝对路径。 */
  readonly root: string;
  /** `null`/`undefined` 表示"跟随 scada.yaml"；true/false 表示被 `--include-tests` 之类强制。 */
  readonly includeTests?: boolean | null;
  readonly configPath?: string | null;
  readonly logger: Logger;
  readonly editorScheme?: string;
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
}

export type StateListener = (state: SessionState) => void;
