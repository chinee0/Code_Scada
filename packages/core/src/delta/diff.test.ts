import { describe, expect, it } from 'vitest';

import {
  buildSnapshot,
  diffSnapshots,
  evaluateAlerts,
  projectLayers,
  resolveConfig,
} from '../index.js';
import type { ScadaConfigInput, StructuralDelta } from '../index.js';

interface Side {
  readonly snapshot: ReturnType<typeof buildSnapshot>;
  readonly projection: ReturnType<typeof projectLayers>;
  readonly alerts: ReturnType<typeof evaluateAlerts>;
}

function side(files: Record<string, string>, configInput?: ScadaConfigInput): Side {
  const snapshot = buildSnapshot(new Map(Object.entries(files)));
  const config = resolveConfig(configInput ?? null);
  const projection = projectLayers(snapshot, config);
  const alerts = evaluateAlerts({ snapshot, projection, config });
  return { snapshot, projection, alerts };
}

function diff(base: Side, head: Side): StructuralDelta {
  return diffSnapshots(base.snapshot, head.snapshot, {
    base: { kind: 'git', ref: 'HEAD~1' },
    head: { kind: 'workspace' },
    baseAlerts: base.alerts,
    headAlerts: head.alerts,
    baseProjection: base.projection,
    headProjection: head.projection,
  });
}

const QUIET = { steadyState: { enabled: false } } as const;

describe('DiffEngine · 文件与声明', () => {
  it('新增文件同时把它的声明算作新增', () => {
    const base = side({ 'src/a.ts': 'export const a = 1;' }, QUIET);
    const head = side(
      {
        'src/a.ts': 'export const a = 1;',
        'src/b.ts': 'export function f() {}\nexport class C {}',
      },
      QUIET,
    );

    const delta = diff(base, head);
    expect(delta.files.added).toEqual(['src/b.ts']);
    expect(delta.files.removed).toEqual([]);
    expect(delta.declsAdded.map((decl) => `${decl.name}:${decl.kind}`)).toEqual([
      'f:function',
      'C:class',
    ]);
    expect(delta.summary).toContain('新增 1 个文件');
    expect(delta.summary).toContain('新增 2 个顶层声明（函数 1、类 1）');
  });

  it('删除文件同时把它的声明算作删除', () => {
    const base = side(
      { 'src/a.ts': 'export const a = 1;', 'src/b.ts': 'export function f() {}' },
      QUIET,
    );
    const head = side({ 'src/a.ts': 'export const a = 1;' }, QUIET);

    const delta = diff(base, head);
    expect(delta.files.removed).toEqual(['src/b.ts']);
    expect(delta.declsRemoved.map((decl) => decl.name)).toEqual(['f']);
  });

  it('只在文件里加注释：文件记为 changed，但声明数与依赖数不变', () => {
    const base = side(
      { 'src/a.ts': "import { b } from './b';", 'src/b.ts': 'export const b = 1;' },
      QUIET,
    );
    const head = side(
      { 'src/a.ts': "// 说明\nimport { b } from './b';", 'src/b.ts': 'export const b = 1;' },
      QUIET,
    );

    const delta = diff(base, head);
    expect(delta.files.changed).toEqual(['src/a.ts']);
    expect(delta.declsAdded).toEqual([]);
    expect(delta.declsRemoved).toEqual([]);
  });

  it('声明只是换了行号，不算新增/删除', () => {
    const base = side({ 'src/a.ts': 'export const a = 1;' }, QUIET);
    const head = side({ 'src/a.ts': '// 顶部注释\nexport const a = 1;' }, QUIET);

    const delta = diff(base, head);
    expect(delta.declsAdded).toEqual([]);
    expect(delta.declsRemoved).toEqual([]);
  });
});

