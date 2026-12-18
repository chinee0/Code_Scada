import { describe, expect, it } from 'vitest';

import {
  ConfigError,
  SCHEMA_VERSION,
  buildDisplayTree,
  projectLayers,
  resolveConfig,
} from '../index.js';
import type { ScadaConfigInput, Snapshot } from '../index.js';

const UI = 'src/features/flow2/ui';
const FILES = [
  `${UI}/index.ts`,
  `${UI}/flow/canvas/FlowCanvas.tsx`,
  `${UI}/flow/panels/FlowPanel.tsx`,
  `${UI}/timeline/canvas/TimelineCanvas.tsx`,
  `${UI}/timeline/panels/TimelinePanel.tsx`,
];

function snapshot(paths: readonly string[] = FILES): Snapshot {
  return {
    schemaVersion: SCHEMA_VERSION,
    root: '',
    files: paths.map((path) => ({ path, loc: 2, topLevelDecls: [] })),
    edges: [],
  };
}

const CONFIG: ScadaConfigInput = {
  layers: {
    flow: [`${UI}/flow`],
    timeline: [`${UI}/timeline`],
    legacy: [`${UI}/index.ts`],
  },
  display: {
    groups: [
      { name: 'timeline', parent: 'ui', paths: [`${UI}/timeline`] },
      { name: 'flow', parent: 'ui', paths: [`${UI}/flow`] },
      { name: 'ui', paths: [`${UI}`] },
    ],
  },
};

