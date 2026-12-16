import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { resolveModuleSpecifier } from '@code-scada/core';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  ConfigFileError,
  configFromText,
  loadConfig,
  findUpTsconfig,
  loadPathMapping,
  parseScadaYaml,
  parseTsconfigText,
  stripJsonComments,
} from './config-load.js';

// 本文件在 src/shared/ 下，要多上溯一层才到仓库根
const REPO_ROOT = fileURLToPath(new URL('../../../..', import.meta.url));

describe('配置加载 · 真实 scada.example.yaml 必须可直接使用', () => {
  it('解析仓库根样例不抛错，且规则真的生效', () => {
    const text = readFileSync(join(REPO_ROOT, 'scada.example.yaml'), 'utf8');
    const loaded = configFromText(text, 'scada.example.yaml');

    expect(loaded.resolved.layers).not.toBeNull();
    expect(loaded.resolved.fileKinds).toHaveLength(2);
    expect(loaded.resolved.forbidden[0]?.reason).toBe('ui 不得依赖 session');
    expect(loaded.resolved.steadyState.largeFileLoc).toBe(400);
    // 样例里两条 fileKinds 的 allow/forbid 同时存在且不冲突 —— 这正是之前误抛的场景。
    expect(loaded.resolved.fileKinds[1]?.allow).toEqual(['interface', 'type']);
    expect(loaded.resolved.fileKinds[1]?.forbid).toEqual(['const', 'function', 'class']);
  });

  it('空文件视为零配置', () => {
    expect(parseScadaYaml('   \n')).toBeNull();
    const loaded = configFromText('', null);
    expect(loaded.resolved.layers).toBeNull();
  });

  it('顶层不是对象时报错', () => {
    expect(() => parseScadaYaml('- a\n- b')).toThrow(ConfigFileError);
  });

  it('sampling 段被正确读出', () => {
    const loaded = configFromText(
      ['sampling:', '  includeTests: true', '  exclude:', '    - generated'].join('\n'),
      null,
    );
    expect(loaded.sampling.includeTests).toBe(true);
    expect(loaded.sampling.exclude).toEqual(['generated']);
  });
});

describe('配置加载 · 文件读取', () => {
  let root = '';

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'scada-config-'));
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('没有 scada.yaml → 零配置且 source 为 null', () => {
    const loaded = loadConfig(root);
    expect(loaded.source).toBeNull();
    expect(loaded.resolved.layers).toBeNull();
  });

  it('存在 scada.yaml → 读取并标记来源', () => {
    writeFileSync(
      join(root, 'scada.yaml'),
      ['layers:', '  ui: ["src/ui/"]', 'steadyState:', '  largeFileLoc: 120'].join('\n'),
    );
    const loaded = loadConfig(root);
    expect(loaded.source).not.toBeNull();
    expect(loaded.resolved.layers?.ui).toEqual(['src/ui/']);
    expect(loaded.resolved.steadyState.largeFileLoc).toBe(120);
  });

  it('--config 指定不存在的文件要明确报错，不能静默零配置', () => {
    expect(() => loadConfig(root, join(root, 'nope.yaml'))).toThrow(ConfigFileError);
  });

  it('读取 sampling.languages 与 python.sourceRoots，非法语言报错', () => {
    writeFileSync(
      join(root, 'scada.yaml'),
      ['sampling:', "  languages: ['ts', 'python']", 'python:', "  sourceRoots: ['src', 'backend']"].join(
        '\n',
      ),
    );
    const loaded = loadConfig(root);
    expect(loaded.sampling.languages).toEqual(['ts', 'python']);
    expect(loaded.pythonSourceRoots).toEqual(['src', 'backend']);

    writeFileSync(join(root, 'scada.yaml'), 'sampling:\n  languages: [ruby]\n');
    expect(() => loadConfig(root)).toThrow(ConfigFileError);
  });
});

