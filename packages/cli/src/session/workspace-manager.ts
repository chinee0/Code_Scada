/**
 * 工作区热切换管理器（v0.8-A：多标签宿主）。
 *
 * 兼容既有单仓 API（`current` / `active` / `state` / `open` / `recent` / `onChange` / `close`
 * 都指向当前焦点标签），并新增标签接口（`tabs` / `openTab` / `focusTab` / `closeTab` / `onTabEvent`）。
 * 空态仍是合法起点；新标签不停止旧标签的 Watcher；`recordRecent` 默认 true（MCP 传 false 防污染）。
 */

import { randomUUID } from 'node:crypto';

import type { Logger } from '../shared/log.js';
import { clearRecentWorkspaces, readRecentWorkspaces, recordRecentWorkspace, removeRecentWorkspace } from '../drivers/store/recent-workspaces.js';
import { writeWorkspaceMeta } from '../drivers/store/workspace-meta.js';
import type { WorkspaceViewState } from '../drivers/store/workspace-meta.js';
import { createRuntime } from './runtime-factory.js';
import { WorkspaceRuntime } from './workspace-session.js';
import type { RuntimeState } from './workspace-session.js';
import { branchOf } from './worktree-service.js';
import {
  TabNotFoundError,
  WorkspaceSwitchError,
  normalizeWorkspaceInput,
} from './workspace-spec.js';
import type { ManagerEvent, NormalizedWorkspace, TabSummary, WorkspaceManagerOptions, WorkspaceOpenInput } from './workspace-spec.js';
import type { RecentWorkspace, WorkspaceSpec } from '../drivers/store/recent-workspaces.js';
import { initialTabSpec, summarizeTab, workspaceMetaOf } from './workspace-view.js';
import {
  applyOpenProposal,
  normalizeView,
  persistTabs,
  resolveOpenExtras,
  restoreManagerSession,
} from './session-persistence.js';

export { TabNotFoundError, WorkspaceSwitchError } from './workspace-spec.js';
export { workspaceIdOf } from '../drivers/store/workspace-meta.js';
export type { ManagerEvent, TabSummary, WorkspaceManagerOptions, WorkspaceOpenInput } from './workspace-spec.js';
export type { ProjectType, RecentWorkspace, WorkspaceSpec } from '../drivers/store/recent-workspaces.js';
export type { WorkspaceViewState } from '../drivers/store/workspace-meta.js';

export type EnrichedRecentWorkspace = RecentWorkspace & { readonly branch: string | null };

/** ponytail: 标签上限固定 8 个；超出直接拒绝。真要更多改这里加 LRU 淘汰即可。 */
const MAX_TABS = 8;

interface TabSlot {
  readonly tabId: string;
  readonly runtime: WorkspaceRuntime;
  readonly spec: NormalizedWorkspace;
  view: WorkspaceViewState | null;
  detach: () => void;
  lastMetaProposalId: string | null;
}

export class WorkspaceManager {
  readonly sessionId: string;
  private readonly logger: Logger;
  private readonly watch: boolean;
  private readonly recordRecentDefault: boolean;
  private readonly persistSession: boolean;
  private readonly legacyListeners = new Set<(state: RuntimeState | null) => void>();
  private readonly tabListeners = new Set<(event: ManagerEvent) => void>();
  private readonly slots = new Map<string, TabSlot>();
  private activeId: string | null = null;
  private switchSeq = 0;

  constructor(options: WorkspaceManagerOptions) {
    this.logger = options.logger;
    this.watch = options.watch === true;
    this.recordRecentDefault = options.recordRecent !== false;
    this.persistSession = options.persistSession === true;
    this.sessionId = options.sessionId ?? `sess-${randomUUID().slice(0, 8)}`;
    if (options.initialRuntime !== null && options.initialRuntime !== undefined) {
      this.addSlot(
        options.initialRuntime,
        initialTabSpec(options.initialRuntime, options.initialSpec),
      );
    }
  }

  static create(options: WorkspaceManagerOptions): WorkspaceManager {
    return new WorkspaceManager(options);
  }

  get current(): WorkspaceRuntime | null {
    return this.activeId === null ? null : (this.slots.get(this.activeId)?.runtime ?? null);
  }

  get active(): WorkspaceSpec | null {
    return this.activeId === null ? null : (this.slots.get(this.activeId)?.spec ?? null);
  }

  get activeTabId(): string | null {
    return this.activeId;
  }

  /** 当前会话状态；空态为 null。 */
  get state(): RuntimeState | null {
    return this.current?.state ?? null;
  }

  recent(): EnrichedRecentWorkspace[] {
    return readRecentWorkspaces().map((item) => ({ ...item, branch: branchOf(item.root) }));
  }

  removeRecent(root: string): EnrichedRecentWorkspace[] {
    removeRecentWorkspace(root);
    return this.recent();
  }

  clearRecent(): EnrichedRecentWorkspace[] {
    clearRecentWorkspaces();
    return this.recent();
  }

