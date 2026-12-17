/**
 * 实时编辑活动契约副本（与 v0.9-A 后端 WS `activity` 帧及 `GET /api/activity` 对齐）。
 *
 * 与 `api-types.ts` 同理：不反向依赖 CLI，这份类型刻意独立且只描述前端用到的字段。
 */

import type { ApiWorkspaceSpec } from './api-types';

export type ApiActivityKind = 'agent' | 'human' | 'local';
export type ApiActivityPhase = 'editing' | 'saved' | 'idle';

export interface ApiActivityWorktreeOrigin {
  readonly name: string;
  readonly branch: string | null;
  readonly worktreeRoot: string;
  readonly mappedRoot: string;
}

export interface ApiActivityLease {
  readonly sessionId: string;
  readonly actor: string;
  readonly kind: ApiActivityKind;
  readonly file: string;
  readonly layer: string | null;
  readonly phase: 'editing' | 'saved';
  readonly tool: string | null;
  readonly updatedAtMs: number;
  readonly expiresAtMs: number;
  readonly worktree?: ApiActivityWorktreeOrigin | null;
}

export interface ApiActivityConflict {
  readonly file: string;
  readonly layer: string | null;
  readonly sessionIds: readonly string[];
  readonly actors: readonly string[];
  readonly crossWorktree?: boolean;
}

export interface ApiActivityEvent {
  readonly atMs: number;
  readonly sessionId: string;
  readonly actor: string;
  readonly kind: ApiActivityKind;
  readonly file: string;
  readonly phase: ApiActivityPhase;
}

export interface ApiActivitySnapshot {
  readonly leases: readonly ApiActivityLease[];
  readonly conflicts: readonly ApiActivityConflict[];
  readonly recent: readonly ApiActivityEvent[];
}

export interface ApiTabActivitySummary {
  readonly leases: number;
  readonly localLeases: number;
  readonly crossWorktreeLeases: number;
  readonly conflicts: number;
  readonly localConflicts: number;
  readonly crossWorktreeConflicts: number;
}

export interface ApiWorktreeEntry {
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
  readonly inheritedSpec: ApiWorkspaceSpec;
}

export interface ApiWorktreeList {
  readonly isRepository: boolean;
  readonly currentWorktreeRoot: string | null;
  readonly subpath: string;
  readonly worktrees: readonly ApiWorktreeEntry[];
}

export const EMPTY_ACTIVITY: ApiActivitySnapshot = { leases: [], conflicts: [], recent: [] };
