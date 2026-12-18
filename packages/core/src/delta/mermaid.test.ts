/**
 * Mermaid 确定性导出的单测（Step M1）。
 *
 * 六组断言对应六条硬约束：
 * 1. 四档粒度语义（含 impact 的空种子回退与 all 的 maxNodes 裁剪）；
 * 2. 保留字 / 特殊字符路径：ID 只能是 `n\d+` / `sg\d+`，标签必须转义；
 * 3. `linkStyle` 索引与实际边数严格对齐（越界会直接炸掉 Mermaid 渲染）；
 * 4. 预留 proposal 叠加态样式（planAdd / planMod / planRemove + 违规边）；
 * 5. 逐字节确定性：正序 / 逆序插入同一内容 → 同一个 SHA-256；
 * 6. 指标自洽：`lineCount` / `estimatedTokens` 必须能由 `code` 反算。
 */

import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import {
  MermaidError,
  SCHEMA_VERSION,
  diffSnapshots,
  evaluateAlerts,
  projectLayers,
  renderMermaid,
  resolveConfig,
} from '../index.js';
import type { ScadaConfigInput, Snapshot, SnapshotEdge } from '../index.js';

/* ------------------------------------------------------------------ */
/* 夹具                                                                */
/* ------------------------------------------------------------------ */

type EdgeSeed = readonly [string, string, boolean?];

function subset(paths: readonly string[], edges: readonly EdgeSeed[]): Snapshot {
  return {
    schemaVersion: SCHEMA_VERSION,
    root: '',
    files: paths.map((path) => ({ path, loc: 1, topLevelDecls: [] })),
    edges: edges.map(([from, to, typeOnly]) => ({
      from,
      to,
      type: 'imports' as const,
      typeOnly: typeOnly === true,
      line: 1,
      targetKind: 'internal' as const,
      confidence: 'certain' as const,
    })),
  };
}

const LAYERS: ScadaConfigInput = {
  layers: { alpha: ['src/a'], beta: ['src/b'] },
  rules: { allowed: [{ from: 'alpha', to: ['beta'] }] },
};

function analyze(snapshot: Snapshot, configInput: ScadaConfigInput = LAYERS) {
  const config = resolveConfig(configInput);
  const projection = projectLayers(snapshot, config);
  const alerts = evaluateAlerts({ snapshot, projection, config });
  return { config, projection, alerts };
}

