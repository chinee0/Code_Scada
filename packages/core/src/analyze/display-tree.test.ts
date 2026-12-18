import { describe, expect, it } from 'vitest';

import {
  buildDisplayTree,
  evaluateAlerts,
  projectLayers,
  resolveConfig,
  SCHEMA_VERSION,
} from '../index.js';
import type { DisplayNode, DisplayTree, Snapshot } from '../index.js';

const UI_ROOT = 'src/features/flow2/ui';
const FILES = [
  `${UI_ROOT}/flow/canvas/FlowCanvas.tsx`,
  `${UI_ROOT}/flow/panels/FlowPanel.tsx`,
  `${UI_ROOT}/index.ts`,
  `${UI_ROOT}/timeline/canvas/TimelineCanvas.tsx`,
  `${UI_ROOT}/timeline/panels/TimelinePanel.tsx`,
] as const;

const FILE_META: Record<string, { loc: number; decls: number }> = {
  [FILES[0]]: { loc: 3, decls: 1 },
  [FILES[1]]: { loc: 2, decls: 1 },
  [FILES[2]]: { loc: 2, decls: 0 },
  [FILES[3]]: { loc: 3, decls: 1 },
  [FILES[4]]: { loc: 2, decls: 1 },
};

const FIXTURE_CONFIG = resolveConfig({
  layers: {
    'flow2-ui-flow': [`${UI_ROOT}/flow/`],
    'flow2-ui-timeline-views': [`${UI_ROOT}/timeline/canvas/`, `${UI_ROOT}/timeline/panels/`],
    'flow2-ui-legacy': [`${UI_ROOT}/`],
  },
  rules: {
    forbidden: [{ from: 'flow2-ui-flow', to: ['flow2-ui-timeline-views'] }],
  },
});

function fixtureSnapshot(files: readonly string[] = FILES): Snapshot {
  const edges = [
    [FILES[0], FILES[4]],
    [FILES[2], FILES[0]],
    [FILES[3], FILES[1]],
  ] as const;
  return {
    schemaVersion: SCHEMA_VERSION,
    root: '',
    files: files.map((path) => ({
      path,
      loc: FILE_META[path]?.loc ?? 1,
      topLevelDecls: Array.from({ length: FILE_META[path]?.decls ?? 0 }, (_, index) => ({
        kind: 'const' as const,
        name: `D${index}`,
        line: 1,
        exported: true,
      })),
    })),
    edges: edges.map(([from, to]) => ({
      from,
      to,
      type: 'imports' as const,
      typeOnly: false,
      line: 1,
      targetKind: 'internal' as const,
      confidence: 'certain' as const,
    })),
  };
}

function nodeMap(tree: DisplayTree): Map<string, DisplayNode> {
  return new Map(tree.nodes.map((node) => [node.id, node]));
}

function chainOf(tree: DisplayTree, file: string): string[] {
  const map = nodeMap(tree);
  const labels: string[] = [];
  const seen = new Set<string>();
  let id: string | null | undefined = tree.fileParent[file];
  while (id !== null && id !== undefined) {
    expect(seen.has(id)).toBe(false);
    seen.add(id);
    const node = map.get(id);
    expect(node).toBeDefined();
    if (node === undefined) break;
    labels.unshift(node.label);
    id = node.parent;
  }
  return labels;
}

function assertValidTree(tree: DisplayTree, files: readonly string[]): void {
  expect(tree.root).not.toBeNull();
  const map = nodeMap(tree);
  expect(Object.keys(tree.fileParent)).toEqual([...files].sort());
  for (const file of files) {
    const parent = tree.fileParent[file];
    expect(parent).toBeDefined();
    expect(map.has(parent ?? '')).toBe(true);
  }
  const root = tree.root ?? '';
  for (const node of tree.nodes) {
    expect([...node.children].sort()).toEqual(node.children);
    if (node.id === root) {
      expect(node.parent).toBeNull();
    } else {
      expect(node.parent).not.toBeNull();
      const parent = map.get(node.parent ?? '');
      expect(parent?.children).toContain(node.id);
    }
    for (const childId of node.children) {
      const child = map.get(childId);
      expect(child?.parent).toBe(node.id);
    }
  }
  const reachable = new Set<string>();
  const stack = [root];
  while (stack.length > 0) {
    const id = stack.pop() ?? '';
    expect(reachable.has(id)).toBe(false);
    reachable.add(id);
    stack.push(...(map.get(id)?.children ?? []));
  }
  expect(reachable.size).toBe(tree.nodes.length);
}

