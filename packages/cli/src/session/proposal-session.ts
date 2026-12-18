/**
 * 拟修改方案的会话编排：增删改查 + 激活预览 + 实时预演 + 落地对账。
 *
 * 为什么单独一个 session 模块：`workspace-session.ts` 已经 392 行，再塞进来就会破 400；
 * 更重要的是职责不同——编排器管"当前世界怎么变"，本模块管"若按方案改，世界会怎样"。
 *
 * 一条设计取舍：**激活态只存在内存**（不写 `proposals.json`）。
 * 方案文件是可分享的意图，而"我正在看哪个方案的预演"是**这个人此刻的视角**，
 * 它跟着 dev 进程走才对；写进文件会让下一次启动莫名其妙地带着最后一次预览。
 */

import {
  ProposalError,
  computeProposalProgress,
  evaluateProposal,
  mergeProposalOps,
  validateProposalInput,
} from '@code-scada/core';
import type {
  ArchitectureProposal,
  ProposalEvaluation,
  ProposalOps,
  ProposalProgress,
  ResolvedConfig,
  Snapshot,
  StructuralDelta,
} from '@code-scada/core';

import { readProposals, writeProposals } from '../drivers/store/proposals.js';
import type { Logger } from '../shared/log.js';

/** 顶栏/API 用的方案摘要（不含完整 ops，避免状态广播膨胀）。 */
export interface ProposalSummary {
  readonly id: string;
  readonly title: string;
  readonly actor: string | null;
  readonly updatedAt: string | null;
  readonly counts: {
    readonly addFiles: number;
    readonly removeFiles: number;
    readonly moveFiles: number;
    readonly modifyFiles: number;
    readonly addEdges: number;
    readonly removeEdges: number;
  };
  readonly active: boolean;
}

/** 激活态的完整预演：方案 + 虚拟世界差异 + 落地进度。 */
export interface ActiveProposalState {
  readonly proposal: ArchitectureProposal;
  readonly evaluation: ProposalEvaluation;
  readonly progress: ProposalProgress;
}

export interface ProposalSessionDeps {
  readonly root: string;
  readonly logger: Logger;
  /** 当前真实快照；闭包延迟取值，会话构造时还拿不到。 */
  readonly snapshot: () => Snapshot;
  readonly config: () => ResolvedConfig;
  readonly delta: () => StructuralDelta;
  readonly samplingInclude?: (() => readonly string[] | undefined) | undefined;
  /** 任何增/改/删/激活/退出后通知编排器广播最新状态。 */
  readonly onChanged: () => void;
}

export interface UpsertOptions {
  readonly activate?: boolean;
}

