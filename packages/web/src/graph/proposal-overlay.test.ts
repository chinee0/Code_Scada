/**
 * 拟修改叠加层单测（Step M3）。
 *
 * 五组断言：
 * 1. L1 层节点/层间边感知"拟"的处数与预演红灯；
 * 2. L2 与 ALL 都能看见 `plan-add` / `plan-modify` / `plan-move` 与**拟删幽灵节点**；
 * 3. `elements.ts` 把 `plan-*` 透出成 Cytoscape class（否则样式一条都不会生效）；
 * 4. `styles.ts` 的顺序铁律：`plan-*` 在 `signal-red` **之前**，且红边显式 `line-style: solid`
 *    ——这条错了，"拟增的跨层违规边"就会被画成青色虚线，语义直接反过来；
 * 5. 真 elkjs + 无头 Cytoscape 跑一遍嵌套布局：叶子互不重叠、子节点严格落在父容器内。
 */

import cytoscape from 'cytoscape';
import type { Core } from 'cytoscape';
import { describe, expect, it } from 'vitest';

import type { ApiAlert, ApiDelta, ApiDisplayTree, ApiState } from '../drivers/api-types';
import type { ApiProposalOverlay } from '../drivers/proposal-types';
import { buildAllFilesGraph } from './build-all';
import { buildLayerGraph } from './build-l1';
import { buildFileGraph } from './build-l2';
import { DIMENSIONS, buildElements } from './elements';
import { computeElkLayout } from './elk-layout';
import type { LayoutRequest } from './layout';
import type { GraphModel } from './model';
import { GRAPH_STYLES } from './styles';

const EMPTY_DELTA: ApiDelta = {
  base: { kind: 'workspace' },
  head: { kind: 'workspace' },
  summary: '无结构变化',
  files: { added: [], removed: [], changed: [], locSurges: [] },
  declsAdded: [],
  edgesAdded: [],
  alertsRaised: [],
};

function displayFor(
  paths: readonly string[],
  fileLayer: Readonly<Record<string, string>>,
): ApiDisplayTree {
  const dirOf = (file: string): string =>
    file.includes('/') ? file.slice(0, file.lastIndexOf('/')) : '';
  const parentOfDir = (dir: string): string | null => {
    if (dir === '') return null;
    const cut = dir.lastIndexOf('/');
    return cut === -1 ? '' : dir.slice(0, cut);
  };
  const dirs = paths.map(dirOf);
  const split = dirs.map((dir) => (dir === '' ? [] : dir.split('/')));
  const first = split[0] ?? [];
  let common = first.length;
  for (const segments of split) {
    let index = 0;
    while (index < common && index < segments.length && segments[index] === first[index]) index += 1;
    common = index;
  }
  const root = first.slice(0, common).join('/');
  const allDirs = new Set<string>();
  for (const dir of dirs) {
    let current: string | null = dir;
    while (current !== null) {
      allDirs.add(current);
      if (current === root) break;
      current = parentOfDir(current);
    }
  }
  const sorted = [...allDirs].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
  const nodes = sorted.map((dir) => {
    const parentDir = dir === root ? null : parentOfDir(dir);
    return {
      id: `dir:${dir}`,
      label: dir === '' ? '（根目录）' : dir.slice(dir.lastIndexOf('/') + 1),
      path: dir,
      parent: parentDir === null ? null : `dir:${parentDir}`,
      children: sorted
        .filter((candidate) => candidate !== dir && parentOfDir(candidate) === dir)
        .map((candidate) => `dir:${candidate}`),
    };
  });
  const layerAnchor: Record<string, string> = {};
  for (const layer of [...new Set(Object.values(fileLayer))].sort()) {
    const members = paths.filter((path) => fileLayer[path] === layer).map(dirOf);
    if (members.length === 0) continue;
    let anchor = members[0] ?? '';
    for (const dir of members.slice(1)) {
      while (anchor !== '' && dir !== anchor && !dir.startsWith(`${anchor}/`)) {
        anchor = parentOfDir(anchor) ?? '';
      }
    }
    layerAnchor[layer] = `dir:${anchor}`;
  }
  return {
    root: `dir:${root}`,
    nodes,
    fileParent: Object.fromEntries(paths.map((path) => [path, `dir:${dirOf(path)}`])),
    layerAnchor,
  };
}

const OVERLAY: ApiProposalOverlay = {
  id: 'p-overlay',
  title: '叠加态测试',
  actor: 'vitest',
  fileStatus: {
    'src/ui/panels/New.tsx': 'plan-add',
    'src/ui/root.ts': 'plan-modify',
    'src/core/moved.ts': 'plan-move',
    'src/ui/gone.ts': 'plan-remove',
  },
  edgeStatus: { 'src/ui/panels/New.tsx\u0000src/core/stream/E.ts': 'plan-add' },
  removedFileLayers: { 'src/ui/gone.ts': 'ui' },
  movedFrom: { 'src/core/moved.ts': 'src/core/stream/Old.ts' },
};

