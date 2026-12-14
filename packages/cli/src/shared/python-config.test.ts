import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  findUpPythonRoot,
  loadPythonOptions,
  pythonOptionsFromCommit,
} from './python-config.js';

let root = '';

afterEach(() => {
  if (root !== '') rmSync(root, { recursive: true, force: true });
  root = '';
});

describe('Python 配置发现', () => {
  it('pyproject 行尾注释可解析，且 PEP 420 无 __init__ 的 src 布局被识别', () => {
    root = mkdtempSync(join(tmpdir(), 'scada-py-config-'));
    mkdirSync(join(root, 'src', 'ns_pkg'), { recursive: true });
    writeFileSync(join(root, 'src', 'ns_pkg', 'mod.py'), 'value = 1\n');
    const pyproject = [
      '[tool.pyright] # pyright section',
      'extraPaths = ["backend", "with#hash"] # trailing comment',
    ].join('\n');
    writeFileSync(join(root, 'pyproject.toml'), pyproject);

    expect(findUpPythonRoot(root)).toBe(root);
    const options = loadPythonOptions(root);
    expect(options.sourceRoots).toContain('backend');
    expect(options.sourceRoots).toContain('with#hash');
    expect(options.sourceRoots).toContain('src');
    expect(options.sourceRoots).toContain('');

    const commit = pythonOptionsFromCommit(
      { pyprojectText: pyproject, pyrightText: null },
      ['src/ns_pkg/mod.py'],
    );
    expect(commit.sourceRoots).toContain('backend');
    expect(commit.sourceRoots).toContain('with#hash');
    expect(commit.sourceRoots).toContain('src');
  });
});
