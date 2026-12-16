/**
 * 桌面端标签组持久化：`stateRoot()/desktop-session.json`。
 *
 * 目标仓库零写入；只在 `persistSession:true` 的桌面管理器生命周期里写。
 * 读侧任何异常按无会话处理；逐条过滤非法标签，不因一条坏数据丢掉整组。
 */

import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import type { WorkspaceSpec } from './recent-workspaces.js';
import { stateRoot } from './scada-dir.js';
import type { WorkspaceViewState } from './workspace-meta.js';

export interface PersistedTab {
  readonly spec: WorkspaceSpec;
  readonly activeProposalId: string | null;
  readonly view: WorkspaceViewState | null;
}

export interface DesktopSessionSnapshot {
  readonly activeIndex: number;
  readonly tabs: readonly PersistedTab[];
  readonly updatedAt: string;
}

const PROJECT_TYPES: ReadonlySet<string> = new Set(['auto', 'ts', 'python', 'mixed']);

export function desktopSessionFile(): string {
  return join(stateRoot(), 'desktop-session.json');
}

function readStrings(value: unknown): string[] {
  return Array.isArray(value) && value.every((item) => typeof item === 'string')
    ? (value as string[])
    : [];
}

function optionalString(value: unknown): string | null {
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

function parseSpec(value: unknown): WorkspaceSpec | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const root = record['root'];
  if (typeof root !== 'string' || root.trim() === '') return null;
  const rawType = record['projectType'] ?? 'auto';
  if (typeof rawType !== 'string' || !PROJECT_TYPES.has(rawType)) return null;
  const includeTests = record['includeTests'] ?? null;
  if (includeTests !== null && typeof includeTests !== 'boolean') return null;
  return {
    root,
    projectType: rawType as WorkspaceSpec['projectType'],
    scope: readStrings(record['scope']),
    configPath: optionalString(record['configPath']),
    tsconfigPath: optionalString(record['tsconfigPath']),
    includeTests,
    pythonPaths: readStrings(record['pythonPaths']),
  };
}

function parseTab(value: unknown): PersistedTab | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const spec = parseSpec(record['spec']);
  if (spec === null) return null;
  const proposal = record['activeProposalId'];
  if (proposal !== null && typeof proposal !== 'string') return null;
  return {
    spec,
    activeProposalId: proposal,
    view: parseView(record['view']),
  };
}

export function readDesktopSession(): DesktopSessionSnapshot | null {
  const file = desktopSessionFile();
  if (!existsSync(file)) return null;
  try {
    const raw: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) return null;
    const record = raw as Record<string, unknown>;
    const activeIndex = record['activeIndex'];
    const updatedAt = record['updatedAt'];
    const tabs = record['tabs'];
    if (typeof activeIndex !== 'number' || !Number.isInteger(activeIndex) || activeIndex < 0) {
      return null;
    }
    if (typeof updatedAt !== 'string' || updatedAt.trim() === '') return null;
    if (!Array.isArray(tabs)) return null;
    const parsed = tabs
      .map((item) => parseTab(item))
      .filter((item): item is PersistedTab => item !== null);
    if (parsed.length === 0) return { activeIndex: 0, tabs: [], updatedAt };
    return {
      activeIndex: Math.min(activeIndex, parsed.length - 1),
      tabs: parsed,
      updatedAt,
    };
  } catch {
    return null;
  }
}

export function writeDesktopSession(snapshot: DesktopSessionSnapshot): void {
  const file = desktopSessionFile();
  const payload = `${JSON.stringify(snapshot, null, 2)}\n`;
  try {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = join(
      dirname(file),
      `.desktop-session.tmp.${process.pid}.${Math.random().toString(36).slice(2, 10)}`,
    );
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
    // 会话快照只是恢复便利：磁盘异常不阻断退出/切换
  }
}
