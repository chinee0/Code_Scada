/** 右列：详情 / 拟修改面板切换（从 AppShell 拆出控制行数）。 */

import type { ApiState } from '../drivers/api-types';
import type { HostBridge } from '../drivers/host-bridge';
import type { Level } from '../drivers/level';
import type { ProposalsApi } from '../session/useProposals';
import { DetailPanel } from './DetailPanel';
import { PanelTabs, ProposalPanel } from './ProposalPanel';

export function RightColumn(props: {
  readonly panelTab: 'detail' | 'proposal';
  readonly setPanelTab: (tab: 'detail' | 'proposal') => void;
  readonly proposals: ProposalsApi;
  readonly readonly: boolean;
  readonly viewTabId: string | null;
  readonly shown: ApiState | null;
  readonly state: ApiState;
  readonly level: Level;
  readonly detailTitle: string;
  readonly bridge: HostBridge;
  readonly onOpenFile: (layer: string, path: string) => void;
}) {
  return (
    <div className="right-col">
      <PanelTabs
        tab={props.panelTab}
        proposalCount={props.proposals.proposals.length}
        onChange={props.setPanelTab}
      />
      {props.panelTab === 'proposal' ? (
        <ProposalPanel
          proposals={props.proposals.proposals}
          active={props.proposals.active}
          busy={props.proposals.busy}
          readonly={props.readonly}
          tabId={props.viewTabId}
          error={props.proposals.error}
          onActivate={(id) => void props.proposals.activate(id)}
          onDeactivate={() => void props.proposals.deactivate()}
          onRemove={(id) => void props.proposals.remove(id)}
          onImport={props.proposals.importJson}
          onCopy={props.proposals.copyImpactMermaid}
        />
      ) : (
        <DetailPanel
          state={props.shown ?? props.state}
          level={props.level}
          title={props.detailTitle}
          bridge={props.bridge}
          onOpenFile={props.onOpenFile}
        />
      )}
    </div>
  );
}