  tabs(): TabSummary[] {
    return [...this.slots.values()].map((slot) => this.summaryOf(slot));
  }

  /** 未给 `tabId` → 当前焦点标签；给了未知 `tabId` → null。 */
  runtimeFor(tabId?: string | null): WorkspaceRuntime | null {
    if (tabId === undefined || tabId === null) return this.current;
    return this.slots.get(tabId)?.runtime ?? null;
  }

  /** 只读取得标签规约；省略/null 取当前焦点，未知标签返回 null。 */
  specFor(tabId?: string | null): NormalizedWorkspace | null {
    if (tabId === undefined || tabId === null) {
      return this.activeId === null ? null : (this.slots.get(this.activeId)?.spec ?? null);
    }
    return this.slots.get(tabId)?.spec ?? null;
  }

  stateFor(tabId?: string | null): RuntimeState | null {
    return this.runtimeFor(tabId)?.state ?? null;
  }

  onChange(listener: (state: RuntimeState | null) => void): () => void {
    this.legacyListeners.add(listener);
    return () => {
      this.legacyListeners.delete(listener);
    };
  }

  onTabEvent(listener: (event: ManagerEvent) => void): () => void {
    this.tabListeners.add(listener);
    return () => {
      this.tabListeners.delete(listener);
    };
  }

  /**
   * 旧入口：`target` 缺省按 `'current'` 替换当前焦点标签（无标签则新建）。
   * 新会话先完整创建成功（含方案激活），再停旧监听——失败时旧仓保持可用。
   */
  async open(input: WorkspaceOpenInput): Promise<RuntimeState> {
    if (input.target === 'new_tab') return (await this.openTab(input)).state;

    const seq = ++this.switchSeq;
    const spec = normalizeWorkspaceInput(input);
    const extras = resolveOpenExtras(spec.root, input);
    const next = await this.createRuntime(spec);
    if (seq !== this.switchSeq) {
      next.stopWatching();
      throw new WorkspaceSwitchError('工作区切换已被更新的请求取代');
    }
    try {
      applyOpenProposal(next, extras);
    } catch (error) {
      next.stopWatching();
      throw error;
    }
    const oldId = this.activeId;
    if (oldId !== null) this.disposeSlot(oldId);
    const slot = this.addSlot(next, spec, extras.view);
    this.activeId = slot.tabId;
    this.recordRecent(spec, input.recordRecent);
    this.writeMeta(slot, next.state);
    this.persistSessionState();
    this.emitTabs();
    this.emitTabState(slot);
    this.emitLegacy(next.state);
    return next.state;
  }

  /** 新建标签：不关闭、不改动其它标签的 Watcher 与 `activeProposalId`。 */
  async openTab(input: WorkspaceOpenInput): Promise<{ readonly tab: TabSummary; readonly state: RuntimeState }> {
    if (this.slots.size >= MAX_TABS) {
      throw new WorkspaceSwitchError(`最多同时打开 ${MAX_TABS} 个标签，请先关闭一个`);
    }
    const spec = normalizeWorkspaceInput(input);
    const extras = resolveOpenExtras(spec.root, input);
    const next = await this.createRuntime(spec);
    try {
      applyOpenProposal(next, extras);
    } catch (error) {
      next.stopWatching();
      throw error;
    }
    const slot = this.addSlot(next, spec, extras.view);
    const shouldActivate = input.activateTab !== false || this.activeId === null;
    if (shouldActivate) this.activeId = slot.tabId;
    this.recordRecent(spec, input.recordRecent);
    this.writeMeta(slot, next.state);
    this.persistSessionState();
    this.emitTabs();
    this.emitTabState(slot);
    if (shouldActivate) this.emitLegacy(next.state);
    return { tab: this.summaryOf(slot), state: next.state };
  }

  focusTab(tabId: string): TabSummary {
    const slot = this.slots.get(tabId);
    if (slot === undefined) throw new TabNotFoundError(tabId);
    if (this.activeId !== tabId) {
      this.activeId = tabId;
      this.persistSessionState();
      this.emitTabs();
      this.emitTabState(slot);
      this.emitLegacy(slot.runtime.state);
    }
    return this.summaryOf(slot);
  }
  setTabView(tabId: string, view: WorkspaceViewState): TabSummary {
    const slot = this.slots.get(tabId);
    if (slot === undefined) throw new TabNotFoundError(tabId);
    slot.view = normalizeView(view);
    this.writeMeta(slot, slot.runtime.state);
    this.persistSessionState();
    this.emitTabs();
    return this.summaryOf(slot);
  }
  restoreDesktopSession(): Promise<number> {
    return restoreManagerSession(this, this.logger);
  }
  closeTab(tabId: string): { readonly closed: string; readonly activeTabId: string | null } {
    const slot = this.slots.get(tabId);
    if (slot === undefined) throw new TabNotFoundError(tabId);
    const wasActive = this.activeId === tabId;
    this.disposeSlot(tabId);
    if (wasActive) {
      const remaining = [...this.slots.keys()];
      this.activeId = remaining.length > 0 ? (remaining[remaining.length - 1] ?? null) : null;
    }
    const active = this.activeId === null ? null : (this.slots.get(this.activeId) ?? null);
    this.persistSessionState();
    this.emitTabs();
    if (active === null) {
      this.emitTabEvent({ kind: 'empty' });
      this.emitLegacy(null);
    } else if (wasActive) {
      this.emitTabState(active);
      this.emitLegacy(active.runtime.state);
    }
    return { closed: tabId, activeTabId: this.activeId };
  }

