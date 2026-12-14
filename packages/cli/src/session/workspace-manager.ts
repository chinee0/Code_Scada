/**
 * 工作区热切换管理器：桌面端从"欢迎选仓"进入任意本地仓库的唯一编排点。
 *
 * 与 `workspace-session.ts` 的分工：会话只负责"一个仓内部怎么变"，
 * 本文件负责"换一个仓"（停旧监听 → 建新会话 → 记录最近项目 → 广播新状态）。
 * 空态是合法起点（`initialRuntime = null`），因此 welcome 页不需要伪造一个假仓库。
 */

import { existsSync, statSync } from 'node:fs';
import { resolve } from 'node:path';

import type { Logger } from '../shared/log.js';
import {
  readRecentWorkspaces,
  recordRecentWorkspace,
} from '../drivers/store/recent-workspaces.js';
import type { ProjectType, RecentWorkspace, WorkspaceSpec } from '../drivers/store/recent-workspaces.js';
import { createRuntime } from './runtime-factory.js';
import { WorkspaceRuntime } from './workspace-session.js';
import type { RuntimeState } from './workspace-session.js';

export type { ProjectType, RecentWorkspace, WorkspaceSpec };

/** 会话层错误：HTTP 层统一映射 400，`drivers/` 不认识它。 */
export class WorkspaceSwitchError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WorkspaceSwitchError';
  }
}

const PROJECT_TYPES: ReadonlySet<string> = new Set(['auto', 'ts', 'python', 'mixed']);

export interface WorkspaceManagerOptions {
  readonly logger: Logger;
  /** 有初始仓启动（兼容 `code-scada dev --root ...`）；桌面首次打开传 null。 */
  readonly initialRuntime?: WorkspaceRuntime | null;
  /** 初始仓对应的规格；只给 runtime 时会从会话的采样参数推导。 */
  readonly initialSpec?: WorkspaceSpec | null;
  /** 打开新仓后是否自动监听。旧 CLI 由 dev 自己 startWatching，故默认 false。 */
  readonly watch?: boolean;
}

export type WorkspaceOpenInput = Partial<WorkspaceSpec> & { readonly root: string };

function optionalText(value: unknown): string | null | undefined {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string') return value.trim() === '' ? null : value.trim();
  return undefined;
}

export class WorkspaceManager {
  private readonly logger: Logger;
  private readonly watch: boolean;
  private readonly listeners = new Set<(state: RuntimeState | null) => void>();

  private runtime: WorkspaceRuntime | null = null;
  private spec: WorkspaceSpec | null = null;
  private detach: (() => void) | null = null;
  private switchSeq = 0;

  constructor(options: WorkspaceManagerOptions) {
    this.logger = options.logger;
    this.watch = options.watch === true;
    if (options.initialRuntime !== null && options.initialRuntime !== undefined) {
      const initialSpec =
        options.initialSpec ??
        {
          root: options.initialRuntime.root,
          projectType: 'auto',
          scope: options.initialRuntime.samplingOptions.include ?? [],
          configPath: null,
          tsconfigPath: null,
          includeTests: options.initialRuntime.samplingOptions.includeTests,
          pythonPaths: options.initialRuntime.samplingOptions.pythonPaths ?? [],
        };
      this.spec = initialSpec;
      this.bindRuntime(options.initialRuntime);
    }
  }

  static create(options: WorkspaceManagerOptions): WorkspaceManager {
    return new WorkspaceManager(options);
  }

  get current(): WorkspaceRuntime | null {
    return this.runtime;
  }

  get active(): WorkspaceSpec | null {
    return this.spec;
  }

  /** 当前会话状态；空态为 null。 */
  get state(): RuntimeState | null {
    return this.runtime?.state ?? null;
  }

  recent(): RecentWorkspace[] {
    return readRecentWorkspaces();
  }

  /**
   * 打开/切换工作区。
   *
   * 新会话先完整创建成功，再停旧监听——配置错误或扫描失败时旧仓保持可用。
   */
  async open(input: WorkspaceOpenInput): Promise<RuntimeState> {
    const seq = ++this.switchSeq;
    const spec = this.normalize(input);
    const next = await createRuntime({
      root: spec.root,
      scope: spec.scope,
      configPath: spec.configPath,
      tsconfigPath: spec.tsconfigPath,
      includeTests: spec.includeTests,
      projectType: spec.projectType,
      // 切仓后仍要能解析 Python 相对导入，否则同一实例在 TS/Python 仓之间切换会"半瞎"。
      pythonPaths: spec.pythonPaths ?? [],
      logger: this.logger,
    });
    if (seq !== this.switchSeq) {
      next.stopWatching();
      throw new WorkspaceSwitchError('工作区切换已被更新的请求取代');
    }

    this.detach?.();
    this.runtime?.stopWatching();
    this.spec = spec;
    this.bindRuntime(next);
    if (this.watch) next.startWatching();

    try {
      recordRecentWorkspace(spec);
    } catch (error) {
      // 最近项目写失败不该让一次已经成功的切换回滚。
      this.logger.warn(`最近项目写入失败（已忽略）: ${String(error)}`);
    }

    const state = next.state;
    this.emit(state);
    return state;
  }

  onChange(listener: (state: RuntimeState | null) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  close(): void {
    this.detach?.();
    this.detach = null;
    this.runtime?.stopWatching();
    this.runtime = null;
    this.spec = null;
    this.emit(null);
  }

  private bindRuntime(runtime: WorkspaceRuntime): void {
    this.detach?.();
    this.runtime = runtime;
    this.detach = runtime.onChange((state) => {
      this.emit(state);
    });
  }

  private emit(state: RuntimeState | null): void {
    for (const listener of this.listeners) {
      try {
        listener(state);
      } catch (error) {
        this.logger.warn(`工作区订阅者抛错（已忽略）: ${String(error)}`);
      }
    }
  }

  /** 入参来自 HTTP JSON，类型层面可信但运行期仍逐项收窄。 */
  private normalize(input: WorkspaceOpenInput): WorkspaceSpec {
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
      (!Array.isArray(input.pythonPaths) ||
        input.pythonPaths.some((item) => typeof item !== 'string'))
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
}