const RED_ALERT: ApiAlert = {
  rule: 'crossLayerNotAllowed',
  severity: 'red',
  from: 'src/ui/panels/New.tsx',
  to: 'src/core/stream/E.ts',
  line: 1,
  layerFrom: 'ui',
  layerTo: 'core',
  message: 'ui → core 未在 allowed 中声明',
};

function makeState(): ApiState {
  const specs: readonly { path: string; layer: string }[] = [
    { path: 'src/ui/panels/A.tsx', layer: 'ui' },
    { path: 'src/ui/panels/New.tsx', layer: 'ui' },
    { path: 'src/ui/root.ts', layer: 'ui' },
    { path: 'src/core/stream/E.ts', layer: 'core' },
    { path: 'src/core/moved.ts', layer: 'core' },
  ];

  const fileLayer: Record<string, string> = {};
  const layerFiles = new Map<string, string[]>();
  for (const spec of specs) {
    fileLayer[spec.path] = spec.layer;
    const bucket = layerFiles.get(spec.layer);
    if (bucket === undefined) layerFiles.set(spec.layer, [spec.path]);
    else bucket.push(spec.path);
  }
  const names = [...layerFiles.keys()].sort();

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
      files: specs.map((spec) => ({
        path: spec.path,
        loc: 12,
        topLevelDecls: [{ kind: 'const', name: 'x', line: 1, exported: true }],
      })),
      edges: [
        {
          from: 'src/ui/panels/New.tsx',
          to: 'src/core/stream/E.ts',
          type: 'imports',
          typeOnly: false,
          line: 1,
          targetKind: 'internal',
          confidence: 'certain',
        },
        {
          from: 'src/ui/panels/A.tsx',
          to: 'src/core/stream/E.ts',
          type: 'imports',
          typeOnly: false,
          line: 2,
          targetKind: 'internal',
          confidence: 'certain',
        },
      ],
    },
    projection: {
      display: displayFor(specs.map((spec) => spec.path), fileLayer),
      names,
      fileLayer,
      layers: names.map((name) => ({
        name,
        files: [...(layerFiles.get(name) ?? [])].sort(),
        loc: 12 * (layerFiles.get(name)?.length ?? 0),
        declCount: layerFiles.get(name)?.length ?? 0,
        edgeOut: 1,
        edgeIn: 1,
      })),
      layerEdges: [{ from: 'ui', to: 'core', total: 2, runtime: 2, typeOnly: 0 }],
    },
    alerts: [RED_ALERT],
    delta: EMPTY_DELTA,
    baseline: { label: { kind: 'workspace' }, sha: null },
    proposalOverlay: OVERLAY,
  };
}

/* ------------------------------------------------------------------ */
/* 1. L1                                                               */
/* ------------------------------------------------------------------ */

describe('L1 · 层节点与层间边感知拟修改', () => {
  it('层节点带拟改处数、层间边带 +N 拟 且预演红灯仍在', () => {
    const graph = buildLayerGraph(makeState(), { onlyChanged: false, includeTypeOnly: true });

    const ui = graph.nodes.find((node) => node.id === 'layer:ui');
    const core = graph.nodes.find((node) => node.id === 'layer:core');
    expect(ui?.label).toContain('拟3');
    // ui 有拟增 → 整层挂 plan-add；core 只有拟移 → plan-modify
    expect(ui?.planStatus).toBe('plan-add');
    expect(core?.planStatus).toBe('plan-modify');

    const edge = graph.edges.find((item) => item.id === 'edge:ui->core');
    expect(edge?.planStatus).toBe('plan-add');
    expect(edge?.label).toContain('+1 拟');
    expect(edge?.signal).toBe('red');
  });
});

/* ------------------------------------------------------------------ */
/* 2. L2 / ALL                                                         */
/* ------------------------------------------------------------------ */