describe('DiffEngine · 依赖（身份不含行号）', () => {
  it('顶部插一行让所有 import 下移，不产生任何依赖增删', () => {
    const base = side(
      {
        'src/a.ts': "import { b } from './b';",
        'src/b.ts': 'export const b = 1;',
      },
      QUIET,
    );
    const head = side(
      {
        'src/a.ts': "// 新增注释\nimport { b } from './b';",
        'src/b.ts': 'export const b = 1;',
      },
      QUIET,
    );

    const delta = diff(base, head);
    expect(delta.edgesAdded).toEqual([]);
    expect(delta.edgesRemoved).toEqual([]);
    expect(delta.summary).toBe('无结构变化');
  });

  it('新增跨层依赖时打上 fromLayer/toLayer 并发出跨层事件', () => {
    const config: ScadaConfigInput = {
      layers: { ui: ['src/ui/'], session: ['src/session/'] },
      rules: { forbidden: [{ from: 'ui', to: ['session'], reason: 'ui 不得依赖 session' }] },
      ...QUIET,
    };
    const base = side(
      {
        'src/ui/a.ts': 'export const a = 1;',
        'src/session/s.ts': 'export const s = 1;',
      },
      config,
    );
    const head = side(
      {
        'src/ui/a.ts': "import { s } from '../session/s';\nexport const a = s;",
        'src/session/s.ts': 'export const s = 1;',
      },
      config,
    );

    const delta = diff(base, head);
    expect(delta.edgesAdded).toHaveLength(1);
    expect(delta.edgesAdded[0]).toMatchObject({
      from: 'src/ui/a.ts',
      to: 'src/session/s.ts',
      typeOnly: false,
      fromLayer: 'ui',
      toLayer: 'session',
    });
    expect(delta.events.map((event) => event.code)).toContain('EDGE_CROSS_LAYER_ADDED');
    // 合法跨层不再进摘要（噪声）；事件仍照常发出，供 JSON 消费方使用。
    expect(delta.summary).not.toContain('跨层');
  });

  it('type-only 依赖单独标注在摘要里', () => {
    const base = side(
      { 'src/a.ts': 'export const a = 1;', 'src/b.ts': 'export type B = number;' },
      QUIET,
    );
    const head = side(
      {
        'src/a.ts': "import type { B } from './b';\nexport const a: B = 1;",
        'src/b.ts': 'export type B = number;',
      },
      QUIET,
    );

    const delta = diff(base, head);
    expect(delta.edgesAdded[0]?.typeOnly).toBe(true);
    expect(delta.summary).toContain('含 1 处仅类型');
  });
});

describe('DiffEngine · 告警与环（alerts 由外部传入，本模块不判定）', () => {
  it('新增红灯算 alertsRaised，修复后算 alertsCleared', () => {
    const config: ScadaConfigInput = {
      layers: { ui: ['src/ui/'], session: ['src/session/'] },
      rules: { forbidden: [{ from: 'ui', to: ['session'] }] },
      ...QUIET,
    };
    const clean = {
      'src/ui/a.ts': 'export const a = 1;',
      'src/session/s.ts': 'export const s = 1;',
    };
    const dirty = {
      'src/ui/a.ts': "import { s } from '../session/s';\nexport const a = s;",
      'src/session/s.ts': 'export const s = 1;',
    };

    const raised = diff(side(clean, config), side(dirty, config));
    expect(raised.alertsRaised).toHaveLength(1);
    expect(raised.alertsRaised[0]?.rule).toBe('crossLayerForbidden');
    expect(raised.summary).toContain('新增告警 1 条（1 条红灯）');

    const cleared = diff(side(dirty, config), side(clean, config));
    expect(cleared.alertsRaised).toEqual([]);
    expect(cleared.alertsCleared).toHaveLength(1);
    expect(cleared.summary).toContain('消除告警 1 条');
  });

  it('环的增删单独记成 cyclesAdded / cyclesRemoved', () => {
    const base = side(
      { 'src/a.ts': "import './b';", 'src/b.ts': 'export const b = 1;' },
      QUIET,
    );
    const head = side(
      {
        'src/a.ts': "import { b } from './b';\nexport const a = b;",
        'src/b.ts': "import { a } from './a';\nexport const b = a;",
      },
      { rules: { noCycles: true }, ...QUIET },
    );

    const delta = diff(base, head);
    expect(delta.cyclesAdded).toEqual([{ scope: 'file', members: ['src/a.ts', 'src/b.ts'] }]);
    expect(delta.summary).toContain('新增 1 个运行时环');
  });
});

