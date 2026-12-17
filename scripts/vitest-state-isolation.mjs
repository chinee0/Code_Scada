/**
 * Vitest 全局状态目录隔离：调用方未显式给 CODE_SCADA_STATE_DIR 时，
 * 为本轮测试创建一个临时根目录；teardown 只删除自己创建的那个目录。
 */

import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let ownedStateDir = null;

export function setup() {
  const current = process.env.CODE_SCADA_STATE_DIR;
  if (current !== undefined && current.trim() !== '') return;
  const dir = mkdtempSync(join(tmpdir(), 'code-scada-vitest-'));
  process.env.CODE_SCADA_STATE_DIR = dir;
  ownedStateDir = dir;
}

export function teardown() {
  if (ownedStateDir === null) return;
  rmSync(ownedStateDir, { recursive: true, force: true });
  ownedStateDir = null;
}
