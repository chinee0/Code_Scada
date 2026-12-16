/**
 * 青色拟修改模式条：只要有一份方案处于激活态就顶在顶栏下面。
 *
 * 为什么值得占一条 34px 的横条：预演态和真实态**长得几乎一样**，
 * 唯一的区别是几个虚线框。没有这条横幅，用户很容易对着"虚拟世界"做决定，
 * 以为红灯是真的、以为文件已经删了。所以它必须一直在，且一眼能看出"这是预览"。
 */

import { useEffect, useState } from 'react';

import type { ApiActiveProposal } from '../drivers/proposal-types';

interface ProposalBannerProps {
  readonly active: ApiActiveProposal;
  readonly busy: boolean;
  /** 只读观察：隐藏"退出预览"（写操作）。 */
  readonly readonly?: boolean;
  readonly onCopy: () => Promise<boolean>;
  readonly onExit: () => void;
}

function countsOf(active: ApiActiveProposal): {
  readonly add: number;
  readonly modify: number;
  readonly remove: number;
  readonly red: number;
} {
  const values = Object.values(active.evaluation.overlay.fileStatus);
  return {
    add: values.filter((value) => value === 'plan-add').length,
    modify: values.filter((value) => value === 'plan-modify' || value === 'plan-move').length,
    remove: values.filter((value) => value === 'plan-remove').length,
    red: active.evaluation.delta.alertsRaised.filter((alert) => alert.severity === 'red').length,
  };
}

export function ProposalBanner({ active, busy, readonly, onCopy, onExit }: ProposalBannerProps) {
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!copied) return undefined;
    const timer = setTimeout(() => setCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [copied]);

  const counts = countsOf(active);

  const copy = async (): Promise<void> => {
    const ok = await onCopy();
    setCopied(ok);
  };

  return (
    <div className="proposal-banner" role="status">
      <span className="pb-title">拟修改预览 · {active.proposal.title}</span>
      {active.proposal.actor === undefined ? null : (
        <span className="pb-actor">by {active.proposal.actor}</span>
      )}
      <span className="pb-chip add">+{counts.add} 拟增</span>
      <span className="pb-chip modify">~{counts.modify} 拟改</span>
      <span className="pb-chip remove">✕{counts.remove} 拟删</span>
      <span className={`pb-chip${counts.red > 0 ? ' red' : ''}`}>预演红灯 {counts.red}</span>
      <span className="spacer" />
      <button type="button" onClick={() => void copy()} disabled={busy}>
        {copied ? '✓ 已复制' : '复制影响子图 MMD'}
      </button>
      {readonly === true ? (
        <span className="pb-readonly" title="只读观察模式禁止退出预览">
          只读
        </span>
      ) : (
        <button type="button" onClick={onExit}>
          退出预览
        </button>
      )}
    </div>
  );
}
