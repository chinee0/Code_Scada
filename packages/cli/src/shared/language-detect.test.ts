import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import {
  LanguageError,
  detectLanguages,
  parseLangArg,
} from './language-detect.js';
import { DEFAULT_SAMPLING, samplingFingerprint } from './sampling.js';

let root = '';

afterEach(() => {
  if (root !== '') rmSync(root, { recursive: true, force: true });
  root = '';
});

function makeRepo(files: readonly string[], markers: readonly string[] = []): string {
  if (root !== '') rmSync(root, { recursive: true, force: true });
  root = mkdtempSync(join(tmpdir(), 'scada-lang-'));
  for (const marker of markers) writeFileSync(join(root, marker), '');
  for (const file of files) {
    mkdirSync(join(root, file, '..'), { recursive: true });
    writeFileSync(join(root, file), '');
  }
  return root;
}

describe('parseLangArg', () => {
  it('接受 auto / 单语言 / 组合，非法值抛 LanguageError', () => {
    expect(parseLangArg(null)).toBeNull();
    expect(parseLangArg('auto')).toBeNull();
    expect(parseLangArg('ts')).toEqual(['ts']);
    expect(parseLangArg('python')).toEqual(['python']);
    expect(parseLangArg('python,ts')).toEqual(['ts', 'python']);
    expect(() => parseLangArg('ruby')).toThrow(LanguageError);
  });
});

describe('detectLanguages · 优先级与标记', () => {
  it('显式 > 桌面项目类型 > 配置 > 自动', () => {
    const dir = makeRepo(['a.ts'], ['package.json']);
    expect(
      detectLanguages({
        root: dir,
        explicit: ['python'],
        config: ['ts'],
        projectType: 'mixed',
      }),
    ).toEqual(['python']);
    expect(detectLanguages({ root: dir, config: ['python'], projectType: 'ts' })).toEqual(['ts']);
    expect(detectLanguages({ root: dir, config: ['python'] })).toEqual(['python']);
  });

  it('仅 Python 标记优先于零星 .js；仅 TS 标记优先', () => {
    const py = makeRepo(['notes.js'], ['pyproject.toml']);
    expect(detectLanguages({ root: py })).toEqual(['python']);
    const ts = makeRepo(['script.py'], ['package.json']);
    expect(detectLanguages({ root: ts })).toEqual(['ts']);
  });

  it('两类标记或无标记时扫描扩展名', () => {
    const both = makeRepo(['src/a.ts', 'src/b.py'], ['package.json', 'pyproject.toml']);
    expect(detectLanguages({ root: both })).toEqual(['ts', 'python']);
    const onlyPy = makeRepo(['src/a.py']);
    expect(detectLanguages({ root: onlyPy })).toEqual(['python']);
    const none = makeRepo(['README.md']);
    expect(detectLanguages({ root: none })).toEqual(['ts']);
  });

  it('嵌套 scope 下只按该子树判语言，不被根目录 .ts 污染', () => {
    const mixed = makeRepo(
      ['backend/app/a.py', 'root.ts'],
      ['package.json', 'pyproject.toml'],
    );
    expect(detectLanguages({ root: mixed, scope: ['backend/app'] })).toEqual(['python']);
    const unmarked = makeRepo(['backend/app/a.py', 'root.ts']);
    expect(detectLanguages({ root: unmarked, scope: ['backend/app'] })).toEqual(['python']);
  });
});

describe('samplingFingerprint · 语言隔离', () => {
  it('TS 保持默认哈希，Python/Mixed 各自不同', () => {
    expect(samplingFingerprint({ ...DEFAULT_SAMPLING, languages: ['ts'] })).toBe(
      samplingFingerprint(DEFAULT_SAMPLING),
    );
    const ts = samplingFingerprint({ ...DEFAULT_SAMPLING, languages: ['ts'] });
    const py = samplingFingerprint({ ...DEFAULT_SAMPLING, languages: ['python'] });
    const mixed = samplingFingerprint({ ...DEFAULT_SAMPLING, languages: ['ts', 'python'] });
    expect(new Set([ts, py, mixed]).size).toBe(3);
  });
});
