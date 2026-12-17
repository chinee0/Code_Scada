/**
 * 最近打开的工作区：用户级 JSON 清单。
 *
 * 位置固定为 `stateRoot()/recent-workspaces.json`——目标仓库零写入，
 * 与 `.scada/` 快照缓存/意图日志同属"运行态数据"，不进别人家的代码树。
 * 读侧对缺失、损坏、半截字段一律容错为空，绝不让一份缓存文件挡住启动。
 */

import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';

import { stateRoot } from './scada-dir.js';

export type ProjectType = 'auto' | 'ts' | 'python' | 'mixed';

export interface WorkspaceSpec {
  readonly root: string;
  readonly projectType: ProjectType;
  readonly scope: readonly string[];
  readonly configPath: string | null;
  readonly tsconfigPath: string | null;
  readonly includeTests: boolean | null;
  /** Python 导入根（相对 root）。旧 `recent-workspaces.json` 没有这个字段，按空数组处理。 */
  readonly pythonPaths?: readonly string[];
}

export interface RecentWorkspace extends WorkspaceSpec {
  readonly name: string;
  readonly openedAt: string;
}

const MAX_RECENT = 10;
const PROJECT_TYPES: ReadonlySet<string> = new Set(['auto', 'ts', 'python', 'mixed']);

export function recentWorkspacesFile(): string {
  return join(stateRoot(), 'recent-workspaces.json');
}

function isBusyRename(error: unknown): boolean {
  const code = (error as NodeJS.ErrnoException | null)?.code;
  return code === 'EPERM' || code === 'EBUSY';
}

/** 临时文件 + rename 落盘；Windows 占用导致 EPERM/EBUSY 时回退直写并清理 tmp。 */
function writeRecentWorkspaces(next: RecentWorkspace[]): RecentWorkspace[] {
  const file = recentWorkspacesFile();
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`;
  const payload = `${JSON.stringify(next, null, 2)}\n`;
  mkdirSync(dirname(file), { recursive: true });
  try {
    writeFileSync(temp, payload, 'utf8');
    try {
      renameSync(temp, file);
    } catch (error) {
      if (!isBusyRename(error)) throw error;
      writeFileSync(file, payload, 'utf8');
      try {
        unlinkSync(temp);
      } catch {
        // 临时文件清理尽力而为，不影响已经成功写出的清单。
      }
    }
  } catch (error) {
    try {
      unlinkSync(temp);
    } catch {
      // 清理失败不掩盖真实的写盘异常。
    }
    throw error;
  }
  return next;
}

/** 路径归一：绝对化 + Windows 折小写，用于去重而不是用于显示。 */
function normalizeRoot(root: string): string {
  const normalized = resolve(root).replace(/\\/g, '/').replace(/\/+$/, '');
  return process.platform === 'win32' ? normalized.toLowerCase() : normalized;
}

function readStringArray(value: unknown): string[] | null {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) return null;
  return value as string[];
}

function readNullableString(value: unknown): string | null | undefined {
  if (value === null) return null;
  if (typeof value === 'string') return value;
  return undefined;
}

/** 把一条外部 JSON 收窄成 RecentWorkspace；任何字段不合法就整条丢弃。 */
function parseEntry(value: unknown): RecentWorkspace | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;

  const root = record['root'];
  const projectType = record['projectType'];
  const scope = readStringArray(record['scope']);
  const configPath = readNullableString(record['configPath']);
  const tsconfigPath = readNullableString(record['tsconfigPath']);
  const includeTests = record['includeTests'];
  const name = record['name'];
  const openedAt = record['openedAt'];
  // 向后兼容：老文件没有 pythonPaths；有但格式不对也按空数组处理，不让一条缓存挡住启动。
  const pythonPaths = readStringArray(record['pythonPaths']) ?? [];

  if (typeof root !== 'string' || root.trim() === '') return null;
  if (typeof projectType !== 'string' || !PROJECT_TYPES.has(projectType)) return null;
  if (scope === null || configPath === undefined || tsconfigPath === undefined) return null;
  if (includeTests !== null && typeof includeTests !== 'boolean') return null;
  if (typeof name !== 'string' || name.trim() === '') return null;
  if (typeof openedAt !== 'string' || openedAt.trim() === '') return null;

  return {
    root,
    projectType: projectType as ProjectType,
    scope,
    configPath,
    tsconfigPath,
    includeTests,
    pythonPaths,
    name,
    openedAt,
  };
}

/** 文件不存在 / JSON 损坏 / 顶层不是数组 → 空列表（不是错误）。 */
export function readRecentWorkspaces(): RecentWorkspace[] {
  const file = recentWorkspacesFile();
  if (!existsSync(file)) return [];
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((entry) => parseEntry(entry))
      .filter((entry): entry is RecentWorkspace => entry !== null && existsSync(entry.root))
      .slice(0, MAX_RECENT);
  } catch {
    return [];
  }
}

/**
 * 去重置顶并落盘。
 *
 * 同一路径（大小写/斜杠差异视为同一仓）只保留一条；最多 10 条。
 */
export function recordRecentWorkspace(spec: WorkspaceSpec): RecentWorkspace[] {
  const root = resolve(spec.root);
  const normalized = normalizeRoot(root);
  const entry: RecentWorkspace = {
    root,
    projectType: spec.projectType,
    scope: [...spec.scope],
    configPath: spec.configPath,
    tsconfigPath: spec.tsconfigPath,
    includeTests: spec.includeTests,
    pythonPaths: [...(spec.pythonPaths ?? [])],
    name: basename(root) || root,
    openedAt: new Date().toISOString(),
  };

  const rest = readRecentWorkspaces().filter(
    (item) => normalizeRoot(item.root) !== normalized,
  );
  const next = [entry, ...rest].slice(0, MAX_RECENT);

  return writeRecentWorkspaces(next);
}

/** 按既有归一化口径移除单条并落盘；返回剩余清单。 */
export function removeRecentWorkspace(root: string): RecentWorkspace[] {
  const normalized = normalizeRoot(root);
  return writeRecentWorkspaces(
    readRecentWorkspaces().filter((item) => normalizeRoot(item.root) !== normalized),
  );
}

/** 清空最近项目清单并落盘（写入空数组 `[]`）。 */
export function clearRecentWorkspaces(): RecentWorkspace[] {
  return writeRecentWorkspaces([]);
}
