/**
 * 工作区元数据：`<scadaDir(root)>/workspace-meta.json`。
 *
 * 解决一个闭环缺口：Agent 会话（MCP / 独立观察）默认 `recordRecent: false`，
 * 不写共享的 `recent-workspaces.json`；而状态目录 `<name>-<sha1(root)>` 是单向哈希，
 * 反推不出路径。在每个仓库自己的状态目录里落一份元数据，后续全局 Proposal Inbox
 * 与重启恢复即可扫描全机所有 worktree（含未进 recent 的会话）。
 *
 * 与 `recent-workspaces` / `active-servers` 同性质：用户级运行态、目标仓库零写入，
 * 读侧一切异常都按缺失容错。
 */

import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  unlinkSync,
  writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';

import { scadaDir, stateRoot } from './scada-dir.js';
import type { ProjectType } from './recent-workspaces.js';

export interface WorkspaceMeta {
  readonly root: string;
  /** `basename(scadaDir(root))`，如 `backend-f2e238ba3a7e`。 */
  readonly workspaceId: string;
  readonly configPath: string | null;
  readonly scope: readonly string[];
  readonly projectType: ProjectType;
  readonly tsconfigPath: string | null;
  readonly includeTests: boolean | null;
  readonly pythonPaths: readonly string[];
  readonly branch: string | null;
  readonly lastActiveProposalId: string | null;
  /** 上次浏览视图：L1 / 指定层的 L2 / all（旧文件缺省为 null）。 */
  readonly lastView?: WorkspaceViewState | null;
  readonly updatedAt: string;
}

export interface WorkspaceViewState {
  readonly view: 'L1' | 'L2' | 'all';
  readonly layer: string | null;
}

const PROJECT_TYPES: ReadonlySet<string> = new Set(['auto', 'ts', 'python', 'mixed']);

export function workspaceIdOf(root: string): string {
  return basename(scadaDir(root));
}

export function workspaceMetaFile(root: string): string {
  return join(scadaDir(root), 'workspace-meta.json');
}

function readStringArray(value: unknown): string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
    ? (value as string[])
    : [];
}

function nullableString(value: unknown): string | null {
  return typeof value === 'string' && value.trim() !== '' ? value : null;
}

function parseView(value: unknown): WorkspaceViewState | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const view = record['view'];
  const layer = record['layer'];
  if (view !== 'L1' && view !== 'L2' && view !== 'all') return null;
  if (layer !== null && typeof layer !== 'string') return null;
  if (view === 'L2' && (layer === null || layer.trim() === '')) return null;
  return { view, layer: view === 'L2' ? layer : null };
}

function parseMeta(value: unknown): WorkspaceMeta | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const { root, workspaceId, updatedAt } = record;
  if (typeof root !== 'string' || root.trim() === '') return null;
  if (typeof workspaceId !== 'string' || workspaceId.trim() === '') return null;
  if (typeof updatedAt !== 'string' || updatedAt.trim() === '') return null;
  const rawType = record['projectType'];
  const includeTests = record['includeTests'];
  return {
    root,
    workspaceId,
    updatedAt,
    configPath: nullableString(record['configPath']),
    scope: readStringArray(record['scope']),
    projectType:
      typeof rawType === 'string' && PROJECT_TYPES.has(rawType) ? (rawType as ProjectType) : 'auto',
    tsconfigPath: nullableString(record['tsconfigPath']),
    includeTests: typeof includeTests === 'boolean' ? includeTests : null,
    pythonPaths: readStringArray(record['pythonPaths']),
    branch: nullableString(record['branch']),
    lastActiveProposalId: nullableString(record['lastActiveProposalId']),
    lastView: parseView(record['lastView']),
  };
}

function readMetaFile(file: string): WorkspaceMeta | null {
  if (!existsSync(file)) return null;
  try {
    return parseMeta(JSON.parse(readFileSync(file, 'utf8')));
  } catch {
    return null;
  }
}

export function readWorkspaceMeta(root: string): WorkspaceMeta | null {
  return readMetaFile(workspaceMetaFile(root));
}

/** 原子写盘（同目录 tmp + rename；Windows 被占用时回退覆盖写）。失败只吞掉，不阻断主流程。 */
export function writeWorkspaceMeta(meta: WorkspaceMeta): void {
  const file = workspaceMetaFile(meta.root);
  const payload = `${JSON.stringify(meta, null, 2)}\n`;
  try {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = join(dirname(file), `.workspace-meta.tmp.${process.pid}.${Math.random().toString(36).slice(2, 10)}`);
    writeFileSync(tmp, payload, 'utf8');
    try {
      renameSync(tmp, file);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EPERM' && code !== 'EBUSY') throw error;
      try {
        writeFileSync(file, payload, 'utf8');
      } finally {
        try {
          unlinkSync(tmp);
        } catch {
          // 残留 tmp 清理失败不影响主流程
        }
      }
    }
  } catch {
    // 元数据只是索引：磁盘异常不阻断会话
  }
}

function listStateDirs(): readonly string[] {
  try {
    return readdirSync(stateRoot(), { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => String(entry.name));
  } catch {
    return [];
  }
}

/** 扫描 `stateRoot()` 下一级子目录内的 `workspace-meta.json`，按 `updatedAt` 降序返回。 */
export function scanAllWorkspaceMetas(): WorkspaceMeta[] {
  const metas: WorkspaceMeta[] = [];
  for (const name of listStateDirs()) {
    const meta = readMetaFile(join(stateRoot(), name, 'workspace-meta.json'));
    if (meta !== null) metas.push(meta);
  }
  return metas.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
}
