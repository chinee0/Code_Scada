import { describe, expect, it } from 'vitest';

import type { ApiAlert, ApiDelta, ApiState } from '../drivers/api-types';
import { buildAllFilesGraph } from './build-all';
import { buildFileGraph } from './build-l2';
import { buildLayerGraph } from './build-l1';

const EMPTY_DELTA: ApiDelta = {  base: { kind: 'workspace' },
  head: { kind: 'workspace' },
  summary: '无结构变化',
  files: { added: [], removed: [], changed: [], locSurges: [] },
  declsAdded: [],
  edgesAdded: [],
  alertsRaised: [],
};

/** 统一的图构建选项：测试里默认把 type-only 边也画出来，才能断言边集合。 */
const opts = (onlyChanged: boolean) => ({ onlyChanged, includeTypeOnly: true });

function fileIds(model: { nodes: readonly { id: string; kind: string }[] }): string[] {
  return model.nodes.filter((node) => node.kind === 'file').map((node) => node.id);
}

function containerIds(model: { nodes: readonly { id: string; kind: string }[] }): string[] {
  return model.nodes.filter((node) => node.kind !== 'file').map((node) => node.id);
}

function makeState(overrides: {
  readonly alerts?: readonly ApiAlert[];
  readonly added?: readonly string[];
  readonly changed?: readonly string[];
}): ApiState {
  const layouts: { name: string; files: string[] }[] = [
    { name: 'core', files: ['src/core/c.ts'] },
    { name: 'docs', files: ['src/docs/d.md.gen.ts'] },
    { name: 'ui', files: ['src/ui/a.ts', 'src/ui/b.ts'] },
  ];

  const fileLayer: Record<string, string> = {};
  for (const layer of layouts) {
    for (const path of layer.files) fileLayer[path] = layer.name;
  }

  const snapshotFiles = [
    { path: 'src/ui/a.ts', loc: 10 },
    { path: 'src/ui/b.ts', loc: 5 },
    { path: 'src/core/c.ts', loc: 3 },
    { path: 'src/docs/d.md.gen.ts', loc: 1 },
  ].map((file) => ({
    path: file.path,
    loc: file.loc,
    topLevelDecls: [{ kind: 'const', name: 'x', line: 1, exported: true }],
  }));

  return {
    localRoot: '/repo',
    editorScheme: 'vscode',
    observedAtMs: 0,
    git: { isRepository: true, head: 'a'.repeat(40), branch: 'main', remote: null, reason: null },
    configSource: null,
    sampling: { includeTests: false, exclude: [] },
    snapshot: {
      schemaVersion: 1,
      root: '',
      files: snapshotFiles,
      edges: [
        {
          from: 'src/ui/a.ts',
          to: 'src/core/c.ts',
          type: 'imports',
          typeOnly: false,
          line: 1,
          targetKind: 'internal',
          confidence: 'certain',
        },
        {
          from: 'src/ui/a.ts',
          to: 'src/ui/b.ts',
          type: 'imports',
          typeOnly: false,
          line: 2,
          targetKind: 'internal',
          confidence: 'certain',
        },
      ],
    },
    projection: {
      names: layouts.map((layer) => layer.name),
      fileLayer,
      layers: layouts.map((layer) => ({
        name: layer.name,
        files: layer.files,
        loc: 1,
        declCount: 1,
        edgeOut: 0,
        edgeIn: 0,
      })),
      layerEdges: [{ from: 'ui', to: 'core', total: 1, runtime: 1, typeOnly: 0 }],
    },
    alerts: overrides.alerts ?? [
      {
        rule: 'crossLayerForbidden',
        severity: 'red',
        from: 'src/ui/a.ts',
        to: 'src/core/c.ts',
        line: 1,
        layerFrom: 'ui',
        layerTo: 'core',
        message: 'ui 不得依赖 core',
      },
    ],
    delta: {
      ...EMPTY_DELTA,
      files: {
        ...EMPTY_DELTA.files,
        added: overrides.added ?? [],
        changed: overrides.changed ?? [],
      },
    },
    baseline: { label: { kind: 'git' as const, ref: 'a'.repeat(40) }, sha: 'a'.repeat(40) },
  };
}

