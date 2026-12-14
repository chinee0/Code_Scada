/**
 * 拟修改引擎单测（Step M2）。
 *
 * 覆盖六件事：
 * 1. 六类原子操作的语义（增/删/移/改文件、增/删边），移动要把入边出边**一起**改写；
 * 2. **零污染**（真实快照深比较前后一致）+ 虚拟快照逐字节确定性；
 * 3. 事前预演：跨层红灯、新环、消除既有环；
 * 4. 幻觉自检 `warnings`；
 * 5. 落地对账 `computeProposalProgress`（pending → landed + unplanned）；
 * 6. 与 `renderMermaid` 的接口：拟增违规边必须是红色有向 `==>`，拟删文件必须是 `planRemove`。
 */

import { describe, expect, it } from 'vitest';

import {
  ProposalError,
  SCHEMA_VERSION,
  applyProposal,
  computeProposalProgress,
  evaluateProposal,
  mergeProposalOps,
  projectLayers,
  renderMermaid,
  resolveConfig,
  serializeSnapshot,
  validateProposalInput,
} from '../index.js';
import type {
  ArchitectureProposal,
  ProposalOps,
  ScadaConfigInput,
  Snapshot,
  SnapshotEdge,
} from '../index.js';

/* ------------------------------------------------------------------ */
/* 夹具                                                                */
/* ------------------------------------------------------------------ */

type EdgeSeed = readonly [string, string, boolean?];

