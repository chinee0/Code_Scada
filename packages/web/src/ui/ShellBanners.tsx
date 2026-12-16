/** 顶部横幅组：只读提示、标签错误、激活方案预演、版本对比（从 AppShell 拆出控制行数）。 */

import type { ApiActiveProposal } from '../drivers/proposal-types';
import type { CompareState } from '../session/useVersionCompare';
import { ProposalBanner } from './ProposalBanner';

export function ShellBanners(props: {
  readonly readonly: boolean;
  readonly tabError: string | null;
  readonly onDismissTabError: () => void;
  readonly activeProposal: ApiActiveProposal | null;
  readonly proposalBusy: boolean;
  readonly onCopyProposal: () => Promise<boolean>;
  readonly onExitProposal: () => void;
  readonly compare: CompareState | null;
  readonly onExitCompare: () => void;
}) {
  return (
    <>
      {props.readonly ? (
        <div className="readonly-banner" role="status">
          <strong>只读观察模式</strong>
          <span>修改操作已禁用；切换标签仅本地查看（不发写请求）。</span>
        </div>
      ) : null}

      {props.tabError === null ? null : (
        <div className="compare-banner" role="status">
          <strong>标签操作失败</strong>
          <span>{props.tabError}</span>
          <span className="spacer" />
          <button type="button" onClick={props.onDismissTabError}>
            关闭
          </button>
        </div>
      )}

      {props.activeProposal === null ? null : (
        <ProposalBanner
          active={props.activeProposal}
          busy={props.proposalBusy}
          readonly={props.readonly}
          onCopy={props.onCopyProposal}
          onExit={props.onExitProposal}
        />
      )}

      {props.compare === null ? null : (
        <div className="compare-banner">
          <strong>版本对比模式</strong>
          <span className="mono">{props.compare.ref} → workspace</span>
          <span className="mono dim">{props.compare.summary}</span>
          <span className="spacer" />
          <button type="button" onClick={props.onExitCompare}>
            返回实时监听
          </button>
        </div>
      )}
    </>
  );
}
