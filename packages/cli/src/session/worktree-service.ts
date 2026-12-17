/**
 * Worktree 会话端口（v0.10-A）：发现/映射、新文件归层兜底、可选路径重基与多标签 worktree 清单。
 * `entry` 只通过这里触达 drivers；不直接 import 任何 drivers 文件。
 */

import { existsSync } from 'node:fs';
import { relative, resolve } from 'node:path';

import {
  inspectGitWorktree,
  listGitWorktrees,
  mapSubpathToWorktree,
} from '../drivers/git/worktrees.js';
import type { ActivityHub, TabActivitySummary } from './activity-hub.js';
import { normalizeRoot } from './server-discovery.js';
import type { WorkspaceManager } from './workspace-manager.js';
import type { WorkspaceRuntime } from './workspace-session.js';
import type { NormalizedWorkspace } from './workspace-spec.js';

const UNLAYERED = '_unlayered';
const ROOT_LAYER = '_root';

function compareText(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function normalizePrefix(prefix: string): string {
  return prefix.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
}

/** worktree 发现的窄口：只暴露 Git 公共目录，供服务注册表填写 `gitCommonDir`。 */
export function gitCommonDirOf(root: string): string | null {
  try {
    return inspectGitWorktree(root)?.commonDir ?? null;
  } catch {
    return null;
  }
}

/** 当前路径所在 worktree 的分支（纯 fs，零 git 子进程；非 Git 目录为 null）。 */
export function branchOf(root: string): string | null {
  return inspectGitWorktree(root)?.branch ?? null;
}

/**
 * 归层兜底：已投影文件 O(1) 命中；新文件/未落盘文件按配置前缀或零配置层名做最长匹配。
 * 与 core/projector.ts 同口径：配置模式未命中返回 `_unlayered`，零配置根散文件归 `_root`。
 */
export function inferLayerForFile(
  file: string,
  runtime: Pick<WorkspaceRuntime, 'state' | 'resolvedConfig'>,
): string | null {
  const cached = runtime.state.projection.fileLayer[file];
  if (cached !== undefined) return cached;
  const path = file.replace(/\\/g, '/');
  const layers = runtime.resolvedConfig.layers;
  if (layers !== null) {
    let best: { layer: string; length: number } | null = null;
    for (const name of Object.keys(layers).sort(compareText)) {
      for (const raw of layers[name] ?? []) {
        const prefix = normalizePrefix(raw);
        if (prefix === '' || (path !== prefix && !path.startsWith(`${prefix}/`))) continue;
        if (best === null || prefix.length > best.length) best = { layer: name, length: prefix.length };
      }
    }
    return best?.layer ?? UNLAYERED;
  }
  if (!path.includes('/')) return ROOT_LAYER;
  let best: { layer: string; length: number } | null = null;
  for (const name of [...runtime.state.projection.names].sort(compareText)) {
    if (name === ROOT_LAYER || name === UNLAYERED) continue;
    if (path !== name && !path.startsWith(`${name}/`)) continue;
    if (best === null || name.length > best.length) best = { layer: name, length: name.length };
  }
  return best?.layer ?? null;
}

/** 仅重基位于 fromWtRoot 内且目标存在的可选文件；仓外共享路径原样保留。 */
export function rebaseOptionalPath(
  filePath: string | null,
  fromWtRoot: string,
  toWtRoot: string,
): string | null {
  if (filePath === null) return null;
  const fromKey = normalizeRoot(fromWtRoot);
  const fileKey = normalizeRoot(filePath);
  if (fileKey !== fromKey && !fileKey.startsWith(`${fromKey}/`)) return filePath;
  const rel = relative(resolve(fromWtRoot), resolve(filePath));
  const target = rel === '' ? resolve(toWtRoot) : resolve(toWtRoot, rel);
  return existsSync(target) ? target : null;
}

export interface WorktreeListEntry {
  readonly name: string;
  readonly worktreeRoot: string;
  readonly mappedRoot: string;
  readonly exists: boolean;
  readonly branch: string | null;
  readonly isMain: boolean;
  readonly isCurrent: boolean;
  readonly openTabId: string | null;
  readonly activeLeases: number;
  readonly conflicts: number;
  readonly inheritedSpec: NormalizedWorkspace;
}

export interface WorktreeListResult {
  readonly isRepository: boolean;
  readonly currentWorktreeRoot: string | null;
  readonly subpath: string;
  readonly worktrees: readonly WorktreeListEntry[];
}

function emptyWorktrees(): WorktreeListResult {
  return { isRepository: false, currentWorktreeRoot: null, subpath: '', worktrees: [] };
}

/** 当前标签视角的完整 worktree 清单 + 每个兄弟的继承 spec、开关状态与活动计数。 */
export function listWorktreesForTab(
  manager: WorkspaceManager,
  activityHub: ActivityHub,
  tabId?: string | null,
): WorktreeListResult {
  const runtime = manager.runtimeFor(tabId);
  const spec = manager.specFor(tabId);
  if (runtime === null || spec === null) return emptyWorktrees();
  const info = inspectGitWorktree(runtime.root);
  if (info === null) return emptyWorktrees();
  const entries = listGitWorktrees(runtime.root);
  if (entries.length === 0) return emptyWorktrees();

  const baseMapping = mapSubpathToWorktree(runtime.root, info.worktreeRoot, info.worktreeRoot);
  const subpath = baseMapping.subpath;
  const resolvedTabId = tabId === undefined || tabId === null ? manager.activeTabId : tabId;
  const summaries: Readonly<Record<string, TabActivitySummary>> = activityHub.tabSummaries();
  const currentSnapshot = activityHub.snapshotFor(resolvedTabId);
  const currentRootKey = normalizeRoot(info.worktreeRoot);
  const openTabs = manager.tabs();

  const worktrees = entries.map((entry): WorktreeListEntry => {
    const mapped = mapSubpathToWorktree(runtime.root, info.worktreeRoot, entry.worktreeRoot);
    const mappedKey = normalizeRoot(mapped.mappedRoot);
    const openTabId = openTabs.find((tab) => normalizeRoot(tab.root) === mappedKey)?.tabId ?? null;
    let activeLeases = 0;
    let conflicts = 0;
    if (openTabId !== null) {
      const summary = summaries[openTabId];
      activeLeases = summary?.localLeases ?? 0;
      conflicts = summary?.localConflicts ?? 0;
    } else {
      const wtKey = normalizeRoot(entry.worktreeRoot);
      const projected = currentSnapshot.leases.filter(
        (lease) =>
          lease.worktree !== undefined &&
          lease.worktree !== null &&
          normalizeRoot(lease.worktree.worktreeRoot) === wtKey,
      );
      activeLeases = projected.length;
      const files = new Set(projected.map((lease) => lease.file));
      conflicts = currentSnapshot.conflicts.filter(
        (conflict) => conflict.crossWorktree === true && files.has(conflict.file),
      ).length;
    }
    const inheritedSpec: NormalizedWorkspace = {
      root: mapped.mappedRoot,
      projectType: spec.projectType,
      scope: [...spec.scope],
      configPath: rebaseOptionalPath(spec.configPath, info.worktreeRoot, entry.worktreeRoot),
      tsconfigPath: rebaseOptionalPath(spec.tsconfigPath, info.worktreeRoot, entry.worktreeRoot),
      includeTests: spec.includeTests,
      pythonPaths: [...spec.pythonPaths],
    };
    return {
      name: entry.name,
      worktreeRoot: entry.worktreeRoot,
      mappedRoot: mapped.mappedRoot,
      exists: mapped.exists,
      branch: entry.branch,
      isMain: entry.isMain,
      isCurrent: normalizeRoot(entry.worktreeRoot) === currentRootKey,
      openTabId,
      activeLeases,
      conflicts,
      inheritedSpec,
    };
  });
  return {
    isRepository: true,
    currentWorktreeRoot: info.worktreeRoot,
    subpath,
    worktrees,
  };
}
