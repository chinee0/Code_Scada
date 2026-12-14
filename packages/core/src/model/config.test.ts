import { describe, expect, it } from 'vitest';

import { ConfigError, resolveConfig } from '../index.js';
import type { ScadaConfigInput } from '../index.js';

/**
 * 与仓库根 `scada.example.yaml` **逐字段等价**的配置对象。
 *
 * 这个用例存在的原因很具体：`allow` 与 `forbid` 曾经被当成互斥关系校验，
 * 于是示例配置里完全自洽的 `allow: [interface, type] + forbid: [const, function, class]`
 * 会让 `resolveConfig()` 直接抛错——示例配置自己用不了，属于必炸级缺陷。
 */
const EXAMPLE_CONFIG: ScadaConfigInput = {
  layers: {
    ui: ['src/ui/'],
    session: ['src/session/'],
    core: ['src/core/'],
    state: ['src/state/'],
  },
  rules: {
    allowed: [
      { from: 'ui', to: ['state', 'core'] },
      { from: 'session', to: ['core', 'state'] },
      { from: 'core', to: ['state'] },
    ],
    forbidden: [
      { from: 'ui', to: ['session'], reason: 'ui 不得依赖 session' },
      { from: 'core', to: ['session'], reason: 'core 不得反向依赖 session' },
    ],
    noCycles: true,
    fileKinds: [
      { pattern: 'define_*.ts', allow: ['const', 'function'], forbid: ['class'] },
      { pattern: 'type_*.ts', allow: ['interface', 'type'], forbid: ['const', 'function', 'class'] },
    ],
    typeOnlyCrossLayer: false,
    unlayered: 'notice',
  },
  steadyState: { enabled: true, largeFileLoc: 400 },
};

describe('resolveConfig · 示例配置必须可直接使用', () => {
  it('scada.example.yaml 的等价配置不抛错', () => {
    expect(() => resolveConfig(EXAMPLE_CONFIG)).not.toThrow();
  });

  it('allow 与 forbid 各自保留，fileKinds 顺序不变', () => {
    const config = resolveConfig(EXAMPLE_CONFIG);
    expect(config.fileKinds.map((rule) => rule.pattern)).toEqual(['define_*.ts', 'type_*.ts']);
    expect(config.fileKinds[1]?.allow).toEqual(['interface', 'type']);
    expect(config.fileKinds[1]?.forbid).toEqual(['const', 'function', 'class']);
    expect(config.layers?.ui).toEqual(['src/ui/']);
    expect(config.forbidden[0]?.reason).toBe('ui 不得依赖 session');
    expect(config.typeOnlyCrossLayer).toBe(false);
    expect(config.unlayered).toBe('notice');
    expect(config.steadyState).toEqual({ enabled: true, largeFileLoc: 400, largeFileLocByLayer: {} });
  });

  it('forbid 含有 allow 之外的种类是自洽的（白名单 + 明确禁止并存）', () => {
    const config = resolveConfig({
      rules: { fileKinds: [{ pattern: 'x_*.ts', allow: ['const'], forbid: ['function'] }] },
    });
    expect(config.fileKinds[0]?.allow).toEqual(['const']);
    expect(config.fileKinds[0]?.forbid).toEqual(['function']);
  });
});

describe('resolveConfig · 真正的矛盾要拒绝', () => {
  it('同一个 kind 同时出现在 allow 与 forbid 时报错', () => {
    expect(() =>
      resolveConfig({
        rules: { fileKinds: [{ pattern: 'x_*.ts', allow: ['const', 'class'], forbid: ['class'] }] },
      }),
    ).toThrow(ConfigError);
  });

  it('报错信息点名是哪个 kind 冲突', () => {
    expect(() =>
      resolveConfig({
        rules: { fileKinds: [{ pattern: 'x_*.ts', allow: ['type'], forbid: ['type'] }] },
      }),
    ).toThrow(/type/);
  });

  it('五种 kind 全都参与交集判断（不只是 const）', () => {
    for (const kind of ['const', 'function', 'class', 'interface', 'type'] as const) {
      expect(() =>
        resolveConfig({
          rules: { fileKinds: [{ pattern: 'x_*.ts', allow: [kind], forbid: [kind] }] },
        }),
      ).toThrow(ConfigError);
    }
  });
});

describe('resolveConfig · 其他校验', () => {
  it('零配置只开稳态观测，不设层与白名单', () => {
    const config = resolveConfig(null);
    expect(config.layers).toBeNull();
    expect(config.allowed).toBeNull();
    expect(config.forbidden).toEqual([]);
    expect(config.fileKinds).toEqual([]);
    expect(config.noCycles).toBe(true);
    expect(config.deferredCycles).toBe(false);
    expect(config.steadyState).toEqual({ enabled: true, largeFileLoc: 400, largeFileLocByLayer: {} });
  });

  it('fileKinds 既不写 allow 也不写 forbid 时拒绝', () => {
    expect(() => resolveConfig({ rules: { fileKinds: [{ pattern: 'x_*.ts' }] as never } })).toThrow(
      ConfigError,
    );
  });

  it('未知声明种类被拒绝', () => {
    expect(() =>
      resolveConfig({
        rules: { fileKinds: [{ pattern: 'x_*.ts', forbid: ['enum'] as never }] },
      }),
    ).toThrow(ConfigError);
  });

  it('unlayered 只能是 silent / notice', () => {
    expect(() => resolveConfig({ rules: { unlayered: 'quiet' as never } })).toThrow(ConfigError);
  });

  it('largeFileLoc 必须是正数', () => {
    expect(() => resolveConfig({ steadyState: { largeFileLoc: 0 } })).toThrow(ConfigError);
  });
});

describe('配置 · rules.deferredCycles', () => {
  it('缺省 false，显式 true 生效', () => {
    expect(resolveConfig(null).deferredCycles).toBe(false);
    expect(resolveConfig({ rules: { deferredCycles: true } }).deferredCycles).toBe(true);
  });

  it('非布尔值抛 ConfigError', () => {
    expect(() => resolveConfig({ rules: { deferredCycles: 'yes' as never } })).toThrow(ConfigError);
  });
});

describe('配置 · steadyState.largeFileLocByLayer', () => {
  it('缺省是空对象', () => {
    expect(resolveConfig(null).steadyState.largeFileLocByLayer).toEqual({});
  });

  it('接受"层名 → 正数"', () => {
    const config = resolveConfig({
      steadyState: { enabled: true, largeFileLoc: 400, largeFileLocByLayer: { ui: 600 } },
    });
    expect(config.steadyState.largeFileLocByLayer).toEqual({ ui: 600 });
  });

  it('负数 / 非数字 / 空键一律抛 ConfigError', () => {
    expect(() =>
      resolveConfig({ steadyState: { largeFileLocByLayer: { ui: -1 } } }),
    ).toThrow(ConfigError);
    expect(() =>
      resolveConfig({ steadyState: { largeFileLocByLayer: { ui: Number.NaN } } }),
    ).toThrow(ConfigError);
    expect(() =>
      resolveConfig({ steadyState: { largeFileLocByLayer: { '': 600 } } }),
    ).toThrow(ConfigError);
    expect(() =>
      resolveConfig({ steadyState: { largeFileLocByLayer: [] as never } }),
    ).toThrow(ConfigError);
  });
});
