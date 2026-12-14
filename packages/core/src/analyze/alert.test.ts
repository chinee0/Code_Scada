import { describe, expect, it } from 'vitest';

import {
  SCHEMA_VERSION,
  buildSnapshot,
  evaluateAlerts,
  projectLayers,
  resolveConfig,
} from '../index.js';
import type { Alert, ScadaConfigInput, Snapshot, SnapshotEdge } from '../index.js';

/** 用真实解析链路造快照，避免手搓 Snapshot 把适配器的坑绕过去。 */
function evaluate(
  files: Record<string, string>,
  configInput?: ScadaConfigInput,
): readonly Alert[] {
  const snapshot = buildSnapshot(new Map(Object.entries(files)));
  const config = resolveConfig(configInput ?? null);
  const projection = projectLayers(snapshot, config);
  return evaluateAlerts({ snapshot, projection, config });
}

/** 直接构造边（P0 尚无 Python 适配器时，用它精确控制 deferred 标记）。 */
function evaluateEdges(
  paths: readonly string[],
  edges: readonly SnapshotEdge[],
  configInput?: ScadaConfigInput,
): readonly Alert[] {
  const snapshot: Snapshot = {
    schemaVersion: SCHEMA_VERSION,
    root: '',
    files: paths.map((path) => ({ path, loc: 1, topLevelDecls: [] })),
    edges,
  };
  const config = resolveConfig(configInput ?? null);
  const projection = projectLayers(snapshot, config);
  return evaluateAlerts({ snapshot, projection, config });
}

const QUIET = { steadyState: { enabled: false } } as const;

describe('AlertEngine · 跨层口径', () => {
  it('同层依赖默认允许，不亮灯', () => {
    const alerts = evaluate(
      {
        'src/ui/a.ts': "import { b } from './b';",
        'src/ui/b.ts': 'export const b = 1;',
      },
      { layers: { ui: ['src/ui/'] }, ...QUIET },
    );
    expect(alerts).toEqual([]);
  });

  it('命中 forbidden 规则时亮红灯，并带上配置里的理由', () => {
    const alerts = evaluate(
      {
        'src/ui/a.ts': "import { s } from '../session/s';",
        'src/session/s.ts': 'export const s = 1;',
      },
      {
        layers: { ui: ['src/ui/'], session: ['src/session/'] },
        rules: { forbidden: [{ from: 'ui', to: ['session'], reason: 'ui 不得依赖 session' }] },
        ...QUIET,
      },
    );
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({
      rule: 'crossLayerForbidden',
      severity: 'red',
      from: 'src/ui/a.ts',
      to: 'src/session/s.ts',
      line: 1,
      layerFrom: 'ui',
      layerTo: 'session',
    });
    expect(alerts[0]?.message).toContain('ui 不得依赖 session');
  });

  it('未被 allowed 声明的跨层方向同样亮红灯', () => {
    const alerts = evaluate(
      {
        'src/ui/a.ts': "import { s } from '../session/s';",
        'src/session/s.ts': 'export const s = 1;',
      },
      {
        layers: { ui: ['src/ui/'], session: ['src/session/'], core: ['src/core/'] },
        rules: { allowed: [{ from: 'ui', to: ['core'] }] },
        ...QUIET,
      },
    );
    expect(alerts.map((alert) => alert.rule)).toEqual(['crossLayerNotAllowed']);
  });

  it('external（node_modules）永不触发跨层告警', () => {
    const alerts = evaluate(
      { 'src/ui/a.ts': "import React from 'react';\nimport fs from 'node:fs';" },
      {
        layers: { ui: ['src/ui/'] },
        rules: { forbidden: [{ from: 'ui', to: ['ui', 'external'] }] },
        ...QUIET,
      },
    );
    expect(alerts).toEqual([]);
  });

  it('typeOnly 默认不亮红灯，开关打开后才亮', () => {
    const files = {
      'src/ui/a.ts': "import type { S } from '../session/s';",
      'src/session/s.ts': 'export type S = number;',
    };
    const layers = { ui: ['src/ui/'], session: ['src/session/'] };
    const forbidden = [{ from: 'ui', to: ['session'] }];

    expect(
      evaluate(files, { layers, rules: { forbidden }, ...QUIET }),
    ).toEqual([]);

    const withTypeOnly = evaluate(files, {
      layers,
      rules: { forbidden, typeOnlyCrossLayer: true },
      ...QUIET,
    });
    expect(withTypeOnly.map((alert) => alert.rule)).toEqual(['crossLayerForbidden']);
  });

  it('进/出未归层文件只给 amber 提示，不算红灯', () => {
    const alerts = evaluate(
      {
        'src/other/x.ts': "import { a } from '../ui/a';",
        'src/ui/a.ts': 'export const a = 1;',
      },
      { layers: { ui: ['src/ui/'] }, ...QUIET },
    );
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({
      rule: 'unlayeredEdge',
      severity: 'amber',
      layerFrom: '_unlayered',
      layerTo: 'ui',
    });
  });

  it('unlayered=silent 时完全静默', () => {
    const alerts = evaluate(
      {
        'src/other/x.ts': "import { a } from '../ui/a';",
        'src/ui/a.ts': 'export const a = 1;',
      },
      { layers: { ui: ['src/ui/'] }, rules: { unlayered: 'silent' }, ...QUIET },
    );
    expect(alerts).toEqual([]);
  });

  it('maybe 边不判红（避免为了猜一条边而误报）', () => {
    const alerts = evaluate(
      {
        'src/ui/a.ts': "import './nope/../missing';",
        'src/ui/b.ts': 'export const b = 1;',
      },
      {
        layers: { ui: ['src/ui/'], x: ['x/'] },
        rules: { forbidden: [{ from: 'ui', to: ['x'] }] },
        ...QUIET,
      },
    );
    expect(alerts).toEqual([]);
  });

  it('零配置下跨层不产生任何红灯', () => {
    const alerts = evaluate({
      'aaa/x.ts': "import { y } from '../zzz/y';",
      'zzz/y.ts': 'export const y = 1;',
    });
    expect(alerts).toEqual([]);
  });
});

