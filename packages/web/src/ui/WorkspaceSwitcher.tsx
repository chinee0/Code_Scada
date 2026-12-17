/**
 * 欢迎选仓页 + 顶栏热切换浮窗共用的表单。
 *
 * 两处只差密度与主标题，字段与提交语义完全一致；把差异收在 `compact` 一个开关里，
 * 避免"欢迎页能选 Python、浮窗里却不能"这种双份实现漂移。
 */

import { useState } from 'react';
import type { FormEvent } from 'react';

import type {
  ApiRecentWorkspace,
  ApiState,
  ApiWorkspaceInfo,
  ApiWorkspaceSpec,
  ProjectType,
} from '../drivers/api-types';
import type { HostBridge } from '../drivers/host-bridge';
import type { WorkspaceOpenInput, WorkspaceOpenMode } from '../session/useScadaSession';
import { WorkspaceRecent } from './WorkspaceRecent';

interface OpenResult {
  readonly ok: boolean;
  readonly error?: string;
}

interface WorkspaceFormProps {
  readonly variant: 'welcome' | 'compact';
  readonly bridge: HostBridge;
  readonly workspace: ApiWorkspaceInfo | null;
  readonly onOpen: (input: WorkspaceOpenInput, mode: WorkspaceOpenMode) => Promise<OpenResult>;
  readonly readonly?: boolean | undefined;
  readonly onRemoveRecent?: ((root: string) => void) | undefined;
  readonly onClearRecent?: (() => void) | undefined;
}

interface TypeOption {
  readonly value: ProjectType;
  readonly label: string;
}

const TYPE_OPTIONS: readonly TypeOption[] = [
  { value: 'auto', label: 'Auto 自动' },
  { value: 'ts', label: 'TypeScript' },
  { value: 'python', label: 'Python' },
  { value: 'mixed', label: '混合仓' },
];

const COMPACT_TYPES: readonly TypeOption[] = [
  { value: 'auto', label: 'Auto' },
  { value: 'ts', label: 'TS' },
  { value: 'python', label: 'Python' },
  { value: 'mixed', label: 'Mixed' },
];

function splitScope(text: string): string[] {
  return text
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item !== '');
}



export function workspaceTypeShort(projectType: ProjectType): string {
  if (projectType === 'ts') return 'TS';
  if (projectType === 'python') return 'PY';
  if (projectType === 'mixed') return 'MIX';
  return 'Auto';
}

export function workspaceBadge(item: Pick<ApiWorkspaceSpec, 'projectType' | 'scope'>): string {
  const base = workspaceTypeShort(item.projectType);
  return item.scope.length === 0 ? base : `${base} · scope`;
}

/** 顶栏语言缩写：优先读实际采样语言；缺失时按项目类型与扩展名兜底。 */
export function workspaceLanguage(state: ApiState, active: ApiWorkspaceSpec | null): string {
  const sampled = state.sampling.languages ?? [];
  if (sampled.includes('ts') && sampled.includes('python')) return 'MIX';
  if (sampled.includes('python')) return 'PY';
  if (sampled.includes('ts')) return 'TS';

  const explicit = active?.projectType ?? 'auto';
  if (explicit !== 'auto') return workspaceTypeShort(explicit);
  let ts = 0;
  let py = 0;
  for (const file of state.snapshot.files) {
    if (file.path.endsWith('.py') || file.path.endsWith('.pyi')) py += 1;
    else if (/\.(ts|tsx|mts|cts|js|jsx|mjs|cjs)$/.test(file.path)) ts += 1;
  }
  if (ts > 0 && py > 0) return 'MIX';
  return py > ts ? 'PY' : 'TS';
}

export function WorkspaceWelcome(props: Omit<WorkspaceFormProps, 'variant'>) {
  return (
    <div className="welcome">
      <section className="welcome-card" aria-label="选择项目">
        <header className="welcome-head">
          <h1>Code SCADA</h1>
          <p>选择项目目录与类型</p>
        </header>
        <WorkspaceForm variant="welcome" {...props} />
      </section>
    </div>
  );
}

export function WorkspaceQuickSwitch(props: Omit<WorkspaceFormProps, 'variant'>) {
  return (
    <div className="workspace-popover" role="dialog" aria-label="切换项目">
      <div className="ws-popover-title">切换项目</div>
      <WorkspaceForm variant="compact" {...props} />
    </div>
  );
}

