import { describe, expect, it } from 'vitest';
import cytoscape from 'cytoscape';

import { buildElements } from './elements';
import type { GraphModel, GraphNode } from './model';
import {
  CANVAS_FILLS,
  DIR_DEPTH_BORDER_WIDTHS,
  DIR_MAX_DEPTH,
  DIR_PALETTE,
  DIR_TONE_COUNT,
  GRAPH_STYLES,
  LEAF_FILLS,
} from './styles';

interface StyleEntry {
  readonly selector: string;
  readonly style: Record<string, unknown>;
}

const styles = GRAPH_STYLES as unknown as readonly StyleEntry[];

type RGB = readonly [number, number, number];

function rgbOf(hex: string): RGB {
  const value = hex.replace('#', '');
  return [0, 2, 4].map((offset) => parseInt(value.slice(offset, offset + 2), 16)) as unknown as RGB;
}

function luminance(hex: string): number {
  const [r, g, b] = rgbOf(hex).map((channel) => {
    const value = channel / 255;
    return value <= 0.03928 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrast(background: string, foreground: string): number {
  const [high, low] = [luminance(background), luminance(foreground)].sort((a, b) => b - a);
  return ((high ?? 0) + 0.05) / ((low ?? 0) + 0.05);
}

function blend(fill: string, backdrop: string, opacity: number): string {
  const channels = rgbOf(fill).map((value, index) =>
    Math.round(value * opacity + rgbOf(backdrop)[index]! * (1 - opacity)),
  );
  return `#${channels.map((value) => value.toString(16).padStart(2, '0')).join('')}`;
}

function classesOf(element: ReturnType<typeof buildElements>[number]): string[] {
  return element.classes.split(' ').filter(Boolean);
}

function node(
  id: string,
  kind: GraphNode['kind'],
  parent: string | null,
  signal: GraphNode['signal'] = 'normal',
): GraphNode {
  return {
    id,
    label: id,
    kind,
    signal,
    parent,
    meta: { red: signal === 'red' ? 1 : 0, amber: 0, added: false, changed: false, entry: false },
  };
}

describe('包裹块结构色 · 暗色主题与样式边界', () => {
  it('容器样式只锚定 .kind-dir；告警/计划背景只匹配文件与规则层叶子', () => {
    expect(styles.some((entry) => entry.selector.includes('node:parent'))).toBe(false);
    const base = styles.find((entry) => entry.selector === 'node.kind-dir')?.style;
    expect(base?.['background-color']).toBe('#182534');
    expect(base?.['compound-sizing-wrt-labels']).toBe('include');
    expect(base?.padding).toBe('12px');

    for (let tone = 0; tone < DIR_TONE_COUNT; tone += 1) {
      for (let depth = 1; depth <= DIR_MAX_DEPTH; depth += 1) {
        const swatch = DIR_PALETTE[tone]?.[depth - 1];
        const rule = styles.find(
          (entry) => entry.selector === `node.kind-dir.dir-tone-${tone}.dir-depth-${depth}`,
        );
        expect(rule?.style['background-color']).toBe(swatch?.background);
        expect(rule?.style['border-color']).toBe(swatch?.border);
        expect(rule?.style['border-width']).toBe(DIR_DEPTH_BORDER_WIDTHS[depth - 1]);
      }
    }

    const colored = styles.filter(
      (entry) =>
        typeof entry.style['background-color'] === 'string' &&
        /signal-|plan-/.test(entry.selector),
    );
    expect(colored.length).toBeGreaterThanOrEqual(7);
    for (const entry of colored) {
      for (const selector of entry.selector.split(',').map((part) => part.trim())) {
        expect(selector).toMatch(/^node\.kind-(file|layer)\.(signal|plan)-/);
      }
    }

    const redContainer = styles.find((entry) => entry.selector === 'node.kind-dir.signal-red');
    expect(redContainer?.style['border-color']).toBe('#ef4444');
    expect(redContainer?.style['background-color']).toBeUndefined();
    expect(redContainer?.style.color).toBeUndefined();
  });

  it('depth 1..4 明度阶梯逐级提亮；顶层 6 色相相互可区分且明度接近', () => {
    expect(DIR_PALETTE).toHaveLength(6);
    const firstLuminances: number[] = [];
    for (const swatches of DIR_PALETTE) {
      expect(swatches).toHaveLength(4);
      const lums = swatches.map((swatch) => luminance(swatch.background));
      firstLuminances.push(lums[0]!);
      for (let index = 1; index < lums.length; index += 1) {
        expect(lums[index]!).toBeGreaterThan(lums[index - 1]!);
      }
      for (const [index, swatch] of swatches.entries()) {
        expect(contrast(swatch.background, CANVAS_FILLS[0]!)).toBeGreaterThanOrEqual(
          index === 0 ? 1.15 : 1.2,
        );
        expect(contrast(swatch.background, CANVAS_FILLS[1]!)).toBeGreaterThanOrEqual(1.22);
        // 边框在各自底色上必须可辨（越深越克制，但仍高于 1.3）
        expect(contrast(swatch.border, swatch.background)).toBeGreaterThanOrEqual(1.3);
      }
      expect(contrast(swatches[3]!.background, CANVAS_FILLS[0]!)).toBeGreaterThanOrEqual(1.4);
      expect(contrast(swatches[3]!.background, swatches[0]!.background)).toBeGreaterThanOrEqual(
        1.17,
      );
    }
    expect(new Set(DIR_PALETTE.map((swatches) => swatches[0]!.background)).size).toBe(6);
    expect(Math.max(...firstLuminances) - Math.min(...firstLuminances)).toBeLessThan(0.001);
  });

  it('所有叶子/规则层填充相对最深容器保留 ≥1.4 对比；拟删合成后仍 ≥1.25', () => {
    const deepest = DIR_PALETTE.flatMap((swatches) => swatches[3]!).map((swatch) => swatch.background);
    for (const [name, fill] of Object.entries(LEAF_FILLS)) {
      for (const container of deepest) {
        expect(contrast(fill, container), `${name} on ${container}`).toBeGreaterThanOrEqual(1.4);
      }
    }
    for (const container of deepest) {
      const composited = blend(LEAF_FILLS.planRemove, container, 0.72);
      expect(contrast(composited, container)).toBeGreaterThanOrEqual(1.25);
    }
  });
});

describe('包裹块结构色 · Cytoscape class 分配', () => {
  const graph: GraphModel = {
    level: 'ALL',
    title: 'tone fixture',
    nodes: [
      node('dir:app', 'dir', null, 'red'),
      node('dir:docs', 'dir', null),
      node('dir:empty', 'dir', null),
      node('dir:zest', 'dir', null),
      node('dir:app/flow', 'dir', 'dir:app'),
      node('dir:app/panels', 'dir', 'dir:app'),
      node('dir:app/flow/canvas', 'dir', 'dir:app/flow'),
      node('dir:app/flow/canvas/deep', 'dir', 'dir:app/flow/canvas'),
      node('dir:app/flow/canvas/deep/deeper', 'dir', 'dir:app/flow/canvas/deep'),
      node('file:x/a.ts', 'file', 'dir:app/flow/canvas', 'red'),
      node('layer:ui', 'layer', 'dir:app/panels', 'red'),
    ],
    edges: [],
  };

  it('顶层分支按稳定次序分色，子目录继承同色相只升 depth；空容器也带 .kind-dir 结构 class', () => {
    const byId = new Map(buildElements(graph, {}, null).map((element) => [element.data.id, element]));
    const classes = (id: string): string[] => classesOf(byId.get(id)!);
    expect(classes('dir:app')).toEqual(
      expect.arrayContaining(['kind-dir', 'dir-tone-0', 'dir-depth-1']),
    );
    expect(classes('dir:docs')).toEqual(
      expect.arrayContaining(['kind-dir', 'dir-tone-1', 'dir-depth-1']),
    );
    expect(classes('dir:zest')).toEqual(
      expect.arrayContaining(['kind-dir', 'dir-tone-3', 'dir-depth-1']),
    );
    expect(classes('dir:empty')).toEqual(
      expect.arrayContaining(['kind-dir', 'dir-tone-2', 'dir-depth-1']),
    );

    for (const id of ['dir:app/flow', 'dir:app/panels']) {
      expect(classes(id)).toEqual(expect.arrayContaining(['dir-tone-0', 'dir-depth-2']));
    }
    expect(classes('dir:app/flow/canvas')).toEqual(
      expect.arrayContaining(['dir-tone-0', 'dir-depth-3']),
    );
    expect(classes('dir:app/flow/canvas/deep')).toEqual(
      expect.arrayContaining(['dir-tone-0', 'dir-depth-4']),
    );
    // 超过 4 层的后代仍继承同一分支色相，视觉深度封顶 4。
    expect(classes('dir:app/flow/canvas/deep/deeper')).toEqual(
      expect.arrayContaining(['dir-tone-0', 'dir-depth-4']),
    );

    const leaf = classes('file:x/a.ts');
    expect(leaf).toEqual(expect.arrayContaining(['kind-file', 'signal-red']));
    expect(leaf.some((name) => name.startsWith('dir-'))).toBe(false);
    const layer = classes('layer:ui');
    expect(layer).toEqual(expect.arrayContaining(['kind-layer', 'signal-red']));
    expect(layer.some((name) => name.startsWith('dir-'))).toBe(false);
  });

  it('Cytoscape 真实解析：红子树只把容器边框染红，填充仍保持各分支/深度的结构色', () => {
    const cy = cytoscape({
      headless: true,
      styleEnabled: true,
      style: GRAPH_STYLES,
      layout: { name: 'preset' },
      elements: buildElements(graph, {}, null) as never,
    });
    cy.layout({ name: 'preset' }).run();
    const value = (id: string, property: string): string =>
      (
        cy.getElementById(id) as unknown as {
          pstyle(name: string): { strValue: string };
        }
      ).pstyle(property).strValue;
    expect(value('dir:app', 'background-color')).toBe('rgb(19,40,36)');
    expect(value('dir:app', 'border-color')).toBe('rgb(239,68,68)');
    expect(value('dir:app/flow', 'background-color')).toBe('rgb(21,45,41)');
    expect(value('dir:docs', 'background-color')).toBe('rgb(20,39,43)');
    // 没有子节点、没有 parent 关系的空 dir 仍靠 .kind-dir 拿到底色。
    expect(value('dir:empty', 'background-color')).toBe('rgb(24,37,52)');
    expect(value('file:x/a.ts', 'background-color')).toBe('rgb(122,51,63)');
    expect(value('layer:ui', 'background-color')).toBe('rgb(122,51,63)');
    expect(value('dir:app', 'background-color')).not.toBe(
      value('file:x/a.ts', 'background-color'),
    );
  });
});