describe('可选 display.groups：独立父子展示分组', () => {
  it('虚拟父子组 + 组路径下自动子目录；规则层 fileLayer/layers/layerEdges 独立不变', () => {
    const config = resolveConfig(CONFIG);
    const projection = projectLayers(snapshot(), config);
    const tree = projection.display;

    expect(tree.root).toBe('display:root');
    expect(tree.nodes.map((node) => node.id)).toEqual([
      'display:root',
      'group:ui',
      'group:flow',
      `dir:${UI}/flow/canvas`,
      `dir:${UI}/flow/panels`,
      'group:timeline',
      `dir:${UI}/timeline/canvas`,
      `dir:${UI}/timeline/panels`,
    ]);
    const byId = new Map(tree.nodes.map((node) => [node.id, node]));
    expect(byId.get('display:root')).toMatchObject({
      label: '（根目录）',
      path: '',
      parent: null,
      children: ['group:ui'],
    });
    expect(byId.get('group:ui')).toMatchObject({ label: 'ui', parent: 'display:root' });
    expect(byId.get('group:flow')).toMatchObject({ label: 'flow', parent: 'group:ui' });
    expect(byId.get('group:timeline')).toMatchObject({ label: 'timeline', parent: 'group:ui' });
    expect(byId.get(`dir:${UI}/flow/canvas`)?.parent).toBe('group:flow');
    // 配置组之外不再出现自动目录树里的 ui/flow/timeline 目录容器
    expect(tree.nodes.some((node) => node.id === `dir:${UI}`)).toBe(false);
    expect(byId.get('group:ui')?.children).toEqual([
      'group:flow',
      'group:timeline',
    ]);

    expect(tree.fileParent).toEqual({
      [`${UI}/flow/canvas/FlowCanvas.tsx`]: `dir:${UI}/flow/canvas`,
      [`${UI}/flow/panels/FlowPanel.tsx`]: `dir:${UI}/flow/panels`,
      [`${UI}/index.ts`]: 'group:ui',
      [`${UI}/timeline/canvas/TimelineCanvas.tsx`]: `dir:${UI}/timeline/canvas`,
      [`${UI}/timeline/panels/TimelinePanel.tsx`]: `dir:${UI}/timeline/panels`,
    });
    expect(tree.layerAnchor).toEqual({
      flow: 'group:flow',
      legacy: 'group:ui',
      timeline: 'group:timeline',
    });

    expect(projection.names).toEqual(['flow', 'legacy', 'timeline']);
    expect(projection.fileLayer[`${UI}/flow/canvas/FlowCanvas.tsx`]).toBe('flow');
    expect(projection.fileLayer[`${UI}/index.ts`]).toBe('legacy');
    expect(projection.layers.find((layer) => layer.name === 'flow')?.files).toEqual([
      `${UI}/flow/canvas/FlowCanvas.tsx`,
      `${UI}/flow/panels/FlowPanel.tsx`,
    ]);
    expect(projection.layerEdges).toEqual([]);
  });

  it('配置与规则层正交：只配 display 时规则层仍是零配置自动推导', () => {
    const config = resolveConfig({ display: CONFIG.display ?? null });
    expect(config.layers).toBeNull();
    expect(config.display?.groups.map((group) => group.name)).toEqual(['flow', 'timeline', 'ui']);
    const projection = projectLayers(snapshot(), config);
    expect(projection.display.root).toBe('display:root');
    expect(projection.names.length).toBeGreaterThan(0);
    // 零配置自动层的锚点同样由 core 产出
    for (const name of projection.names) {
      expect(projection.display.layerAnchor[name]).toBeDefined();
    }
  });

  it('未命中配置前缀的文件退回自动目录子树，和显式组共同挂确定合成根', () => {
    const files = [...FILES, 'src/misc/Misc.ts'];
    const config = resolveConfig({
      ...CONFIG,
      layers: { ...CONFIG.layers, misc: ['src/misc'] },
    });
    const tree = projectLayers(snapshot(files), config).display;
    expect(tree.root).toBe('display:root');
    const root = tree.nodes.find((node) => node.id === 'display:root');
    expect(root?.label).toBe('（根目录）');
    expect(root?.children).toEqual(['group:ui', 'dir:src/misc']);
    const byId = new Map(tree.nodes.map((node) => [node.id, node]));
    expect(byId.get('group:ui')?.parent).toBe('display:root');
    expect(byId.get('dir:src/misc')?.parent).toBe('display:root');
    expect(tree.fileParent['src/misc/Misc.ts']).toBe('dir:src/misc');
    expect(tree.layerAnchor.misc).toBe('dir:src/misc');
    expect(tree.fileParent['src/features/flow2/ui/index.ts']).toBe('group:ui');
  });

  it('输入文件乱序 / 配置组乱序：输出 JSON 逐字节一致且 children 按路径升序', () => {
    const config = resolveConfig(CONFIG);
    const projection = projectLayers(snapshot(), config);
    const forward = projection.display;
    const reversed = projectLayers(snapshot([...FILES].reverse()), config).display;
    expect(JSON.stringify(reversed)).toBe(JSON.stringify(forward));
    const tree = buildDisplayTree(snapshot([...FILES].reverse()), projection.fileLayer, {
      display: config.display,
    });
    expect(JSON.stringify(tree)).toBe(JSON.stringify(forward));
    // 每个 children 数组按子节点完整路径排序（同路径再按稳定 ID）
    const byId = new Map(tree.nodes.map((node) => [node.id, node]));
    for (const node of tree.nodes) {
      const children = node.children.map((id) => byId.get(id)!);
      const sorted = [...children].sort((left, right) =>
        left.path < right.path ? -1 : left.path > right.path ? 1 : left.id < right.id ? -1 : left.id > right.id ? 1 : 0,
      );
      expect(children.map((child) => child.id)).toEqual(sorted.map((child) => child.id));
    }
  });

  it('配置校验：重名 / 未知父 / 环 / 重复前缀 / 非法路径均报 ConfigError', () => {
    const bad = (groups: unknown): (() => unknown) => () =>
      resolveConfig({ display: { groups } } as unknown as ScadaConfigInput);
    expect(() => resolveConfig({ display: [] as never })).toThrow(ConfigError);
    expect(bad([{ name: 'a' }, { name: 'a' }])).toThrow(/name 重复/);
    expect(bad([{ name: 'a', parent: 'nope' }])).toThrow(/引用未知组/);
    expect(bad([{ name: 'a', parent: 'b' }, { name: 'b', parent: 'a' }])).toThrow(/父子环/);
    expect(bad([{ name: 'a', paths: ['src/a'] }, { name: 'b', paths: ['src/a/'] }])).toThrow(/重复/);
    expect(bad([{ name: 'a', paths: ['../outside'] }])).toThrow(ConfigError);
    expect(bad([{ name: 'a', paths: ['/abs/path'] }])).toThrow(ConfigError);
    expect(bad([{ name: 'a', paths: 'src/a' }])).toThrow(ConfigError);
    expect(resolveConfig({ display: { groups: [] } }).display).toBeNull();
  });
});
