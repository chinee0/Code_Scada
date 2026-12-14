/**
 * `state` 子命令测试（Step M3.5）。
 *
 * 三条是这个命令存在的理由，必须钉住：
 * 1. **存量红灯 ≠ 本次异变**：`delta.alertsRaised` 为 0 时，`alerts` 仍要完整列出存量红灯；
 * 2. **诊断不能丢**：`@/...` 别名被当外部包时，`diagnostics` 必须非空，否则 Agent 会误判"0 违规"；
 * 3. **零门禁**：存量红灯再多也 exit 0；只有用法错才 2。
 */

import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { main } from './cli.js';

const quietLogger = { info() {}, warn() {}, error() {} };

let root = '';
let stateDir = '';
let previousStateDir: string | undefined;

async function captureStdout(run: () => Promise<number>): Promise<{ code: number; text: string }> {
  const chunks: string[] = [];
  const original = process.stdout.write;
  const stub = ((chunk: unknown): boolean => {
    chunks.push(String(chunk));
    return true;
  }) as unknown as typeof process.stdout.write;
  process.stdout.write = stub;
  try {
    const code = await run();
    return { code, text: chunks.join('') };
  } finally {
    process.stdout.write = original;
  }
}

interface StatePayload {
  readonly root: string;
  readonly counts: { alertsRed: number; alertsAmber: number; alertsByRule: Record<string, number> };
  readonly alerts: readonly { rule: string; severity: string }[];
  readonly diagnostics: readonly string[];
  readonly delta: { alertsRaised: readonly unknown[]; summary: string };
}

function git(cwd: string, args: readonly string[]): string {
  return execFileSync('git', [...args], { cwd, encoding: 'utf8' });
}

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'scada-state-'));
  stateDir = mkdtempSync(join(tmpdir(), 'scada-state-dir-'));
  previousStateDir = process.env['CODE_SCADA_STATE_DIR'];
  process.env['CODE_SCADA_STATE_DIR'] = stateDir;
});

afterEach(() => {
  if (previousStateDir === undefined) delete process.env['CODE_SCADA_STATE_DIR'];
  else process.env['CODE_SCADA_STATE_DIR'] = previousStateDir;
  rmSync(root, { recursive: true, force: true });
  rmSync(stateDir, { recursive: true, force: true });
});

describe('state · 存量红灯与诊断', () => {
  it('Git 仓里的存量红灯：delta 为 0 也要完整列出，alertsByRule 计数准确，exit 0', async () => {
    mkdirSync(join(root, 'src', 'a'), { recursive: true });
    mkdirSync(join(root, 'src', 'b'), { recursive: true });
    writeFileSync(join(root, 'src', 'a', 'x.ts'), 'export const x = 1;\n');
    writeFileSync(join(root, 'src', 'b', 'y.ts'), "import { x } from '../a/x';\nexport const y = x;\n");
    writeFileSync(
      join(root, 'scada.yaml'),
      "layers:\n  alpha: ['src/a']\n  beta: ['src/b']\nrules:\n  forbidden:\n    - { from: beta, to: [alpha], reason: '禁止反向' }\n",
    );
    git(root, ['init', '-q']);
    git(root, ['add', '-A']);
    git(root, ['-c', 'user.name=t', '-c', 'user.email=t@e', 'commit', '-q', '-m', 'v1']);

    const { code, text } = await captureStdout(() =>
      main(['state', '--json', '--root', root], quietLogger),
    );
    expect(code).toBe(0);

    const payload = JSON.parse(text) as StatePayload;
    expect(payload.root).toBe(root);
    // 存量红灯在 alerts 里，但它不是"本次异变新增"
    expect(payload.alerts.length).toBeGreaterThan(0);
    expect(payload.counts.alertsRed).toBeGreaterThanOrEqual(1);
    expect(payload.counts.alertsByRule['crossLayerForbidden']).toBe(payload.alerts.length);
    expect(payload.delta.alertsRaised).toEqual([]);
  });

  it('别名失配（@/foo 且无 tsconfig）→ diagnostics 非空', async () => {
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(join(root, 'src', 'a.ts'), "import b from '@/b';\nexport const a = b;\n");
    writeFileSync(join(root, 'src', 'b.ts'), 'export default 1;\n');

    const { code, text } = await captureStdout(() =>
      main(['state', '--json', '--root', root], quietLogger),
    );
    expect(code).toBe(0);
    const payload = JSON.parse(text) as StatePayload;
    expect(payload.diagnostics.length).toBeGreaterThan(0);
    expect(payload.diagnostics.join('\n')).toContain('tsconfig');
  });

  it('干净仓：alerts 空、alertsByRule 为 {}、diagnostics 为 []', async () => {
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(join(root, 'src', 'a.ts'), 'export const a = 1;\n');

    const { code, text } = await captureStdout(() =>
      main(['state', '--json', '--root', root], quietLogger),
    );
    expect(code).toBe(0);
    const payload = JSON.parse(text) as StatePayload;
    expect(payload.alerts).toEqual([]);
    expect(payload.counts.alertsByRule).toEqual({});
    expect(payload.diagnostics).toEqual([]);
  });

  it('文本模式：打印层间统计、存量告警与诊断段，且 exit 0', async () => {
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(join(root, 'src', 'a.ts'), 'export const a = 1;\n');

    const { code, text } = await captureStdout(() =>
      main(['state', '--root', root], quietLogger),
    );
    expect(code).toBe(0);
    expect(text).toContain('全量结构态');
    expect(text).toContain('层间统计');
    expect(text).toContain('存量告警');
    expect(text).toContain('诊断');
  });
});

describe('state · 用法错返回 2', () => {
  it('非法 --root / 非法 --lang 都返回 2', async () => {
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(join(root, 'src', 'a.ts'), 'export const a = 1;\n');

    const badRoot = await captureStdout(() =>
      main(['state', '--root', join(root, 'nope')], quietLogger),
    );
    expect(badRoot.code).toBe(2);

    const badLang = await captureStdout(() =>
      main(['state', '--lang', 'ruby', '--root', root], quietLogger),
    );
    expect(badLang.code).toBe(2);
  });
});
