/**
 * 工作区规格的纯函数与契约类型：入参收窄（normalizeWorkspaceInput）、去歧义标签名
 * （buildTabLabel）、以及管理器对外的事件/摘要/错误类型。
 *
 * 单独成文件只为不把 workspace-manager.ts 撑破 400 行红线；本文件不依赖管理器，
 * 调用方向永远是 manager → spec。
 */

import { existsSync, statSync } from 'node:fs';
import { basename, dirname, resolve } from 'node:path';

import type { ArchitectureProposal } from '@code-scada/core';

import type { ProjectType, WorkspaceSpec } from '../drivers/store/recent-workspaces.js';
import type { WorkspaceViewState } from '../drivers/store/workspace-meta.js';
import type { Logger } from '../shared/log.js';
import type { RuntimeState, WorkspaceRuntime } from './workspace-session.js';

/** 管理器构造参数（与 v0.7 兼容；桌面端额外开启 `persistSession`）。 */
export interface WorkspaceManagerOptions {
  readonly logger: Logger;
  /** 有初始仓启动（兼容 `code-scada dev --root ...`）；桌面首次打开传 null。 */
  readonly initialRuntime?: WorkspaceRuntime | null;
  /** 初始仓对应的规格；只给 runtime 时会从会话的采样参数推导。 */
  readonly initialSpec?: WorkspaceSpec | null;
  /** 打开新仓后是否自动监听。旧 CLI 由 dev 自己 startWatching，故默认 false。 */
  readonly watch?: boolean;
  /** 默认是否写共享 `recent-workspaces.json`（MCP / 独立观察传 false 防污染）。默认 true。 */
  readonly recordRecent?: boolean;
  /** 桌面端开启标签组持久化（默认 false：CLI / MCP / 测试零副作用）。 */
  readonly persistSession?: boolean;
  readonly sessionId?: string;
}

/** 会话层错误：HTTP 层统一映射 400，`drivers/` 不认识它。 */
export class WorkspaceSwitchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorkspaceSwitchError';
  }
}

/** 未知标签：HTTP 层映射 404。 */
export class TabNotFoundError extends Error {
  constructor(tabId: string) {
    super(`标签不存在: ${tabId}`);
    this.name = 'TabNotFoundError';
  }
}

export type WorkspaceOpenInput = Partial<WorkspaceSpec> & {
  readonly root: string;
  /** `current`（默认）替换当前焦点标签；`new_tab` 新建标签（不关闭其它标签）。 */
  readonly target?: 'current' | 'new_tab';
  /** `new_tab` 时是否把焦点切过去；后台投送传 false 实现零抢占。 */
  readonly activateTab?: boolean;
  /** 单次覆盖管理器的默认值（MCP / 独立观察默认不写 recent）。 */
  readonly recordRecent?: boolean;
  /** 新开/切换时顺带激活的方案：字符串当方案 id，对象当方案本体 upsert。 */
  readonly proposal?: string | ArchitectureProposal | null;
  /** 打开后恢复的视图状态（L1 / 指定层 L2 / all）；缺省不覆盖。 */
  readonly view?: WorkspaceViewState | null;
  /** 为 true 且未显式传方案时，从 workspace-meta 恢复上次激活方案与视图。 */
  readonly restoreLastProposal?: boolean;
};

/** 收窄后的工作区规格（`pythonPaths` 已归一，恒为数组）。 */
export interface NormalizedWorkspace {
  readonly root: string;
  readonly projectType: ProjectType;
  readonly scope: readonly string[];
  readonly configPath: string | null;
  readonly tsconfigPath: string | null;
  readonly includeTests: boolean | null;
  readonly pythonPaths: readonly string[];
}

export interface TabSummary {
  readonly tabId: string;
  readonly label: string;
  readonly root: string;
  readonly branch: string | null;
  readonly configSource: string | null;
  readonly activeProposalId: string | null;
  readonly active: boolean;
  readonly configPath: string | null;
  readonly scope: readonly string[];
  /** 标签持久化视图（桌面端恢复 / 复制深链用）。 */
  readonly view?: WorkspaceViewState | null;
}

export type { WorkspaceViewState } from '../drivers/store/workspace-meta.js';

export type ManagerEvent =
  | { readonly kind: 'state'; readonly tabId: string; readonly state: RuntimeState }
  | { readonly kind: 'tabs'; readonly activeTabId: string | null; readonly tabs: readonly TabSummary[] }
  | { readonly kind: 'empty' };

