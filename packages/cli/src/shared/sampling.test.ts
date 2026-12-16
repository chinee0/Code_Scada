import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  DEFAULT_SAMPLING,
  collectWorkspaceFiles,
  collectWorkspaceFilesWithStats,
  isTestFile,
  samplingFingerprint,
  shouldSample,
} from './sampling.js';

let root = '';

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'scada-sampling-'));
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('采样规则 · 默认排除面', () => {
  it('默认排除测试文件与测试目录', () => {
    expect(shouldSample('src/a.ts')).toBe(true);
    expect(shouldSample('src/a.test.ts')).toBe(false);
    expect(shouldSample('src/a.spec.tsx')).toBe(false);
    expect(shouldSample('src/__tests__/a.ts')).toBe(false);
    expect(shouldSample('src/__mocks__/a.ts')).toBe(false);
  });

  it('默认排除依赖与产物目录', () => {
    for (const dir of ['node_modules', 'dist', 'build', 'out', 'coverage', '.git', '.scada']) {
      expect(shouldSample(`${dir}/x.ts`)).toBe(false);
    }
  });

  it('不按目录名 test/tests 一刀切（真实源码常放在这种目录里）', () => {
    expect(shouldSample('src/test/helpers.ts')).toBe(true);
    expect(shouldSample('tests/fixture-helper.ts')).toBe(true);
  });

  it('默认排除第三方压缩/打包产物（pdf.min.js 这类不该混进业务层）', () => {
    expect(shouldSample('vendor/pdf.min.js')).toBe(false);
    expect(shouldSample('public/lib.min.mjs')).toBe(false);
    expect(shouldSample('legacy/old.min.cjs')).toBe(false);
    expect(shouldSample('assets/vendor.bundle.js')).toBe(false);
    // 正常源码不受影响
    expect(shouldSample('src/app.js')).toBe(true);
    expect(shouldSample('src/minified-utils.ts')).toBe(true);
  });

  it('裸名排除项也能匹配根下的单个文件（vitest.config.ts）', () => {
    const options = { includeTests: false, include: [], exclude: ['vitest.config.ts'] };
    expect(shouldSample('vitest.config.ts', options)).toBe(false);
    // 同名目录仍然被排除
    expect(shouldSample('vitest.config.ts/x.ts', options)).toBe(false);
    // 不相干的文件不受影响
    expect(shouldSample('src/app.ts', options)).toBe(true);
  });

  it('只收源码后缀', () => {
    expect(shouldSample('src/a.md')).toBe(false);
    expect(shouldSample('src/a.yaml')).toBe(false);
    expect(shouldSample('src/a.mts')).toBe(true);
    expect(shouldSample('src/a.cjs')).toBe(true);
  });

  it('--include-tests 等价开关打开后测试文件重新纳入', () => {
    const options = { includeTests: true, include: [], exclude: [] };
    expect(shouldSample('src/a.test.ts', options)).toBe(true);
    expect(shouldSample('src/__tests__/a.ts', options)).toBe(true);
    expect(shouldSample('node_modules/a.ts', options)).toBe(false);
  });

  it('额外 exclude 支持目录名与路径前缀', () => {
    const options = { includeTests: false, include: [], exclude: ['generated', 'src/legacy/deep'] };
    expect(shouldSample('generated/a.ts', options)).toBe(false);
    expect(shouldSample('src/generated/a.ts', options)).toBe(false);
    expect(shouldSample('src/legacy/deep/a.ts', options)).toBe(false);
    expect(shouldSample('src/legacy/a.ts', options)).toBe(true);
  });

  it('isTestFile 只认文件名模式', () => {
    expect(isTestFile('a.test.ts')).toBe(true);
    expect(isTestFile('a.spec.js')).toBe(true);
    expect(isTestFile('a.tests.ts')).toBe(false);
  });
});

describe('采样规则 · 工作区扫描', () => {
  it('递归收集并跳过排除目录', () => {
    mkdirSync(join(root, 'src'), { recursive: true });
    mkdirSync(join(root, 'node_modules', 'pkg'), { recursive: true });
    mkdirSync(join(root, 'src', '__tests__'), { recursive: true });
    writeFileSync(join(root, 'src', 'a.ts'), 'export const a = 1;');
    writeFileSync(join(root, 'src', 'b.test.ts'), 'export const b = 2;');
    writeFileSync(join(root, 'src', '__tests__', 'c.ts'), 'export const c = 3;');
    writeFileSync(join(root, 'node_modules', 'pkg', 'd.ts'), 'export const d = 4;');
    writeFileSync(join(root, 'README.md'), '# x');

    const files = collectWorkspaceFiles(root, DEFAULT_SAMPLING);
    expect([...files.keys()].sort()).toEqual(['src/a.ts']);
  });

  it('路径分隔符统一为 POSIX', () => {
    mkdirSync(join(root, 'src', 'deep'), { recursive: true });
    writeFileSync(join(root, 'src', 'deep', 'a.ts'), 'export const a = 1;');
    expect([...collectWorkspaceFiles(root).keys()]).toEqual(['src/deep/a.ts']);
  });
});

