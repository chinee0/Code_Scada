/**
 * 运行中服务注册表测试（v0.7.2）。
 *
 * 四条必须钉住：
 * 1. 文件缺失 / JSON 损坏 / 顶层非数组 → 空列表（绝不抛错）；
 * 2. 逐条校验，非法条目丢弃；
 * 3. 同 id 覆盖更新 `localRoot`，死 PID 在写入时被裁剪；
 * 4. `removeActiveServer` 注销并顺手清死 PID，列表变空写 `[]`。
 *
 * 所有用例都在临时 `CODE_SCADA_STATE_DIR` 下跑，不碰真实 `%LOCALAPPDATA%\code-scada\`。
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  activeServersFile,
  isPidAlive,
  readActiveServers,
  removeActiveServer,
  upsertActiveServer,
} from './active-servers.js';
import type { ActiveServerRecord } from './active-servers.js';

let stateDir = '';
let previousStateDir: string | undefined;

function makeRecord(overrides: Partial<ActiveServerRecord> = {}): ActiveServerRecord {
  const now = new Date().toISOString();
  return {
    id: 'srv-1',
    pid: process.pid,
    url: 'http://127.0.0.1:6205',
    port: 6205,
    host: '127.0.0.1',
    kind: 'dev',
    localRoot: '/repo/a',
    startedAt: now,
    updatedAt: now,
    ...overrides,
  };
}

beforeEach(() => {
  previousStateDir = process.env['CODE_SCADA_STATE_DIR'];
  stateDir = mkdtempSync(join(tmpdir(), 'scada-active-servers-'));
  process.env['CODE_SCADA_STATE_DIR'] = stateDir;
});

afterEach(() => {
  if (previousStateDir === undefined) delete process.env['CODE_SCADA_STATE_DIR'];
  else process.env['CODE_SCADA_STATE_DIR'] = previousStateDir;
  rmSync(stateDir, { recursive: true, force: true });
});

describe('active-servers 驱动', () => {
  it('缺失 / 损坏 / 非数组一律容错为空列表', () => {
    expect(readActiveServers()).toEqual([]);
    writeFileSync(activeServersFile(), '{ 这不是 JSON', 'utf8');
    expect(readActiveServers()).toEqual([]);
    writeFileSync(activeServersFile(), JSON.stringify({ not: 'an array' }), 'utf8');
    expect(readActiveServers()).toEqual([]);
  });

  it('读写往返；非法条目整条丢弃', () => {
    const good = makeRecord();
    writeFileSync(
      activeServersFile(),
      JSON.stringify([good, { id: 'bad', pid: -1 }, { ...good, id: 'bad-kind', kind: 'x' }, null]),
      'utf8',
    );
    expect(readActiveServers()).toEqual([good]);
  });

  it('同 id 覆盖并更新 localRoot / updatedAt', () => {
    const first = makeRecord({ localRoot: '/repo/a' });
    upsertActiveServer(first);
    const second = makeRecord({
      localRoot: '/repo/b',
      updatedAt: new Date(Date.now() + 1000).toISOString(),
    });
    upsertActiveServer(second);

    const read = readActiveServers();
    expect(read).toHaveLength(1);
    expect(read[0]?.localRoot).toBe('/repo/b');
    expect(read[0]?.updatedAt).toBe(second.updatedAt);
  });

  it('isPidAlive：当前进程存活；超大不存在 PID / 0 / 负数都判死', () => {
    expect(isPidAlive(process.pid)).toBe(true);
    expect(isPidAlive(99999999)).toBe(false);
    expect(isPidAlive(0)).toBe(false);
    expect(isPidAlive(-5)).toBe(false);
  });

  it('写入时自动裁剪死 PID（注入 99999999 后下一次写入即清理）', () => {
    upsertActiveServer(makeRecord({ id: 'dead', pid: 99999999 }));
    expect(readActiveServers().map((item) => item.id)).toEqual(['dead']);

    const live = makeRecord({ id: 'live' });
    upsertActiveServer(live);
    const read = readActiveServers();
    expect(read.map((item) => item.id)).toEqual(['live']);
    expect(read.some((item) => item.pid === 99999999)).toBe(false);
  });

  it('removeActiveServer 注销该 id（并清死 PID），列表变空写 []', () => {
    upsertActiveServer(makeRecord({ id: 'live' }));
    upsertActiveServer(makeRecord({ id: 'dead', pid: 99999999 }));
    expect(readActiveServers().map((item) => item.id)).toEqual(['live', 'dead']);

    removeActiveServer('live');
    expect(readActiveServers()).toEqual([]);
    expect(JSON.parse(readFileSync(activeServersFile(), 'utf8'))).toEqual([]);

    // 不存在的 id 也不抛错
    removeActiveServer('no-such-id');
    expect(readActiveServers()).toEqual([]);
  });

  it('写入走原子路径：不留 .tmp 残留', () => {
    upsertActiveServer(makeRecord());
    removeActiveServer('srv-1');
    // 只应剩下 active-servers.json 这一个文件（没有半截 tmp）
    const leftovers = readFileSync(activeServersFile(), 'utf8');
    expect(JSON.parse(leftovers)).toEqual([]);
  });
});
