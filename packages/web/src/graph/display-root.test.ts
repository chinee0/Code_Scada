import { describe, expect, it } from 'vitest';

import type { ApiDisplayTree } from '../drivers/api-types';
import {
  displayParentFor,
  displayRenderParent,
  includedDisplayIds,
  makeDisplayContainers,
} from './display';
import type { GraphNode } from './model';

const ROOT = 'dir:src/features/flow2';
const UI = 'dir:src/features/flow2/ui';
const FLOW = 'dir:src/features/flow2/ui/flow';

const tree: ApiDisplayTree = {
  root: ROOT,
  nodes: [
    { id: ROOT, label: 'flow2', path: 'src/features/flow2', parent: null, children: [UI] },
    {
      id: UI,
      label: 'ui',
      path: 'src/features/flow2/ui',
      parent: ROOT,
      children: [FLOW],
    },
    {
      id: FLOW,
      label: 'flow',
      path: 'src/features/flow2/ui/flow',
      parent: UI,
      children: [],
    },
  ],
  fileParent: {
    'src/features/flow2/index.ts': ROOT,
    'src/features/flow2/ui/a.ts': UI,
    'src/features/flow2/ui/flow/canvas.ts': FLOW,
  },
  layerAnchor: {
    core: ROOT,
    ui: UI,
    flow: UI,
  },
};

function dirNode(id: string, label: string, parent: string | null): GraphNode {
  return {
    id,
    label,
    kind: 'dir',
    parent,
    signal: 'normal',
    meta: { red: 0, amber: 0, added: false, changed: false, entry: false },
  };
}

describe('展示树根画框不可见（Web 呈现适配）', () => {
  it('挂到根的父级一律提为顶层；根下文件、拟删幽灵和根锚规则层 parent 为 null', () => {
    expect(displayRenderParent(tree, ROOT)).toBeNull();
    expect(displayRenderParent(tree, UI)).toBe(UI);
    expect(displayRenderParent(tree, null)).toBeNull();

    expect(displayParentFor(tree, 'src/features/flow2/index.ts')).toBeNull();
    expect(displayParentFor(tree, 'src/features/flow2/gone.ts')).toBeNull();
    expect(displayParentFor(tree, 'src/features/flow2/ui/a.ts')).toBe(UI);
    expect(displayParentFor(tree, 'src/features/flow2/ui/flow/canvas.ts')).toBe(FLOW);

    const included = includedDisplayIds(tree, [null, UI, FLOW]);
    expect(included.has(ROOT)).toBe(false);
    expect(included.has(UI)).toBe(true);
    expect(included.has(FLOW)).toBe(true);
  });

  it('makeDisplayContainers 跳过根：根的直接子目录成为顶层包裹块，子目录继续嵌套', () => {
    const children: GraphNode[] = [
      {
        id: 'file:index.ts',
        label: 'index.ts',
        kind: 'file',
        parent: displayParentFor(tree, 'src/features/flow2/index.ts'),
        signal: 'normal',
        meta: { red: 0, amber: 0, added: false, changed: false, entry: true },
      },
      {
        id: 'file:a.ts',
        label: 'a.ts',
        kind: 'file',
        parent: displayParentFor(tree, 'src/features/flow2/ui/a.ts'),
        signal: 'normal',
        meta: { red: 0, amber: 0, added: false, changed: false, entry: false },
      },
      {
        id: 'file:canvas.ts',
        label: 'canvas.ts',
        kind: 'file',
        parent: displayParentFor(tree, 'src/features/flow2/ui/flow/canvas.ts'),
        signal: 'normal',
        meta: { red: 0, amber: 0, added: false, changed: false, entry: false },
      },
      {
        id: 'layer:core',
        label: 'core',
        kind: 'layer',
        parent: displayRenderParent(tree, tree.layerAnchor['core'] ?? null),
        signal: 'normal',
        meta: { red: 0, amber: 0, added: false, changed: false, entry: false },
      },
    ];
    const included = includedDisplayIds(tree, children.map((item) => item.parent));
    const containers = makeDisplayContainers(tree, included, children);
    const byId = new Map(containers.map((item) => [item.id, item]));
    expect([...byId.keys()].sort()).toEqual([UI, FLOW]);
    expect(byId.has(ROOT)).toBe(false);
    expect(byId.get(UI)?.parent).toBeNull();
    expect(byId.get(FLOW)?.parent).toBe(UI);
    expect(containers.every((item) => item.kind === 'dir')).toBe(true);

    // 只有根锚规则层时不需要任何包裹块。
    expect(makeDisplayContainers(tree, new Set([ROOT]), [children[3]!])).toEqual([]);
    // 目录本身仍可被适配层接收为容器节点（空容器/折叠态不依赖 node:parent）。
    expect(dirNode(UI, 'ui', null).kind).toBe('dir');
  });
});
