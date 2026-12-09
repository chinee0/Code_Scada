import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { startServer } from '../entry/http/server.js';
import type { ServerHandle } from '../entry/http/server.js';
import { silentLogger } from '../shared/log.js';
import { detectDevServer } from './report-client.js';
import { WorkspaceRuntime } from './workspace-session.js';

let root = '';
let otherRoot = '';
let handle: ServerHandle | null = null;

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'scada-report-a-'));
  otherRoot = mkdtempSync(join(tmpdir(), 'scada-report-b-'));
  for (const dir of [root, otherRoot]) {
    mkdirSync(join(dir, 'src'), { recursive: true });
    writeFileSync(join(dir, 'src', 'a.ts'), 'export const a = 1;\n');
  }
  const runtime = WorkspaceRuntime.create({ root, logger: silentLogger });
  handle = await startServer({ runtime, port: 0, logger: silentLogger });
});

afterEach(async () => {
  if (handle !== null) await handle.close();
  handle = null;
  rmSync(root, { recursive: true, force: true });
  rmSync(otherRoot, { recursive: true, force: true });
});

describe('report 自动探测运行中的 dev', () => {
  it('同仓库 → 命中并返回该服务地址', async () => {
    const detected = await detectDevServer(root, handle?.port ?? 0);
    expect(detected).toBe(`http://127.0.0.1:${handle?.port ?? 0}`);
  });

  it('不同仓库 → 拒绝（防止误投到别的项目的 dev）', async () => {
    // 端口上确实有服务，但 localRoot 不是这个 root：必须返回 null，不能盲投。
    expect(await detectDevServer(otherRoot, handle?.port ?? 0)).toBeNull();
  });

  it('端口上没有服务 → null（静默回退，不报错）', async () => {
    expect(await detectDevServer(root, 1, 200)).toBeNull();
  });

  it('路径大小写 / 分隔符差异不影响匹配', async () => {
    const detected = await detectDevServer(root.toUpperCase(), handle?.port ?? 0);
    expect(detected).not.toBeNull();
  });
});