describe('L2 / ALL · 四类文件标注与拟删幽灵节点', () => {
  it('L2 单层：拟增/拟改/拟删都画出来，且不越层', () => {
    const graph = buildFileGraph(makeState(), 'ui', { onlyChanged: false, includeTypeOnly: true });
    const byId = new Map(graph.nodes.map((node) => [node.id, node]));

    expect(byId.get('file:src/ui/panels/New.tsx')?.planStatus).toBe('plan-add');
    expect(byId.get('file:src/ui/panels/New.tsx')?.label).toContain('+ New.tsx');
    expect(byId.get('file:src/ui/root.ts')?.planStatus).toBe('plan-modify');
    expect(byId.get('file:src/ui/root.ts')?.label).toContain('~ root.ts');

    const ghost = byId.get('file:src/ui/gone.ts');
    expect(ghost?.planStatus).toBe('plan-remove');
    expect(ghost?.label).toContain('✕ gone.ts');
    expect(ghost?.parent).not.toBeNull();
    // 幽灵节点必须挂在"已存在"的父容器上，否则 Cytoscape 会直接丢掉它
    expect(graph.nodes.some((node) => node.id === ghost?.parent)).toBe(true);

    expect(byId.has('file:src/core/moved.ts')).toBe(false);
  });

  it('ALL 全景：拟移也标出来，幽灵挂回原层容器', () => {
    const graph = buildAllFilesGraph(makeState(), { onlyChanged: false, includeTypeOnly: true });
    const byId = new Map(graph.nodes.map((node) => [node.id, node]));

    expect(byId.get('file:src/core/moved.ts')?.planStatus).toBe('plan-move');
    expect(byId.get('file:src/core/moved.ts')?.label).toContain('↦ moved.ts');

    const ghost = byId.get('file:src/ui/gone.ts');
    expect(ghost?.planStatus).toBe('plan-remove');
    expect(ghost?.parent).toBe('dir:src/ui');

    // onlyChanged 也不能把"拟"的节点吞掉
    const filtered = buildAllFilesGraph(makeState(), { onlyChanged: true, includeTypeOnly: true });
    expect(filtered.nodes.some((node) => node.id === 'file:src/ui/gone.ts')).toBe(true);
  });
});

/* ------------------------------------------------------------------ */
/* 3. elements：class 透出                                             */
/* ------------------------------------------------------------------ */

describe('elements · plan-* class 透出', () => {
  it('节点与边都带上 plan-* class（否则样式一条都不生效）', () => {
    const graph = buildAllFilesGraph(makeState(), { onlyChanged: false, includeTypeOnly: true });
    const elements = buildElements(graph, {}, null);
    const classesOf = (id: string): string =>
      elements.find((element) => element.data['id'] === id)?.classes ?? '';

    expect(classesOf('file:src/ui/panels/New.tsx')).toContain('plan-add');
    expect(classesOf('file:src/core/moved.ts')).toContain('plan-move');
    expect(classesOf('file:src/ui/gone.ts')).toContain('plan-remove');

    const edgeClasses = classesOf('edge:src/ui/panels/New.tsx->src/core/stream/E.ts');
    expect(edgeClasses).toContain('plan-add');
    // 同一条边既是拟增又是预演红灯：两个 class 必须同时存在，由样式顺序决定红色赢
    expect(edgeClasses).toContain('signal-red');
  });
});

/* ------------------------------------------------------------------ */
/* 4. styles 顺序铁律                                                  */
/* ------------------------------------------------------------------ */

interface StyleEntry {
  readonly selector: string;
  readonly style: Record<string, unknown>;
}

function styleIndex(selector: string): number {
  const styles = GRAPH_STYLES as unknown as readonly StyleEntry[];
  return styles.findIndex((entry) => entry.selector === selector);
}

describe('styles · 红灯必须最后说话', () => {
  it('edge.signal-red 排在 edge.plan-add 之后，且显式 solid', () => {
    const plan = styleIndex('edge.plan-add');
    const red = styleIndex('edge.signal-red');
    expect(plan).toBeGreaterThanOrEqual(0);
    expect(red).toBeGreaterThan(plan);

    const styles = GRAPH_STYLES as unknown as readonly StyleEntry[];
    expect(styles[red]?.style['line-style']).toBe('solid');
    expect(styles[plan]?.style['line-style']).toBe('dashed');
    expect(styles[plan]?.style['line-color']).toBe('#38bdf8');
  });

  it('叶子/规则层的 signal-red 排在 plan-add 之后', () => {
    expect(styleIndex('node.kind-file.signal-red, node.kind-layer.signal-red')).toBeGreaterThan(
      styleIndex('node.kind-file.plan-add, node.kind-layer.plan-add'),
    );
    expect(
      styleIndex('node.kind-file.plan-remove, node.kind-layer.plan-remove'),
    ).toBeGreaterThan(
      styleIndex(
        'node.kind-file.plan-modify, node.kind-layer.plan-modify, node.kind-file.plan-move, node.kind-layer.plan-move',
      ),
    );
  });

  it('叶子 plan 色板与暗色底对比校准一致（无霓虹渐变）', () => {
    const styles = GRAPH_STYLES as unknown as readonly StyleEntry[];
    const add = styles[styleIndex('node.kind-file.plan-add, node.kind-layer.plan-add')]?.style;
    const mod = styles[
      styleIndex(
        'node.kind-file.plan-modify, node.kind-layer.plan-modify, node.kind-file.plan-move, node.kind-layer.plan-move',
      )
    ]?.style;
    const remove = styles[styleIndex('node.kind-file.plan-remove, node.kind-layer.plan-remove')]?.style;
    expect(add?.['background-color']).toBe('#1b5876');
    expect(add?.['border-color']).toBe('#38bdf8');
    expect(add?.['border-style']).toBe('dashed');
    expect(mod?.['background-color']).toBe('#41468a');
    expect(mod?.['border-color']).toBe('#818cf8');
    expect(remove?.['background-color']).toBe('#823641');
    expect(remove?.['border-color']).toBe('#f43f5e');
    expect(remove?.['opacity']).toBe(0.72);
    // 零霓虹：不允许出现 gradient 关键字
    const text = JSON.stringify(GRAPH_STYLES);
    expect(text).not.toContain('gradient');
  });
});