function countsOf(ops: ProposalOps): ProposalSummary['counts'] {
  return {
    addFiles: ops.addFiles?.length ?? 0,
    removeFiles: ops.removeFiles?.length ?? 0,
    moveFiles: ops.moveFiles?.length ?? 0,
    modifyFiles: ops.modifyFiles?.length ?? 0,
    addEdges: ops.addEdges?.length ?? 0,
    removeEdges: ops.removeEdges?.length ?? 0,
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export class ProposalSession {
  private readonly deps: ProposalSessionDeps;
  private proposals: ArchitectureProposal[];
  private activeId: string | null = null;
  private cached: ActiveProposalState | null = null;

  constructor(deps: ProposalSessionDeps) {
    this.deps = deps;
    this.proposals = readProposals(deps.root);
  }

  /** 摘要列表（顶栏与 `GET /api/proposals` 用）。 */
  list(): readonly ProposalSummary[] {
    return this.proposals.map((proposal) => ({
      id: proposal.id,
      title: proposal.title,
      actor: proposal.actor ?? null,
      updatedAt: proposal.updatedAt ?? null,
      counts: countsOf(proposal.ops),
      active: proposal.id === this.activeId,
    }));
  }

  get(id: string): ArchitectureProposal | null {
    return this.proposals.find((proposal) => proposal.id === id) ?? null;
  }

  activeIdOf(): string | null {
    return this.activeId;
  }

  /** 激活态的预演（未激活为 null）。 */
  activeEvaluation(): ActiveProposalState | null {
    return this.cached;
  }

  /**
   * 把导出参数里的 `proposal` 解析成一份预演：
   * `none` → null；`active`（或省略）→ 当前激活态；其余当 id 用（不存在抛 `ProposalError`）。
   */
  resolve(ref: string | undefined | null): ProposalEvaluation | null {
    if (ref === 'none') return null;
    if (ref === undefined || ref === null || ref === 'active') {
      return this.cached === null ? null : this.cached.evaluation;
    }
    return this.evaluate(ref);
  }

  /** 创建或整份替换（同 id）。`activate` 默认 true。 */
  upsert(raw: unknown, options: UpsertOptions = {}): ActiveProposalState {
    const input = validateProposalInput(raw);
    const now = new Date().toISOString();
    const existing = this.get(input.id);
    const next: ArchitectureProposal = {
      ...input,
      createdAt: existing?.createdAt ?? input.createdAt ?? now,
      updatedAt: now,
    };

    const index = this.proposals.findIndex((proposal) => proposal.id === next.id);
    if (index === -1) this.proposals.push(next);
    else this.proposals[index] = next;

    if (options.activate !== false) this.activeId = next.id;
    // 激活态可能正是刚写入的这条，也可能仍是别的方案：统一重算一次。
    this.recompute();
    this.persist();
    this.notify();

    return this.activeId === next.id && this.cached !== null ? this.cached : this.view(next);
  }

  /** 增量合并：`ops` 按路径/边键合并，`title`/`summary`/`actor` 覆盖。 */
  patch(id: string, rawPatch: unknown, options: UpsertOptions = {}): ActiveProposalState {
    const current = this.require(id);
    const patch = isRecord(rawPatch) ? rawPatch : {};

    let ops = current.ops;
    if (patch['ops'] !== undefined) {
      // 先用同一套校验把补丁归一（否则 `mergeProposalOps` 会吃进未校验的裸对象）。
      const validated = validateProposalInput({ title: current.title, ops: patch['ops'] });
      ops = mergeProposalOps(current.ops, validated.ops);
    }

    const merged = {
      ...current,
      ...(patch['title'] === undefined ? {} : { title: patch['title'] }),
      ...(patch['summary'] === undefined ? {} : { summary: patch['summary'] }),
      ...(patch['actor'] === undefined ? {} : { actor: patch['actor'] }),
      ops,
    };
    return this.upsert(merged, options);
  }

  activate(id: string): ActiveProposalState {
    this.require(id);
    this.setActive(id);
    this.notify();
    const cached = this.cached;
    if (cached === null) throw new ProposalError(`方案不存在: ${id}`);
    return cached;
  }

  deactivate(): void {
    this.activeId = null;
    this.cached = null;
    this.notify();
  }

  remove(id: string): { readonly deleted: string; readonly activeId: string | null } {
    this.require(id);
    this.proposals = this.proposals.filter((proposal) => proposal.id !== id);
    if (this.activeId === id) {
      this.activeId = null;
      this.cached = null;
    }
    this.persist();
    this.notify();
    return { deleted: id, activeId: this.activeId };
  }

  evaluate(id: string): ProposalEvaluation {
    return evaluateProposal(this.deps.snapshot(), this.deps.config(), this.require(id), {
      samplingInclude: this.deps.samplingInclude?.(),
    });
  }

  progress(id: string): ProposalProgress {
    return computeProposalProgress(
      this.deps.snapshot(),
      this.require(id),
      this.deps.delta(),
    );
  }

  /** 磁盘源码变了：只重算缓存里的激活态，不触发广播（广播由编排器 `emit` 统一做）。 */
  refresh(): void {
    if (this.cached === null) return;
    this.recompute();
  }

  private view(proposal: ArchitectureProposal): ActiveProposalState {
    return {
      proposal,
      evaluation: evaluateProposal(this.deps.snapshot(), this.deps.config(), proposal, {
        samplingInclude: this.deps.samplingInclude?.(),
      }),
      progress: computeProposalProgress(this.deps.snapshot(), proposal, this.deps.delta()),
    };
  }

  private setActive(id: string): void {
    this.activeId = id;
    this.recompute();
  }

  private recompute(): void {
    const active = this.activeId === null ? null : this.get(this.activeId);
    this.cached = active === null ? null : this.view(active);
  }

  private require(id: string): ArchitectureProposal {
    const found = this.get(id);
    if (found === null) throw new ProposalError(`方案不存在: ${id}`);
    return found;
  }

  private persist(): void {
    try {
      writeProposals(this.deps.root, this.proposals);
    } catch (error) {
      // 落盘失败不该让一次预览连带失败：内存态仍然有效，下次写会重试。
      this.deps.logger.warn(
        `保存方案失败（内存态继续生效）: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
  }

  private notify(): void {
    this.deps.onChanged();
  }
}

export function createProposalSession(deps: ProposalSessionDeps): ProposalSession {
  return new ProposalSession(deps);
}

export type { ProposalSession as ProposalSessionPort };