describe('DisplayTree · 展示目录树契约', () => {
  it('父链 ui → flow → canvas → 文件完整，标签无斜杠，文件恰好一个父节点且无环无悬空', () => {
    const snapshot = fixtureSnapshot();
    const tree = projectLayers(snapshot, FIXTURE_CONFIG, {
      samplingInclude: [`${UI_ROOT}/`],
    }).display;

    assertValidTree(tree, FILES);
    expect(tree.root).toBe(`dir:${UI_ROOT}`);
    expect(nodeMap(tree).get(tree.root ?? '')?.label).toBe('ui');
    expect(tree.nodes.every((node) => !node.label.includes('/'))).toBe(true);
    expect(chainOf(tree, FILES[0])).toEqual(['ui', 'flow', 'canvas']);
    expect(chainOf(tree, FILES[1])).toEqual(['ui', 'flow', 'panels']);
    expect(chainOf(tree, FILES[2])).toEqual(['ui']);
    expect(chainOf(tree, FILES[3])).toEqual(['ui', 'timeline', 'canvas']);
    expect(chainOf(tree, FILES[4])).toEqual(['ui', 'timeline', 'panels']);
    // 采样范围从 ui 起算：src / src/features / src/features/flow2 不成为顶层链。
    expect(tree.nodes.some((node) => node.path === 'src' || node.path === 'src/features')).toBe(false);
    expect(tree.nodes).toHaveLength(7);
  });

  it('layerAnchor：多前缀取最近公共祖先；散文件锚定 ui；兜底桶层锚定 ui 自身但不与容器合并', () => {
    const snapshot = fixtureSnapshot();
    const projection = projectLayers(snapshot, FIXTURE_CONFIG, {
      samplingInclude: [`${UI_ROOT}/`],
    });
    const tree = projection.display;
    expect(projection.names).toEqual([
      'flow2-ui-flow',
      'flow2-ui-legacy',
      'flow2-ui-timeline-views',
    ]);
    expect(tree.layerAnchor).toEqual({
      'flow2-ui-flow': `dir:${UI_ROOT}/flow`,
      'flow2-ui-legacy': `dir:${UI_ROOT}`,
      'flow2-ui-timeline-views': `dir:${UI_ROOT}/timeline`,
    });

    // 兜底桶层文件只有 ui/index.ts，锚点就是 ui 容器自身。
    // 契约：L1 必须把它渲染成 ui 容器里的规则层子节点，绝不能和容器合并。
    expect(tree.layerAnchor['flow2-ui-legacy']).toBe(tree.root);
    expect(nodeMap(tree).get(tree.root ?? '')?.label).toBe('ui');
    expect(tree.nodes.every((node) => node.id !== 'flow2-ui-legacy')).toBe(true);

    // 散文件组成的规则层：index.ts + flow/canvas + timeline/panels → LCA 仍是 ui。
    const fileLayer: Record<string, string> = {
      [FILES[0]]: 'flow2-root',
      [FILES[1]]: 'other',
      [FILES[2]]: 'flow2-root',
      [FILES[3]]: 'other',
      [FILES[4]]: 'flow2-root',
    };
    const scattered = buildDisplayTree(snapshot, fileLayer, {
      samplingInclude: [`${UI_ROOT}/`],
    });
    expect(scattered.layerAnchor['flow2-root']).toBe(`dir:${UI_ROOT}`);
    expect(scattered.layerAnchor['flow2-root']).toBe(scattered.root);
  });

  it('ID 稳定：补一个同级文件后原有节点 ID 集合不变，新文件直接挂到父目录', () => {
    const snapshot = fixtureSnapshot();
    const options = { samplingInclude: [`${UI_ROOT}/`] };
    const before = projectLayers(snapshot, FIXTURE_CONFIG, options).display;
    const added = `${UI_ROOT}/flow/canvas/FlowCanvasExtra.tsx`;
    const afterSnapshot = fixtureSnapshot([...FILES, added]);
    const after = projectLayers(afterSnapshot, FIXTURE_CONFIG, options).display;

    expect(JSON.stringify(after.nodes.map((node) => node.id))).toBe(
      JSON.stringify(before.nodes.map((node) => node.id)),
    );
    expect(new Set(before.nodes.map((node) => node.id))).toEqual(
      new Set(after.nodes.map((node) => node.id)),
    );
    expect(after.fileParent[added]).toBe(`dir:${UI_ROOT}/flow/canvas`);
    expect(after.nodes.every((node) => node.path === '' || !node.id.includes('FlowCanvasExtra'))).toBe(true);
  });

  it('单链只压显示 label：节点 ID 仍是完整相对路径，断链后原 ID 不消失', () => {
    const files = [`${UI_ROOT}/chain/only/leaf/a.ts`];
    const before = buildDisplayTree(fixtureSnapshot(files), {}, {
      samplingInclude: [`${UI_ROOT}/`],
    });
    expect(before.nodes.map((node) => node.id)).toEqual([
      `dir:${UI_ROOT}`,
      `dir:${UI_ROOT}/chain/only/leaf`,
    ]);
    expect(before.nodes[1]?.label).toBe('chain/only/leaf');

    const broken = buildDisplayTree(
      fixtureSnapshot([...files, `${UI_ROOT}/chain/sibling.ts`]),
      {},
      { samplingInclude: [`${UI_ROOT}/`] },
    );
    for (const id of before.nodes.map((node) => node.id)) {
      expect(broken.nodes.some((node) => node.id === id)).toBe(true);
    }
    expect(broken.nodes.find((node) => node.id === `dir:${UI_ROOT}/chain/only/leaf`)?.parent).toBe(
      `dir:${UI_ROOT}/chain`,
    );
  });

  it('确定性：打乱 snapshot.files 插入顺序，display JSON 逐字节相同', () => {
    const options = { samplingInclude: [`${UI_ROOT}/`] };
    const forward = projectLayers(fixtureSnapshot(FILES), FIXTURE_CONFIG, options).display;
    const reversed = projectLayers(
      fixtureSnapshot([...FILES].reverse()),
      FIXTURE_CONFIG,
      options,
    ).display;
    const rotated = projectLayers(
      fixtureSnapshot([...FILES.slice(2), ...FILES.slice(0, 2)]),
      FIXTURE_CONFIG,
      options,
    ).display;
    expect(JSON.stringify(reversed)).toBe(JSON.stringify(forward));
    expect(JSON.stringify(rotated)).toBe(JSON.stringify(forward));
  });

  it('零变化：夹具 fileLayer / layers / layerEdges / alerts 与改动前逐条 deepEqual', () => {
    const snapshot = fixtureSnapshot();
    const projection = projectLayers(snapshot, FIXTURE_CONFIG, {
      samplingInclude: [`${UI_ROOT}/`],
    });
    const alerts = evaluateAlerts({ snapshot, projection, config: FIXTURE_CONFIG });
    expect(projection.fileLayer).toEqual({
      [FILES[0]]: 'flow2-ui-flow',
      [FILES[1]]: 'flow2-ui-flow',
      [FILES[2]]: 'flow2-ui-legacy',
      [FILES[3]]: 'flow2-ui-timeline-views',
      [FILES[4]]: 'flow2-ui-timeline-views',
    });
    expect(projection.layers).toEqual([
      {
        name: 'flow2-ui-flow',
        files: [FILES[0], FILES[1]],
        loc: 5,
        declCount: 2,
        edgeOut: 1,
        edgeIn: 2,
      },
      {
        name: 'flow2-ui-legacy',
        files: [FILES[2]],
        loc: 2,
        declCount: 0,
        edgeOut: 1,
        edgeIn: 0,
      },
      {
        name: 'flow2-ui-timeline-views',
        files: [FILES[3], FILES[4]],
        loc: 5,
        declCount: 2,
        edgeOut: 1,
        edgeIn: 1,
      },
    ]);
    expect(projection.layerEdges).toEqual([
      { from: 'flow2-ui-flow', to: 'flow2-ui-timeline-views', total: 1, runtime: 1, typeOnly: 0 },
      { from: 'flow2-ui-legacy', to: 'flow2-ui-flow', total: 1, runtime: 1, typeOnly: 0 },
      { from: 'flow2-ui-timeline-views', to: 'flow2-ui-flow', total: 1, runtime: 1, typeOnly: 0 },
    ]);
    expect(alerts).toEqual([
      {
        rule: 'crossLayerForbidden',
        severity: 'red',
        from: FILES[0],
        to: FILES[4],
        line: 1,
        layerFrom: 'flow2-ui-flow',
        layerTo: 'flow2-ui-timeline-views',
        message: 'flow2-ui-flow 不得依赖 flow2-ui-timeline-views',
      },
      {
        rule: 'layerCycle',
        severity: 'red',
        from: 'flow2-ui-flow',
        to: 'flow2-ui-timeline-views',
        line: null,
        layerFrom: 'flow2-ui-flow',
        layerTo: 'flow2-ui-timeline-views',
        message: '层间循环依赖：flow2-ui-flow → flow2-ui-timeline-views → flow2-ui-flow',
        members: ['flow2-ui-flow', 'flow2-ui-timeline-views'],
      },
    ]);
  });
});
