/** 底部抽屉栏：意图流 / 版本轴（从 AppShell 拆出控制行数）。 */

import type { ApiCommit, ApiJournalEntry, ApiRefs } from '../drivers/api-types';
import type { DrawerView } from '../session/useNavigation';
import type { DiffSummary } from '../session/useVersionCompare';
import { JournalDrawer, VersionAxis } from './Drawers';

export function DrawerDock(props: {
  readonly drawerTab: DrawerView | null;
  readonly journal: readonly ApiJournalEntry[];
  readonly refs: ApiRefs | null;
  readonly busy: boolean;
  readonly diffSummary: DiffSummary | null;
  readonly onSetDrawerTab: (tab: DrawerView | null) => void;
  readonly onPick: (commit: ApiCommit) => Promise<void>;
}) {
  if (props.drawerTab === null) {
    return <div className="drawer" style={{ maxHeight: 0, borderTop: '1px solid var(--border)' }} />;
  }
  return (
    <div className="drawer">
      <div className="drawer-tabs">
        <button
          type="button"
          className={props.drawerTab === 'journal' ? 'active' : ''}
          onClick={() => props.onSetDrawerTab('journal')}
        >
          意图流 {props.journal.length}
        </button>
        <button
          type="button"
          className={props.drawerTab === 'version' ? 'active' : ''}
          onClick={() => props.onSetDrawerTab('version')}
        >
          版本轴
        </button>
        <span className="spacer" />
        <button type="button" onClick={() => props.onSetDrawerTab(null)}>
          收起
        </button>
      </div>
      {props.drawerTab === 'journal' ? (
        <JournalDrawer entries={props.journal} />
      ) : (
        <VersionAxis
          refs={props.refs}
          busy={props.busy}
          diffSummary={props.diffSummary}
          onPick={props.onPick}
        />
      )}
    </div>
  );
}