describe('采样规则 · 口径指纹', () => {
  it('不同采样口径产生不同指纹（缓存不能互相冒用）', () => {
    const a = samplingFingerprint({ includeTests: false, exclude: [] });
    const b = samplingFingerprint({ includeTests: true, exclude: [] });
    const c = samplingFingerprint({ includeTests: false, exclude: ['generated'] });
    expect(new Set([a, b, c]).size).toBe(3);
  });

  it('exclude 顺序不影响指纹', () => {
    expect(samplingFingerprint({ includeTests: false, exclude: ['a', 'b'] })).toBe(
      samplingFingerprint({ includeTests: false, exclude: ['b', 'a'] }),
    );
  });
});

describe('采样 · 子树聚焦（include）', () => {
  const options = { includeTests: false, exclude: [], include: ['src/features/sample'] };

  it('只保留匹配前缀的路径（按路径段，不是字符串前缀）', () => {
    expect(shouldSample('src/features/sample/a.ts', options)).toBe(true);
    expect(shouldSample('src/features/sample/deep/b.tsx', options)).toBe(true);
    // 同前缀但不是同一段目录：不能被误收
    expect(shouldSample('src/features/sample-extra/a.ts', options)).toBe(false);
    expect(shouldSample('src/other/a.ts', options)).toBe(false);
  });

  it('include 进采样指纹（否则同 commit 不同子树会串缓存）', () => {
    const a = samplingFingerprint({ includeTests: false, exclude: [], include: ['src/a'] });
    const b = samplingFingerprint({ includeTests: false, exclude: [], include: ['src/b'] });
    const none = samplingFingerprint({ includeTests: false, exclude: [], include: [] });
    expect(a).not.toBe(b);
    expect(a).not.toBe(none);
  });

  it('collectWorkspaceFiles 只收子树内的文件', () => {
    const root = mkdtempSync(join(tmpdir(), 'scada-scope-'));
    try {
      mkdirSync(join(root, 'src', 'features', 'sample'), { recursive: true });
      mkdirSync(join(root, 'src', 'other'), { recursive: true });
      writeFileSync(join(root, 'src', 'features', 'sample', 'a.ts'), 'export const a = 1;\n');
      writeFileSync(join(root, 'src', 'other', 'b.ts'), 'export const b = 1;\n');
      const files = [...collectWorkspaceFiles(root, options).keys()];
      expect(files).toEqual(['src/features/sample/a.ts']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('采样 · 边界统计', () => {
  it('记录剪枝目录、测试文件与规则排除数', () => {
    const root = mkdtempSync(join(tmpdir(), 'scada-stats-'));
    try {
      mkdirSync(join(root, 'src', 'features', 'a'), { recursive: true });
      mkdirSync(join(root, 'src', 'other'), { recursive: true });
      mkdirSync(join(root, 'src', 'generated'), { recursive: true });
      writeFileSync(join(root, 'src', 'features', 'a', 'one.ts'), 'export const a = 1;\n');
      writeFileSync(join(root, 'src', 'features', 'a', 'one.test.ts'), 'export const t = 1;\n');
      writeFileSync(join(root, 'src', 'other', 'skip.ts'), 'export const s = 1;\n');
      writeFileSync(join(root, 'src', 'generated', 'g.ts'), 'export const g = 1;\n');

      const scanned = collectWorkspaceFilesWithStats(root, {
        includeTests: false,
        exclude: ['generated'],
        include: ['src/features/a'],
      });

      expect([...scanned.files.keys()]).toEqual(['src/features/a/one.ts']);
      expect(scanned.stats.sampled).toBe(1);
      expect(scanned.stats.excludedTests).toBe(1);
      expect(scanned.stats.prunedDirs).toContain('src/other');
      // 剪枝是"不递归进去"，所以 other 里的 skip.ts 不计入规则排除
      expect(scanned.stats.excludedByRule).toBe(0);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});
