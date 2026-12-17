import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { findGitRoot } from '../drivers/git/repo.js';
import { journalFile, scadaDir, warnIfScadaNotIgnored } from '../drivers/store/scada-dir.js';
import { cacheFile } from '../drivers/store/snapshot-cache.js';
import { JournalError, readJournalEntries } from '../drivers/store/journal.js';
import { startWatcher } from '../drivers/watcher/watcher.js';
import { DEFAULT_SAMPLING } from '../shared/sampling.js';
import { silentLogger } from '../shared/log.js';
import { readGitToken } from './baseline-sync.js';
import { computeRefDiff } from './snapshot-loader.js';
import { WorkspaceRuntime } from './workspace-session.js';

let root = '';

function seed(): void {
  mkdirSync(join(root, 'src'), { recursive: true });
  writeFileSync(join(root, 'src', 'a.ts'), 'export const a = 1;\n');
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'scada-runtime-'));
});

afterEach(() => {
  rmSync(scadaDir(root), { recursive: true, force: true });
  rmSync(root, { recursive: true, force: true });
});

describe('运行期 · 非 Git 目录的基线语义', () => {
  it('基线取启动时刻快照，初始异变为空', () => {
    seed();
    const runtime = WorkspaceRuntime.create({ root, logger: silentLogger });

    expect(runtime.state.git.isRepository).toBe(false);
    expect(runtime.state.baseline.label).toEqual({ kind: 'workspace' });
    expect(runtime.state.baseline.sha).toBeNull();
    expect(runtime.state.snapshot.files.map((file) => file.path)).toEqual(['src/a.ts']);
    expect(runtime.state.delta.summary).toBe('无结构变化');
  });

  it('applyChanges 后异变累积到基线之外', () => {
    seed();
    const runtime = WorkspaceRuntime.create({ root, logger: silentLogger });

    runtime.applyChanges(
      new Map([['src/b.ts', 'export function handler(): void {}\nexport const k = 1;\n']]),
    );

    const state = runtime.state;
    expect(state.delta.files.added).toEqual(['src/b.ts']);
    expect(state.delta.declsAdded.map((decl) => decl.name).sort()).toEqual(['handler', 'k']);
    expect(state.delta.summary).toContain('新增 1 个文件');
  });

  it('删除文件同样体现在异变里', () => {
    seed();
    const runtime = WorkspaceRuntime.create({ root, logger: silentLogger });
    runtime.applyChanges(new Map([['src/a.ts', null]]));
    expect(runtime.state.delta.files.removed).toEqual(['src/a.ts']);
    expect(runtime.state.snapshot.files).toHaveLength(0);
  });

  it('resetBaseline 之后异变清零', () => {
    seed();
    const runtime = WorkspaceRuntime.create({ root, logger: silentLogger });
    runtime.applyChanges(new Map([['src/b.ts', 'export const b = 2;\n']]));
    expect(runtime.state.delta.summary).not.toBe('无结构变化');

    runtime.resetBaseline();
    expect(runtime.state.delta.summary).toBe('无结构变化');
    expect(runtime.state.snapshot.files).toHaveLength(2);
  });

  it('被采样规则排除的路径即使上报也不进快照', () => {
    seed();
    const runtime = WorkspaceRuntime.create({ root, logger: silentLogger });
    runtime.applyChanges(new Map([['node_modules/pkg/x.ts', 'export const x = 1;\n']]));
    expect(runtime.state.snapshot.files.map((file) => file.path)).toEqual(['src/a.ts']);
  });

  it('.test.ts 默认不计入，--include-tests 才计入', () => {
    seed();
    writeFileSync(join(root, 'src', 'a.test.ts'), 'export const t = 1;\n');

    const without = WorkspaceRuntime.create({ root, logger: silentLogger });
    expect(without.state.snapshot.files.map((file) => file.path)).toEqual(['src/a.ts']);

    const withTests = WorkspaceRuntime.create({ root, logger: silentLogger, includeTests: true });
    expect(withTests.state.snapshot.files.map((file) => file.path)).toEqual([
      'src/a.test.ts',
      'src/a.ts',
    ]);
  });
});

