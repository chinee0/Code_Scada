/**
 * Mermaid 导出的纯类型契约（v0.7 Step M1）。
 *
 * 为什么把契约放在 `model/`：`delta/mermaid*` 只允许依赖 `model`（`scada.yaml`
 * 的 `core-delta → core-model` 单向规则）。渲染参数、粒度、结果指标全部是**纯数据**，
 * 没有任何 I/O、时间戳或本机路径，因此同一份输入永远产出同一串 `.mmd`。
 *
 * 错误类型也放这里：`ConfigError` 在 `model/config.ts` 已有先例，宿主（CLI/HTTP/MCP）
 * 只需要认一个类型就能把"用户输入问题"翻译成退出码 2 / 400 / `isError`。
 */

import type { Alert, LayerProjection, Snapshot, StructuralDelta } from './types.js';

/** 四档粒度。`impact` 是审阅 AI 的默认入口，`L1` 是稳态兜底。 */
export type MermaidLevel = 'L1' | 'L2' | 'all' | 'impact';

export type MermaidDirection = 'LR' | 'TB';

/** 拟修改叠加态（Step M2 才产生数据，M1 只保证样式与优先级已就位）。 */
export type ProposalNodeStatus = 'plan-add' | 'plan-modify' | 'plan-move' | 'plan-remove';

export type ProposalEdgeStatus = 'plan-add' | 'plan-remove';

/** MCP / HTTP / CLI 共用的合法取值表：三处校验必须同源，避免漂移。 */
export const MERMAID_LEVELS: readonly MermaidLevel[] = ['L1', 'L2', 'all', 'impact'];
export const MERMAID_DIRECTIONS: readonly MermaidDirection[] = ['LR', 'TB'];

/**
 * 拟修改叠加态：**纯数据挂钩**，M1 不生成它，但渲染器已经懂怎么画。
 *
 * `fileStatus` 的键是仓库相对 POSIX 路径；`edgeStatus` 的键是 `from\0to`
 * （`\0` 不会出现在路径里，所以不需要额外转义约定）。
 */
export interface MermaidProposalOverlay {
  readonly id: string;
  readonly title: string;
  readonly actor?: string;
  readonly summary?: string;
  readonly fileStatus: Readonly<Record<string, ProposalNodeStatus>>;
  readonly edgeStatus?: Readonly<Record<string, ProposalEdgeStatus>>;
  /**
   * 拟删文件的**原层**。文件已经被虚拟快照删掉了，靠它才能把 `✕ [拟删]` 节点挂回原来的子图，
   * 否则所有拟删节点会挤进一个无信息的"（拟删）"桶。
   */
  readonly removedFileLayers?: Readonly<Record<string, string>>;
  /** 拟移动文件的新路径 → 原路径。渲染时在标签上标出"从哪来"。 */
  readonly movedFrom?: Readonly<Record<string, string>>;
}

/** 渲染选项。除 `layer` 外全部有默认值，调用方只传想覆盖的那几个。 */
export interface MermaidOptions {
  readonly level: MermaidLevel;
  /** 仅 `level === 'L2'` 需要；缺失或不存在都抛 `MermaidError`。 */
  readonly layer?: string;
  readonly direction: MermaidDirection;
  readonly includeTypeOnly: boolean;
  readonly includeExternal: boolean;
  readonly includeHeader: boolean;
  readonly maxNodes: number;
}

export const MERMAID_DEFAULTS: MermaidOptions = {
  level: 'L1',
  direction: 'LR',
  includeTypeOnly: false,
  includeExternal: false,
  includeHeader: true,
  maxNodes: 120,
};

/** 渲染输入：全部来自运行时内存态，渲染器不读盘、不问 git。 */
export interface MermaidInput {
  readonly snapshot: Snapshot;
  readonly projection: LayerProjection;
  readonly alerts: readonly Alert[];
  readonly delta?: StructuralDelta | null;
  readonly repoName?: string;
  /** 基线的人类可读标签（如 `main@513b98c`）；省略则写"工作区"。 */
  readonly baselineLabel?: string;
  readonly languages?: readonly string[];
  readonly proposal?: MermaidProposalOverlay | null;
  readonly options?: Partial<MermaidOptions>;
}

/**
 * 渲染结果。`code` 自带头注释与结尾换行，指标全部由 `code` 推导，
 * 因此"同一输入 → 同一指标"不需要额外校验。
 */
export interface MermaidResult {
  readonly code: string;
  readonly nodeCount: number;
  readonly edgeCount: number;
  readonly lineCount: number;
  readonly estimatedTokens: number;
  readonly truncated: boolean;
  readonly omittedNodes: number;
  /** 实际生效的选项（含默认值），方便调用方回显。 */
  readonly options: MermaidOptions;
}

/** 参数/层选择错误。宿主据此给出 400 / 退出码 2，而不是 500。 */
export class MermaidError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'MermaidError';
  }
}