describe('L1 层间态势', () => {
  it('每个层一个节点，按 id 升序', () => {
    const graph = buildLayerGraph(makeState({}), opts(false));
    expect(graph.level).toBe('L1');
    expect(graph.nodes.map((node) => node.id)).toEqual([
      'layer:core',
      'layer:docs',
      'layer:ui',
    ]);
  });

  it('跨层告警两端都点亮（运维要看到这条线两头都脏）', () => {
    const graph = buildLayerGraph(makeState({}), opts(false));
    const byId = new Map(graph.nodes.map((node) => [node.id, node]));
    expect(byId.get('layer:ui')?.signal).toBe('red');
    expect(byId.get('layer:core')?.signal).toBe('red');
    expect(byId.get('layer:docs')?.signal).toBe('normal');
  });

  it('新增用 added、修改用 changed（两种异变颜色不同）', () => {
    const addedState = makeState({ alerts: [], added: ['src/docs/d.md.gen.ts'] });
    expect(
      buildLayerGraph(addedState, opts(false)).nodes.find((node) => node.id === 'layer:docs')?.signal,
    ).toBe('added');

    const changedState = makeState({ alerts: [], changed: ['src/docs/d.md.gen.ts'] });
    expect(
      buildLayerGraph(changedState, opts(false)).nodes.find((node) => node.id === 'layer:docs')
        ?.signal,
    ).toBe('changed');
  });

  it('信号优先级：红 > 新增 > 黄', () => {
    const state = makeState({
      alerts: [
        {
          rule: 'largeFile',
          severity: 'amber',
          from: 'src/docs/d.md.gen.ts',
          to: null,
          line: null,
          layerFrom: 'docs',
          layerTo: null,
          message: '文件过大',
        },
      ],
      added: ['src/docs/d.md.gen.ts'],
    });
    const graph = buildLayerGraph(state, opts(false));
    expect(graph.nodes.find((node) => node.id === 'layer:docs')?.signal).toBe('added');
  });

  it('只有一层有信号时，仅看异变会过滤掉静默层与它的边', () => {
    const graph = buildLayerGraph(makeState({}), opts(true));
    expect(graph.nodes.map((node) => node.id)).toEqual(['layer:core', 'layer:ui']);
    // ui → core 的边两端都保留，所以还在
    expect(graph.edges).toHaveLength(1);
  });

  it('层间边按 id 升序且保留聚合计数', () => {
    const graph = buildLayerGraph(makeState({}), opts(false));
    expect(graph.edges.map((edge) => edge.id)).toEqual(['edge:ui->core']);
    expect(graph.edges[0]).toMatchObject({ total: 1, runtime: 1, typeOnly: 0 });
  });

  it('跨层红灯会把对应的聚合边点亮（这是首屏最要紧的一条线）', () => {
    const graph = buildLayerGraph(makeState({}), opts(false));
    const edge = graph.edges.find((item) => item.id === 'edge:ui->core');
    expect(edge?.signal).toBe('red');
    expect(edge?.label).toContain('红1');
  });

  it('没有告警时聚合边保持静默', () => {
    const graph = buildLayerGraph(makeState({ alerts: [] }), opts(false));
    expect(graph.edges[0]?.signal).toBe('normal');
    expect(graph.edges[0]?.label).toBe('1');
  });

  it('同层自环不进 L1 画布（首屏只展示跨层依赖）', () => {
    const state = makeState({});
    const withSelfLoops: typeof state = {
      ...state,
      projection: {
        ...state.projection,
        layerEdges: [
          ...state.projection.layerEdges,
          // 同层内部边：在任何视图里都不该变成"层头顶的自环"
          { from: 'ui', to: 'ui', total: 6, runtime: 6, typeOnly: 0 },
          { from: 'core', to: 'core', total: 3, runtime: 3, typeOnly: 0 },
        ],
      },
    };

    const graph = buildLayerGraph(withSelfLoops, opts(false));
    expect(graph.edges.every((edge) => edge.source !== edge.target)).toBe(true);
    expect(graph.edges.map((edge) => edge.id)).toEqual(['edge:ui->core']);
  });

  it('层节点文案带上文件数与红灯数', () => {
    const graph = buildLayerGraph(makeState({}), opts(false));
    const ui = graph.nodes.find((node) => node.id === 'layer:ui');
    expect(ui?.label).toContain('2 文件');
    expect(ui?.label).toContain('1 红');
  });
});