describe('运行期 · 有 Git 时基线是 HEAD', () => {
  it('未提交的工作区改动相对于 HEAD 成为异变', () => {
    seed();
    const git = (args: readonly string[]): string =>
      execFileSync('git', [...args], { cwd: root, encoding: 'utf8' });
    git(['init', '-q']);
    writeFileSync(join(root, '.gitignore'), '.scada/\n');
    git(['add', '-A']);
    git(['-c', 'user.name=t', '-c', 'user.email=t@e', 'commit', '-q', '-m', 'v1']);

    // 提交之后再改一处，让它成为"相对基线"的异变
    writeFileSync(join(root, 'src', 'a.ts'), 'export const a = 1;\nexport const b = 2;\n');

    const runtime = WorkspaceRuntime.create({ root, logger: silentLogger });
    const state = runtime.state;

    expect(state.git.isRepository).toBe(true);
    expect(state.baseline.label.kind).toBe('git');
    expect(state.baseline.sha).toMatch(/^[0-9a-f]{40}$/);
    expect(state.delta.declsAdded.map((decl) => decl.name)).toEqual(['b']);
    expect(state.delta.files.changed).toEqual(['src/a.ts']);
  });

  it('读 HEAD 快照会写 .scada/cache 且不被 git 看到', () => {
    seed();
    const git = (args: readonly string[]): string =>
      execFileSync('git', [...args], { cwd: root, encoding: 'utf8' });
    git(['init', '-q']);
    writeFileSync(join(root, '.gitignore'), '.scada/\n');
    git(['add', '-A']);
    git(['-c', 'user.name=t', '-c', 'user.email=t@e', 'commit', '-q', '-m', 'v1']);

    const runtime = WorkspaceRuntime.create({ root, logger: silentLogger });
    const sha = runtime.state.baseline.sha;
    expect(sha).not.toBeNull();
    expect(existsSync(cacheFile(root, String(sha)))).toBe(true);
    // 运行态落在用户缓存目录，目标仓库零写入
    expect(existsSync(join(root, '.scada'))).toBe(false);
    expect(git(['status', '--porcelain']).trim()).toBe('');
  });
});

describe('运行期 · commit 后基线自动推进', () => {
  const makeGit = (): ((args: readonly string[]) => string) => {
    seed();
    const git = (args: readonly string[]): string =>
      execFileSync('git', [...args], { cwd: root, encoding: 'utf8' });
    git(['init', '-q']);
    writeFileSync(join(root, '.gitignore'), '.scada/\n');
    git(['add', '-A']);
    git(['-c', 'user.name=t', '-c', 'user.email=t@e', 'commit', '-q', '-m', 'v1']);
    return git;
  };

  it('dev 挂着期间 git commit，基线切到新 HEAD 且异变归零', () => {
    const git = makeGit();
    const runtime = WorkspaceRuntime.create({ root, logger: silentLogger });

    const firstHead = runtime.state.git.head;
    expect(firstHead).not.toBeNull();
    expect(runtime.state.baseline.sha).toBe(firstHead);
    expect(runtime.state.delta.summary).toBe('无结构变化');

    writeFileSync(join(root, 'src', 'b.ts'), 'export const b = 2;\n');
    const applied = runtime.applyChanges(new Map([['src/b.ts', 'export const b = 2;\n']]));
    expect(applied.delta.files.added).toEqual(['src/b.ts']);

    git(['add', '-A']);
    git(['-c', 'user.name=t', '-c', 'user.email=t@e', 'commit', '-q', '-m', 'v2']);

    const state = runtime.checkGitHead();
    expect(state.git.head).not.toBe(firstHead);
    expect(state.baseline.label.kind).toBe('git');
    expect(state.baseline.sha).toBe(state.git.head);
    expect(state.delta.summary).toBe('无结构变化');
  });

  it('reportIntent 之前也会对齐 HEAD（base 记的是新 sha）', () => {
    const git = makeGit();
    const runtime = WorkspaceRuntime.create({ root, logger: silentLogger });

    writeFileSync(join(root, 'src', 'c.ts'), 'export const c = 3;\n');
    git(['add', '-A']);
    git(['-c', 'user.name=t', '-c', 'user.email=t@e', 'commit', '-q', '-m', 'v2']);

    const entry = runtime.reportIntent({ feature: 'commit 之后上报', measures: '无' });
    expect(entry.base).toEqual({ kind: 'git', ref: runtime.state.git.head });
    expect(runtime.state.delta.summary).toBe('无结构变化');
  });
});

