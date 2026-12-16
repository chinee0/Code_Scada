import { describe, expect, it } from 'vitest';

import { resolveModuleSpecifier } from '../index.js';
import type { PathMapping } from '../index.js';

const FILE_SET = new Set([
  'src/a.ts',
  'src/foo.tsx',
  'src/types.d.ts',
  'src/dir/index.ts',
  'src/deep/nested/x.ts',
  'src/deep/y.ts',
  'src/legacy.cts',
]);

const NO_MAPPING: PathMapping | null = null;

describe('模块解析 · 相对路径与扩展名', () => {
  it('省略扩展名补 .ts', () => {
    expect(resolveModuleSpecifier('./a', 'src/main.ts', FILE_SET, NO_MAPPING)).toEqual({
      to: 'src/a.ts',
      targetKind: 'internal',
      confidence: 'certain',
    });
  });

  it('目录解析到 index.ts', () => {
    expect(resolveModuleSpecifier('./dir', 'src/main.ts', FILE_SET, NO_MAPPING).to).toBe(
      'src/dir/index.ts',
    );
    expect(resolveModuleSpecifier('./dir/', 'src/main.ts', FILE_SET, NO_MAPPING).to).toBe(
      'src/dir/index.ts',
    );
  });

  it('解析到 .d.ts 与 .tsx', () => {
    expect(resolveModuleSpecifier('./types', 'src/main.ts', FILE_SET, NO_MAPPING).to).toBe(
      'src/types.d.ts',
    );
    expect(resolveModuleSpecifier('./foo', 'src/main.ts', FILE_SET, NO_MAPPING).to).toBe(
      'src/foo.tsx',
    );
  });

  it('NodeNext ESM：写 ./foo.js 实际映射到 foo.tsx', () => {
    const result = resolveModuleSpecifier('./foo.js', 'src/main.ts', FILE_SET, NO_MAPPING);
    expect(result).toEqual({
      to: 'src/foo.tsx',
      targetKind: 'internal',
      confidence: 'certain',
    });
  });

  it('NodeNext CJS：写 ./legacy.cjs 实际映射到 legacy.cts', () => {
    expect(resolveModuleSpecifier('./legacy.cjs', 'src/main.ts', FILE_SET, NO_MAPPING)).toEqual({
      to: 'src/legacy.cts',
      targetKind: 'internal',
      confidence: 'certain',
    });
  });

  it('.mjs 映射到 .mts，.jsx 映射到 .tsx', () => {
    const set = new Set(['src/mod.mts', 'src/view.tsx']);
    expect(resolveModuleSpecifier('./mod.mjs', 'src/main.ts', set, NO_MAPPING).to).toBe('src/mod.mts');
    expect(resolveModuleSpecifier('./view.jsx', 'src/main.ts', set, NO_MAPPING).to).toBe('src/view.tsx');
  });

  it('.. 可以跨目录回溯', () => {
    expect(resolveModuleSpecifier('../a', 'src/deep/y.ts', FILE_SET, NO_MAPPING).to).toBe(
      'src/a.ts',
    );
  });

  it('解析不到时给 maybe，绝不硬猜成 certain', () => {
    expect(resolveModuleSpecifier('./missing', 'src/main.ts', FILE_SET, NO_MAPPING)).toEqual({
      to: 'src/missing',
      targetKind: 'internal',
      confidence: 'maybe',
    });
  });
});

describe('模块解析 · 外部与别名', () => {
  it('裸模块标记 external', () => {
    expect(resolveModuleSpecifier('react', 'src/main.ts', FILE_SET, NO_MAPPING)).toEqual({
      to: 'react',
      targetKind: 'external',
      confidence: 'certain',
    });
    expect(resolveModuleSpecifier('node:fs', 'src/main.ts', FILE_SET, NO_MAPPING).targetKind).toBe(
      'external',
    );
  });

  it('baseUrl 直接寻址', () => {
    const mapping: PathMapping = { baseUrl: 'src', paths: {} };
    expect(resolveModuleSpecifier('a', 'src/main.ts', FILE_SET, mapping).to).toBe('src/a.ts');
  });

  it('paths 别名 @/* 生效', () => {
    const mapping: PathMapping = { baseUrl: '.', paths: { '@/*': ['src/*'] } };
    expect(resolveModuleSpecifier('@/a', 'src/main.ts', FILE_SET, mapping)).toEqual({
      to: 'src/a.ts',
      targetKind: 'internal',
      confidence: 'certain',
    });
  });

  it('更长字面前缀的别名优先（@/deep/* 胜过 @/*）', () => {
    const mapping: PathMapping = {
      baseUrl: '.',
      paths: { '@/*': ['src/*'], '@/deep/*': ['src/deep/*'] },
    };
    expect(resolveModuleSpecifier('@/deep/y', 'src/main.ts', FILE_SET, mapping).to).toBe(
      'src/deep/y.ts',
    );
    expect(resolveModuleSpecifier('@/a', 'src/main.ts', FILE_SET, mapping).to).toBe('src/a.ts');
  });

  it('别名命中但目标不存在时降级为 maybe', () => {
    const mapping: PathMapping = { baseUrl: '.', paths: { '@/*': ['src/*'] } };
    expect(resolveModuleSpecifier('@/nope', 'src/main.ts', FILE_SET, mapping)).toEqual({
      to: 'src/nope',
      targetKind: 'internal',
      confidence: 'maybe',
    });
  });
});

describe('模块解析 · 子树重基（stripPrefix）', () => {
  const FILES = new Set(['core/a.ts', 'core/index.ts', 'theme/colors.ts']);
  const mapping: PathMapping = {
    baseUrl: '',
    paths: { '@/*': ['src/*'] },
    stripPrefix: 'src/features/sample',
  };

  it('别名目标落在采样根内 → internal / certain', () => {
    const result = resolveModuleSpecifier(
      '@/features/sample/core/a',
      'index.ts',
      FILES,
      mapping,
    );
    expect(result).toEqual({ to: 'core/a.ts', targetKind: 'internal', confidence: 'certain' });
  });

  it('别名目标落在采样根之外 → external / certain（不误报 maybe）', () => {
    const result = resolveModuleSpecifier('@/theme/colors', 'index.ts', FILES, mapping);
    expect(result).toEqual({
      to: '@/theme/colors',
      targetKind: 'external',
      confidence: 'certain',
    });
  });

  it('没有 stripPrefix 时行为不变（--root 指向仓根）', () => {
    const rootMapping: PathMapping = { baseUrl: '', paths: { '@/*': ['src/*'] } };
    const files = new Set(['src/features/sample/core/a.ts', 'src/theme/colors.ts']);
    expect(
      resolveModuleSpecifier('@/features/sample/core/a', 'index.ts', files, rootMapping),
    ).toEqual({
      to: 'src/features/sample/core/a.ts',
      targetKind: 'internal',
      confidence: 'certain',
    });
    expect(resolveModuleSpecifier('@/theme/colors', 'index.ts', files, rootMapping)).toEqual({
      to: 'src/theme/colors.ts',
      targetKind: 'internal',
      confidence: 'certain',
    });
  });
});