describe('DiffEngine · 行数暴涨', () => {
  function body(count: number): string {
    return Array.from({ length: count }, (_, i) => `export const v${i} = ${i};`).join('\n');
  }

  it('绝对增量达到阈值即报', () => {
    const base = side({ 'src/a.ts': body(50) }, QUIET);
    const head = side({ 'src/a.ts': body(400) }, QUIET);

    const delta = diff(base, head);
    expect(delta.files.locSurges).toEqual([
      { path: 'src/a.ts', from: 50, to: 400, delta: 350 },
    ]);
    expect(delta.summary).toContain('1 个文件行数暴涨（最大 +350）');
  });

  it('小幅增长不报', () => {
    const base = side({ 'src/a.ts': body(50) }, QUIET);
    const head = side({ 'src/a.ts': body(60) }, QUIET);
    expect(diff(base, head).files.locSurges).toEqual([]);
  });
});

describe('DiffEngine · 告警身份不含行号（不抖动）', () => {
  const crossLayer: ScadaConfigInput = {
    layers: { ui: ['src/ui/'], session: ['src/session/'] },
    rules: { forbidden: [{ from: 'ui', to: ['session'] }] },
    ...QUIET,
  };

  it('顶部插一行注释：同一条跨层红灯不产生告警增删', () => {
    const base = side(
      {
        'src/ui/a.ts': "import { s } from '../session/s';",
        'src/session/s.ts': 'export const s = 1;',
      },
      crossLayer,
    );
    const head = side(
      {
        'src/ui/a.ts': "// 顶部注释\nimport { s } from '../session/s';",
        'src/session/s.ts': 'export const s = 1;',
      },
      crossLayer,
    );

    expect(base.alerts).toHaveLength(1);
    expect(head.alerts).toHaveLength(1);

    const delta = diff(base, head);
    expect(delta.alertsRaised).toEqual([]);
    expect(delta.alertsCleared).toEqual([]);
  });

  it('大文件 401 → 402 行：不产生告警增删', () => {
    const body = (count: number): string =>
      Array.from({ length: count }, (_, i) => `export const v${i} = ${i};`).join('\n');

    // 注意：这里刻意用零配置（steadyState 默认开启），否则测的就是被自己关掉的特性。
    const base = side({ 'src/big.ts': body(401) });
    const head = side({ 'src/big.ts': body(402) });

    expect(base.alerts.filter((alert) => alert.rule === 'largeFile')).toHaveLength(1);

    const delta = diff(base, head);
    expect(delta.alertsRaised).toEqual([]);
    expect(delta.alertsCleared).toEqual([]);
  });

  it('fileKind 告警按声明身份识别，行号漂移同样不抖动', () => {
    const config: ScadaConfigInput = {
      rules: { fileKinds: [{ pattern: 'define_*.ts', forbid: ['function'] }] },
      ...QUIET,
    };
    const base = side({ 'src/define_a.ts': 'export const f = () => 1;' }, config);
    const head = side({ 'src/define_a.ts': '// 注释\nexport const f = () => 1;' }, config);

    expect(base.alerts).toHaveLength(1);
    const delta = diff(base, head);
    expect(delta.alertsRaised).toEqual([]);
    expect(delta.alertsCleared).toEqual([]);
  });
});

describe('DiffEngine · filesChanged 覆盖出边变化', () => {
  const files = {
    'src/a.ts': "import './b';",
    'src/b.ts': 'export const b = 1;',
    'src/c.ts': 'export const c = 1;',
  };

  it('只把 import 目标从 b 改成 c（行数、声明数都不变）也算 changed', () => {
    const base = side(files, QUIET);
    const head = side({ ...files, 'src/a.ts': "import './c';" }, QUIET);

    const delta = diff(base, head);
    expect(delta.files.changed).toEqual(['src/a.ts']);
    expect(delta.edgesAdded.map((edge) => edge.to)).toEqual(['src/c.ts']);
    expect(delta.edgesRemoved.map((edge) => edge.to)).toEqual(['src/b.ts']);
  });
});

describe('DiffEngine · 摘要确定性', () => {
  it('同输入两次调用产出逐字节相同的摘要与事件序列', () => {
    const base = side({ 'src/a.ts': 'export const a = 1;' }, QUIET);
    const head = side(
      {
        'src/a.ts': 'export const a = 1;',
        'src/b.ts': "import { a } from './a';\nexport const b = a;",
      },
      QUIET,
    );

    const first = diff(base, head);
    const second = diff(base, head);

    expect(second.summary).toBe(first.summary);
    expect(JSON.stringify(second.events)).toBe(JSON.stringify(first.events));
  });
});