describe('版本轴 · includeGraph', () => {
  it('head 侧附带快照/投影/告警，base 侧不附带', () => {
    seed();
    const git = (args: readonly string[]): string =>
      execFileSync('git', [...args], { cwd: root, encoding: 'utf8' });
    git(['init', '-q']);
    writeFileSync(join(root, '.gitignore'), '.scada/\n');
    git(['add', '-A']);
    git(['-c', 'user.name=t', '-c', 'user.email=t@e', 'commit', '-q', '-m', 'v1']);
    writeFileSync(join(root, 'src', 'b.ts'), 'export const b = 2;\n');
    git(['add', '-A']);
    git(['-c', 'user.name=t', '-c', 'user.email=t@e', 'commit', '-q', '-m', 'v2']);

    const runtime = WorkspaceRuntime.create({ root, logger: silentLogger });
    const result = computeRefDiff({
      runtime,
      baseRef: 'HEAD~1',
      headRef: 'HEAD',
      logger: silentLogger,
      includeGraph: true,
    });

    expect(result.head.snapshot?.files.map((file) => file.path)).toEqual(['src/a.ts', 'src/b.ts']);
    expect(result.head.projection?.names.length).toBeGreaterThan(0);
    expect(Array.isArray(result.head.alerts)).toBe(true);
    expect(result.base.snapshot).toBeUndefined();
    expect(result.delta.files.added).toEqual(['src/b.ts']);
  });
});

describe('运行期 · 意图通道', () => {
  it('reportIntent 把当刻异变绑进同一条记录并落盘', () => {
    seed();
    const runtime = WorkspaceRuntime.create({ root, logger: silentLogger });
    runtime.applyChanges(new Map([['src/b.ts', 'export const b = 2;\n']]));

    const entry = runtime.reportIntent({
      feature: '加入 b 常量',
      measures: '新增 src/b.ts',
      actor: 'vitest',
      notes: '手工验证',
    });

    expect(entry.feature).toBe('加入 b 常量');
    expect(entry.actor).toBe('vitest');
    expect(entry.notes).toBe('手工验证');
    expect(entry.delta.files.added).toEqual(['src/b.ts']);
    expect(entry.base).toEqual({ kind: 'workspace' });

    const stored = readJournalEntries(root);
    expect(stored).toHaveLength(1);
    expect(stored[0]?.feature).toBe('加入 b 常量');
    expect(stored[0]?.delta.summary).toContain('新增 1 个文件');
    expect(readFileSync(journalFile(root), 'utf8').trim().split('\n')).toHaveLength(1);
    expect(existsSync(join(root, '.scada'))).toBe(false);
  });

  it('空 feature / 空 measures 被拒绝', () => {
    seed();
    const runtime = WorkspaceRuntime.create({ root, logger: silentLogger });
    expect(() => runtime.reportIntent({ feature: '  ', measures: 'x' })).toThrow(JournalError);
    expect(() => runtime.reportIntent({ feature: 'x', measures: '' })).toThrow(JournalError);
    expect(() => runtime.reportIntent(null)).toThrow(JournalError);
  });
});