const PROJECT_TYPES: ReadonlySet<string> = new Set(['auto', 'ts', 'python', 'mixed']);

function optionalText(value: unknown): string | null | undefined {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string') return value.trim() === '' ? null : value.trim();
  return undefined;
}

/** 入参来自 HTTP JSON，类型层面可信但运行期仍逐项收窄（HTTP 400 的消息源）。 */
export function normalizeWorkspaceInput(input: WorkspaceOpenInput): NormalizedWorkspace {
  if (typeof input.root !== 'string' || input.root.trim() === '') {
    throw new WorkspaceSwitchError('缺少项目目录：请选择一个本地文件夹');
  }
  const root = resolve(input.root.trim());
  if (!existsSync(root)) {
    throw new WorkspaceSwitchError(`项目目录不存在：${root}`);
  }
  try {
    if (!statSync(root).isDirectory()) {
      throw new WorkspaceSwitchError(`项目目录必须是文件夹：${root}`);
    }
  } catch (error) {
    if (error instanceof WorkspaceSwitchError) throw error;
    throw new WorkspaceSwitchError(
      `项目目录无法访问：${root}（${error instanceof Error ? error.message : String(error)}）`,
    );
  }

  const rawType = input.projectType ?? 'auto';
  if (typeof rawType !== 'string' || !PROJECT_TYPES.has(rawType)) {
    throw new WorkspaceSwitchError('项目类型必须是 auto / ts / python / mixed');
  }

  if (
    input.scope !== undefined &&
    (!Array.isArray(input.scope) || input.scope.some((item) => typeof item !== 'string'))
  ) {
    throw new WorkspaceSwitchError('scope 必须是字符串数组');
  }
  const scope = [
    ...new Set(
      (input.scope ?? [])
        .map((item) => item.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, ''))
        .filter((item) => item !== ''),
    ),
  ];

  const configPath = optionalText(input.configPath);
  const tsconfigPath = optionalText(input.tsconfigPath);
  if (configPath === undefined) throw new WorkspaceSwitchError('configPath 必须是字符串或 null');
  if (tsconfigPath === undefined) throw new WorkspaceSwitchError('tsconfigPath 必须是字符串或 null');

  const includeTests = input.includeTests ?? null;
  if (includeTests !== null && typeof includeTests !== 'boolean') {
    throw new WorkspaceSwitchError('includeTests 必须是布尔值或 null');
  }

  if (
    input.pythonPaths !== undefined &&
    (!Array.isArray(input.pythonPaths) || input.pythonPaths.some((item) => typeof item !== 'string'))
  ) {
    throw new WorkspaceSwitchError('pythonPaths 必须是字符串数组');
  }
  const pythonPaths = [
    ...new Set(
      (input.pythonPaths ?? [])
        .map((item) => item.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, ''))
        .filter((item) => item !== ''),
    ),
  ];

  return {
    root,
    projectType: rawType as ProjectType,
    scope,
    configPath: configPath === null ? null : resolve(root, configPath),
    tsconfigPath: tsconfigPath === null ? null : resolve(root, tsconfigPath),
    includeTests,
    pythonPaths,
  };
}

/**
 * 去歧义的标签名：`backend · worktree-feat-b (feat/worktree-b) · scada.yaml`。
 * 父目录为盘符根或与自身同名时省略；无 branch / configSource 时省略对应段。
 */
export function buildTabLabel(input: {
  readonly root: string;
  readonly branch: string | null;
  readonly configSource: string | null;
}): string {
  const name = basename(input.root) || input.root;
  const parent = basename(dirname(input.root));
  const hasParent = parent !== '' && parent !== name && !/^[A-Za-z]:$/.test(parent);
  const branch = input.branch !== null && input.branch.trim() !== '' ? input.branch.trim() : null;
  const parts: string[] = [name];
  if (hasParent && branch !== null) parts.push(`${parent} (${branch})`);
  else if (hasParent) parts.push(parent);
  else if (branch !== null) parts.push(`(${branch})`);
  if (input.configSource !== null && input.configSource.trim() !== '') {
    const cfg = basename(input.configSource.replace(/\\/g, '/')) || input.configSource;
    parts.push(cfg);
  }
  return parts.join(' · ');
}