describe('AlertEngine · 环检测', () => {
  it('运行时循环依赖亮红灯，成员升序且可指认', () => {
    const alerts = evaluate({
      'src/a.ts': "import { b } from './b';\nexport const a = b;",
      'src/b.ts': "import { a } from './a';\nexport const b = a;",
    });
    const cycles = alerts.filter((alert) => alert.rule === 'fileCycle');
    expect(cycles).toHaveLength(1);
    expect(cycles[0]).toMatchObject({
      severity: 'red',
      members: ['src/a.ts', 'src/b.ts'],
    });
    expect(cycles[0]?.message).toContain('src/a.ts → src/b.ts → src/a.ts');
  });

  it('纯 type-only 的环不报（不构运行时环）', () => {
    const alerts = evaluate({
      'src/a.ts': "import type { B } from './b';\nexport type A = B;",
      'src/b.ts': "import type { A } from './a';\nexport type B = A;",
    });
    expect(alerts.filter((alert) => alert.rule === 'fileCycle')).toEqual([]);
  });

  it('自引用运行时边也报', () => {
    const alerts = evaluate({ 'src/self.ts': "import './self';\nexport const x = 1;" });
    const cycles = alerts.filter((alert) => alert.rule === 'fileCycle');
    expect(cycles).toHaveLength(1);
    expect(cycles[0]?.members).toEqual(['src/self.ts']);
  });

  it('层间循环单独报，members 是层名', () => {
    const alerts = evaluate(
      {
        'src/ui/a.ts': "import { c } from '../core/c';\nexport const a = c;",
        'src/core/c.ts': "import { u } from '../ui/u';\nexport const c = u;",
        'src/ui/u.ts': 'export const u = 1;',
      },
      { layers: { ui: ['src/ui/'], core: ['src/core/'] }, ...QUIET },
    );
    const layerCycles = alerts.filter((alert) => alert.rule === 'layerCycle');
    expect(layerCycles).toHaveLength(1);
    expect(layerCycles[0]?.members).toEqual(['core', 'ui']);
  });

  it('noCycles=false 时完全不查环', () => {
    const alerts = evaluate(
      {
        'src/a.ts': "import { b } from './b';",
        'src/b.ts': "import { a } from './a';",
      },
      { rules: { noCycles: false }, ...QUIET },
    );
    expect(alerts).toEqual([]);
  });
});