describe('运行期 · 子树聚焦与诊断', () => {
  let dir = '';

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'scada-scope-rt-'));
    // .git 让 findUpTsconfig 停在本仓根，不去外面捡别人的 tsconfig
    mkdirSync(join(dir, '.git'), { recursive: true });
    mkdirSync(join(dir, 'src', 'features', 'sample', 'core'), { recursive: true });
    mkdirSync(join(dir, 'src', 'other'), { recursive: true });
    writeFileSync(
      join(dir, 'tsconfig.json'),
      JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@/*': ['src/*'] } } }),
    );
    writeFileSync(join(dir, 'src', 'shared-base.ts'), 'export const base = 1;\n');
    writeFileSync(
      join(dir, 'src', 'features', 'sample', 'core', 'c.ts'),
      'export const c = 3;\n',
    );
    writeFileSync(
      join(dir, 'src', 'features', 'sample', 'core', 'a.ts'),
      "import { b } from './b';\nimport { c } from '@/features/sample/core/c';\nexport const a = b + c;\n",
    );
    writeFileSync(
      join(dir, 'src', 'features', 'sample', 'core', 'b.ts'),
      "import { base } from '@/shared-base';\nexport const b = base;\n",
    );
    writeFileSync(
      join(dir, 'src', 'other', 'unrelated.ts'),
      "import { base } from '@/shared-base';\nexport const u = base;\n",
    );
  });

  afterEach(() => {
    if (dir !== '') rmSync(scadaDir(dir), { recursive: true, force: true });
    if (dir !== '') rmSync(dir, { recursive: true, force: true });
  });

  it('--scope 只采样子树，但别名仍按仓根 tsconfig 解析', () => {
    const runtime = WorkspaceRuntime.create({ root: dir, logger: silentLogger, scope: ['src/features/sample'] });
    const paths = runtime.state.snapshot.files.map((file) => file.path).sort();
    expect(paths).toEqual([
      'src/features/sample/core/a.ts',
      'src/features/sample/core/b.ts',
      'src/features/sample/core/c.ts',
    ]);

    // ① 域内别名：@/features/sample/core/c → 采样根里的 core/c.ts（certain/internal）
    const aliasInScope = runtime.state.snapshot.edges.filter(
      (edge) => edge.from === 'src/features/sample/core/a.ts' && edge.to === 'src/features/sample/core/c.ts',
    );
    expect(aliasInScope).toHaveLength(1);
    expect(aliasInScope[0]?.confidence).toBe('certain');

    // ② 域外别名：@/shared-base 在仓内但没被采样 → maybe（不是 external，也不是断线）
    const aliasOutOfScope = runtime.state.snapshot.edges.filter(
      (edge) => edge.from === 'src/features/sample/core/b.ts' && edge.to.startsWith('src/shared-base'),
    );
    expect(aliasOutOfScope).toHaveLength(1);
    expect(aliasOutOfScope[0]?.targetKind).toBe('internal');
    expect(aliasOutOfScope[0]?.confidence).toBe('maybe');

    expect(runtime.state.diagnostics).toEqual([]);
  });

  it('没有 tsconfig 时，@/... 外部边会给出可操作诊断', () => {
    rmSync(join(dir, 'tsconfig.json'));
    const runtime = WorkspaceRuntime.create({ root: dir, logger: silentLogger });
    expect(runtime.state.diagnostics.join('')).toContain('tsconfig');
    expect(runtime.state.diagnostics.join('')).toContain('@/...');
  });
});

describe('运行期 · --root 位于仓库子目录', () => {
  let repoRoot = '';
  let sub = '';

  function gitIn(args: readonly string[]): void {
    execFileSync('git', [...args], { cwd: repoRoot, stdio: ['ignore', 'pipe', 'pipe'] });
  }

  beforeEach(() => {
    repoRoot = mkdtempSync(join(tmpdir(), 'scada-subrt-'));
    sub = join(repoRoot, 'apps', 'web');
    mkdirSync(join(sub, 'src'), { recursive: true });
    gitIn(['init', '-q']);
    gitIn(['config', 'user.email', 't@example.com']);
    gitIn(['config', 'user.name', 'tester']);
    writeFileSync(join(sub, 'src', 'a.ts'), 'export const a = 1;\n');
    writeFileSync(join(sub, 'src', 'b.ts'), 'export const b = 1;\n');
    gitIn(['add', '.']);
    gitIn(['commit', '-q', '-m', 'v1']);
    writeFileSync(join(sub, 'src', 'a.ts'), 'export const a = 2;\n');
    writeFileSync(join(sub, 'src', 'c.ts'), 'export const c = 3;\n');
    gitIn(['add', '.']);
    gitIn(['commit', '-q', '-m', 'v2']);
  });

  afterEach(() => {
    rmSync(scadaDir(repoRoot), { recursive: true, force: true });
    rmSync(repoRoot, { recursive: true, force: true });
  });

  it('基线取 HEAD 快照（非 0 文件），未提交修改只算 b.ts', () => {
    writeFileSync(join(sub, 'src', 'b.ts'), 'export const b = 1;\nexport const b2 = 2;\n');
    const runtime = WorkspaceRuntime.create({ root: sub, logger: silentLogger });

    expect(runtime.state.baseline.label.kind).toBe('git');
    expect(runtime.state.snapshot.files).toHaveLength(3);
    expect(runtime.state.delta.files.added).toEqual([]);
    expect(runtime.state.delta.files.changed).toEqual(['src/b.ts']);
  });

  it('computeDiff(HEAD~1..HEAD) 能检出 c.ts 新增', () => {
    const runtime = WorkspaceRuntime.create({ root: sub, logger: silentLogger });
    const diff = runtime.computeDiff({ baseRef: 'HEAD~1', headRef: 'HEAD' });
    expect(diff.delta.files.added).toEqual(['src/c.ts']);
    expect(diff.base.sha).not.toBeNull();
    expect(diff.head.sha).not.toBeNull();
  });

  it('配合 scope 时同样正常', () => {
    writeFileSync(join(sub, 'src', 'b.ts'), 'export const b = 1;\nexport const b3 = 3;\n');
    const runtime = WorkspaceRuntime.create({ root: sub, logger: silentLogger, scope: ['src'] });
    expect(runtime.state.snapshot.files).toHaveLength(3);
    expect(runtime.state.delta.files.changed).toEqual(['src/b.ts']);
  });

  it('readGitToken 能感知父级 .git 的新 commit', () => {
    const before = readGitToken(sub);
    expect(before).not.toBeNull();
    writeFileSync(join(sub, 'src', 'd.ts'), 'export const d = 1;\n');
    gitIn(['add', '.']);
    gitIn(['commit', '-q', '-m', 'v3']);
    expect(readGitToken(sub)).not.toBe(before);
  });

  it('watcher 在子目录下也能感知父级 .git 变化', async () => {
    let hits = 0;
    const handle = startWatcher({
      root: sub,
      sampling: DEFAULT_SAMPLING,
      logger: silentLogger,
      onChanges: () => undefined,
      onGitChange: () => {
        hits += 1;
      },
    });
    try {
      writeFileSync(join(sub, 'src', 'e.ts'), 'export const e = 1;\n');
      gitIn(['add', '.']);
      gitIn(['commit', '-q', '-m', 'v4']);
      const deadline = Date.now() + 8000;
      while (hits === 0 && Date.now() < deadline) {
        await new Promise((resolveWait) => setTimeout(resolveWait, 50));
      }
      expect(hits).toBeGreaterThan(0);
    } finally {
      handle.close();
    }
  });
});

describe('store · .gitignore 向上检查', () => {
  let repoRoot = '';
  let sub = '';

  beforeEach(() => {
    repoRoot = mkdtempSync(join(tmpdir(), 'scada-ignore-'));
    sub = join(repoRoot, 'apps', 'web');
    mkdirSync(sub, { recursive: true });
    mkdirSync(join(repoRoot, '.git'), { recursive: true });
  });

  afterEach(() => {
    rmSync(scadaDir(repoRoot), { recursive: true, force: true });
    rmSync(repoRoot, { recursive: true, force: true });
  });

  it('仓库根 .gitignore 写了 .scada/ 时，子目录不误报', () => {
    writeFileSync(join(repoRoot, '.gitignore'), 'node_modules/\n.scada/\n');
    const warns: string[] = [];
    warnIfScadaNotIgnored(sub, {
      info: () => undefined,
      warn: (message: string) => warns.push(message),
      error: () => undefined,
    } as never);
    expect(warns).toEqual([]);
  });

  it('任何一层都没写 .scada/ 时仍然提示', () => {
    writeFileSync(join(repoRoot, '.gitignore'), 'node_modules/\n');
    const warns: string[] = [];
    warnIfScadaNotIgnored(sub, {
      info: () => undefined,
      warn: (message: string) => warns.push(message),
      error: () => undefined,
    } as never);
    expect(warns).toHaveLength(1);
    expect(warns[0]).toContain('.scada/');
  });
});

describe('watch · 仓外显式 --config 单文件热重载', () => {
  it('原地改写 external-scada.yaml 触发 refresh；stopWatching 后不再触发', async () => {
    const repo = mkdtempSync(join(tmpdir(), 'scada-extcfg-repo-'));
    const configDir = mkdtempSync(join(tmpdir(), 'scada-extcfg-dir-'));
    const externalConfig = join(configDir, 'external-scada.yaml');
    mkdirSync(join(repo, 'src'), { recursive: true });
    writeFileSync(join(repo, 'src', 'a.ts'), 'export const a = 1;\nexport const b = 2;\n');
    writeFileSync(externalConfig, 'steadyState:\n  enabled: true\n  largeFileLoc: 400\n');
    const runtime = WorkspaceRuntime.create({ root: repo, configPath: externalConfig, logger: silentLogger });
    try {
      expect(runtime.state.alerts.filter((alert) => alert.rule === 'largeFile')).toEqual([]);
      runtime.startWatching();
      writeFileSync(externalConfig, 'steadyState:\n  enabled: true\n  largeFileLoc: 1\n');
      const deadline = Date.now() + 5000;
      while (
        runtime.state.alerts.filter((alert) => alert.rule === 'largeFile').length === 0 &&
        Date.now() < deadline
      ) {
        await new Promise<void>((resolveWait) => setTimeout(resolveWait, 30));
      }
      expect(runtime.state.alerts.some((alert) => alert.rule === 'largeFile')).toBe(true);
      runtime.stopWatching();
      const alertsAfterStop = runtime.state.alerts;
      writeFileSync(externalConfig, 'steadyState:\n  enabled: false\n');
      await new Promise<void>((resolveWait) => setTimeout(resolveWait, 350));
      expect(runtime.state.alerts).toEqual(alertsAfterStop);
    } finally {
      runtime.stopWatching();
      rmSync(repo, { recursive: true, force: true });
      rmSync(configDir, { recursive: true, force: true });
    }
  });
});
