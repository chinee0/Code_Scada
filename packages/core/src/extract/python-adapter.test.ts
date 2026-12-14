import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { performance } from 'node:perf_hooks';

import { beforeAll, describe, expect, it } from 'vitest';

import {
  SnapshotBuilder,
  buildSnapshot,
  createPythonAdapter,
  evaluateAlerts,
  projectLayers,
  resolveConfig,
  serializeSnapshot,
  typescriptAdapter,
} from '../index.js';
import type {
  Alert,
  LanguageAdapter,
  PySyntaxNode,
  PySyntaxTree,
  ScadaConfigInput,
} from '../index.js';

const require = createRequire(import.meta.url);
const TreeSitter = require('@vscode/tree-sitter-wasm') as typeof import('@vscode/tree-sitter-wasm');
const { Language, Parser } = TreeSitter;

let parser: InstanceType<typeof Parser>;
let python: LanguageAdapter;

beforeAll(async () => {
  const wasmDir = dirname(require.resolve('@vscode/tree-sitter-wasm'));
  await Parser.init({ locateFile: (file) => join(wasmDir, file) });
  const language = await Language.load(
    new Uint8Array(readFileSync(join(wasmDir, 'tree-sitter-python.wasm'))),
  );
  parser = new Parser();
  parser.setLanguage(language);
  python = createPythonAdapter((text) => {
    const tree = parser.parse(text);
    if (tree === null) throw new Error('tree-sitter returned null');
    return tree as unknown as PySyntaxTree;
  });
});

const SOURCE = `import os, pkg.mod as m
from pkg.sub import (
    foo,
    bar as baz,
)
from . import sibling
from ..core import x, y as z
from typing import TYPE_CHECKING

if TYPE_CHECKING:
    from pkg.types import MyType
else:
    from pkg.runtime import RuntimeThing

def f():
    from pkg.lazy import helper
    def nested():
        from pkg.deep import item
        return item
    return helper

async def run():
    from pkg.async_lazy import loader
    return await loader()

@dataclass
class Node:
    def method(self):
        from pkg.method_lazy import thing
        return thing

type Alias[T] = list[T]
Legacy: TypeAlias = list[str]
fn = lambda x: x + 1
public_const = 1
_private = 2
def _hidden():
    pass

__all__ = ["Node", "run", "Alias", "public_const"]
`;

function importSummary(adapter: LanguageAdapter, text: string): string[] {
  return adapter
    .parseFile('pkg/sample.py', text)
    .imports.map(
      (raw) => `${raw.specifier}|${raw.typeOnly ? 'type' : 'runtime'}|${raw.deferred === true ? 'deferred' : 'top'}`,
    );
}

