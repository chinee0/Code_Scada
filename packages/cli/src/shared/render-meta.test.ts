import { describe, expect, it } from 'vitest';

import {
  edgeCrossSuffix,
  edgeKindTag,
  renderSamplingLine,
  renderTouchedLayersLine,
} from './render-meta.js';
import type { AggregatedEdgeRef } from '@code-scada/core';
import type { LayerProjection, StructuralDelta } from '@code-scada/core';

/** 报告头部的两条"透明度"信息：采样边界、触及层分布。 */

function ref(overrides: Partial<AggregatedEdgeRef> = {}): AggregatedEdgeRef {
  return {
    from: 'a.ts',
    to: 'b.ts',
    kind: 'value',
    fromLayer: null,
    toLayer: null,
    isCrossLayer: false,
    ...overrides,
  };
}

function delta(overrides: Partial<StructuralDelta['files']> = {}): StructuralDelta {
  return {
    base: { kind: 'workspace' },
    head: { kind: 'workspace' },
    summary: '',
    files: { added: [], removed: [], changed: [], locSurges: [], ...overrides },
    declsAdded: [],
    declsRemoved: [],
    edgesAdded: [],
    edgesRemoved: [],
    alertsRaised: [],
    alertsCleared: [],
    cyclesAdded: [],
  } as unknown as StructuralDelta;
}

function projection(fileLayer: Record<string, string>): LayerProjection {
  return {
    names: [...new Set(Object.values(fileLayer))],
    fileLayer,
    layers: [],
    layerEdges: [],
  } as unknown as LayerProjection;
}

describe('报告头 · 采样边界', () => {
  it('没有统计也没有 scope 时不输出该行', () => {
    expect(renderSamplingLine({})).toBeNull();
  });

  it('统计齐全时给出文件数 / 测试 / 规则排除 / 剪枝目录', () => {
    const line = renderSamplingLine({
      samplingStats: {
        sampled: 188,
        excludedTests: 24,
        excludedByRule: 3,
        prunedDirs: ['tests', 'src/theme'],
      },
      samplingInclude: ['src/features/sample'],
    });
    expect(line).toContain('188 文件');
    expect(line).toContain('scope: src/features/sample');
    expect(line).toContain('跳过测试 24 文件');
    expect(line).toContain('规则排除 3 文件');
    expect(line).toContain('剪枝目录：tests、src/theme');
  });

  it('剪枝目录超过 6 个时截断并写总数', () => {
    const prunedDirs = ['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h'];
    const line = renderSamplingLine({
      samplingStats: { sampled: 1, excludedTests: 0, excludedByRule: 0, prunedDirs },
    });
    expect(line).toContain('a、b、c、d、e、f');
    expect(line).not.toContain('a、b、c、d、e、f、g');
    expect(line).toContain('等共 8 个');
  });
});

describe('报告头 · 触及层分布', () => {
  it('按数量降序、层名升序，并给出文件总数', () => {
    const line = renderTouchedLayersLine(
      delta({ added: ['src/ui/a.ts'], changed: ['src/drivers/b.ts', 'src/ui/c.ts'] }),
      projection({
        'src/ui/a.ts': 'sample-ui',
        'src/ui/c.ts': 'sample-ui',
        'src/drivers/b.ts': 'sample-drivers',
      }),
    );
    expect(line).toContain('sample-ui 2');
    expect(line).toContain('sample-drivers 1');
    expect(line).toContain('共 3 文件');
    // ui 在前（数量多）
    expect(line?.indexOf('sample-ui')).toBeLessThan(line?.indexOf('sample-drivers') ?? -1);
  });

  it('没有变动文件或没有投影时不输出', () => {
    expect(renderTouchedLayersLine(delta(), projection({}))).toBeNull();
    expect(
      renderTouchedLayersLine(delta({ added: ['a.ts'] }), null),
    ).toBeNull();
  });

  it('删除文件未传 baseProjection 时落入 _unlayered，不会错归到首个业务层', () => {
    const cur = projection({ 'src/core/live.ts': 'sample-core', 'src/ui/page.tsx': 'sample-ui' });
    const line = renderTouchedLayersLine(delta({ removed: ['src/ui/old.tsx'] }), cur);
    expect(line).toContain('_unlayered 1');
    expect(line).not.toContain('sample-core');
  });

  it('提供 baseProjection 时，删除文件按 base 侧层归属计入原所属层', () => {
    const cur = projection({ 'src/core/live.ts': 'sample-core' });
    const base = projection({ 'src/core/live.ts': 'sample-core', 'src/ui/old.tsx': 'sample-ui' });
    const line = renderTouchedLayersLine(delta({ removed: ['src/ui/old.tsx'] }), cur, base);
    expect(line).toContain('sample-ui 1');
    expect(line).not.toContain('_unlayered');
  });
});

describe('报告头 · 依赖标签', () => {
  it('kind 标签与跨层后缀分离，verbose 才带跨层', () => {
    const cross = ref({ kind: 'value+type', fromLayer: 'core', toLayer: 'ui', isCrossLayer: true });
    expect(edgeKindTag(cross)).toBe('[value+type]');
    expect(edgeCrossSuffix(cross, false)).toBe('');
    expect(edgeCrossSuffix(cross, true)).toContain('跨层 core → ui');
    expect(edgeCrossSuffix(ref(), true)).toBe('');
  });
});
