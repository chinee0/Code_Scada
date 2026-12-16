/**
 * 拟修改会话钩子：`/api/proposals*` 的唯一调用点 + 预演生效态派生。
 *
 * 三条职责，缺一不可：
 * 1. **写操作**（激活 / 退出 / 删除 / 导入 JSON）——`ui/` 里不许裸 `fetch`；
 * 2. **预演生效态** `effectiveState`：把 `/api/state` 的虚拟快照、投影、告警、异变与
 *    `proposalOverlay` 拼成一份"看起来就像普通 state"的数据，于是画布/面板零改动就能画预演；
 * 3. **与版本对比互斥**：激活拟修改时回调 `onEnter`（调用方顺手清掉对比态），
 *    而对比伪 state 在 `useVersionCompare` 里已把 overlay 剥掉，绝不双条重叠。
 */

import { useCallback, useMemo, useState } from 'react';

import { appendTabParam } from '../drivers/api-url';
import type { ApiState } from '../drivers/api-types';
import { copyText, fencedMermaid } from '../drivers/clipboard';
import type { ApiActiveProposal, ApiProposalSummary } from '../drivers/proposal-types';

export interface ProposalsApi {
  readonly proposals: readonly ApiProposalSummary[];
  readonly active: ApiActiveProposal | null;
  readonly activeId: string | null;
  /** 预演生效态（未激活时就是真实态本身）。 */
  readonly effectiveState: ApiState | null;
  readonly busy: boolean;
  readonly error: string | null;
  readonly activate: (id: string) => Promise<void>;
  readonly deactivate: () => Promise<void>;
  readonly remove: (id: string) => Promise<void>;
  readonly importJson: (rawText: string) => Promise<{ readonly ok: boolean; readonly error?: string }>;
  readonly copyImpactMermaid: () => Promise<boolean>;
  readonly clearError: () => void;
}

interface JsonCall {
  readonly ok: boolean;
  readonly body: Record<string, unknown>;
}

async function callJson(url: string, init?: RequestInit): Promise<JsonCall> {
  const response = await fetch(url, init);
  let body: Record<string, unknown> = {};
  try {
    body = (await response.json()) as Record<string, unknown>;
  } catch {
    body = {};
  }
  return { ok: response.ok, body };
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function errorOf(body: Record<string, unknown>, fallback: string): string {
  const error = body['error'];
  return typeof error === 'string' ? error : fallback;
}

export function useProposals(input: {
  readonly state: ApiState | null;
  /** 正在查看的标签（`?tab=`）；缺省为服务端焦点标签。 */
  readonly tabId?: string | null;
  /** 只读观察：写操作在本地拒绝（服务端同样会 403）。 */
  readonly readonly?: boolean;
  /** 激活 / 导入成功时回调：调用方据此清掉版本对比、切到拟修改面板。 */
  readonly onEnter?: () => void;
}): ProposalsApi {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const proposals = input.state?.proposals ?? [];
  const active = input.state?.activeProposal ?? null;
  const onEnter = input.onEnter;
  const tabId = input.tabId ?? null;
  const readOnly = input.readonly === true;

  /** 真实态 + 预演覆盖：字段名保持一致，`ui/` 与 `graph/` 不需要分支。 */
  const effectiveState = useMemo<ApiState | null>(() => {
    const state = input.state;
    if (state === null) return null;
    const evaluation = state.activeProposal?.evaluation;
    if (evaluation === undefined) return state;
    return {
      ...state,
      snapshot: evaluation.virtualSnapshot,
      projection: evaluation.virtualProjection,
      alerts: evaluation.virtualAlerts,
      delta: evaluation.delta,
      proposalOverlay: evaluation.overlay,
    };
  }, [input.state]);

  const run = useCallback(
    async (url: string, init: RequestInit, fallback: string): Promise<boolean> => {
      if (readOnly) {
        setError('只读观察模式禁止修改操作');
        return false;
      }
      setBusy(true);
      setError(null);
      try {
        const call = await callJson(url, init);
        if (!call.ok) {
          setError(errorOf(call.body, fallback));
          return false;
        }
        return true;
      } catch (cause) {
        setError(messageOf(cause));
        return false;
      } finally {
        setBusy(false);
      }
    },
    [readOnly],
  );

  const activate = useCallback(
    async (id: string): Promise<void> => {
      const ok = await run(
        appendTabParam(`/api/proposals/${encodeURIComponent(id)}/activate`, tabId),
        { method: 'POST' },
        '激活失败',
      );
      if (ok) onEnter?.();
    },
    [run, onEnter, tabId],
  );

  const deactivate = useCallback(async (): Promise<void> => {
    await run(
      appendTabParam('/api/proposals/deactivate', tabId),
      { method: 'POST' },
      '退出预览失败',
    );
  }, [run, tabId]);

  const remove = useCallback(
    async (id: string): Promise<void> => {
      await run(
        appendTabParam(`/api/proposals/${encodeURIComponent(id)}`, tabId),
        { method: 'DELETE' },
        '删除失败',
      );
    },
    [run, tabId],
  );

  const importJson = useCallback(
    async (rawText: string): Promise<{ readonly ok: boolean; readonly error?: string }> => {
      if (readOnly) {
        setError('只读观察模式禁止修改操作');
        return { ok: false, error: '只读观察模式禁止修改操作' };
      }
      setError(null);
      let parsed: unknown;
      try {
        parsed = JSON.parse(rawText) as unknown;
      } catch (cause) {
        const message = `不是合法 JSON：${messageOf(cause)}`;
        setError(message);
        return { ok: false, error: message };
      }
      setBusy(true);
      try {
        const call = await callJson(appendTabParam('/api/proposals', tabId), {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ proposal: parsed, activate: true }),
        });
        if (!call.ok) {
          const message = errorOf(call.body, '导入失败');
          setError(message);
          return { ok: false, error: message };
        }
        onEnter?.();
        return { ok: true };
      } catch (cause) {
        const message = messageOf(cause);
        setError(message);
        return { ok: false, error: message };
      } finally {
        setBusy(false);
      }
    },
    [onEnter, tabId, readOnly],
  );

  const copyImpactMermaid = useCallback(async (): Promise<boolean> => {
    setError(null);
    try {
      const call = await callJson(
        appendTabParam('/api/export?format=mmd&level=impact&proposal=active&meta=1', tabId),
      );
      const code = call.body['code'];
      if (!call.ok || typeof code !== 'string') {
        setError(errorOf(call.body, '导出影响子图失败'));
        return false;
      }
      const copied = await copyText(fencedMermaid(code));
      if (!copied) setError('剪贴板不可用：请手动选中预览框内容复制');
      return copied;
    } catch (cause) {
      setError(messageOf(cause));
      return false;
    }
  }, [tabId]);

  const clearError = useCallback(() => setError(null), []);

  return {
    proposals,
    active,
    activeId: active === null ? null : active.proposal.id,
    effectiveState,
    busy,
    error,
    activate,
    deactivate,
    remove,
    importJson,
    copyImpactMermaid,
    clearError,
  };
}