  /** 应用退出清理：**绝不写 desktop-session.json**（否则退出动作会清空下次要恢复的标签组）。 */
  close(): void {
    for (const tabId of [...this.slots.keys()]) this.disposeSlot(tabId);
    this.activeId = null;
    this.emitTabEvent({ kind: 'empty' });
    this.emitLegacy(null);
  }
  private summaryOf(slot: TabSlot): TabSummary {
    return summarizeTab({
      tabId: slot.tabId,
      spec: slot.spec,
      state: slot.runtime.state,
      active: slot.tabId === this.activeId,
      view: slot.view,
    });
  }
  private createRuntime(spec: NormalizedWorkspace): Promise<WorkspaceRuntime> {
    return createRuntime({
      root: spec.root,
      scope: spec.scope,
      configPath: spec.configPath,
      tsconfigPath: spec.tsconfigPath,
      includeTests: spec.includeTests,
      projectType: spec.projectType,
      pythonPaths: spec.pythonPaths,
      logger: this.logger,
    });
  }
  private addSlot(
    runtime: WorkspaceRuntime,
    spec: NormalizedWorkspace,
    view: WorkspaceViewState | null = null,
  ): TabSlot {
    const tabId = `tab-${randomUUID().slice(0, 8)}`;
    const slot: TabSlot = {
      tabId,
      runtime,
      spec,
      view,
      detach: () => {},
      lastMetaProposalId: runtime.state.activeProposal?.proposal.id ?? null,
    };
    slot.detach = runtime.onChange((state) => {
      this.onTabRuntimeState(slot, state);
    });
    this.slots.set(tabId, slot);
    if (this.activeId === null) this.activeId = tabId;
    if (this.watch) runtime.startWatching();
    return slot;
  }

  private disposeSlot(tabId: string): void {
    const slot = this.slots.get(tabId);
    if (slot === undefined) return;
    this.slots.delete(tabId);
    slot.detach();
    slot.runtime.stopWatching();
  }

  private onTabRuntimeState(slot: TabSlot, state: RuntimeState): void {
    const proposalId = state.activeProposal?.proposal.id ?? null;
    if (proposalId !== slot.lastMetaProposalId) {
      slot.lastMetaProposalId = proposalId;
      this.writeMeta(slot, state);
      this.persistSessionState();
      this.emitTabs();
    }
    this.emitTabState(slot);
    if (slot.tabId === this.activeId) this.emitLegacy(state);
  }

  private recordRecent(spec: NormalizedWorkspace, override: boolean | undefined): void {
    const want = override !== undefined ? override === true : this.recordRecentDefault;
    if (!want) return;
    try {
      recordRecentWorkspace(spec);
    } catch (error) {
      // 最近项目写失败不该让一次已经成功的切换回滚。
      this.logger.warn(`最近项目写入失败（已忽略）: ${String(error)}`);
    }
  }

  private writeMeta(slot: TabSlot, state: RuntimeState): void {
    writeWorkspaceMeta(workspaceMetaOf(slot.spec, state, new Date().toISOString(), slot.view));
  }

  private persistSessionState(): void {
    if (!this.persistSession) return;
    persistTabs({
      activeTabId: this.activeId,
      tabs: [...this.slots.values()].map((slot) => ({
        tabId: slot.tabId,
        spec: slot.spec,
        activeProposalId: slot.runtime.state.activeProposal?.proposal.id ?? null,
        view: slot.view,
      })),
    });
  }

  private emitTabs(): void {
    this.emitTabEvent({ kind: 'tabs', activeTabId: this.activeId, tabs: this.tabs() });
  }

  private emitTabState(slot: TabSlot): void {
    this.emitTabEvent({ kind: 'state', tabId: slot.tabId, state: slot.runtime.state });
  }

  private emitTabEvent(event: ManagerEvent): void {
    for (const listener of this.tabListeners) {
      try {
        listener(event);
      } catch (error) {
        this.logger.warn(`标签订阅者抛错（已忽略）: ${String(error)}`);
      }
    }
  }

  private emitLegacy(state: RuntimeState | null): void {
    for (const listener of this.legacyListeners) {
      try {
        listener(state);
      } catch (error) {
        this.logger.warn(`工作区订阅者抛错（已忽略）: ${String(error)}`);
      }
    }
  }
}
