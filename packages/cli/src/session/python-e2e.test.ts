import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { createRuntime } from './runtime-factory.js';
import { WorkspaceManager, WorkspaceSwitchError } from './workspace-manager.js';
import { silentLogger } from '../shared/log.js';
import { samplingFingerprint } from '../shared/sampling.js';

const roots: string[] = [];
let previousStateDir: string | undefined;
let stateDir = '';

beforeEach(() => {
  previousStateDir = process.env['CODE_SCADA_STATE_DIR'];
  stateDir = mkdtempSync(join(tmpdir(), 'scada-cli-state-'));
  process.env['CODE_SCADA_STATE_DIR'] = stateDir;
});

afterEach(() => {
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
  rmSync(stateDir, { recursive: true, force: true });
  if (previousStateDir === undefined) delete process.env['CODE_SCADA_STATE_DIR'];
  else process.env['CODE_SCADA_STATE_DIR'] = previousStateDir;
});

function repo(prefix: string): string {
  const root = mkdtempSync(join(tmpdir(), prefix));
  roots.push(root);
  return root;
}

function write(root: string, rel: string, text: string): void {
  const target = join(root, rel);
  mkdirSync(dirname(target), { recursive: true });
  writeFileSync(target, text);
}

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', [...args], { cwd, encoding: 'utf8' });
}