function WorkspaceForm({ variant, bridge, workspace, onOpen, readonly, onRemoveRecent, onClearRecent }: WorkspaceFormProps) {
  const compact = variant === 'compact';
  const active = workspace?.active ?? null;
  const [root, setRoot] = useState(active?.root ?? '');
  const [projectType, setProjectType] = useState<ProjectType>(active?.projectType ?? 'auto');
  const [scopeText, setScopeText] = useState(active?.scope.join(', ') ?? '');
  const [configPath, setConfigPath] = useState(active?.configPath ?? '');
  const [includeTests, setIncludeTests] = useState(active?.includeTests === true);
  const [showMore, setShowMore] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const recent = workspace?.recent ?? [];
  const types = compact ? COMPACT_TYPES : TYPE_OPTIONS;

  const open = async (
    input: WorkspaceOpenInput,
    mode: WorkspaceOpenMode = 'new_tab',
  ): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const result = await onOpen(input, mode);
      if (!result.ok) setError(result.error ?? '打开失败');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  };

  const submitWith = (mode: WorkspaceOpenMode): void => {
    const trimmed = root.trim();
    if (trimmed === '') {
      setError('请先选择或粘贴项目目录');
      return;
    }
    void open(
      {
        root: trimmed,
        projectType,
        scope: splitScope(scopeText),
        configPath: configPath.trim() === '' ? null : configPath.trim(),
        tsconfigPath: null,
        includeTests: includeTests ? true : null,
        restoreLastProposal: true,
      },
      mode,
    );
  };

  const submit = (event: FormEvent<HTMLFormElement>): void => {
    event.preventDefault();
    submitWith('new_tab');
  };

  const pickDirectory = async (): Promise<void> => {
    if (!bridge.canPickDirectory) return;
    try {
      const picked = await bridge.pickDirectory();
      if (picked !== null) setRoot(picked);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  };

  const reopenRecent = (item: ApiRecentWorkspace, mode: WorkspaceOpenMode = 'new_tab'): void => {
    void open(
      {
        root: item.root,
        projectType: item.projectType,
        scope: item.scope,
        configPath: item.configPath,
        tsconfigPath: item.tsconfigPath,
        includeTests: item.includeTests,
        restoreLastProposal: true,
      },
      mode,
    );
  };

  return (
    <form className={`ws-form${compact ? ' compact' : ''}`} onSubmit={submit}>
      <div className="ws-field">
        <label className="ws-label" htmlFor="ws-root">
          项目目录
        </label>
        <div className="ws-row">
          <input
            id="ws-root"
            className="ws-input mono"
            value={root}
            onChange={(event) => setRoot(event.target.value)}
            placeholder="例如 D:\projects\my-repo"
            autoComplete="off"
            spellCheck={false}
          />
          <button
            type="button"
            className="ws-pick"
            onClick={() => void pickDirectory()}
            disabled={!bridge.canPickDirectory || busy}
            title={
              bridge.canPickDirectory
                ? '打开系统文件夹选择器'
                : '桌面端支持系统文件夹弹窗，浏览器模式请直接粘贴本地目录路径'
            }
          >
            选择文件夹…
          </button>
        </div>
      </div>

      <div className="ws-field">
        <span className="ws-label">项目类型</span>
        <div className="ws-segments" role="group" aria-label="项目类型">
          {types.map((option) => (
            <button
              key={option.value}
              type="button"
              className={projectType === option.value ? 'active' : ''}
              onClick={() => setProjectType(option.value)}
            >
              {option.label}
            </button>
          ))}
        </div>
      </div>

      <div className="ws-field">
        <label className="ws-label" htmlFor="ws-scope">
          Scope 子树
        </label>
        <input
          id="ws-scope"
          className="ws-input mono"
          value={scopeText}
          onChange={(event) => setScopeText(event.target.value)}
          placeholder="可选，如 src/features/sample（逗号分隔）"
          autoComplete="off"
          spellCheck={false}
        />
      </div>

      {compact ? null : (
        <div className="ws-more-block">
          <button type="button" className="ws-more" onClick={() => setShowMore((value) => !value)}>
            {showMore ? '收起选项' : '更多选项'}
          </button>
          {showMore ? (
            <div className="ws-advanced">
              <label className="ws-label" htmlFor="ws-config">
                scada.yaml 路径
              </label>
              <input
                id="ws-config"
                className="ws-input mono"
                value={configPath}
                onChange={(event) => setConfigPath(event.target.value)}
                placeholder="可选，默认读取 <root>/scada.yaml"
                autoComplete="off"
                spellCheck={false}
              />
              <label className="ws-check">
                <input
                  type="checkbox"
                  checked={includeTests}
                  onChange={(event) => setIncludeTests(event.target.checked)}
                />
                包含测试文件
              </label>
            </div>
          ) : null}
        </div>
      )}

      <div className="ws-actions">
        {compact ? (
          <>
            <button
              type="button"
              className="ws-secondary"
              disabled={busy}
              onClick={() => submitWith('current')}
            >
              当前标签切换
            </button>
            <button
              type="button"
              className="ws-secondary"
              disabled={busy}
              onClick={() => submitWith('new_tab')}
            >
              新标签打开
            </button>
            <button
              type="button"
              className="ws-secondary"
              disabled={busy}
              onClick={() => submitWith('new_window')}
            >
              新窗口打开
            </button>
          </>
        ) : (
          <>
            <button type="submit" className="ws-primary" disabled={busy}>
              {busy ? '正在扫描…' : '打开项目'}
            </button>
            <button
              type="button"
              className="ws-secondary"
              disabled={busy}
              onClick={() => submitWith('new_window')}
            >
              新窗口打开
            </button>
          </>
        )}
      </div>
      {error === null ? null : <div className="ws-error">{error}</div>}

      <WorkspaceRecent
        recent={recent}
        compact={compact}
        busy={busy}
        readonly={readonly === true}
        badgeOf={workspaceBadge}
        onReopen={(item, mode) => reopenRecent(item, mode)}
        onRemoveRecent={onRemoveRecent}
        onClearRecent={onClearRecent}
      />
    </form>
  );
}