describe('Python 适配器 · 真实 WASM AST', () => {
  it('覆盖 12 类 Python 3.12 写法，多目标导入全部抽出', () => {
    const facts = python.parseFile('pkg/sample.py', SOURCE);
    expect(importSummary(python, SOURCE)).toEqual([
      'os|runtime|top',
      'pkg.mod|runtime|top',
      'pkg.sub:foo|runtime|top',
      'pkg.sub:bar|runtime|top',
      '.:sibling|runtime|top',
      '..core:x|runtime|top',
      '..core:y|runtime|top',
      'typing:TYPE_CHECKING|runtime|top',
      'pkg.types:MyType|type|top',
      'pkg.runtime:RuntimeThing|runtime|top',
      'pkg.lazy:helper|runtime|deferred',
      'pkg.deep:item|runtime|deferred',
      'pkg.async_lazy:loader|runtime|deferred',
      'pkg.method_lazy:thing|runtime|deferred',
    ]);

    const byName = new Map(facts.decls.map((decl) => [decl.name, decl]));
    expect(byName.get('Node')).toMatchObject({ kind: 'class', exported: true });
    expect(byName.get('run')).toMatchObject({ kind: 'function', exported: true });
    expect(byName.get('Alias')).toMatchObject({ kind: 'type', exported: true });
    expect(byName.get('public_const')).toMatchObject({ kind: 'const', exported: true });
    expect(byName.get('Legacy')).toMatchObject({ kind: 'type', exported: false });
    expect(byName.get('fn')).toMatchObject({ kind: 'function', exported: false });
    expect(byName.get('_private')).toMatchObject({ kind: 'const', exported: false });
    expect(byName.get('_hidden')).toMatchObject({ kind: 'function', exported: false });
    expect(byName.has('method')).toBe(false);
    expect(byName.has('nested')).toBe(false);
    expect(byName.has('__all__')).toBe(false);
    expect(byName.get('Node')?.line).toBe(SOURCE.split('\n').indexOf('@dataclass') + 1);
  });

  it('无 __all__ 时按下划线前缀决定 exported', () => {
    const facts = python.parseFile(
      'pkg/plain.py',
      'def visible():\n    pass\ndef _hidden():\n    pass\nPUBLIC = 1\n_PRIVATE = 2\n',
    );
    const map = new Map(facts.decls.map((decl) => [decl.name, decl.exported]));
    expect(map.get('visible')).toBe(true);
    expect(map.get('PUBLIC')).toBe(true);
    expect(map.get('_hidden')).toBe(false);
    expect(map.get('_PRIVATE')).toBe(false);
  });

  it('错误恢复：非法语法只局部 ERROR，前后 import 与声明仍抽出', () => {
    const broken = `import os
from pkg.before import ok

def broken(:
    ???

from pkg.after import ok

class Good:
    pass
`;
    const facts = python.parseFile('pkg/broken.py', broken);
    expect(facts.imports.map((raw) => raw.specifier)).toEqual([
      'os',
      'pkg.before:ok',
      'pkg.after:ok',
    ]);
    expect(facts.decls.map((decl) => decl.name)).toEqual(['Good']);
  });

  it('每次 parseFile 必调用 tree.delete；parsePythonTree 抛错也不漏', () => {
    let deletes = 0;
    const tracking = createPythonAdapter((text) => {
      const tree = parser.parse(text);
      if (tree === null) throw new Error('null tree');
      return {
        rootNode: tree.rootNode as unknown as PySyntaxNode,
        delete: () => {
          deletes += 1;
          tree.delete();
        },
      };
    });
    tracking.parseFile('a.py', 'def a():\n    pass\n');
    tracking.parseFile('b.py', 'def b():\n    pass\n');
    expect(deletes).toBe(2);

    let badDeletes = 0;
    const badAdapter = createPythonAdapter(() => ({
      rootNode: {
        type: 'module',
        text: '',
        startPosition: { row: 0, column: 0 },
        get namedChildren(): readonly PySyntaxNode[] {
          throw new Error('boom');
        },
        childForFieldName: () => null,
      },
      delete: () => {
        badDeletes += 1;
      },
    }));
    expect(() => badAdapter.parseFile('c.py', 'x')).toThrow('boom');
    expect(badDeletes).toBe(1);
  });
});

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

