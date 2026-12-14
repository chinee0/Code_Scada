/**
 * Python WASM 驱动：只在真正需要 Python 时才加载。
 *
 * 本文件可以 import `node:*`（属于 CLI 驱动层），但**绝不**在模块顶层 require
 * Tree-sitter；纯 TS 仓库不会为 Python 支付任何 WASM 初始化成本。
 */

import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';

import { createPythonAdapter } from '@code-scada/core';
import type { LanguageAdapter, PySyntaxTree } from '@code-scada/core';
import type { Language as LanguageType, Parser as ParserType } from '@vscode/tree-sitter-wasm';

let cached: Promise<LanguageAdapter> | null = null;
let loaded = false;

async function initialize(): Promise<LanguageAdapter> {
  const require = createRequire(import.meta.url);
  const treeSitter = require('@vscode/tree-sitter-wasm') as typeof import('@vscode/tree-sitter-wasm');
  const wasmDir = dirname(require.resolve('@vscode/tree-sitter-wasm'));
  await treeSitter.Parser.init({ locateFile: (file) => join(wasmDir, file) });
  const language: LanguageType = await treeSitter.Language.load(
    new Uint8Array(readFileSync(join(wasmDir, 'tree-sitter-python.wasm'))),
  );
  const parser: ParserType = new treeSitter.Parser();
  parser.setLanguage(language);
  return createPythonAdapter((text) => {
    const tree = parser.parse(text);
    if (tree === null) throw new Error('Tree-sitter 未能解析 Python 文本');
    return tree as unknown as PySyntaxTree;
  });
}

export function loadPythonAdapter(): Promise<LanguageAdapter> {
  if (cached !== null) return cached;
  const pending = initialize();
  cached = pending;
  void pending.then(
    () => {
      loaded = true;
    },
    () => {
      if (cached === pending) cached = null;
      loaded = false;
    },
  );
  return pending;
}

export function isPythonAdapterLoaded(): boolean {
  return loaded;
}
