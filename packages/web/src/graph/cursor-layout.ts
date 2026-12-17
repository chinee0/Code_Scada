/**
 * 协作光标定位纯函数（v0.9-B）：零 DOM / React 依赖，可在 node 环境直接单测与微基准。
 * 节点映射优先级：文件块 file:<path> → 所属层块 layer:<layer>（L1 折叠）→ offCanvas。
 * 同一目标节点上的多光标按 sessionId 稳定排序后扇形错开；颜色由 sessionId/kind/conflict 确定。
 */
import type { ApiActivityConflict, ApiActivityKind, ApiActivityLease } from '../drivers/activity-types';

export interface CursorBox {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}
export interface CursorViewport {
  readonly width: number;
  readonly height: number;
}
export interface CursorLayoutInput {
  readonly leases: readonly ApiActivityLease[];
  readonly conflicts: readonly ApiActivityConflict[];
  readonly showCrossWorktree?: boolean;
  /** 调用方用 `cy.getElementById(id).renderedBoundingBox()` 注入；节点不存在返回 null。 */
  readonly boxOf: (nodeId: string) => CursorBox | null;
  readonly viewport: CursorViewport;
}
export interface CursorPlacement {
  readonly sessionId: string; readonly actor: string; readonly kind: ApiActivityKind; readonly file: string;
  readonly fileBase: string; readonly phase: 'editing' | 'saved'; readonly tool: string | null;
  readonly targetNodeId: string | null; readonly folded: boolean; readonly conflict: boolean; readonly color: string;
  readonly crossWorktree: boolean; readonly worktreeBranch: string | null; readonly worktreeConflict: boolean;
  readonly label: string; readonly x: number; readonly y: number; readonly visible: boolean; readonly offCanvas: boolean;
}

/** 6 色暗色工业监控色板（agent 按 sessionId 稳定取色）。 */
export const AGENT_COLORS: readonly string[] = ['#38bdf8', '#f59e0b', '#a78bfa', '#f472b6', '#2dd4bf', '#fb923c'];
export const CONFLICT_COLOR = '#ef4444';
export const HUMAN_COLOR = '#22c55e';

export function cursorColor(sessionId: string, kind: ApiActivityKind, conflict: boolean): string {
  if (conflict) return CONFLICT_COLOR;
  if (kind === 'human' || kind === 'local') return HUMAN_COLOR;
  let hash = 2166136261;
  for (let index = 0; index < sessionId.length; index += 1) {
    hash ^= sessionId.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return AGENT_COLORS[(hash >>> 0) % AGENT_COLORS.length] ?? '#38bdf8';
}

const baseName = (file: string): string => {
  const normalized = file.replace(/\\/g, '/');
  const index = normalized.lastIndexOf('/');
  return index === -1 ? normalized : normalized.slice(index + 1);
};
const compareSessions = (left: ApiActivityLease, right: ApiActivityLease): number =>
  left.sessionId < right.sessionId ? -1 : left.sessionId > right.sessionId ? 1 : 0;

interface Target { readonly nodeId: string; readonly box: CursorBox; readonly folded: boolean; }

function targetOf(lease: ApiActivityLease, boxOf: CursorLayoutInput['boxOf']): Target | null {
  const fileBox = boxOf(`file:${lease.file}`);
  if (fileBox !== null) return { nodeId: `file:${lease.file}`, box: fileBox, folded: false };
  if (lease.layer === null) return null;
  const layerId = `layer:${lease.layer}`;
  const layerBox = boxOf(layerId);
  return layerBox === null ? null : { nodeId: layerId, box: layerBox, folded: true };
}

function placementOf(
  lease: ApiActivityLease, conflict: boolean, targetNodeId: string | null, folded: boolean,
  x: number, y: number, visible: boolean, offCanvas: boolean, worktreeConflict: boolean,
): CursorPlacement {
  const fileBase = baseName(lease.file);
  const origin = lease.worktree ?? null;
  const crossWorktree = origin !== null;
  const worktreeBranch = origin === null ? null : (origin.branch !== null && origin.branch !== '' ? origin.branch : origin.name);
  const baseLabel = folded ? `${lease.actor} · ${fileBase}` : lease.actor;
  return {
    sessionId: lease.sessionId, actor: lease.actor, kind: lease.kind, file: lease.file, fileBase,
    phase: lease.phase, tool: lease.tool, targetNodeId, folded, conflict,
    crossWorktree, worktreeBranch, worktreeConflict,
    color: cursorColor(lease.sessionId, lease.kind, conflict),
    label: crossWorktree ? `[${worktreeBranch}] ${baseLabel}` : baseLabel, x, y, visible, offCanvas,
  };
}

export function computeCursorPositions(input: CursorLayoutInput): CursorPlacement[] {
  const showCrossWorktree = input.showCrossWorktree !== false;
  const leases = [...input.leases]
    .filter((lease) => showCrossWorktree || lease.worktree === undefined || lease.worktree === null)
    .sort(compareSessions);
  const conflicts = showCrossWorktree
    ? input.conflicts
    : input.conflicts.filter((conflict) => conflict.crossWorktree !== true);
  const conflictFiles = new Set(conflicts.map((conflict) => conflict.file));
  const worktreeConflictFiles = new Set(
    conflicts.filter((conflict) => conflict.crossWorktree === true).map((conflict) => conflict.file),
  );
  const groups = new Map<string, { box: CursorBox; members: { lease: ApiActivityLease; folded: boolean }[] }>();
  const offCanvas: ApiActivityLease[] = [];
  for (const lease of leases) {
    const target = targetOf(lease, input.boxOf);
    if (target === null) { offCanvas.push(lease); continue; }
    const group = groups.get(target.nodeId);
    if (group === undefined) groups.set(target.nodeId, { box: target.box, members: [{ lease, folded: target.folded }] });
    else group.members.push({ lease, folded: target.folded });
  }

  const bySession = new Map<string, CursorPlacement>();
  for (const [targetNodeId, group] of groups) {
    group.members.forEach((member, index) => {
      const conflict = conflictFiles.has(member.lease.file);
      const x = group.box.x2 - 8 + index * 8;
      const y = group.box.y1 + 6 + index * 24;
      const visible =
        x >= -60 && y >= -40 && x <= input.viewport.width + 60 && y <= input.viewport.height + 40;
      bySession.set(member.lease.sessionId, placementOf(
        member.lease, conflict, targetNodeId, member.folded, x, y, visible, false,
        worktreeConflictFiles.has(member.lease.file),
      ));
    });
  }
  for (const lease of offCanvas) {
    bySession.set(lease.sessionId, placementOf(
      lease, conflictFiles.has(lease.file), null, false, 0, 0, false, true,
      worktreeConflictFiles.has(lease.file),
    ));
  }
  return leases
    .map((lease) => bySession.get(lease.sessionId))
    .filter((placement): placement is CursorPlacement => placement !== undefined);
}
