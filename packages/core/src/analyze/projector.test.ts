import { describe, expect, it } from 'vitest';

import { projectLayers, resolveConfig, ROOT_LAYER, SCHEMA_VERSION, UNLAYERED } from '../index.js';
import type { Snapshot } from '../index.js';

function snapshot(
  paths: readonly string[],
  edges: ReadonlyArray<readonly [string, string, boolean]> = [],
): Snapshot {
  return {
    schemaVersion: SCHEMA_VERSION,
    root: '',
    files: paths.map((path) => ({ path, loc: 5, topLevelDecls: [] })),
    edges: edges.map(([from, to, typeOnly]) => ({
      from,
      to,
      type: 'imports' as const,
      typeOnly,
      line: 1,
      targetKind: 'internal' as const,
      confidence: 'certain' as const,
    })),
  };
}

describe('LayerProjector · 零配置推导', () => {
  it('单顶层目录且有多于一个二级目录时，取两级作为层', () => {
    const projection = projectLayers(
      snapshot([
        'packages/core/src/index.ts',
        'packages/cli/src/index.ts',
        'packages/web/src/index.ts',
        'packages/README.md',
      ]),
      null,
    );
    expect(projection.names).toEqual([
      'packages',
      'packages/cli',
      'packages/core',
      'packages/web',
    ]);
    expect(projection.fileLayer['packages/README.md']).toBe('packages');
  });

  it('单顶层目录但没有二级目录时，顶层目录本身就是层', () => {
    const projection = projectLayers(snapshot(['src/a.ts', 'src/b.ts']), null);
    expect(projection.names).toEqual(['src']);
  });

  it('多个顶层目录时各成一层', () => {
    const projection = projectLayers(snapshot(['alpha/a.ts', 'beta/b.ts']), null);
    expect(projection.names).toEqual(['alpha', 'beta']);
  });

  it('根目录散文件归 _root，且不影响下钻判定', () => {
    const projection = projectLayers(snapshot(['README.md', 'src/a.ts']), null);
    expect(projection.fileLayer['README.md']).toBe(ROOT_LAYER);
    expect(projection.fileLayer['src/a.ts']).toBe('src');
  });

  it('零配置永不产生 _unlayered', () => {
    const projection = projectLayers(snapshot(['x/y/z.ts']), null);
    expect(projection.names).not.toContain(UNLAYERED);
  });
});

describe('LayerProjector · 配置模式', () => {
  const config = resolveConfig({
    layers: {
      ui: ['src/ui/'],
      session: ['src/session/'],
      deep: ['src/'],
      deeper: ['src/deep/'],
    },
    steadyState: { enabled: false },
  });

  it('按最长目录前缀匹配', () => {
    const projection = projectLayers(
      snapshot(['src/deep/a.ts', 'src/ui/b.ts', 'src/other/c.ts']),
      config,
    );
    expect(projection.fileLayer['src/deep/a.ts']).toBe('deeper');
    expect(projection.fileLayer['src/ui/b.ts']).toBe('ui');
  });

  it('未命中任何层的内部文件归 _unlayered', () => {
    const narrow = resolveConfig({
      layers: { ui: ['src/ui/'] },
      steadyState: { enabled: false },
    });
    const projection = projectLayers(snapshot(['src/ui/a.ts', 'src/other/b.ts']), narrow);
    expect(projection.fileLayer['src/other/b.ts']).toBe(UNLAYERED);
    expect(projection.names).toContain(UNLAYERED);
  });

  it('前缀写成不带斜杠也生效', () => {
    const loose = resolveConfig({ layers: { core: ['src/core'] }, steadyState: { enabled: false } });
    const projection = projectLayers(snapshot(['src/core/a.ts']), loose);
    expect(projection.fileLayer['src/core/a.ts']).toBe('core');
  });
});

describe('LayerProjector · 层间聚合', () => {
  it('按 (from,to) 聚合并区分 runtime / typeOnly', () => {
    const config = resolveConfig({
      layers: { ui: ['src/ui/'], core: ['src/core/'] },
      steadyState: { enabled: false },
    });
    const projection = projectLayers(
      snapshot(
        ['src/ui/a.ts', 'src/ui/b.ts', 'src/core/c.ts'],
        [
          ['src/ui/a.ts', 'src/core/c.ts', false],
          ['src/ui/b.ts', 'src/core/c.ts', true],
          ['src/ui/a.ts', 'src/ui/b.ts', false],
        ],
      ),
      config,
    );
    expect(projection.layerEdges).toEqual([
      { from: 'ui', to: 'core', total: 2, runtime: 1, typeOnly: 1 },
      { from: 'ui', to: 'ui', total: 1, runtime: 1, typeOnly: 0 },
    ]);
  });

  it('maybe 边不计入层间聚合（避免 L1 显示假数字）', () => {
    const config = resolveConfig({
      layers: { ui: ['src/ui/'], core: ['src/core/'] },
      steadyState: { enabled: false },
    });
    const base = snapshot(['src/ui/a.ts']);
    const withMaybe: Snapshot = {
      schemaVersion: SCHEMA_VERSION,
      root: '',
      files: base.files,
      edges: [
        {
          from: 'src/ui/a.ts',
          to: 'src/core/missing.ts',
          type: 'imports',
          typeOnly: false,
          line: 3,
          targetKind: 'internal',
          confidence: 'maybe',
        },
      ],
    };
    expect(projectLayers(withMaybe, config).layerEdges).toEqual([]);
  });
});
