import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

import { afterEach, describe, expect, it } from 'vitest';

import { WorkspaceRuntime } from '../../session/workspace-session.js';
import type { Logger } from '../../shared/log.js';
import { scadaDir, scadaDirLivesInRepo, stateRoot } from './scada-dir.js';

/**
 * 运行态目录的目标：**目标仓库 0 写入**。
 * 工具读别人的代码，不该在人家的工作区里留 `.scada/`。
 */

const tempRoots: string[] = [];

function makeRepo(): string {
  const dir = mkdtempSync(join(tmpdir(), 'scada-state-'));
  mkdirSync(join(dir, 'src'), { recursive: true });
  writeFileSync(join(dir, 'src', 'a.ts'), 'export const a = 1;\n');
  tempRoots.push(dir);
  return dir;
}

afterEach(() => {
  for (const dir of tempRoots.splice(0)) {
    rmSync(scadaDir(dir), { recursive: true, force: true });
    rmSync(dir, { recursive: true, force: true });
  }
});

describe('运行态目录 · 位置', () => {
  it('默认落在用户缓存根下，而不是仓库内', () => {
    const root = makeRepo();
    const previous = process.env['CODE_SCADA_STATE_DIR'];
    delete process.env['CODE_SCADA_STATE_DIR'];
    try {
      const base = process.platform === 'win32'
        ? (process.env['LOCALAPPDATA'] ?? join(homedir(), '.cache'))
        : (process.env['XDG_CACHE_HOME'] ?? join(homedir(), '.cache'));
      expect(resolve(stateRoot())).toBe(resolve(join(base, 'code-scada')));
      const dir = resolve(scadaDir(root));
      expect(dir.startsWith(resolve(stateRoot()))).toBe(true);
      expect(dir.startsWith(resolve(root))).toBe(false);
      expect(scadaDirLivesInRepo(root)).toBe(false);
    } finally {
      if (previous === undefined) delete process.env['CODE_SCADA_STATE_DIR'];
      else process.env['CODE_SCADA_STATE_DIR'] = previous;
    }
  });

  it('同一仓库的不同写法（尾斜杠 / 大小写）命中同一目录', () => {
    const root = makeRepo();
    const plain = scadaDir(root);
    expect(scadaDir(`${root}/`)).toBe(plain);
    if (process.platform === 'win32') {
      expect(scadaDir(root.toUpperCase())).toBe(plain);
      expect(scadaDir(root.replace(/\\/g, '/'))).toBe(plain);
    }
  });

  it('不同仓库得到不同目录', () => {
    const a = makeRepo();
    const b = makeRepo();
    expect(scadaDir(a)).not.toBe(scadaDir(b));
  });

  it('CODE_SCADA_STATE_DIR 覆盖生效', () => {
    const root = makeRepo();
    const override = mkdtempSync(join(tmpdir(), 'scada-state-dir-'));
    const previous = process.env['CODE_SCADA_STATE_DIR'];
    process.env['CODE_SCADA_STATE_DIR'] = override;
    try {
      expect(resolve(scadaDir(root)).startsWith(resolve(override))).toBe(true);
    } finally {
      if (previous === undefined) delete process.env['CODE_SCADA_STATE_DIR'];
      else process.env['CODE_SCADA_STATE_DIR'] = previous;
      rmSync(override, { recursive: true, force: true });
    }
  });

  it('把状态目录显式指到仓库内时，scadaDirLivesInRepo 才会为 true', () => {
    const root = makeRepo();
    const previous = process.env['CODE_SCADA_STATE_DIR'];
    process.env['CODE_SCADA_STATE_DIR'] = join(root, '.scada-state');
    try {
      expect(scadaDirLivesInRepo(root)).toBe(true);
    } finally {
      if (previous === undefined) delete process.env['CODE_SCADA_STATE_DIR'];
      else process.env['CODE_SCADA_STATE_DIR'] = previous;
      rmSync(join(root, '.scada-state'), { recursive: true, force: true });
    }
  });

  it('Windows 下 root 与状态目录大小写不同时仍能识别在仓库内', () => {
    const root = makeRepo();
    const stateDir = join(root, '.scada-state');
    const previous = process.env['CODE_SCADA_STATE_DIR'];
    process.env['CODE_SCADA_STATE_DIR'] =
      process.platform === 'win32' ? stateDir.toUpperCase() : stateDir;
    const probeRoot = process.platform === 'win32' ? root.toLowerCase() : root;
    try {
      expect(scadaDirLivesInRepo(probeRoot)).toBe(true);
    } finally {
      if (previous === undefined) delete process.env['CODE_SCADA_STATE_DIR'];
      else process.env['CODE_SCADA_STATE_DIR'] = previous;
      rmSync(stateDir, { recursive: true, force: true });
    }
  });
});

describe('运行态目录 · 目标仓库零写入', () => {
  it('WorkspaceRuntime.create 不在仓库里创建 .scada/，也不刷 .gitignore 提示', () => {
    const root = makeRepo();
    // 故意不写 .scada 到 .gitignore：默认布局下根本不该提这件事
    writeFileSync(join(root, '.gitignore'), 'node_modules/\n');

    const warns: string[] = [];
    const logger = {
      info: () => undefined,
      warn: (message: string) => warns.push(message),
      error: () => undefined,
    } as unknown as Logger;

    const runtime = WorkspaceRuntime.create({ root, logger });
    expect(runtime.state.snapshot.files).toHaveLength(1);
    expect(() => statSync(join(root, '.scada'))).toThrow();
    expect(warns.filter((message) => message.includes('.scada'))).toEqual([]);
  });
});
