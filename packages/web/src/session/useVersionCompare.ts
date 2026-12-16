/**
 * 版本对比：拉某个 commit 相对工作区的 diff，并用它的快照拼一个"伪 state"。
 *
 * 为什么拼伪 state 而不另建一套图模型：画布只认 `ApiState`。
 * 让对比态长得跟实时态一样，图模型、布局、交互就全部零改动复用。
 */

import { useCallback, useState } from 'react';

import { appendTabParam } from '../drivers/api-url';
import type { ApiAlert, ApiCommit, ApiDelta, ApiState } from '../drivers/api-types';
import type { MutableStateRef } from './useScadaSession';

export interface CompareState {
  readonly ref: string;
  readonly sha: string;
  readonly summary: string;
  /** 历史版本快照 + 本次对比 delta 拼出的"伪 state"。 */
  readonly state: ApiState;
}

export interface DiffSummary {
  readonly title: string;
  readonly summary: string;
}

export interface VersionCompare {
  readonly compare: CompareState | null;
  readonly busy: boolean;
  readonly diffSummary: DiffSummary | null;
  /** 画布实际渲染的状态：对比态优先。 */
  readonly effectiveState: ApiState | null;
  readonly pickCommit: (commit: ApiCommit) => Promise<void>;
  readonly clear: () => void;
  readonly exportReport: (format: 'md' | 'json') => void;
}

interface DiffBody {
  readonly delta?: ApiDelta;
  readonly head?: {
    readonly ref: string;
    readonly sha: string | null;
    readonly snapshot?: ApiState['snapshot'];
    readonly projection?: ApiState['projection'];
    readonly alerts?: readonly ApiAlert[];
  };
  readonly error?: string;
}

export function useVersionCompare(input: {
  readonly state: ApiState | null;
  readonly stateRef: MutableStateRef;
  /** 正在查看的标签（`?tab=`）；缺省为服务端焦点标签。 */
  readonly tabId?: string | null;
  /** 进入对比后需要清掉选中（伪 state 里没有原选中节点）。 */
  readonly onEnter: () => void;
}): VersionCompare {
  const [compare, setCompare] = useState<CompareState | null>(null);
  const [busy, setBusy] = useState(false);
  const [diffSummary, setDiffSummary] = useState<DiffSummary | null>(null);
  const tabId = input.tabId ?? null;

  const clear = useCallback(() => {
    setCompare(null);
    setDiffSummary(null);
  }, []);

  const pickCommit = useCallback(
    async (commit: ApiCommit): Promise<void> => {
      setBusy(true);
      try {
        const response = await fetch(
          appendTabParam(
            `/api/diff?base=${encodeURIComponent(commit.sha)}&includeGraph=1`,
            tabId,
          ),
        );
        const body = (await response.json()) as DiffBody;

        const base = input.stateRef.current;
        if (
          body.error !== undefined ||
          body.delta === undefined ||
          body.head?.snapshot === undefined ||
          base === null
        ) {
          setDiffSummary({ title: commit.shortSha, summary: body.error ?? '（无结果）' });
          return;
        }

        setCompare({
          ref: commit.shortSha,
          sha: commit.sha,
          summary: body.delta.summary,
          state: {
            ...base,
            git: { ...base.git, head: body.head.sha ?? base.git.head },
            snapshot: body.head.snapshot,
            projection: body.head.projection ?? base.projection,
            alerts: body.head.alerts ?? [],
            delta: body.delta,
            // 版本对比与拟修改严格互斥：对比态绝不带叠加标注，否则两条"变化"会重叠成一团。
            activeProposal: null,
            proposalOverlay: null,
          },
        });
        setDiffSummary({ title: commit.shortSha, summary: body.delta.summary });
        input.onEnter();
      } catch (cause) {
        setDiffSummary({
          title: commit.shortSha,
          summary: cause instanceof Error ? cause.message : String(cause),
        });
      } finally {
        setBusy(false);
      }
    },
    [input, tabId],
  );

  const exportReport = useCallback(
    (format: 'md' | 'json'): void => {
      // 对比模式下必须把选中的 base 带上，否则导出的是"相对默认基线"而不是"屏幕上这次对比"。
      if (compare !== null) {
        window.location.href = appendTabParam(
          `/api/export?format=${format}&scope=current&base=${encodeURIComponent(compare.sha)}`,
          tabId,
        );
        return;
      }
      window.location.href = appendTabParam(
        `/api/export?format=${format}&scope=journal`,
        tabId,
      );
    },
    [compare, tabId],
  );

  return {
    compare,
    busy,
    diffSummary,
    effectiveState: compare?.state ?? input.state,
    pickCommit,
    clear,
    exportReport,
  };
}