describe('配置加载 · tsconfig 别名', () => {
  it('带 UTF-8 BOM 的 tsconfig 也能解析（Windows 工具常写 BOM）', () => {
    const text = `\uFEFF${JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@/*': ['src/*'] } } })}`;
    expect(parseTsconfigText(text)).toEqual({ baseUrl: '', paths: { '@/*': ['src/*'] } });
  });

  it('带 BOM 的 scada.yaml 也能解析', () => {
    const loaded = configFromText(`\uFEFF${['layers:', '  ui: ["src/ui/"]'].join('\n')}`, null);
    expect(loaded.resolved.layers?.ui).toEqual(['src/ui/']);
  });

  it('剥掉 JSONC 注释但保留字符串里的 //', () => {
    const text = [
      '{',
      '  // 行注释',
      '  "a": "http://example.com/x",',
      '  /* 块注释 */',
      '  "b": 1,',
      '}',
    ].join('\n');
    const stripped = stripJsonComments(text);
    expect(stripped).toContain('http://example.com/x');
    expect(stripped).not.toContain('行注释');
    expect(JSON.parse(stripped)).toEqual({ a: 'http://example.com/x', b: 1 });
  });

  it('解析 baseUrl 与 paths', () => {
    const mapping = parseTsconfigText(
      JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@/*': ['src/*'] } } }),
    );
    expect(mapping).toEqual({ baseUrl: '', paths: { '@/*': ['src/*'] } });
  });

  it('baseUrl 为子目录时保留相对路径', () => {
    const mapping = parseTsconfigText(
      JSON.stringify({ compilerOptions: { baseUrl: 'src', paths: {} } }),
    );
    expect(mapping?.baseUrl).toBe('src');
  });

  it('没有 baseUrl 也没有 paths 时返回 null', () => {
    expect(parseTsconfigText(JSON.stringify({ compilerOptions: { strict: true } }))).toBeNull();
  });

  it('工作区没有 tsconfig.json 时返回 null', () => {
    const root = mkdtempSync(join(tmpdir(), 'scada-tsconfig-'));
    try {
      expect(loadPathMapping(root)).toBeNull();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('tsconfig 定位与路径重基', () => {
  function makeRepo(): string {
    const root = mkdtempSync(join(tmpdir(), 'scada-tsconfig-'));
    writeFileSync(
      join(root, 'tsconfig.json'),
      JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@/*': ['src/*'] } } }),
    );
    mkdirSync(join(root, 'src', 'features', 'sample', 'core'), { recursive: true });
    writeFileSync(join(root, 'src', 'features', 'sample', 'core', 'a.ts'), 'export const a = 1;\n');
    return root;
  }

  it('从子目录向上找到仓根 tsconfig，并算出 stripPrefix', () => {
    const root = makeRepo();
    try {
      const sub = join(root, 'src', 'features', 'sample');
      expect(findUpTsconfig(sub)).toBe(join(root, 'tsconfig.json'));
      const mapping = loadPathMapping(sub);
      expect(mapping).not.toBeNull();
      expect(mapping?.paths['@/*']).toEqual(['src/*']);
      expect(mapping?.stripPrefix).toBe('src/features/sample');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('--root 指向仓根时没有 stripPrefix（全仓模式行为不变）', () => {
    const root = makeRepo();
    try {
      const mapping = loadPathMapping(root);
      expect(mapping?.stripPrefix).toBeUndefined();
      expect(mapping?.baseUrl).toBe('');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('--tsconfig 显式指定时优先于向上查找', () => {
    const root = makeRepo();
    try {
      const other = join(root, 'alt-tsconfig.json');
      writeFileSync(
        other,
        JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '~/*': ['lib/*'] } } }),
      );
      const mapping = loadPathMapping(root, other);
      expect(mapping?.paths['~/*']).toEqual(['lib/*']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('extends 继承：自身没写 paths 时取父配置', () => {
    const root = mkdtempSync(join(tmpdir(), 'scada-extends-'));
    try {
      writeFileSync(
        join(root, 'tsconfig.base.json'),
        JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@/*': ['src/*'] } } }),
      );
      mkdirSync(join(root, 'pkg'), { recursive: true });
      writeFileSync(join(root, 'pkg', 'tsconfig.json'), JSON.stringify({ extends: '../tsconfig.base.json' }));
      const mapping = loadPathMapping(join(root, 'pkg'));
      expect(mapping?.paths['@/*']).toEqual(['src/*']);
      // 父配置在上一层：baseUrl 要表达成相对子目录的 '..'
      expect(mapping?.baseUrl).toBe('..');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('显式 --tsconfig 不存在时抛出 ConfigFileError', () => {
    const root = makeRepo();
    try {
      expect(() => loadPathMapping(root, join(root, 'missing-tsconfig.json'))).toThrow(ConfigFileError);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('extends 省略 .json 后缀时仍能继承父配置', () => {
    const root = mkdtempSync(join(tmpdir(), 'scada-extends-noext-'));
    try {
      writeFileSync(
        join(root, 'tsconfig.base.json'),
        JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@/*': ['src/*'] } } }),
      );
      mkdirSync(join(root, 'pkg'), { recursive: true });
      writeFileSync(join(root, 'pkg', 'tsconfig.json'), JSON.stringify({ extends: '../tsconfig.base' }));
      const mapping = loadPathMapping(join(root, 'pkg'));
      expect(mapping?.paths['@/*']).toEqual(['src/*']);
      expect(mapping?.baseUrl).toBe('..');
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('--tsconfig 指向 root 内子目录（含 baseUrl）时省略 stripPrefix 并端到端解析别名', () => {
    const root = mkdtempSync(join(tmpdir(), 'scada-sub-tsconfig-'));
    try {
      const appDir = join(root, 'packages', 'app');
      mkdirSync(join(appDir, 'src'), { recursive: true });
      const appTsconfig = join(appDir, 'tsconfig.json');
      writeFileSync(
        appTsconfig,
        JSON.stringify({ compilerOptions: { baseUrl: '.', paths: { '@/*': ['src/*'] } } }),
      );
      const mapping = loadPathMapping(root, appTsconfig);
      expect(mapping).not.toBeNull();
      expect(mapping?.stripPrefix).toBeUndefined();
      expect(mapping?.baseUrl).toBe('packages/app');

      const resolved = resolveModuleSpecifier(
        '@/foo',
        'packages/app/src/main.ts',
        new Set(['packages/app/src/main.ts', 'packages/app/src/foo.ts']),
        mapping,
      );
      expect(resolved).toEqual({
        to: 'packages/app/src/foo.ts',
        targetKind: 'internal',
        confidence: 'certain',
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('--tsconfig 指向 root 内子目录（无 baseUrl）时重基 paths 且保持 baseUrl 为 null', () => {
    const root = mkdtempSync(join(tmpdir(), 'scada-sub-tsconfig-nobase-'));
    try {
      const appDir = join(root, 'packages', 'app');
      mkdirSync(join(appDir, 'src'), { recursive: true });
      const appTsconfig = join(appDir, 'tsconfig.json');
      writeFileSync(
        appTsconfig,
        JSON.stringify({ compilerOptions: { paths: { '@/*': ['./src/*'] } } }),
      );
      const mapping = loadPathMapping(root, appTsconfig);
      expect(mapping).not.toBeNull();
      expect(mapping?.stripPrefix).toBeUndefined();
      expect(mapping?.baseUrl).toBeNull();

      const resolved = resolveModuleSpecifier(
        '@/foo',
        'packages/app/src/main.ts',
        new Set(['packages/app/src/main.ts', 'packages/app/src/foo.ts']),
        mapping,
      );
      expect(resolved).toEqual({
        to: 'packages/app/src/foo.ts',
        targetKind: 'internal',
        confidence: 'certain',
      });
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
