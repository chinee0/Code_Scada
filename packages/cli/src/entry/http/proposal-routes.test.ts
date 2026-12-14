/**
 * 拟修改 HTTP 接口集成测试（Step M2）。
 *
 * 覆盖：完整 CRUD、activate / deactivate、PATCH 增量合并、progress、
 * `GET /api/export?format=mmd&proposal=...`、非法体/非法 id 的 400/404。
 *
 * 关键约束也在这里验：所有数据只落**用户态目录**，目标仓库零新增文件。
 */

import { mkdtempSync, mkdirSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { proposalsFile } from '../../drivers/store/proposals.js';
import { WorkspaceRuntime } from '../../session/workspace-session.js';
import { silentLogger } from '../../shared/log.js';
import { startServer } from './server.js';
import type { ServerHandle } from './server.js';

let root = '';
let stateDir = '';
let previousStateDir: string | undefined;
let handle: ServerHandle | null = null;
let runtime: WorkspaceRuntime;

const PROPOSAL = {
  id: 'p-demo',
  title: '拆分 a 层',
  actor: 'vitest',
  ops: {
    addFiles: [
      { path: 'src/a/fresh.ts', decls: [{ kind: 'function', name: 'fresh', exported: true }] },
    ],
    addEdges: [
      { from: 'src/a/fresh.ts', to: 'src/b/y.ts' },
      // beta → alpha 被 rules.forbidden 钉死：预演必须红
      { from: 'src/b/y.ts', to: 'src/a/x.ts' },
    ],
  },
};

async function postJson(url: string, body: unknown): Promise<Response> {
  return fetch(url, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
}

beforeEach(async () => {
  root = mkdtempSync(join(tmpdir(), 'scada-proposal-http-'));
  stateDir = mkdtempSync(join(tmpdir(), 'scada-proposal-state-'));
  previousStateDir = process.env['CODE_SCADA_STATE_DIR'];
  process.env['CODE_SCADA_STATE_DIR'] = stateDir;

  mkdirSync(join(root, 'src', 'a'), { recursive: true });
  mkdirSync(join(root, 'src', 'b'), { recursive: true });
  writeFileSync(join(root, 'src', 'a', 'x.ts'), 'export const x = 1;\n');
  writeFileSync(join(root, 'src', 'a', 'z.ts'), "import { y } from '../b/y';\nexport const z = y;\n");
  writeFileSync(join(root, 'src', 'b', 'y.ts'), 'export const y = 2;\n');
  writeFileSync(
    join(root, 'scada.yaml'),
    "layers:\n  alpha: ['src/a']\n  beta: ['src/b']\nrules:\n  forbidden:\n    - { from: beta, to: [alpha], reason: '禁止反向' }\n",
  );

  runtime = WorkspaceRuntime.create({ root, logger: silentLogger });
  handle = await startServer({ runtime, port: 0, logger: silentLogger });
});

afterEach(async () => {
  if (handle !== null) await handle.close();
  handle = null;
  if (previousStateDir === undefined) delete process.env['CODE_SCADA_STATE_DIR'];
  else process.env['CODE_SCADA_STATE_DIR'] = previousStateDir;
  rmSync(root, { recursive: true, force: true });
  rmSync(stateDir, { recursive: true, force: true });
});

describe('POST /api/proposals', () => {
  it('创建并激活：返回方案 + 预演 + 进度，预演里能看到跨层红灯', async () => {
    const response = await postJson(`${handle?.url ?? ''}/api/proposals`, { proposal: PROPOSAL });
    expect(response.status).toBe(201);

    const body = (await response.json()) as Record<string, unknown>;
    const proposal = body['proposal'] as { id: string; title: string };
    expect(proposal.id).toBe('p-demo');

    const delta = (body['evaluation'] as { delta: { alertsRaised: { rule: string; severity: string }[] } })
      .delta;
    expect(delta.alertsRaised.some((alert) => alert.rule === 'crossLayerForbidden')).toBe(true);

    const progress = body['progress'] as { total: number; landed: number; pending: number };
    expect(progress.total).toBe(3); // 1 新增文件 + 2 新增依赖
    expect(progress.landed).toBe(0);
  });

  it('支持裸方案体 + 顶层 activate:false', async () => {
    const response = await postJson(`${handle?.url ?? ''}/api/proposals`, {
      ...PROPOSAL,
      id: 'p-bare',
      activate: false,
    });
    expect(response.status).toBe(201);
    const list = (await (await fetch(`${handle?.url ?? ''}/api/proposals`)).json()) as {
      activeId: string | null;
      proposals: unknown[];
    };
    expect(list.activeId).toBeNull();
    expect(list.proposals).toHaveLength(1);
  });

  it('非法 JSON / 非法方案（绝对路径）返回 400', async () => {
    const badJson = await fetch(`${handle?.url ?? ''}/api/proposals`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: '{ 这不是 JSON',
    });
    expect(badJson.status).toBe(400);

    const badProposal = await postJson(`${handle?.url ?? ''}/api/proposals`, {
      proposal: { title: 'x', ops: { removeFiles: ['C:/abs.ts'] } },
    });
    expect(badProposal.status).toBe(400);
    expect(String(((await badProposal.json()) as Record<string, unknown>)['error'])).toContain('路径');
  });
});

describe('方案生命周期', () => {
  beforeEach(async () => {
    await postJson(`${handle?.url ?? ''}/api/proposals`, { proposal: PROPOSAL });
  });

  it('GET /api/proposals 返回 activeId 与摘要', async () => {
    const body = (await (await fetch(`${handle?.url ?? ''}/api/proposals`)).json()) as {
      activeId: string | null;
      proposals: { id: string; active: boolean; counts: { addFiles: number } }[];
    };
    expect(body.activeId).toBe('p-demo');
    expect(body.proposals[0]?.active).toBe(true);
    expect(body.proposals[0]?.counts.addFiles).toBe(1);
  });

  it('PATCH 增量合并：ops 合并而不是替换', async () => {
    const response = await fetch(`${handle?.url ?? ''}/api/proposals/p-demo`, {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ops: { removeFiles: ['src/a/z.ts'] } }),
    });
    expect(response.status).toBe(200);
    const body = (await response.json()) as {
      proposal: { ops: { addFiles: unknown[]; removeFiles: string[] } };
    };
    expect(body.proposal.ops.removeFiles).toEqual(['src/a/z.ts']);
    expect(body.proposal.ops.addFiles).toHaveLength(1);
  });

  it('progress 端点返回 landed/pending 与 items', async () => {
    const body = (await (
      await fetch(`${handle?.url ?? ''}/api/proposals/p-demo/progress`)
    ).json()) as { total: number; landed: number; items: unknown[] };
    expect(body.total).toBe(3);
    expect(body.landed).toBe(0);
    expect(body.items).toHaveLength(3);
  });

  it('deactivate → activeId 为 null；activate 再回来', async () => {
    const off = await postJson(`${handle?.url ?? ''}/api/proposals/deactivate`, {});
    expect(off.status).toBe(200);
    expect(((await off.json()) as Record<string, unknown>)['activeId']).toBeNull();

    const on = await postJson(`${handle?.url ?? ''}/api/proposals/p-demo/activate`, {});
    expect(on.status).toBe(200);
    expect(((await on.json()) as Record<string, unknown>)['activeId']).toBe('p-demo');
  });

  it('DELETE 删掉方案并把 activeId 清空', async () => {
    const response = await fetch(`${handle?.url ?? ''}/api/proposals/p-demo`, { method: 'DELETE' });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ deleted: 'p-demo', activeId: null });

    const list = (await (await fetch(`${handle?.url ?? ''}/api/proposals`)).json()) as {
      proposals: unknown[];
    };
    expect(list.proposals).toEqual([]);
  });

  it('畸形 URL 编码的 id 返回 400（不冒 500）', async () => {
    const response = await fetch(`${handle?.url ?? ''}/api/proposals/%E0%A4%A`, { method: 'GET' });
    expect(response.status).toBe(400);
    const body = (await response.json()) as Record<string, unknown>;
    expect(String(body['error'])).toContain('URL 编码');
  });

  it('不存在的 id → 404（GET / PATCH / DELETE / activate / progress 全口径一致）', async () => {
    const urls: readonly [string, string][] = [
      ['GET', '/api/proposals/nope'],
      ['PATCH', '/api/proposals/nope'],
      ['DELETE', '/api/proposals/nope'],
      ['POST', '/api/proposals/nope/activate'],
      ['GET', '/api/proposals/nope/progress'],
    ];
    for (const [method, path] of urls) {
      const response = await fetch(`${handle?.url ?? ''}${path}`, {
        method,
        ...(method === 'PATCH'
          ? { headers: { 'content-type': 'application/json' }, body: '{"ops":{"removeFiles":["a.ts"]}}' }
          : {}),
      });
      expect(response.status, `${method} ${path}`).toBe(404);
    }
  });
});

