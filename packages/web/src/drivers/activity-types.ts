/**
 * 实时编辑活动契约副本（与 v0.9-A 后端 WS `activity` 帧及 `GET /api/activity` 对齐）。
 *
 * 与 `api-types.ts` 同理：不反向依赖 CLI，这份类型刻意独立且只描述前端用到的字段。
 */

export type ApiActivityKind = 'agent' | 'human' | 'local';
export type ApiActivityPhase = 'editing' | 'saved' | 'idle';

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
}

export interface ApiActivityConflict {
  readonly file: string;
  readonly layer: string | null;
  readonly sessionIds: readonly string[];
  readonly actors: readonly string[];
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

export const EMPTY_ACTIVITY: ApiActivitySnapshot = { leases: [], conflicts: [], recent: [] };
