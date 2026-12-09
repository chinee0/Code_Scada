import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { main, parseArgs } from './cli.js';

describe('参数解析', () => {
  it('子命令 + 位置参数 + 布尔开关', () => {
    const parsed = parseArgs(['diff', 'HEAD~1', '--json']);
    expect(parsed.command).toBe('diff');
    expect(parsed.positional).toEqual(['HEAD~1']);
    expect(parsed.flags['json']).toBe(true);
  });

  it('--key value 形式', () => {
    const parsed = parseArgs(['report', '--feature', '加入恢复', '--measures', '改了 2 个文件']);
    expect(parsed.flags['feature']).toBe('加入恢复');
    expect(parsed.flags['measures']).toBe('改了 2 个文件');
  });

  it('--key=value 形式', () => {
    expect(parseArgs(['dev', '--port=7000']).flags['port']).toBe('7000');
  });

  it('布尔开关后面跟位置参数不会被吞掉', () => {
    const parsed = parseArgs(['diff', '--json', 'HEAD']);
    expect(parsed.flags['json']).toBe(true);
    expect(parsed.positional).toEqual(['HEAD']);
  });
});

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

const quietLogger = { info() {}, warn() {}, error() {} };

describe('退出码语义（零门禁）', () => {
  it('--version 返回 0', async () => {
    const { code, text } = await captureStdout(() => main(['--version'], quietLogger));
    expect(code).toBe(0);
    expect(text).toContain('code-scada');
  });

  it('--help 返回 0 并打印用法', async () => {
    const { code, text } = await captureStdout(() => main(['--help'], quietLogger));
    expect(code).toBe(0);
    expect(text).toContain('code-scada dev');
  });

  it('没有子命令返回 2', async () => {
    const { code } = await captureStdout(() => main([], quietLogger));
    expect(code).toBe(2);
  });

  it('未知子命令返回 2', async () => {
    const { code } = await captureStdout(() => main(['nope'], quietLogger));
    expect(code).toBe(2);
  });

  it('diff 缺 base 返回 2', async () => {
    const { code } = await captureStdout(() => main(['diff'], quietLogger));
    expect(code).toBe(2);
  });

  it('report 缺 measures 返回 2', async () => {
    const { code } = await captureStdout(() => main(['report', '--feature', 'x'], quietLogger));
    expect(code).toBe(2);
  });

  it('export 的 --format 非法返回 2', async () => {
    const { code } = await captureStdout(() => main(['export', '--format', 'xml'], quietLogger));
    expect(code).toBe(2);
  });
});

describe('--root 入口校验（早失败，别一路走到 fs.watch）', () => {
  it('远程地址给明确提示并返回 2', async () => {
    for (const remote of [
      'https://github.com/acme/repo',
      'http://example.com/repo.git',
      'git@github.com:acme/repo.git',
      'ssh://git@github.com/acme/repo.git',
    ]) {
      const { code } = await captureStdout(() => main(['dev', '--root', remote], quietLogger));
      expect(code).toBe(2);
    }
  });

  it('不存在的目录返回 2', async () => {
    const missing = join(tmpdir(), 'scada-definitely-missing-dir-xyz');
    const { code } = await captureStdout(() => main(['export', '--root', missing], quietLogger));
    expect(code).toBe(2);
  });

  it('路径是文件而不是目录时返回 2', async () => {
    const file = join(tmpdir(), `scada-root-file-${Date.now()}.txt`);
    writeFileSync(file, 'x');
    try {
      const { code } = await captureStdout(() => main(['export', '--root', file], quietLogger));
      expect(code).toBe(2);
    } finally {
      rmSync(file, { force: true });
    }
  });
});

describe('非 Git 仓库上的可用性（优雅降级）', () => {
  let root = '';

  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'scada-cli-'));
    mkdirSync(join(root, 'src'), { recursive: true });
    writeFileSync(join(root, 'src', 'a.ts'), 'export const a = 1;\n');
  });

  afterEach(() => {
    rmSync(root, { recursive: true, force: true });
  });

  it('export 在非 Git 目录可用（没有 journal 时输出空档）', async () => {
    const { code, text } = await captureStdout(() => main(['export', '--root', root], quietLogger));
    expect(code).toBe(0);
    expect(text).toContain('Code SCADA');
  });

  it('report 在非 Git 目录可用，并真的落下 journal.jsonl', async () => {
    const { code, text } = await captureStdout(() =>
      main(
        ['report', '--feature', '无 Git 也能上报', '--measures', '新增 a.ts', '--root', root],
        quietLogger,
      ),
    );
    expect(code).toBe(0);
    expect(text).toContain('已记录意图');
    expect(existsSync(join(root, '.scada', 'journal.jsonl'))).toBe(true);

    const line = readFileSync(join(root, '.scada', 'journal.jsonl'), 'utf8').trim();
    const entry = JSON.parse(line) as { feature: string; delta: { summary: string } };
    expect(entry.feature).toBe('无 Git 也能上报');
    // 无 Git 时基线就是本次启动时刻的快照，所以一次性的 report 看到的是"无变化"。
    // 这不是 bug 也不是崩溃，是 SPEC §契约#2 的直接后果（已记入 Step 2 记录的已知上限）。
    expect(entry.delta.summary).toBe('无结构变化');
  });

  it('export --current 在非 Git 目录可用', async () => {
    const { code, text } = await captureStdout(() =>
      main(['export', '--current', '--root', root], quietLogger),
    );
    expect(code).toBe(0);
    expect(text).toContain('当前结构异变');
  });
});