describe('AlertEngine · deferred 语义', () => {
  it('deferred: true 仍触发跨层禁区红灯（不能靠函数内 import 绕过分层）', () => {
    const alerts = evaluateEdges(
      ['src/ui/a.py', 'src/session/s.py'],
      [
        {
          from: 'src/ui/a.py',
          to: 'src/session/s.py',
          type: 'imports',
          typeOnly: false,
          line: 2,
          targetKind: 'internal',
          confidence: 'certain',
          deferred: true,
        },
      ],
      {
        layers: { ui: ['src/ui/'], session: ['src/session/'] },
        rules: { forbidden: [{ from: 'ui', to: ['session'] }] },
        ...QUIET,
      },
    );
    expect(alerts.filter((alert) => alert.rule === 'crossLayerForbidden')).toHaveLength(1);
  });

  it('默认不把 deferred 边算进环；deferredCycles=true 才报 fileCycle', () => {
    const paths = ['src/a.py', 'src/b.py'];
    const edges: readonly SnapshotEdge[] = [
      {
        from: 'src/a.py',
        to: 'src/b.py',
        type: 'imports',
        typeOnly: false,
        line: 1,
        targetKind: 'internal',
        confidence: 'certain',
      },
      {
        from: 'src/b.py',
        to: 'src/a.py',
        type: 'imports',
        typeOnly: false,
        line: 2,
        targetKind: 'internal',
        confidence: 'certain',
        deferred: true,
      },
    ];
    const layers = { py: ['src/'] };

    const off = evaluateEdges(paths, edges, { layers, ...QUIET });
    expect(off.filter((alert) => alert.rule === 'fileCycle')).toEqual([]);

    const on = evaluateEdges(paths, edges, {
      layers,
      rules: { deferredCycles: true },
      ...QUIET,
    });
    const cycles = on.filter((alert) => alert.rule === 'fileCycle');
    expect(cycles).toHaveLength(1);
    expect(cycles[0]?.members).toEqual(['src/a.py', 'src/b.py']);
  });
});

describe('AlertEngine · 零误报基线', () => {
  it('无环 DAG 上一条告警都不出', () => {
    const alerts = evaluate({
      'src/a.ts': "import './b';\nimport './c';",
      'src/b.ts': "import './c';",
      'src/c.ts': 'export const c = 1;',
    });
    expect(alerts).toEqual([]);
  });

  it('环检测不把"共享下游"错认成环', () => {
    const alerts = evaluate({
      'src/a.ts': "import './shared';",
      'src/b.ts': "import './shared';",
      'src/c.ts': "import './shared';",
      'src/shared.ts': 'export const s = 1;',
    });
    expect(alerts).toEqual([]);
  });
});

describe('AlertEngine · fileKinds（只看 topLevelDecls）', () => {
  const config: ScadaConfigInput = {
    rules: {
      fileKinds: [
        { pattern: 'define_*.ts', allow: ['const'], forbid: ['function', 'class'] },
        { pattern: 'type_*.ts', allow: ['interface', 'type'] },
      ],
    },
    ...QUIET,
  };

  it('普通常量声明通过 allow: [const]', () => {
    const alerts = evaluate({ 'src/define_a.ts': 'export const value = 1;' }, config);
    expect(alerts).toEqual([]);
  });

  it('箭头函数 const 被归为 function，因而被 forbid 抓住（不是被 allow 放过）', () => {
    const alerts = evaluate({ 'src/define_b.ts': 'export const make = () => {};' }, config);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({
      rule: 'fileKind',
      severity: 'red',
      from: 'src/define_b.ts',
      line: 1,
    });
    expect(alerts[0]?.message).toContain('禁止声明 function');
  });

  it('不在 allow 里的种类给 amber 提示，不是红灯', () => {
    const alerts = evaluate({ 'src/type_a.ts': 'export const x = 1;' }, config);
    expect(alerts).toHaveLength(1);
    expect(alerts[0]?.severity).toBe('amber');
    expect(alerts[0]?.message).toContain('只允许 interface/type');
  });

  it('不匹配 pattern 的文件完全不参与', () => {
    const alerts = evaluate({ 'src/other.ts': 'export class Foo {}' }, config);
    expect(alerts).toEqual([]);
  });
});

describe('AlertEngine · 稳态观测', () => {
  it('行数超过阈值给 amber largeFile', () => {
    const body = Array.from({ length: 401 }, (_, i) => `export const v${i} = ${i};`).join('\n');
    const alerts = evaluate({ 'src/big.ts': body });
    expect(alerts).toHaveLength(1);
    expect(alerts[0]).toMatchObject({
      rule: 'largeFile',
      severity: 'amber',
      from: 'src/big.ts',
      line: null,
    });
  });

  it('steadyState.enabled=false 时关掉', () => {
    const body = Array.from({ length: 401 }, (_, i) => `export const v${i} = ${i};`).join('\n');
    const alerts = evaluate({ 'src/big.ts': body }, QUIET);
    expect(alerts).toEqual([]);
  });
});

