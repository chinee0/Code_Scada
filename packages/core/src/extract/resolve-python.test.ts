import { describe, expect, it } from 'vitest';

import { resolvePythonImport } from '../index.js';

const PY = { sourceRoots: ['src'] } as const;

function files(...paths: string[]): ReadonlySet<string> {
  return new Set(paths);
}

describe('resolvePythonImport · 绝对导入与成员二义性', () => {
  it('from a.b import c：优先命中子模块 a/b/c.py', () => {
    const set = files('src/a/b/c.py', 'src/a/b.py', 'src/a/b/__init__.py');
    expect(resolvePythonImport('a.b:c', 'main.py', set, PY)).toEqual({
      to: 'src/a/b/c.py',
      targetKind: 'internal',
      confidence: 'certain',
    });
  });

  it('子模块不存在时命中 a/b.py，再退到 a/b/__init__.py', () => {
    expect(
      resolvePythonImport('a.b:c', 'main.py', files('src/a/b.py', 'src/a/b/__init__.py'), PY).to,
    ).toBe('src/a/b.py');
    expect(
      resolvePythonImport('a.b:c', 'main.py', files('src/a/b/__init__.py'), PY).to,
    ).toBe('src/a/b/__init__.py');
  });

  it('sourceRoots=[src,""] 先 src，再根目录；stripPrefix 支持子树重基', () => {
    const both = files('src/pkg/a.py', 'pkg/a.py');
    expect(resolvePythonImport('pkg.a', 'main.py', both, { sourceRoots: ['src', ''] }).to).toBe(
      'src/pkg/a.py',
    );
    expect(
      resolvePythonImport('pkg.a', 'main.py', files('pkg/a.py'), { sourceRoots: ['src', ''] }).to,
    ).toBe('pkg/a.py');
    expect(
      resolvePythonImport('pkg.a', 'main.py', files('pkg/a.py'), {
        sourceRoots: ['app'],
        stripPrefix: 'app',
      }).to,
    ).toBe('pkg/a.py');
  });

  it('.pyi 兜底，第三方包归 external', () => {
    expect(resolvePythonImport('foo', 'main.py', files('src/foo.pyi'), PY)).toEqual({
      to: 'src/foo.pyi',
      targetKind: 'internal',
      confidence: 'certain',
    });
    expect(resolvePythonImport('requests', 'main.py', files(), PY)).toEqual({
      to: 'requests',
      targetKind: 'external',
      confidence: 'certain',
    });
  });
});

describe('resolvePythonImport · 相对导入', () => {
  it('单点在普通 .py 与 __init__.py 下都指向包目录', () => {
    expect(resolvePythonImport('.:c', 'pkg/a.py', files('pkg/c.py'))).toEqual({
      to: 'pkg/c.py',
      targetKind: 'internal',
      confidence: 'certain',
    });
    expect(resolvePythonImport('.:c', 'pkg/__init__.py', files('pkg/c.py'))).toEqual({
      to: 'pkg/c.py',
      targetKind: 'internal',
      confidence: 'certain',
    });
  });

  it('单点成员在 __init__.py 中回退到包自身', () => {
    expect(resolvePythonImport('.:c', 'pkg/a.py', files('pkg/__init__.py')).to).toBe(
      'pkg/__init__.py',
    );
  });

  it('双点/三点按包目录上溯，普通文件与 __init__.py 一致', () => {
    const set = files('pkg/core.py', 'root/x.py');
    expect(resolvePythonImport('..core:x', 'pkg/sub/a.py', set).to).toBe('pkg/core.py');
    expect(resolvePythonImport('..core:x', 'pkg/sub/__init__.py', set).to).toBe('pkg/core.py');
    expect(resolvePythonImport('...root:x', 'pkg/sub/a.py', set).to).toBe('root/x.py');
  });

  it('越出采样根归 external；仓内缺失归 maybe', () => {
    expect(resolvePythonImport('...x:c', 'pkg/a.py', files())).toEqual({
      to: '...x',
      targetKind: 'external',
      confidence: 'certain',
    });
    expect(resolvePythonImport('.missing:c', 'pkg/a.py', files('pkg/a.py'))).toEqual({
      to: 'pkg/missing',
      targetKind: 'internal',
      confidence: 'maybe',
    });
  });
});