describe('L2 文件异变子图', () => {
  it('只包含该层的文件，且按 id 升序', () => {
    const graph = buildFileGraph(makeState({}), 'ui', opts(false));
    expect(graph.level).toBe('L2');
    expect(fileIds(graph)).toEqual(['file:src/ui/a.ts', 'file:src/ui/b.ts']);
  });

  it('层内依赖成边，跨层依赖不在 L2 画（避免图爆炸）', () => {
    const graph = buildFileGraph(makeState({}), 'ui', opts(false));
    expect(graph.edges.map((edge) => `${edge.source}->${edge.target}`)).toEqual([
      'file:src/ui/a.ts->file:src/ui/b.ts',
    ]);
  });

  it('同一对文件的多条 import 合并成一条边', () => {
    const state = makeState({});
    const duplicated: ApiState = {
      ...state,
      snapshot: {
        ...state.snapshot,
        edges: [
          ...state.snapshot.edges,
          {
            from: 'src/ui/a.ts',
            to: 'src/ui/b.ts',
            type: 'imports',
            typeOnly: true,
            line: 9,
            targetKind: 'internal',
            confidence: 'certain',
          },
        ],
      },
    };
    const graph = buildFileGraph(duplicated, 'ui', opts(false));
    expect(graph.edges).toHaveLength(1);
    expect(graph.edges[0]).toMatchObject({ total: 2, runtime: 1, typeOnly: 1 });
  });

  it('本次异变的文件按新增/修改分色，告警文件标 red', () => {
    const state = makeState({ added: ['src/ui/b.ts'] });
    const graph = buildFileGraph(state, 'ui', opts(false));
    const byId = new Map(graph.nodes.map((node) => [node.id, node]));
    expect(byId.get('file:src/ui/a.ts')?.signal).toBe('red');
    expect(byId.get('file:src/ui/b.ts')?.signal).toBe('added');

    const modified = makeState({ changed: ['src/ui/b.ts'] });
    const modifiedGraph = buildFileGraph(modified, 'ui', opts(false));
    expect(
      modifiedGraph.nodes.find((node) => node.id === 'file:src/ui/b.ts')?.signal,
    ).toBe('changed');
  });

  it('未知层返回空图而不是抛错', () => {
    const graph = buildFileGraph(makeState({}), 'nope', opts(false));
    expect(graph.nodes).toEqual([]);
    expect(graph.edges).toEqual([]);
  });
});