describe('GET /api/export?format=mmd&proposal=...', () => {
  beforeEach(async () => {
    await postJson(`${handle?.url ?? ''}/api/proposals`, { proposal: PROPOSAL });
  });

  it('proposal=active 导出预演态：青色 planAdd + 红色有向违规边', async () => {
    const response = await fetch(
      `${handle?.url ?? ''}/api/export?format=mmd&level=all&proposal=active&meta=1`,
    );
    expect(response.status).toBe(200);
    const body = (await response.json()) as { code: string };
    expect(body.code).toContain(':::planAdd');
    expect(body.code).toContain('-. "+plan" .->');
    expect(body.code).toContain('== "✖ 违规" ==>');
    expect(body.code).toContain('拟修改: 拆分 a 层');
  });

  it('proposal=none 强制只导真实代码', async () => {
    const body = (await (
      await fetch(`${handle?.url ?? ''}/api/export?format=mmd&level=all&proposal=none&meta=1`)
    ).json()) as { code: string };
    expect(body.code).not.toContain(':::planAdd');
    expect(body.code).not.toContain('-. "+plan"');
    expect(body.code).not.toContain('拟修改:');
  });

  it('proposal=<不存在的 id> 返回 400', async () => {
    const response = await fetch(
      `${handle?.url ?? ''}/api/export?format=mmd&level=L1&proposal=nope`,
    );
    expect(response.status).toBe(400);
    expect(String(((await response.json()) as Record<string, unknown>)['error'])).toContain('nope');
  });

  it('includeExternal=1 时外部模块进图', async () => {
    writeFileSync(
      join(root, 'src', 'a', 'ext.ts'),
      "import React from 'react';\nexport const el = React;\n",
    );
    runtime.refresh();
    const body = (await (
      await fetch(`${handle?.url ?? ''}/api/export?format=mmd&level=all&proposal=none&includeExternal=1&meta=1`)
    ).json()) as { code: string };
    expect(body.code).toContain('外部模块');
    expect(body.code).toContain('react');

    const without = (await (
      await fetch(`${handle?.url ?? ''}/api/export?format=mmd&level=all&proposal=none&meta=1`)
    ).json()) as { code: string };
    expect(without.code).not.toContain('外部模块');
  });
});

describe('零写入约束', () => {
  it('方案只落用户态目录，目标仓库不新增任何文件', async () => {
    const before = readdirSync(root).sort();
    await postJson(`${handle?.url ?? ''}/api/proposals`, { proposal: PROPOSAL });
    await fetch(`${handle?.url ?? ''}/api/proposals/p-demo/progress`);
    const after = readdirSync(root).sort();

    expect(after).toEqual(before);
    // 目标仓库里不该出现 .scada/
    expect(after).not.toContain('.scada');
    // 方案落在状态目录
    expect(proposalsFile(root).startsWith(stateDir)).toBe(true);
  });
});