describe('Python 适配器 · 确定性与性能', () => {
  it('正/反向插入 SnapshotBuilder 与 buildSnapshot 逐字节一致', () => {
    const files = new Map([
      ['src/a.py', 'from src.b import B\nclass A:\n    pass\n'],
      ['src/b.py', 'from src.c import C\nclass B:\n    pass\n'],
      ['src/c.py', 'class C:\n    pass\n'],
    ]);
    const forward = new SnapshotBuilder({ adapters: [python] });
    forward.update(files);
    const reverse = new SnapshotBuilder({ adapters: [python] });
    reverse.update(new Map([...files].reverse()));

    const left = serializeSnapshot(forward.snapshot());
    const right = serializeSnapshot(reverse.snapshot());
    const oneShot = serializeSnapshot(buildSnapshot(files, { adapters: [python] }));
    expect(right).toBe(left);
    expect(oneShot).toBe(left);
    expect(sha256(right)).toBe(sha256(left));
  });

  it('250 文件全量 + 单文件增量中位数 < 50ms，且 reparsed 恰为 1', () => {
    const files = new Map<string, string>();
    for (let index = 0; index < 250; index += 1) {
      const next = (index + 1) % 250;
      files.set(
        `pkg/m${index}.py`,
        `from pkg.m${next} import value\nVALUE_${index} = ${index}\n`,
      );
    }

    const median = (values: number[]): number => {
      const sorted = [...values].sort((a, b) => a - b);
      const middle = Math.floor(sorted.length / 2);
      return sorted.length % 2 === 0
        ? ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2
        : (sorted[middle] ?? 0);
    };

    const fullTimes: number[] = [];
    for (let round = 0; round < 6; round += 1) {
      const start = performance.now();
      buildSnapshot(files, { adapters: [python] });
      fullTimes.push(performance.now() - start);
    }

    const builder = new SnapshotBuilder({ adapters: [python] });
    builder.update(files);
    const incrementalTimes: number[] = [];
    let lastReparsed: readonly string[] = [];
    for (let round = 0; round < 20; round += 1) {
      const start = performance.now();
      const result = builder.update(
        new Map([['pkg/m0.py', `from pkg.m1 import value\nVALUE_0 = ${round}\n`]]),
      );
      incrementalTimes.push(performance.now() - start);
      lastReparsed = result.reparsed;
    }

    const full = median(fullTimes);
    const incremental = median(incrementalTimes);
    console.log(`[python-bench] full=${full.toFixed(2)}ms incremental=${incremental.toFixed(2)}ms`);
    expect(full).toBeLessThan(50);
    expect(incremental).toBeLessThan(50);
    expect(lastReparsed).toEqual(['pkg/m0.py']);
  });
});

function alertsFor(
  files: Record<string, string>,
  configInput: ScadaConfigInput,
): readonly Alert[] {
  const snapshot = buildSnapshot(new Map(Object.entries(files)), {
    adapters: [typescriptAdapter, python],
  });
  const config = resolveConfig(configInput);
  const projection = projectLayers(snapshot, config);
  return evaluateAlerts({ snapshot, projection, config });
}

const QUIET = { steadyState: { enabled: false } } as const;

describe('Python 适配器 · 端到端告警联动', () => {
  it('函数内延迟导入触发跨层红灯，但不进默认环检测', () => {
    const alerts = alertsFor(
      {
        'src/ui/view.ts': "import { panel } from './panel';\nexport const view = panel;",
        'src/ui/panel.ts': 'export const panel = 1;',
        'src/ui/lazy.py': 'def load():\n    from src.session.secret import value\n    return value\n',
        'src/session/secret.py': 'value = 1\n',
        'src/ui/type_a.py':
          'from typing import TYPE_CHECKING\nif TYPE_CHECKING:\n    from src.ui.type_b import B\n',
        'src/ui/type_b.py':
          'from typing import TYPE_CHECKING\nif TYPE_CHECKING:\n    from src.ui.type_a import A\n',
      },
      {
        layers: { ui: ['src/ui/'], session: ['src/session/'] },
        rules: { forbidden: [{ from: 'ui', to: ['session'] }] },
        ...QUIET,
      },
    );
    expect(alerts.filter((alert) => alert.rule === 'crossLayerForbidden')).toHaveLength(1);
    expect(alerts.filter((alert) => alert.rule === 'fileCycle')).toEqual([]);
  });

  it('deferredCycles=true 才把延迟边纳入环', () => {
    const files = {
      'src/cyc/a.py': 'from src.cyc.b import B\n',
      'src/cyc/b.py': 'def load():\n    from src.cyc.a import A\n    return A\n',
    };
    const off = alertsFor(files, { layers: { cyc: ['src/cyc/'] }, ...QUIET });
    expect(off.filter((alert) => alert.rule === 'fileCycle')).toEqual([]);

    const on = alertsFor(files, {
      layers: { cyc: ['src/cyc/'] },
      rules: { deferredCycles: true },
      ...QUIET,
    });
    expect(on.filter((alert) => alert.rule === 'fileCycle')).toHaveLength(1);
  });
});