function sha(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** 输出里所有"边行"（节点定义行之外的行）。 */
function edgeLines(code: string): string[] {
  return code
    .split('\n')
    .filter((line) => /^\s+n\d+ (-->|-.->|==|-\.)/.test(line));
}

/* ------------------------------------------------------------------ */
/* 1. 四档粒度                                                         */
/* ------------------------------------------------------------------ */

describe('L1 · 层间拓扑', () => {
  const paths = ['src/a/x.ts', 'src/a/z.ts', 'src/b/y.ts'];
  /** beta → alpha 未在 allowed 里 → 红灯；只有一条方向，刻意不构成环。 */
  const illegal = subset(paths, [['src/b/y.ts', 'src/a/x.ts']]);
  /** alpha → beta 合法 → 普通实线。 */
  const legal = subset(paths, [['src/a/x.ts', 'src/b/y.ts']]);

  it('层标签带文件数与红灯数，跨层红灯走有向粗箭头 == 并标红', () => {
    const { projection, alerts } = analyze(illegal);
    const result = renderMermaid({
      snapshot: illegal,
      projection,
      alerts,
      repoName: 'demo',
      baselineLabel: 'main@abc1234',
      languages: ['ts'],
      options: { level: 'L1' },
    });

    expect(result.options.level).toBe('L1');
    expect(result.code.startsWith('%%')).toBe(true);
    expect(result.code).toContain('flowchart LR');
    expect(result.code).toContain('%% 仓库: demo');
    expect(result.code).toContain('基线: main@abc1234');
    expect(result.code).toContain('语言: ts');
    expect(result.code).toContain('alpha (2 文件) · ✖ 红1');
    expect(result.code).toContain('beta (1 文件) · ✖ 红1');
    expect(result.code).toMatch(/n\d+ == "✖ 红1 · 1 依赖" ==> n\d+/);
    expect(result.code).toMatch(/linkStyle \d+ stroke:#e05a5a/);
  });

  it('显式 display.groups 的顶层命名组仍是可见子图，合成根画框不导出', () => {
    const base = 'src/features/flow2/ui';
    const snapshot = subset([`${base}/flow/canvas/Canvas.tsx`, `${base}/flow/panels/Panel.tsx`], []);
    const { projection, alerts } = analyze(snapshot, {
      layers: { flow: [`${base}/flow`] },
      display: { groups: [{ name: 'ui', paths: [base] }] },
    });
    expect(projection.display.root).toBe('display:root');
    expect(projection.display.layerAnchor['flow']).toBe(`dir:${base}/flow`);
    const result = renderMermaid({
      snapshot,
      projection,
      alerts,
      options: { level: 'L1' },
    });
    expect(result.code).toContain('  subgraph sg1["ui"]');
    expect(result.code).not.toContain('（根目录）');
    expect(result.code.match(/^\s+subgraph /gm)?.length).toBe(2);
  });

  it('合法跨层边走普通实线并带依赖条数', () => {
    const { projection, alerts } = analyze(legal);
    const result = renderMermaid({ snapshot: legal, projection, alerts });
    expect(result.edgeCount).toBe(1);
    expect(result.code).toMatch(/n\d+ -->\|"1 依赖"\| n\d+/);
    expect(result.code).not.toContain('linkStyle');
  });

  it('跳过 from === to 自环（与画布 L1 一致）', () => {
    const intra = subset(paths, [['src/a/x.ts', 'src/a/z.ts']]);
    const { projection, alerts } = analyze(intra);
    const result = renderMermaid({ snapshot: intra, projection, alerts });
    expect(result.nodeCount).toBe(2);
    expect(result.edgeCount).toBe(0);
    for (const line of edgeLines(result.code)) {
      const ids = line.match(/n\d+/g) ?? [];
      expect(ids[0]).not.toBe(ids[1]);
    }
  });

  it('direction=TB 与 no-header 生效', () => {
    const { projection, alerts } = analyze(legal);
    const result = renderMermaid({
      snapshot: legal,
      projection,
      alerts,
      options: { level: 'L1', direction: 'TB', includeHeader: false },
    });
    expect(result.code.startsWith('flowchart TB')).toBe(true);
    expect(result.code).not.toContain('%% ');
  });

  it('L1 层节点挂进 layerAnchor 展示容器：项目根画框不导出，子目录子图保留', () => {
    const intra = subset(paths, [['src/a/x.ts', 'src/a/z.ts']]);
    const { projection, alerts } = analyze(intra);
    const result = renderMermaid({ snapshot: intra, projection, alerts, options: { level: 'L1' } });

    expect(result.code).toMatch(
      /^  subgraph sg1\["a"\]\n    n\d+\["alpha \(2 文件\)"\]:::existing\n  end\n  subgraph sg2\["b"\]\n    n\d+\["beta \(1 文件\)"\]:::existing\n  end/m,
    );
    expect(result.code).not.toContain('subgraph sg1["src"]');
    expect(result.nodeCount).toBe(2);
  });
});

describe('L2 · 指定层子图 + 边界参考', () => {
  const snapshot = subset(
    ['src/a/b.ts', 'src/a/end/a[1].ts', 'src/b/c.ts'],
    [
      ['src/a/b.ts', 'src/b/c.ts'],
      ['src/a/end/a[1].ts', 'src/a/b.ts'],
    ],
  );

  it('层内按展示树嵌套子图（根不包裹：a → end），跨界邻居仍按规则层分组', () => {
    const { projection, alerts } = analyze(snapshot);
    const result = renderMermaid({
      snapshot,
      projection,
      alerts,
      options: { level: 'L2', layer: 'alpha' },
    });

    expect(result.code).not.toContain('subgraph sg1["src"]');
    expect(result.code).toContain('  subgraph sg1["a"]');
    expect(result.code).toContain('    subgraph sg3["end"]');
    expect(result.code).toContain('  subgraph sg2["边界 · beta"]');
    expect(result.code).toMatch(/n\d+\["b\.ts"\]/);
    expect(result.code).toMatch(/n\d+\["end\/a\[1\]\.ts"\]/);
    expect(result.code).toMatch(/n\d+\["src\/b\/c\.ts"\]/);
    expect(result.nodeCount).toBe(3);
    expect(result.edgeCount).toBe(2);
    // subgraph / end 必须平衡，且 end 关闭在正确的缩进层级
    expect(result.code.match(/^\s+subgraph /gm)?.length).toBe(3);
    expect(result.code.match(/^\s+end$/gm)?.length).toBe(3);
    expect(result.code).toContain('    end\n  end\n  subgraph sg2');
  });

  it('层不存在时抛 MermaidError（宿主翻成 400）', () => {
    const { projection, alerts } = analyze(snapshot);
    expect(() =>
      renderMermaid({ snapshot, projection, alerts, options: { level: 'L2', layer: 'nope' } }),
    ).toThrow(MermaidError);
    expect(() =>
      renderMermaid({ snapshot, projection, alerts, options: { level: 'L2' } }),
    ).toThrow(/必须指定 layer/);
  });
});

describe('impact · 1 跳扩散与稳态回退', () => {
  const paths = ['src/a/iso.ts', 'src/a/x.ts', 'src/a/z.ts', 'src/b/y.ts'];
  const edges: readonly EdgeSeed[] = [
    ['src/a/x.ts', 'src/a/z.ts'],
    ['src/a/z.ts', 'src/b/y.ts'],
  ];
  const head = subset(paths, edges);
  const base = subset(['src/a/iso.ts', 'src/b/y.ts'], []);

  it('种子 = 异变文件，向外扩 1 跳，孤立文件不进图', () => {
    const { projection, alerts } = analyze(head);
    const delta = diffSnapshots(base, head, {
      base: { kind: 'baseline', name: 't0' },
      head: { kind: 'workspace' },
    });
    expect(delta.files.added).toContain('src/a/z.ts');

    const result = renderMermaid({
      snapshot: head,
      projection,
      alerts,
      delta,
      options: { level: 'impact' },
    });

    expect(result.code).toContain('x.ts');
    expect(result.code).toContain('z.ts');
    expect(result.code).toContain('y.ts');
    expect(result.code).not.toContain('iso.ts');
    expect(result.nodeCount).toBe(3);
  });

  it('无任何异变/告警/拟修改时回退为 L1 并写明原因（绝不产出空图）', () => {
    const { projection, alerts } = analyze(head);
    const result = renderMermaid({
      snapshot: head,
      projection,
      alerts,
      delta: null,
      options: { level: 'impact' },
    });

    expect(result.nodeCount).toBe(2); // alpha / beta 两个层节点
    expect(result.code).toContain('当前处于稳态（无异变与告警），已自动回退为 L1 总览');
    expect(result.code).toContain('alpha (3 文件)');
    expect(edgeLines(result.code).length).toBeGreaterThan(0);
  });
});

describe('all · 全量渲染与 maxNodes 裁剪', () => {
  const paths = ['src/a/a1.ts', 'src/a/a2.ts', 'src/a/a3.ts', 'src/a/a4.ts', 'src/a/a5.ts'];
  const snapshot = subset(paths, []);

  it('超上限按"拟修改 > 红灯 > 异变 > 路径升序"保留，并标注截断', () => {
    const { projection, alerts } = analyze(snapshot);
    const result = renderMermaid({
      snapshot,
      projection,
      alerts,
      proposal: {
        id: 'p1',
        title: '重构 a5',
        fileStatus: { 'src/a/a5.ts': 'plan-modify' },
      },
      options: { level: 'all', maxNodes: 2 },
    });

    expect(result.truncated).toBe(true);
    expect(result.omittedNodes).toBe(3);
    expect(result.nodeCount).toBe(2);
    expect(result.code).toContain('a5.ts');
    expect(result.code).toContain('a1.ts');
    expect(result.code).not.toContain('a3.ts');
    expect(result.code).toContain('已截断');
    expect(result.code).toMatch(/n\d+\["src\/a\/a5\.ts"\]:::planMod/);
  });

  it('未超上限时不标截断', () => {
    const { projection, alerts } = analyze(snapshot);
    const result = renderMermaid({
      snapshot,
      projection,
      alerts,
      options: { level: 'all', maxNodes: 120 },
    });
    expect(result.truncated).toBe(false);
    expect(result.omittedNodes).toBe(0);
    expect(result.nodeCount).toBe(5);
  });
});

/* ------------------------------------------------------------------ */
/* 2. 保留字 / 特殊字符                                                */
/* ------------------------------------------------------------------ */

describe('语法安全 · 保留字与特殊字符', () => {
  const snapshot = subset(
    ['src/end/end.ts', 'src/end/a[1].ts', 'src/end/q"uote.ts'],
    [
      ['src/end/end.ts', 'src/end/a[1].ts'],
      ['src/end/a[1].ts', 'src/end/q"uote.ts'],
    ],
  );

  it('节点/子图 ID 只可能是 n\\d+ / sg\\d+，绝不出现 end / graph / subgraph 当 ID', () => {
    const { projection, alerts } = analyze(snapshot);
    const result = renderMermaid({
      snapshot,
      projection,
      alerts,
      options: { level: 'all' },
    });

    for (const line of result.code.split('\n')) {
      const declared = /^\s+(\w+)\[/.exec(line);
      if (declared !== null) expect(declared[1]).toMatch(/^(n|sg)\d+$/);
    }
    // `end` 只作为 subgraph 的闭合关键字出现在行首
    for (const line of result.code.split('\n')) {
      if (line.trim().startsWith('end')) expect(line.trim()).toBe('end');
    }
  });

  it('标签里的 " 被转义成 #quot;，不破坏引号包裹', () => {
    const { projection, alerts } = analyze(snapshot);
    const result = renderMermaid({ snapshot, projection, alerts, options: { level: 'all' } });
    expect(result.code).toContain('q#quot;uote.ts');
    expect(result.code).not.toContain('"q"uote.ts');
  });
});

/* ------------------------------------------------------------------ */
/* 3. linkStyle 索引对齐                                               */
/* ------------------------------------------------------------------ */

describe('linkStyle 与边数对齐', () => {
  const snapshot = subset(
    ['src/a/x.ts', 'src/a/z.ts', 'src/a/w.ts', 'src/a/v.ts'],
    [
      ['src/a/x.ts', 'src/a/z.ts'],
      ['src/a/z.ts', 'src/a/x.ts'],
    ],
  );

  it('每个 linkStyle 索引都落在 [0, edgeCount)，且严格递增', () => {
    const { projection, alerts } = analyze(snapshot);
    const result = renderMermaid({
      snapshot,
      projection,
      alerts,
      proposal: {
        id: 'p2',
        title: '加一条拟增边',
        fileStatus: { 'src/a/w.ts': 'plan-add' },
        edgeStatus: { 'src/a/w.ts\u0000src/a/v.ts': 'plan-add' },
      },
      options: { level: 'all' },
    });

    expect(result.code).toContain('-. "+plan" .->');
    // 环告警是红灯 → 那两条被渲染成**有向粗箭头**
    expect(result.code).toContain('== "✖ 违规" ==>');

    const lines = result.code.split('\n');
    const edges = edgeLines(result.code);
    expect(edges).toHaveLength(result.edgeCount);

    const indexes = lines
      .map((line) => /^\s+linkStyle (\d+)/.exec(line))
      .filter((match): match is RegExpExecArray => match !== null)
      .map((match) => Number(match[1]));
    expect(indexes.length).toBeGreaterThan(0);
    for (let index = 1; index < indexes.length; index += 1) {
      expect(indexes[index]!).toBeGreaterThan(indexes[index - 1]!);
    }
    for (const index of indexes) {
      expect(index).toBeGreaterThanOrEqual(0);
      expect(index).toBeLessThan(result.edgeCount);
    }

    // 每条违规边的索引必须正好是它在边行里的位置
    const violationAt = edges.findIndex((line) => line.includes('== "✖ 违规" ==>'));
    expect(violationAt).toBeGreaterThanOrEqual(0);
    expect(indexes).toContain(violationAt);
    const planAt = edges.findIndex((line) => line.includes('-. "+plan" .->'));
    expect(planAt).toBeGreaterThanOrEqual(0);
    expect(indexes).toContain(planAt);
  });
});

/* ------------------------------------------------------------------ */
/* 4. 预留 proposal 叠加态                                             */
/* ------------------------------------------------------------------ */

describe('proposal 叠加态（Step M2 挂钩）', () => {
  it('planAdd / planMod / planRemove 三种样式都能产出', () => {
    const snapshot = subset(
      ['src/a/x.ts', 'src/a/z.ts', 'src/a/w.ts'],
      [['src/a/x.ts', 'src/a/z.ts']],
    );
    const { projection, alerts } = analyze(snapshot);
    const result = renderMermaid({
      snapshot,
      projection,
      alerts,
      proposal: {
        id: 'p3',
        title: '拆分 a',
        actor: 'agent',
        summary: '把 z 拆成 w',
        fileStatus: {
          'src/a/x.ts': 'plan-add',
          'src/a/z.ts': 'plan-modify',
          'src/a/w.ts': 'plan-remove',
        },
      },
      options: { level: 'all' },
    });

    expect(result.code).toContain(':::planAdd');
    expect(result.code).toContain(':::planMod');
    expect(result.code).toContain(':::planRemove');
    expect(result.code).toContain('%% 拟修改: 拆分 a（agent） · 涉及 3 文件');
    for (const cls of ['planAdd', 'planMod', 'planRemove']) {
      expect(result.code).toContain(`classDef ${cls}`);
      expect(result.code).toContain('stroke-dasharray: 5 5');
    }
  });
});

/* ------------------------------------------------------------------ */
/* 4.5 M1 复核缺陷回归（M2 修掉的 5 处）                                */
/* ------------------------------------------------------------------ */

describe('M1 复核缺陷回归', () => {
  const LAYERED: ScadaConfigInput = {
    layers: { alpha: ['src/a'], beta: ['src/b'] },
    rules: { allowed: [{ from: 'alpha', to: ['beta'] }], forbidden: [{ from: 'alpha', to: ['beta'] }] },
  };

  it('amber 提示不升格为红色违规边（未归层只算提示）', () => {
    const snapshot = subset(
      ['src/a/x.ts', 'src/z/y.ts'],
      [['src/a/x.ts', 'src/z/y.ts']],
    );
    const config = resolveConfig({
      layers: { alpha: ['src/a'] },
      rules: { unlayered: 'notice' },
    });
    const projection = projectLayers(snapshot, config);
    const alerts = evaluateAlerts({ snapshot, projection, config });
    expect(alerts.some((alert) => alert.severity === 'amber')).toBe(true);

    const result = renderMermaid({ snapshot, projection, alerts, options: { level: 'all' } });
    expect(result.code).not.toContain('==>');
    expect(result.code).toMatch(/n\d+ --> n\d+/);
  });

  it('违规优先于 planAdd：红边不被青色拟增边吞掉', () => {
    const snapshot = subset(['src/a/x.ts', 'src/b/y.ts'], [['src/a/x.ts', 'src/b/y.ts']]);
    const config = resolveConfig(LAYERED);
    const projection = projectLayers(snapshot, config);
    const alerts = evaluateAlerts({ snapshot, projection, config });
    expect(alerts.some((alert) => alert.severity === 'red')).toBe(true);

    const result = renderMermaid({
      snapshot,
      projection,
      alerts,
      proposal: {
        id: 'p3',
        title: '把已存在的红边再声明一次',
        fileStatus: {},
        edgeStatus: { 'src/a/x.ts\u0000src/b/y.ts': 'plan-add' },
      },
      options: { level: 'all' },
    });
    expect(result.code).toContain('== "✖ 违规" ==>');
    expect(result.code).not.toContain('-. "+plan" .->');
  });

  it('L2 边界节点不因被过滤的 type-only 边变成孤儿', () => {
    const snapshot = subset(
      ['src/a/b.ts', 'src/b/c.ts'],
      [['src/a/b.ts', 'src/b/c.ts', true]],
    );
    const { projection, alerts } = analyze(snapshot);
    const result = renderMermaid({
      snapshot,
      projection,
      alerts,
      options: { level: 'L2', layer: 'alpha' },
    });
    expect(result.code).not.toContain('边界');
    expect(result.nodeCount).toBe(1);
    expect(result.edgeCount).toBe(0);
  });

  it('拟删文件渲染为 planRemove + 「✕ … [拟删]」，根画框下的幽灵文件保持在顶层', () => {
    const snapshot = subset(['src/a/x.ts'], []);
    const { projection, alerts } = analyze(snapshot);
    const result = renderMermaid({
      snapshot,
      projection,
      alerts,
      proposal: {
        id: 'p4',
        title: '删掉 gone.ts',
        fileStatus: { 'src/a/gone.ts': 'plan-remove' },
        removedFileLayers: { 'src/a/gone.ts': 'alpha' },
      },
      options: { level: 'impact' },
    });
    expect(result.code).toContain('✕ src/a/gone.ts [拟删]');
    expect(result.code).toContain(':::planRemove');
    expect(result.code).not.toContain('subgraph');
    expect(result.code).not.toContain('（已删除）');
  });

  it('不再输出重复的 class 行；planAdd 用青色 #38bdf8 虚线', () => {
    const snapshot = subset(['src/a/x.ts'], []);
    const { projection, alerts } = analyze(snapshot);
    const result = renderMermaid({
      snapshot,
      projection,
      alerts,
      proposal: {
        id: 'p5',
        title: '加文件',
        fileStatus: { 'src/a/x.ts': 'plan-add' },
        edgeStatus: {
          'src/a/x.ts\u0000src/a/y.ts': 'plan-add',
        },
      },
      options: { level: 'all' },
    });
    expect(result.code).not.toMatch(/^\s+class /m);
    expect(result.code).toContain('classDef planAdd fill:#0b1f2a,stroke:#38bdf8');
    expect(result.code).toContain('stroke-dasharray: 5 5');
  });
});

/* ------------------------------------------------------------------ */
/* 5. 逐字节确定性                                                     */
/* ------------------------------------------------------------------ */

describe('确定性 · 正序 / 逆序插入同一内容', () => {
  const cases: readonly { paths: readonly string[]; edges: readonly EdgeSeed[] }[] = [
    {
      paths: ['src/a/x.ts', 'src/a/z.ts', 'src/b/y.ts'],
      edges: [
        ['src/a/x.ts', 'src/a/z.ts'],
        ['src/a/z.ts', 'src/b/y.ts'],
      ],
    },
  ];

  it('SHA-256 完全一致（L1 / all 两档都验）', () => {
    for (const item of cases) {
      const forward = subset(item.paths, item.edges);
      const reversed = subset([...item.paths].reverse(), [...item.edges].reverse());

      for (const level of ['L1', 'all'] as const) {
        const first = analyze(forward);
        const second = analyze(reversed);
        const left = renderMermaid({
          snapshot: forward,
          projection: first.projection,
          alerts: first.alerts,
          options: { level },
        });
        const right = renderMermaid({
          snapshot: reversed,
          projection: second.projection,
          alerts: second.alerts,
          options: { level },
        });
        expect(sha(right.code)).toBe(sha(left.code));
      }
    }
  });

  it('同一输入连续两次渲染完全一致，且指标可由 code 反算', () => {
    const snapshot = subset(['src/a/x.ts', 'src/b/y.ts'], [['src/a/x.ts', 'src/b/y.ts']]);
    const { projection, alerts } = analyze(snapshot);
    const input = { snapshot, projection, alerts } as const;
    const first = renderMermaid(input);
    const second = renderMermaid(input);

    expect(second.code).toBe(first.code);
    expect(first.lineCount).toBe(first.code.split('\n').length - 1);
    expect(first.estimatedTokens).toBe(Math.ceil(first.code.length / 3.5));
    expect(first.code.endsWith('\n')).toBe(true);
  });
});

/* ------------------------------------------------------------------ */
/* 6. 语法自检：逐行形式校验（等价于"能被 Mermaid 解析"的结构约束）      */
/* ------------------------------------------------------------------ */

const NODE_LINE = /^(?: {2})+n\d+\["[^"\n]*"\]:::(existing|changed|alertRed|alertAmber|planAdd|planMod|planRemove)$/;
const GROUP_OPEN = /^(?: {2})+subgraph sg\d+\["[^"\n]*"\]$/;
// 违规边必须是**有向**粗箭头 `== "…" ==>`；无向 `== "…" ==` 一律算非法行。
const EDGE_LINE =
  /^ {2}n\d+ (?:-->|-\.->|== "[^"\n]*" ==>|-\.[^>]*\.->)(?:\|"[^"\n]*"\|)? n\d+$/;
const CLASS_DEF = /^ {2}classDef (existing|changed|alertRed|alertAmber|planAdd|planMod|planRemove) .+$/;
const LINK_STYLE = /^ {2}linkStyle \d+ .+$/;

/** 逐行校验：除注释与 `flowchart` 头外，每一行都必须命中已知形式。 */
function assertWellFormed(code: string): void {
  const lines = code.split('\n');
  expect(lines.at(-1)).toBe('');
  const body = lines.slice(0, -1);
  const headers = body.filter((line) => line.startsWith('%%'));
  const rest = body.filter((line) => !line.startsWith('%%'));
  expect(headers.length).toBeGreaterThan(0);
  expect(rest[0]).toMatch(/^flowchart (LR|TB)$/);

  let depth = 0;
  for (const line of rest.slice(1)) {
    if (GROUP_OPEN.test(line)) {
      depth += 1;
      continue;
    }
    if (/^(?: {2})+end$/.test(line)) {
      depth -= 1;
      expect(depth).toBeGreaterThanOrEqual(0);
      continue;
    }
    // 节点定义已带 `:::cls`，再输出 `class ...` 就是重复；这里直接判非法。
    expect(line.startsWith('  class '), `不应出现 class 行: ${line}`).toBe(false);
    const known =
      NODE_LINE.test(line) || EDGE_LINE.test(line) || CLASS_DEF.test(line) || LINK_STYLE.test(line);
    expect(known, `未识别的行: ${line}`).toBe(true);
  }
  expect(depth).toBe(0);
}

describe('语法自检 · 四档输出都只含合法行', () => {
  const snapshot = subset(
    ['src/end/a[1].ts', 'src/a/b.ts', 'src/b/c.ts', 'src/a/q"uote.ts'],
    [
      ['src/a/b.ts', 'src/b/c.ts'],
      ['src/end/a[1].ts', 'src/a/b.ts'],
      ['src/b/c.ts', 'src/a/q"uote.ts'],
    ],
  );

  it('L1 / L2 / all / impact 全部通过逐行形式校验', () => {
    const { projection, alerts } = analyze(snapshot);
    const variants = [
      { level: 'L1' as const },
      { level: 'L2' as const, layer: 'alpha' },
      { level: 'all' as const },
      { level: 'impact' as const },
    ];
    for (const options of variants) {
      const result = renderMermaid({ snapshot, projection, alerts, options });
      assertWellFormed(result.code);
    }
  });

  it('带违规边与拟修改叠加态时也合法', () => {
    const cyclic = subset(
      ['src/a/x.ts', 'src/a/z.ts'],
      [
        ['src/a/x.ts', 'src/a/z.ts'],
        ['src/a/z.ts', 'src/a/x.ts'],
      ],
    );
    const { projection, alerts } = analyze(cyclic);
    const result = renderMermaid({
      snapshot: cyclic,
      projection,
      alerts,
      proposal: {
        id: 'p4',
        title: '环拆分',
        fileStatus: { 'src/a/x.ts': 'plan-modify', 'src/a/z.ts': 'plan-remove' },
        edgeStatus: { 'src/a/x.ts\u0000src/a/z.ts': 'plan-add' },
      },
      options: { level: 'all' },
    });
    assertWellFormed(result.code);
  });
});

/* ------------------------------------------------------------------ */
/* 7. 选项校验                                                         */
/* ------------------------------------------------------------------ */

describe('选项校验（非法值早抛）', () => {
  const snapshot = subset(['src/a/x.ts'], []);
  const { projection, alerts } = analyze(snapshot);

  it('非法 level / direction / maxNodes 抛 MermaidError', () => {
    const bad = [
      { level: 'L9' },
      { direction: 'RL' },
      { maxNodes: 0 },
      { maxNodes: 1.5 },
    ] as const;
    for (const options of bad) {
      expect(() =>
        renderMermaid({ snapshot, projection, alerts, options: options as never }),
      ).toThrow(MermaidError);
    }
  });

  it('默认粒度是 L1、默认方向是 LR、默认上限 120', () => {
    const result = renderMermaid({ snapshot, projection, alerts });
    expect(result.options).toMatchObject({ level: 'L1', direction: 'LR', maxNodes: 120 });
  });
});