function makeSnapshot(
  paths: readonly string[],
  edges: readonly EdgeSeed[],
  locs: Readonly<Record<string, number>> = {},
): Snapshot {
  return {
    schemaVersion: SCHEMA_VERSION,
    root: '',
    files: paths.map((path) => ({ path, loc: locs[path] ?? 10, topLevelDecls: [] })),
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

function proposalOf(ops: ProposalOps, id = 'p1'): ArchitectureProposal {
  return validateProposalInput({ id, title: '测试方案', ops });
}

const BASE = makeSnapshot(
  ['src/a/x.ts', 'src/a/z.ts', 'src/b/y.ts'],
  [
    ['src/a/z.ts', 'src/a/x.ts'],
    ['src/a/x.ts', 'src/b/y.ts'],
  ],
);

/* ------------------------------------------------------------------ */
/* 1. 六类原子操作                                                     */
/* ------------------------------------------------------------------ */

describe('applyProposal · 六类原子操作', () => {
  it('addFiles：写入文件与声明，标注 plan-add', () => {
    const proposal = proposalOf({
      addFiles: [
        {
          path: 'src/a/new.ts',
          decls: [
            { kind: 'function', name: 'build', exported: true },
            { kind: 'const', name: 'LIMIT' },
          ],
        },
      ],
    });
    const result = applyProposal(BASE, proposal);

    const added = result.snapshot.files.find((file) => file.path === 'src/a/new.ts');
    expect(added).toBeDefined();
    expect(added?.loc).toBe(2);
    expect(added?.topLevelDecls.map((decl) => `${decl.kind}:${decl.name}@${decl.line}`)).toEqual([
      'function:build@1',
      'const:LIMIT@2',
    ]);
    expect(result.annotations.fileStatus['src/a/new.ts']).toBe('plan-add');
    expect(result.warnings).toEqual([]);
  });

  it('removeFiles：文件与关联边一起消失', () => {
    const result = applyProposal(BASE, proposalOf({ removeFiles: ['src/a/z.ts'] }));
    expect(result.snapshot.files.some((file) => file.path === 'src/a/z.ts')).toBe(false);
    expect(result.snapshot.edges.some((edge) => edge.from === 'src/a/z.ts')).toBe(false);
    expect(result.annotations.fileStatus['src/a/z.ts']).toBe('plan-remove');
  });

  it('moveFiles：入边与出边全部改写，旧路径不残留', () => {
    const result = applyProposal(
      BASE,
      proposalOf({ moveFiles: [{ from: 'src/a/x.ts', to: 'src/b/x.ts' }] }),
    );
    const paths = result.snapshot.files.map((file) => file.path);
    expect(paths).toContain('src/b/x.ts');
    expect(paths).not.toContain('src/a/x.ts');

    const pairs = result.snapshot.edges.map((edge) => `${edge.from}->${edge.to}`);
    expect(pairs).toContain('src/a/z.ts->src/b/x.ts');
    expect(pairs).toContain('src/b/x.ts->src/b/y.ts');
    expect(pairs.some((pair) => pair.includes('src/a/x.ts'))).toBe(false);
    expect(result.annotations.fileStatus['src/b/x.ts']).toBe('plan-move');
    expect(result.annotations.movedFrom['src/b/x.ts']).toBe('src/a/x.ts');
  });

  it('modifyFiles：声明增删与行数增量', () => {
    const result = applyProposal(
      BASE,
      proposalOf({
        modifyFiles: [
          {
            path: 'src/a/z.ts',
            addDecls: [{ kind: 'interface', name: 'Shape', exported: true }],
            locDelta: 25,
          },
        ],
      }),
    );
    const modified = result.snapshot.files.find((file) => file.path === 'src/a/z.ts');
    expect(modified?.loc).toBe(35);
    expect(modified?.topLevelDecls.map((decl) => decl.name)).toEqual(['Shape']);
    expect(result.annotations.fileStatus['src/a/z.ts']).toBe('plan-modify');
  });

  it('同一文件既移动又修改时保留 plan-move（不被 plan-modify 覆盖）', () => {
    const result = applyProposal(
      BASE,
      proposalOf({
        moveFiles: [{ from: 'src/a/x.ts', to: 'src/b/x.ts' }],
        modifyFiles: [{ path: 'src/b/x.ts', locDelta: 5, addDecls: [{ kind: 'type', name: 'T' }] }],
      }),
    );
    expect(result.annotations.fileStatus['src/b/x.ts']).toBe('plan-move');
    expect(result.snapshot.files.find((file) => file.path === 'src/b/x.ts')?.loc).toBe(15);
  });

  it('addEdges / removeEdges：内部/外部判定 + 边标注', () => {
    const result = applyProposal(
      BASE,
      proposalOf({
        addEdges: [
          { from: 'src/a/z.ts', to: 'src/b/y.ts' },
          { from: 'src/a/z.ts', to: 'react' },
        ],
        removeEdges: [{ from: 'src/a/x.ts', to: 'src/b/y.ts' }],
      }),
    );

    const added = result.snapshot.edges.find(
      (edge) => edge.from === 'src/a/z.ts' && edge.to === 'src/b/y.ts',
    );
    expect(added?.targetKind).toBe('internal');
    const external = result.snapshot.edges.find((edge) => edge.to === 'react');
    expect(external?.targetKind).toBe('external');
    expect(
      result.snapshot.edges.some(
        (edge) => edge.from === 'src/a/x.ts' && edge.to === 'src/b/y.ts',
      ),
    ).toBe(false);
    expect(result.annotations.edgeStatus['src/a/z.ts\u0000src/b/y.ts']).toBe('plan-add');
    expect(result.annotations.edgeStatus['src/a/x.ts\u0000src/b/y.ts']).toBe('plan-remove');
  });
});

/* ------------------------------------------------------------------ */
/* 2. 零污染 + 确定性                                                  */
/* ------------------------------------------------------------------ */

describe('applyProposal · 零污染与确定性', () => {
  it('绝不修改入参快照（深比较）', () => {
    const before = serializeSnapshot(BASE);
    applyProposal(
      BASE,
      proposalOf({
        addFiles: [{ path: 'src/a/new.ts' }],
        removeFiles: ['src/a/z.ts'],
        moveFiles: [{ from: 'src/b/y.ts', to: 'src/b/moved.ts' }],
        modifyFiles: [{ path: 'src/a/x.ts', locDelta: 5 }],
        addEdges: [{ from: 'src/a/x.ts', to: 'src/a/new.ts' }],
        removeEdges: [{ from: 'src/a/z.ts', to: 'src/a/x.ts' }],
      }),
    );
    expect(serializeSnapshot(BASE)).toBe(before);
  });

  it('ops 的书写顺序不影响虚拟快照字节', () => {
    const opsA: ProposalOps = {
      addFiles: [{ path: 'src/a/m.ts' }, { path: 'src/a/n.ts' }],
      addEdges: [
        { from: 'src/a/m.ts', to: 'src/a/n.ts' },
        { from: 'src/a/n.ts', to: 'src/b/y.ts' },
      ],
    };
    const opsB: ProposalOps = {
      addEdges: [
        { from: 'src/a/n.ts', to: 'src/b/y.ts' },
        { from: 'src/a/m.ts', to: 'src/a/n.ts' },
      ],
      addFiles: [{ path: 'src/a/n.ts' }, { path: 'src/a/m.ts' }],
    };
    const left = applyProposal(BASE, proposalOf(opsA, 'p1'));
    const right = applyProposal(BASE, proposalOf(opsB, 'p1'));
    expect(serializeSnapshot(right.snapshot)).toBe(serializeSnapshot(left.snapshot));
  });

  it('同一输入两次预演完全一致', () => {
    const proposal = proposalOf({ removeFiles: ['src/a/z.ts'] });
    const first = applyProposal(BASE, proposal);
    const second = applyProposal(BASE, proposal);
    expect(serializeSnapshot(second.snapshot)).toBe(serializeSnapshot(first.snapshot));
    expect(second.warnings).toEqual(first.warnings);
  });
});

/* ------------------------------------------------------------------ */
/* 3. 事前预演                                                         */
/* ------------------------------------------------------------------ */

describe('evaluateProposal · 事前预演', () => {
  it('拟增跨层禁向依赖 → alertsRaised 出现红灯', () => {
    const config = resolveConfig({
      layers: { alpha: ['src/a'], beta: ['src/b'] },
      rules: { forbidden: [{ from: 'beta', to: ['alpha'], reason: '禁止反向' }] },
    });
    const evaluation = evaluateProposal(
      BASE,
      config,
      proposalOf({ addEdges: [{ from: 'src/b/y.ts', to: 'src/a/z.ts' }] }),
    );

    const raised = evaluation.delta.alertsRaised.find(
      (alert) => alert.rule === 'crossLayerForbidden',
    );
    expect(raised).toBeDefined();
    expect(raised?.severity).toBe('red');
    expect(raised?.layerFrom).toBe('beta');
    expect(raised?.layerTo).toBe('alpha');
  });

  it('拟增反向边 → cyclesAdded 出现新环', () => {
    const config = resolveConfig(LAYERS);
    const evaluation = evaluateProposal(
      BASE,
      config,
      proposalOf({ addEdges: [{ from: 'src/a/x.ts', to: 'src/a/z.ts' }] }),
    );
    expect(evaluation.delta.cyclesAdded.length).toBeGreaterThan(0);
    expect(evaluation.delta.cyclesAdded[0]?.scope).toBe('file');
  });

  it('拟删一条环边 → alertsCleared 出现被消除的环告警', () => {
    // 先造一个既存环：x → z 与 z → x
    const cyclic = makeSnapshot(
      ['src/a/x.ts', 'src/a/z.ts'],
      [
        ['src/a/x.ts', 'src/a/z.ts'],
        ['src/a/z.ts', 'src/a/x.ts'],
      ],
    );
    const config = resolveConfig(LAYERS);
    const before = evaluateProposal(cyclic, config, proposalOf({ removeFiles: ['src/a/z.ts'] }));

    const cleared = before.delta.alertsCleared.find((alert) => alert.rule === 'fileCycle');
    expect(cleared).toBeDefined();
    expect(before.virtualSnapshot.files.map((file) => file.path)).toEqual(['src/a/x.ts']);
  });

  it('大文件与 fileKinds 违规能在预演里看到（不用真改盘）', () => {
    const config = resolveConfig({
      layers: { alpha: ['src/a'] },
      steadyState: { enabled: true, largeFileLoc: 20 },
      rules: { fileKinds: [{ pattern: '*.ts', forbid: ['class'] }] },
    });
    const evaluation = evaluateProposal(
      BASE,
      config,
      proposalOf({
        modifyFiles: [
          {
            path: 'src/a/x.ts',
            locDelta: 50,
            addDecls: [{ kind: 'class', name: 'God', exported: true }],
          },
        ],
      }),
    );

    expect(evaluation.virtualSnapshot.files.find((file) => file.path === 'src/a/x.ts')?.loc).toBe(
      60,
    );
    const rules = evaluation.delta.alertsRaised.map((alert) => alert.rule);
    expect(rules).toContain('largeFile');
    expect(rules).toContain('fileKind');
  });
});

/* ------------------------------------------------------------------ */
/* 4. 幻觉自检                                                         */
/* ------------------------------------------------------------------ */

describe('applyProposal · 幻觉自检 warnings', () => {
  it('删不存在 / 移不存在 / 重名新增 / 依赖来源不存在 都逐条报出', () => {
    const result = applyProposal(
      BASE,
      proposalOf({
        removeFiles: ['src/a/ghost.ts'],
        moveFiles: [{ from: 'src/a/ghost2.ts', to: 'src/a/moved.ts' }],
        addFiles: [{ path: 'src/a/x.ts' }],
        addEdges: [{ from: 'src/a/ghost3.ts', to: 'src/b/y.ts' }],
      }),
    );
    expect(result.warnings).toHaveLength(4);
    // 顺序由固定的流水线决定：move → remove → add → addEdges
    const text = result.warnings.join('\n');
    expect(text).toContain('拟移动的源文件不存在');
    expect(text).toContain('拟删文件不存在');
    expect(text).toContain('拟增文件已存在');
    expect(text).toContain('拟增依赖的来源文件不存在');
    // 幻觉不能悄悄改坏快照
    expect(result.snapshot.files.map((file) => file.path)).toEqual(
      BASE.files.map((file) => file.path),
    );
  });
});

/* ------------------------------------------------------------------ */
/* 5. 落地对账                                                         */
/* ------------------------------------------------------------------ */

describe('computeProposalProgress · 落地对账', () => {
  const proposal = proposalOf({
    addFiles: [{ path: 'src/a/new.ts' }, { path: 'src/a/another.ts' }],
    removeFiles: ['src/a/z.ts'],
    addEdges: [{ from: 'src/a/x.ts', to: 'src/b/y.ts', typeOnly: true }],
  });

  it('初始全 pending，写盘一部分后 landed 增长', () => {
    const start = computeProposalProgress(BASE, proposal);
    expect(start.total).toBe(4);
    expect(start.landed).toBe(1); // x→y 边本来就存在 → 已落地
    expect(start.pending).toBe(3);
    expect(start.ratio).toBeCloseTo(0.25);

    const afterWrite = makeSnapshot(
      ['src/a/x.ts', 'src/a/new.ts', 'src/b/y.ts'],
      [['src/a/x.ts', 'src/b/y.ts']],
    );
    const moved = computeProposalProgress(afterWrite, proposal);
    expect(moved.items.filter((item) => item.landed).map((item) => item.kind).sort()).toEqual([
      'add-edge',
      'add-file',
      'remove-file',
    ]);
    expect(moved.landed).toBe(3);
  });

  it('真实异变里的计划外路径进 unplanned', () => {
    const delta = {
      files: { added: ['src/a/rogue.ts'], changed: [], removed: [] },
    } as never;
    const progress = computeProposalProgress(BASE, proposal, delta);
    expect(progress.unplanned).toEqual(['src/a/rogue.ts']);
  });
});

/* ------------------------------------------------------------------ */
/* 6. 与 Mermaid 的接口                                                */
/* ------------------------------------------------------------------ */

describe('evaluateProposal · 叠加态喂给 renderMermaid', () => {
  it('拟增违规边渲染为红色有向 ==>，不被 planAdd 吞掉', () => {
    const config = resolveConfig({
      layers: { alpha: ['src/a'], beta: ['src/b'] },
      rules: { forbidden: [{ from: 'beta', to: ['alpha'] }] },
    });
    const evaluation = evaluateProposal(
      BASE,
      config,
      proposalOf({ addEdges: [{ from: 'src/b/y.ts', to: 'src/a/z.ts' }] }),
    );

    const result = renderMermaid({
      snapshot: evaluation.virtualSnapshot,
      projection: evaluation.virtualProjection,
      alerts: evaluation.virtualAlerts,
      delta: evaluation.delta,
      proposal: evaluation.overlay,
      options: { level: 'all' },
    });

    expect(result.code).toContain('== "✖ 违规" ==>');
    expect(result.code).not.toContain('-. "+plan" .->');
  });

  it('正常拟增边是青色虚线，拟删文件渲染为 planRemove', () => {
    const config = resolveConfig({
      layers: { alpha: ['src/a'], beta: ['src/b'] },
      rules: { allowed: [{ from: 'alpha', to: ['beta'] }] },
    });
    const evaluation = evaluateProposal(
      BASE,
      config,
      proposalOf({
        addFiles: [{ path: 'src/a/fresh.ts' }],
        removeFiles: ['src/a/z.ts'],
        addEdges: [{ from: 'src/a/fresh.ts', to: 'src/b/y.ts' }],
      }),
    );

    const result = renderMermaid({
      snapshot: evaluation.virtualSnapshot,
      projection: evaluation.virtualProjection,
      alerts: evaluation.virtualAlerts,
      delta: evaluation.delta,
      proposal: evaluation.overlay,
      options: { level: 'all' },
    });

    expect(result.code).toContain(':::planAdd');
    expect(result.code).toContain('-. "+plan" .->');
    expect(result.code).toContain('✕ src/a/z.ts [拟删]');
    expect(result.code).toContain(':::planRemove');
    expect(result.code).toContain('stroke:#38bdf8');
  });
});

/* ------------------------------------------------------------------ */
/* 7. 校验与合并                                                       */
/* ------------------------------------------------------------------ */

describe('validateProposalInput / mergeProposalOps', () => {
  it('拒绝绝对路径、.. 逃逸、未知字段、空 ops', () => {
    expect(() =>
      validateProposalInput({ title: 't', ops: { removeFiles: ['C:/abs/x.ts'] } }),
    ).toThrow(ProposalError);
    expect(() =>
      validateProposalInput({ title: 't', ops: { removeFiles: ['../escape.ts'] } }),
    ).toThrow(ProposalError);
    expect(() => validateProposalInput({ title: 't', op: {} })).toThrow(/未知字段 op/);
    expect(() => validateProposalInput({ title: 't', ops: {} })).toThrow(/至少需要一条操作/);
    expect(() => validateProposalInput({ title: '', ops: { removeFiles: ['a.ts'] } })).toThrow(
      /不能为空/,
    );
  });

  it('缺省 id 时按标题派生稳定 id', () => {
    const first = validateProposalInput({ title: '拆包', ops: { removeFiles: ['a.ts'] } });
    const second = validateProposalInput({ title: '拆包', ops: { addFiles: [{ path: 'b.ts' }] } });
    expect(first.id).toBe(second.id);
    expect(first.id).toMatch(/^p-[0-9a-f]{8}$/);
  });

  it('mergeProposalOps 保留两份、同键覆盖、modifyFiles 字段级合并', () => {
    const base: ProposalOps = {
      addFiles: [{ path: 'a.ts' }],
      removeFiles: ['old.ts'],
      modifyFiles: [{ path: 'm.ts', locDelta: 1 }],
      addEdges: [{ from: 'a.ts', to: 'b.ts' }],
    };
    const patch: ProposalOps = {
      addFiles: [{ path: 'a.ts', note: '覆盖' }, { path: 'c.ts' }],
      removeFiles: ['older.ts'],
      modifyFiles: [{ path: 'm.ts', addDecls: [{ kind: 'type', name: 'T' }] }],
      addEdges: [{ from: 'a.ts', to: 'c.ts' }],
    };
    const merged = mergeProposalOps(base, patch);

    expect(merged.addFiles?.map((item) => item.path)).toEqual(['a.ts', 'c.ts']);
    expect(merged.addFiles?.[0]?.note).toBe('覆盖');
    expect(merged.removeFiles).toEqual(['old.ts', 'older.ts']);
    const modify = merged.modifyFiles?.[0];
    expect(modify?.locDelta).toBe(1);
    expect(modify?.addDecls).toHaveLength(1);
    expect(merged.addEdges?.map((item) => `${item.from}->${item.to}`)).toEqual([
      'a.ts->b.ts',
      'a.ts->c.ts',
    ]);
    // 不破坏入参
    expect(base.removeFiles).toEqual(['old.ts']);
  });
});

/* ------------------------------------------------------------------ */
/* 8. 空方案之外：proposal 与 projectLayers 的组合                      */
/* ------------------------------------------------------------------ */

describe('evaluateProposal · 与投影一致', () => {
  it('拟增文件自动归入所属层（真投影与虚拟投影同源同规则）', () => {
    const config = resolveConfig(LAYERS);
    const evaluation = evaluateProposal(
      BASE,
      config,
      proposalOf({ addFiles: [{ path: 'src/b/extra.ts' }] }),
    );
    expect(evaluation.virtualProjection.fileLayer['src/b/extra.ts']).toBe('beta');
    const real = projectLayers(BASE, config);
    expect(real.fileLayer['src/b/extra.ts']).toBeUndefined();
  });
});

/* ------------------------------------------------------------------ */
/* 9. 组合夹具自检                                                     */
/* ------------------------------------------------------------------ */

describe('夹具自检', () => {
  it('BASE 的边与文件数量固定（防止后续用例被夹具漂移带偏）', () => {
    const edges: readonly SnapshotEdge[] = BASE.edges;
    expect(BASE.files).toHaveLength(3);
    expect(edges).toHaveLength(2);
  });
});