describe('Python P2 · 懒加载隔离', () => {
  it('纯 TS 仓在独立 Node 子进程里扫描完成，且未加载 Python WASM', () => {
    const root = repo('scada-ts-lazy-');
    write(root, 'package.json', '{"name":"lazy-ts"}\n');
    write(root, 'src/a.ts', 'export const a = 1;\n');

    const dist = join(process.cwd(), 'packages', 'cli', 'dist');
    const factory = join(dist, 'session', 'runtime-factory.js');
    const treeSitter = join(dist, 'drivers', 'python', 'tree-sitter.js');
    const script = `import { createRuntime } from ${JSON.stringify(`file:///${factory.replace(/\\/g, '/')}`)};
import { isPythonAdapterLoaded } from ${JSON.stringify(`file:///${treeSitter.replace(/\\/g, '/')}`)};
const logger = { info(){}, warn(){}, error(){} };
const runtime = await createRuntime({ root: ${JSON.stringify(root)}, logger });
console.log(JSON.stringify({ files: runtime.state.snapshot.files.map((file) => file.path), languages: runtime.state.sampling.languages, loaded: isPythonAdapterLoaded() }));`;
    const stdout = execFileSync(process.execPath, ['--input-type=module', '-e', script], {
      encoding: 'utf8',
      cwd: process.cwd(),
    });
    const result = JSON.parse(stdout.trim()) as {
      files: string[];
      languages: string[];
      loaded: boolean;
    };
    expect(result.files).toEqual(['src/a.ts']);
    expect(result.languages).toEqual(['ts']);
    expect(result.loaded).toBe(false);
  });
});

describe('Python P2 · 混合语言与指纹', () => {
  it('auto 双采，--lang 精确裁剪，三份指纹互不相同', async () => {
    const root = repo('scada-mixed-');
    write(root, 'package.json', '{"name":"mixed"}\n');
    write(root, 'pyproject.toml', '[tool.setuptools.packages.find]\nwhere = ["src"]\n');
    write(root, 'src/a.ts', 'export const a = 1;\n');
    write(root, 'src/b.py', 'b = 1\n');

    const auto = await createRuntime({ root, logger: silentLogger });
    expect(auto.state.sampling.languages).toEqual(['ts', 'python']);
    expect(auto.state.snapshot.files.map((file) => file.path).sort()).toEqual([
      'src/a.ts',
      'src/b.py',
    ]);

    const py = await createRuntime({ root, logger: silentLogger, lang: ['python'] });
    expect(py.state.snapshot.files.map((file) => file.path)).toEqual(['src/b.py']);
    const ts = await createRuntime({ root, logger: silentLogger, lang: ['ts'] });
    expect(ts.state.snapshot.files.map((file) => file.path)).toEqual(['src/a.ts']);

    const prints = new Set([
      samplingFingerprint(auto.state.sampling),
      samplingFingerprint(py.state.sampling),
      samplingFingerprint(ts.state.sampling),
    ]);
    expect(prints.size).toBe(3);
  });
});

describe('Python P2 · 源码根诊断', () => {
  it('未配源码根时提示，--python-path backend 后诊断归零且边转为 internal', async () => {
    const root = repo('scada-py-path-');
    write(root, 'backend/pkg/mod.py', 'value = 1\n');
    write(root, 'app/main.py', 'from pkg.mod import value\n');

    const before = await createRuntime({ root, logger: silentLogger });
    expect(before.state.diagnostics.join('\n')).toContain('python-path');
    expect(
      before.state.snapshot.edges.some(
        (edge) => edge.from === 'app/main.py' && edge.targetKind === 'external',
      ),
    ).toBe(true);

    const after = await createRuntime({
      root,
      logger: silentLogger,
      pythonPaths: ['backend'],
    });
    expect(after.state.diagnostics).toEqual([]);
    expect(
      after.state.snapshot.edges.find((edge) => edge.from === 'app/main.py'),
    ).toMatchObject({ to: 'backend/pkg/mod.py', targetKind: 'internal', confidence: 'certain' });
  });
});

describe('Python P2 · Git 双 commit 历史', () => {
  it('diff HEAD~1 HEAD 解析 Python 边，工作区保持干净', async () => {
    const root = repo('scada-py-git-');
    write(root, 'pyproject.toml', '[tool.setuptools.packages.find]\nwhere = ["src"]\n');
    write(root, 'scada.yaml', "layers:\n  app: ['src/app/']\n");
    write(root, 'src/app/base.py', 'VALUE = 1\n');
    write(root, 'src/app/a.py', 'VALUE = 1\n');
    git(root, ['init', '-q']);
    git(root, ['config', 'user.name', 'test']);
    git(root, ['config', 'user.email', 'test@example.com']);
    git(root, ['add', '-A']);
    git(root, ['commit', '-q', '-m', 'v1']);

    write(
      root,
      'src/app/a.py',
      'from . import b\nfrom typing import TYPE_CHECKING\nif TYPE_CHECKING:\n    from .types import T\ndef load():\n    from .lazy import L\n    return L\nVALUE = b.VALUE\n',
    );
    write(root, 'src/app/b.py', 'VALUE = 2\n');
    write(root, 'src/app/types.py', 'T = int\n');
    write(root, 'src/app/lazy.py', 'L = 1\n');
    git(root, ['add', '-A']);
    git(root, ['commit', '-q', '-m', 'v2']);

    const runtime = await createRuntime({ root, logger: silentLogger });
    const before = git(root, ['status', '--porcelain']);
    const diff = runtime.computeDiff({ baseRef: 'HEAD~1', headRef: 'HEAD' });
    const after = git(root, ['status', '--porcelain']);

    expect(before).toBe(after);
    expect(
      diff.delta.edgesAdded.some(
        (edge) => edge.from === 'src/app/a.py' && edge.to === 'src/app/b.py',
      ),
    ).toBe(true);
    expect(
      diff.delta.edgesAdded.some(
        (edge) => edge.from === 'src/app/a.py' && edge.to === 'src/app/lazy.py',
      ),
    ).toBe(true);
  });
});

describe('Python P2 · 桌面热切换', () => {
  it('TS → Python → 混合仓真实切换，非法目录保留当前仓', async () => {
    const tsRepo = repo('scada-switch-ts-');
    write(tsRepo, 'package.json', '{"name":"ts"}\n');
    write(tsRepo, 'src/a.ts', 'export const a = 1;\n');

    const pyRepo = repo('scada-switch-py-');
    write(pyRepo, 'pyproject.toml', '[tool.setuptools]\n');
    write(
      pyRepo,
      'scada.yaml',
      "layers:\n  ui: ['src/ui/']\n  session: ['src/session/']\nrules:\n  forbidden:\n    - { from: ui, to: [session] }\n",
    );
    write(
      pyRepo,
      'src/ui/a.py',
      'def load():\n    from src.session.s import S\n    return S\n',
    );
    write(pyRepo, 'src/session/s.py', 'S = 1\n');

    const mixed = repo('scada-switch-mixed-');
    write(mixed, 'package.json', '{"name":"mixed"}\n');
    write(mixed, 'src/a.ts', 'export const a = 1;\n');
    write(mixed, 'src/b.py', 'b = 1\n');

    const manager = WorkspaceManager.create({ logger: silentLogger });
    try {
      const ts = await manager.open({ root: tsRepo, projectType: 'ts' });
      expect(ts.snapshot.files.map((file) => file.path)).toEqual(['src/a.ts']);

      const py = await manager.open({ root: pyRepo, projectType: 'python' });
      expect(py.snapshot.files.map((file) => file.path).sort()).toEqual([
        'src/session/s.py',
        'src/ui/a.py',
      ]);
      expect(py.alerts.some((alert) => alert.rule === 'crossLayerForbidden')).toBe(true);
      expect(py.diagnostics.join('\n')).not.toContain('v0.6');

      const both = await manager.open({ root: mixed, projectType: 'mixed' });
      expect(both.snapshot.files.map((file) => file.path).sort()).toEqual([
        'src/a.ts',
        'src/b.py',
      ]);

      await expect(
        manager.open({ root: join(root(), 'missing'), projectType: 'python' }),
      ).rejects.toThrow(WorkspaceSwitchError);
      expect(manager.current?.root).toBe(mixed);
    } finally {
      manager.close();
    }
  });
});

describe('Python P2.1 · 热重载与历史配置', () => {
  it('写入 pyproject 后 applyChanges 立即重建 Python 源码根并清掉诊断', async () => {
    const root = repo('scada-py-reload-');
    write(root, 'backend/pkg/mod.py', 'value = 1\n');
    write(root, 'app/main.py', 'from pkg.mod import value\n');

    const runtime = await createRuntime({ root, logger: silentLogger });
    expect(
      runtime.state.snapshot.edges.find((edge) => edge.from === 'app/main.py')?.targetKind,
    ).toBe('external');
    expect(runtime.state.diagnostics.join('\n')).toContain('python-path');

    const pyproject = '[tool.setuptools.packages.find]\nwhere = ["backend"]\n';
    write(root, 'pyproject.toml', pyproject);
    const next = runtime.applyChanges(new Map([['pyproject.toml', pyproject]]));

    expect(
      next.snapshot.edges.find((edge) => edge.from === 'app/main.py'),
    ).toMatchObject({ to: 'backend/pkg/mod.py', targetKind: 'internal', confidence: 'certain' });
    expect(next.diagnostics).toEqual([]);
  });

  it('scada.yaml 的 python.sourceRoots 同时作用于基线与工作区，不产生假异变', async () => {
    const root = repo('scada-py-baseline-');
    write(
      root,
      'scada.yaml',
      "python:\n  sourceRoots: ['backend']\n",
    );
    write(root, 'backend/pkg/mod.py', 'value = 1\n');
    write(root, 'app/main.py', 'from pkg.mod import value\n');
    git(root, ['init', '-q']);
    git(root, ['config', 'user.name', 'test']);
    git(root, ['config', 'user.email', 'test@example.com']);
    git(root, ['add', '-A']);
    git(root, ['commit', '-q', '-m', 'v1']);

    const runtime = await createRuntime({ root, logger: silentLogger });
    expect(runtime.state.delta.files.added).toEqual([]);
    expect(runtime.state.delta.files.changed).toEqual([]);
    expect(runtime.state.delta.edgesAdded).toEqual([]);
  });

  it('--python-path 改变历史缓存指纹，不复用旧 external 快照', async () => {
    const root = repo('scada-py-cache-');
    write(root, 'backend/pkg/mod.py', 'value = 1\n');
    write(root, 'app/main.py', 'from pkg.mod import value\n');
    git(root, ['init', '-q']);
    git(root, ['config', 'user.name', 'test']);
    git(root, ['config', 'user.email', 'test@example.com']);
    git(root, ['add', '-A']);
    git(root, ['commit', '-q', '-m', 'v1']);

    const first = await createRuntime({ root, logger: silentLogger });
    const firstDiff = first.computeDiff({ baseRef: 'HEAD', headRef: 'HEAD', includeGraph: true });
    expect(
      firstDiff.head.snapshot?.edges.some(
        (edge) => edge.from === 'app/main.py' && edge.targetKind === 'external',
      ),
    ).toBe(true);

    const second = await createRuntime({
      root,
      logger: silentLogger,
      pythonPaths: ['backend'],
    });
    const secondDiff = second.computeDiff({ baseRef: 'HEAD', headRef: 'HEAD', includeGraph: true });
    expect(second.state.sampling.pythonPaths).toEqual(['backend']);
    expect(
      secondDiff.head.snapshot?.edges.some(
        (edge) =>
          edge.from === 'app/main.py' &&
          edge.to === 'backend/pkg/mod.py' &&
          edge.targetKind === 'internal' &&
          edge.confidence === 'certain',
      ),
    ).toBe(true);
  });
});

function root(): string {
  return repo('scada-invalid-');
}