describe('AlertEngine · 哨兵层不参与层间环', () => {
  const FILES = {
    'src/feat/a.ts': "import { base } from '../shared/base';",
    'src/feat/b.ts': "import { a } from './a';",
    'src/other/entry.ts': "import { b } from '../feat/b';",
    'src/shared/base.ts': 'export const base = 1;',
  };

  it('_unlayered → feat → _unlayered 不报 layerCycle（混仓假红）', () => {
    const alerts = evaluate(FILES, {
      layers: { feat: ['src/feat/'] },
      rules: { noCycles: true },
      ...QUIET,
    });
    expect(alerts.filter((alert) => alert.rule === 'layerCycle')).toEqual([]);
    // 未归层边仍然是 amber 提示（那是实话：还有别处没分层）
    expect(alerts.some((alert) => alert.rule === 'unlayeredEdge')).toBe(true);
  });

  it('真实业务层环 a → b → a 照常亮红灯', () => {
    const alerts = evaluate(
      {
        'src/a/x.ts': "import { y } from '../b/y';",
        'src/b/y.ts': "import { x } from '../a/x';",
      },
      { layers: { a: ['src/a/'], b: ['src/b/'] }, rules: { noCycles: true }, ...QUIET },
    );
    const cycles = alerts.filter((alert) => alert.rule === 'layerCycle');
    expect(cycles).toHaveLength(1);
    expect(cycles[0]?.severity).toBe('red');
    expect([...(cycles[0]?.members ?? [])].sort()).toEqual(['a', 'b']);
  });

  it('文件级环不受哨兵过滤影响（fileCycle 照常报）', () => {
    const alerts = evaluate(
      {
        'src/feat/p.ts': "import { q } from './q';",
        'src/feat/q.ts': "import { p } from './p';",
      },
      { layers: { feat: ['src/feat/'] }, rules: { noCycles: true }, ...QUIET },
    );
    const fileCycles = alerts.filter((alert) => alert.rule === 'fileCycle');
    expect(fileCycles).toHaveLength(1);
  });
});

describe('AlertEngine · largeFile 文案与排序', () => {
  const big = (lines: number): string => 'const x = 1;\n'.repeat(lines);
  const FILES = {
    'src/small.ts': 'export const s = 1;',
    'src/mid-big.ts': big(420),
    'src/huge.ts': big(900),
    'src/just-over.ts': big(401),
  };
  const CONFIG = { steadyState: { enabled: true, largeFileLoc: 400 } };

  it('文案带文件名，且 loc 字段可用于排序', () => {
    const alerts = evaluate(FILES, CONFIG).filter((alert) => alert.rule === 'largeFile');
    expect(alerts).toHaveLength(3);
    expect(alerts.map((alert) => alert.from)).toContain('src/huge.ts');
    const huge = alerts.find((alert) => alert.from === 'src/huge.ts');
    expect(huge?.message).toContain('huge.ts');
    expect(huge?.loc).toBeGreaterThan(800);
  });

  it('按行数降序：最大的排最前', () => {
    const alerts = evaluate(FILES, CONFIG).filter((alert) => alert.rule === 'largeFile');
    const locs = alerts.map((alert) => alert.loc ?? 0);
    expect(locs).toEqual([...locs].sort((a, b) => b - a));
    expect(alerts[0]?.from).toBe('src/huge.ts');
  });
});

describe('AlertEngine · 按层大文件阈值', () => {
  const longFile = (lines: number): string => 'const x = 1;\n'.repeat(lines);

  const FILES = {
    'src/ui/big.ts': longFile(500),
    'src/core/big.ts': longFile(500),
  };

  it('ui 层放宽到 600 后，500 行的 ui 文件不再告警；core 层照常', () => {
    const alerts = evaluate(FILES, {
      layers: { ui: ['src/ui/'], core: ['src/core/'] },
      steadyState: { enabled: true, largeFileLoc: 400, largeFileLocByLayer: { ui: 600 } },
    }).filter((alert) => alert.rule === 'largeFile');

    expect(alerts.map((alert) => alert.from)).toEqual(['src/core/big.ts']);
    expect(alerts[0]?.message).toContain('超过阈值 400');
  });

  it('没有按层覆盖时仍用全局阈值', () => {
    const alerts = evaluate(FILES, {
      layers: { ui: ['src/ui/'], core: ['src/core/'] },
      steadyState: { enabled: true, largeFileLoc: 400 },
    }).filter((alert) => alert.rule === 'largeFile');
    expect(alerts).toHaveLength(2);
  });

  it('文案里的阈值是该层实际生效的那个', () => {
    const alerts = evaluate(
      { 'src/ui/huge.ts': longFile(700) },
      {
        layers: { ui: ['src/ui/'] },
        steadyState: { enabled: true, largeFileLoc: 400, largeFileLocByLayer: { ui: 600 } },
      },
    ).filter((alert) => alert.rule === 'largeFile');
    expect(alerts[0]?.message).toContain('超过阈值 600');
  });
});