/* ------------------------------------------------------------------ */
/* 5. 真几何                                                           */
/* ------------------------------------------------------------------ */

function toRequest(graph: GraphModel): LayoutRequest {
  return {
    requestId: 1,
    direction: 'RIGHT',
    nodes: graph.nodes.map((node) => ({
      id: node.id,
      parent: node.parent,
      width: DIMENSIONS[node.kind].w,
      height: DIMENSIONS[node.kind].h,
    })),
    edges: graph.edges.map((edge) => ({ id: edge.id, source: edge.source, target: edge.target })),
  };
}

interface Box {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

function overlaps(a: Box, b: Box): boolean {
  return a.x1 < b.x2 && b.x1 < a.x2 && a.y1 < b.y2 && b.y1 < a.y2;
}

async function renderHeadless(graph: GraphModel): Promise<Core> {
  const response = await computeElkLayout(toRequest(graph));
  const elements = buildElements(graph, response.positions, null);
  const cy = cytoscape({
    headless: true,
    styleEnabled: true,
    style: GRAPH_STYLES,
    layout: { name: 'preset' },
    elements: elements as never,
  });
  cy.layout({ name: 'preset' }).run();
  return cy;
}

describe('几何 · 含拟增与拟删的嵌套布局', () => {
  it('叶子互不重叠，且每个子节点严格落在父容器 bbox 内', async () => {
    const graph = buildAllFilesGraph(makeState(), { onlyChanged: false, includeTypeOnly: true });
    const cy = await renderHeadless(graph);

    const parents = new Set(
      graph.nodes.map((node) => node.parent).filter((id): id is string => id !== null),
    );
    const leaves = cy
      .nodes()
      .filter((node) => !parents.has(node.id()))
      .map((node) => {
        const box = node.boundingBox({ includeLabels: false, includeOverlays: false });
        return { id: node.id(), box: { x1: box.x1, y1: box.y1, x2: box.x2, y2: box.y2 } };
      });

    expect(leaves.length).toBe(graph.nodes.filter((node) => !parents.has(node.id)).length);
    for (const leaf of leaves) {
      expect(leaf.box.x2 - leaf.box.x1).toBeGreaterThan(0);
      expect(leaf.box.y2 - leaf.box.y1).toBeGreaterThan(0);
    }

    for (let i = 0; i < leaves.length; i += 1) {
      for (let j = i + 1; j < leaves.length; j += 1) {
        expect(overlaps(leaves[i]!.box, leaves[j]!.box), `${leaves[i]!.id} × ${leaves[j]!.id}`).toBe(
          false,
        );
      }
    }

    const epsilon = 0.5;
    for (const node of cy.nodes()) {
      const parent = node.parent();
      if (parent.length === 0) continue;
      const child = node.boundingBox({ includeLabels: false, includeOverlays: false });
      const box = parent.boundingBox({ includeLabels: false, includeOverlays: false });
      expect(child.x1, `${node.id()} 左边越界`).toBeGreaterThanOrEqual(box.x1 - epsilon);
      expect(child.y1, `${node.id()} 上边越界`).toBeGreaterThanOrEqual(box.y1 - epsilon);
      expect(child.x2, `${node.id()} 右边越界`).toBeLessThanOrEqual(box.x2 + epsilon);
      expect(child.y2, `${node.id()} 下边越界`).toBeLessThanOrEqual(box.y2 + epsilon);
    }

    // 幽灵拟删节点必须真的拿到坐标（在层块里，不是一个不存在的位置）
    const ghost = cy.getElementById('file:src/ui/gone.ts');
    expect(ghost.length).toBe(1);
    expect(ghost.position().x).toBeTypeOf('number');
  });
});