describe('全景文件图（ALL）', () => {
  it('包含全部文件与跨层依赖，跨层违规边标红并带红灯数', () => {
    const graph = buildAllFilesGraph(makeState({}), opts(false));
    expect(graph.level).toBe('ALL');
    expect(fileIds(graph)).toEqual([
      'file:src/core/c.ts',
      'file:src/docs/d.md.gen.ts',
      'file:src/ui/a.ts',
      'file:src/ui/b.ts',
    ]);
    // 三层包裹结构的顶层：每个层一个容器
    expect(containerIds(graph)).toEqual(['layer:core', 'layer:docs', 'layer:ui']);

    const cross = graph.edges.find((edge) => edge.id === 'edge:src/ui/a.ts->src/core/c.ts');
    expect(cross?.signal).toBe('red');
    expect(cross?.label).toContain('红');
  });

  it('仅看异变时保留有信号的节点，并丢掉一端被过滤的边', () => {
    const graph = buildAllFilesGraph(makeState({}), opts(true));
    expect(fileIds(graph)).toEqual(['file:src/core/c.ts', 'file:src/ui/a.ts']);
    // 父容器必须跟着留下，否则 Cytoscape 会因为找不到 parent 直接丢节点
    expect(containerIds(graph).sort()).toEqual(['layer:core', 'layer:ui']);
    // ui/a → ui/b 的边因为 ui/b 被过滤而消失；ui/a → core/c 两端都在，保留。
    expect(graph.edges.map((edge) => edge.id)).toEqual(['edge:src/ui/a.ts->src/core/c.ts']);
  });

  it('没有跨层依赖时不画多余边', () => {
    const state = makeState({ alerts: [] });
    const onlyIntra: ApiState = {
      ...state,
      snapshot: {
        ...state.snapshot,
        edges: state.snapshot.edges.filter((edge) => edge.to === 'src/ui/b.ts'),
      },
      projection: { ...state.projection, layerEdges: [] },
    };
    const graph = buildAllFilesGraph(onlyIntra, opts(false));
    expect(graph.edges.map((edge) => edge.id)).toEqual(['edge:src/ui/a.ts->src/ui/b.ts']);
  });
});

describe('子目录包裹块（compound）', () => {
  function nestedState(): ApiState {
    const base = makeState({ alerts: [] });
    const extra = ['src/ui/panels/Panel.tsx', 'src/ui/panels/deep/Deep.tsx'];
    return {
      ...base,
      snapshot: {
        ...base.snapshot,
        files: [
          ...base.snapshot.files,
          ...extra.map((path) => ({
            path,
            loc: 20,
            topLevelDecls: [{ kind: 'const', name: 'x', line: 1, exported: true }],
          })),
        ],
        edges: [],
      },
      projection: {
        ...base.projection,
        fileLayer: {
          ...base.projection.fileLayer,
          'src/ui/panels/Panel.tsx': 'ui',
          'src/ui/panels/deep/Deep.tsx': 'ui',
        },
        layers: base.projection.layers.map((layer) =>
          layer.name === 'ui' ? { ...layer, files: [...layer.files, ...extra] } : layer,
        ),
      },
    };
  }

  it('L2 按子目录生成包裹块，层根散文件归"（层根）"块', () => {
    const graph = buildFileGraph(nestedState(), 'ui', opts(false));
    expect(containerIds(graph).sort()).toEqual([
      'dir:ui/__layer_root__',
      'dir:ui/panels',
      'dir:ui/panels/deep',
    ]);
    const byId = new Map(graph.nodes.map((node) => [node.id, node]));
    expect(byId.get('file:src/ui/a.ts')?.parent).toBe('dir:ui/__layer_root__');
    expect(byId.get('file:src/ui/panels/Panel.tsx')?.parent).toBe('dir:ui/panels');
    // 目录超过两级会被合并到前两级，避免套娃过深
    expect(byId.get('file:src/ui/panels/deep/Deep.tsx')?.parent).toBe('dir:ui/panels/deep');
  });

  it('全景是两层包裹：层 → 子目录 → 文件；层根文件直接挂层块', () => {
    const graph = buildAllFilesGraph(nestedState(), opts(false));
    const byId = new Map(graph.nodes.map((node) => [node.id, node]));
    expect(byId.get('layer:ui')?.kind).toBe('layer');
    expect(byId.get('layer:ui')?.parent).toBeNull();
    expect(byId.get('dir:ui/panels')?.parent).toBe('layer:ui');
    expect(byId.get('file:src/ui/panels/Panel.tsx')?.parent).toBe('dir:ui/panels');
    expect(byId.get('file:src/ui/a.ts')?.parent).toBe('layer:ui');
  });

  it('节点顺序保证父节点先于子节点（Cytoscape 的硬要求）', () => {
    const graph = buildAllFilesGraph(nestedState(), opts(false));
    const seen = new Set<string>();
    for (const node of graph.nodes) {
      if (node.parent !== null) expect(seen.has(node.parent)).toBe(true);
      seen.add(node.id);
    }
  });
});
