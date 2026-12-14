import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { journalFile, scadaDir } from '../drivers/store/scada-dir.js';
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

  it('--python-path 可重复并支持逗号', () => {
    expect(parseArgs(['dev', '--python-path', 'backend', '--python-path=src,lib']).flags['python-path']).toBe(
      'backend,src,lib',
    );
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

  it('--lang 非法值返回 2', async () => {
    const { code } = await captureStdout(() => main(['dev', '--lang', 'ruby'], quietLogger));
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
    expect(existsSync(journalFile(root))).toBe(true);
    // 运行态在用户缓存目录；目标仓库里不该出现 .scada/
    expect(existsSync(join(root, '.scada'))).toBe(false);

    const line = readFileSync(journalFile(root), 'utf8').trim();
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

/* ------------------------------------------------------------------ */
/* export · --format mmd                                               */
/* ------------------------------------------------------------------ */

function makeMmdRepo(): string {
  const root = mkdtempSync(join(tmpdir(), 'scada-mmd-'));
  mkdirSync(join(root, 'src', 'a'), { recursive: true });
  mkdirSync(join(root, 'src', 'b'), { recursive: true });
  writeFileSync(join(root, 'src', 'a', 'x.ts'), 'export const a = 1;\n');
  writeFileSync(
    join(root, 'src', 'a', 'z.ts'),
    "import { b } from '../b/y';\nexport const z = b;\n",
  );
  writeFileSync(join(root, 'src', 'b', 'y.ts'), 'export const b = 2;\n');
  writeFileSync(join(root, 'scada.yaml'), "layers:\n  alpha: ['src/a']\n  beta: ['src/b']\n");
  return root;
}

describe('export · Mermaid 三通道之一（CLI）', () => {
  it('--format mmd 不需要 --current，四档粒度都能出图', async () => {
    const root = makeMmdRepo();
    try {
      for (const level of ['L1', 'L2', 'impact', 'all']) {
        const args = ['export', '--format', 'mmd', '--level', level, '--root', root];
        if (level === 'L2') args.push('--layer', 'alpha');
        const { code, text } = await captureStdout(() => main(args, quietLogger));
        expect(code).toBe(0);
        expect(text).toContain('flowchart LR');
        expect(text).toContain('%% 仓库:');
        if (level === 'L2') expect(text).toContain('subgraph');
      }
    } finally {
      rmSync(scadaDir(root), { recursive: true, force: true });
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('--no-header / --direction TB / --max-nodes 生效', async () => {
    const root = makeMmdRepo();
    try {
      const { code, text } = await captureStdout(() =>
        main(
          [
            'export',
            '--format',
            'mmd',
            '--level',
            'all',
            '--direction',
            'TB',
            '--no-header',
            '--max-nodes',
            '1',
            '--root',
            root,
          ],
          quietLogger,
        ),
      );
      expect(code).toBe(0);
      expect(text.startsWith('flowchart TB')).toBe(true);
      expect(text).not.toContain('%% ');
      // --max-nodes 1：只剩 1 个节点，且头被关掉后不再有截断提示
      const nodes = text.split('\n').filter((line) => /^\s{2,4}n\d+\["/.test(line));
      expect(nodes).toHaveLength(1);
    } finally {
      rmSync(scadaDir(root), { recursive: true, force: true });
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('非法 --level / L2 缺 --layer / 非法 --direction / 非法 --max-nodes 都返回 2', async () => {
    const root = makeMmdRepo();
    try {
      const cases: readonly string[][] = [
        ['export', '--format', 'mmd', '--level', 'L9', '--root', root],
        ['export', '--format', 'mmd', '--level', 'L2', '--root', root],
        ['export', '--format', 'mmd', '--direction', 'RL', '--root', root],
        ['export', '--format', 'mmd', '--max-nodes', '0', '--root', root],
        ['export', '--format', 'mmd', '--max-nodes', 'abc', '--root', root],
      ];
      for (const args of cases) {
        const { code } = await captureStdout(() => main(args, quietLogger));
        expect(code, args.join(' ')).toBe(2);
      }
    } finally {
      rmSync(scadaDir(root), { recursive: true, force: true });
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('L2 的层名不存在返回 2（用法错，不是崩溃）', async () => {
    const root = makeMmdRepo();
    try {
      const { code } = await captureStdout(() =>
        main(
          ['export', '--format', 'mmd', '--level', 'L2', '--layer', 'nope', '--root', root],
          quietLogger,
        ),
      );
      expect(code).toBe(2);
    } finally {
      rmSync(scadaDir(root), { recursive: true, force: true });
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('export · --base 语义', () => {
  it('--base 没有 --current 时返回 2 并给出人话', async () => {
    const root = mkdtempSync(join(tmpdir(), 'scada-exportbase-'));
    try {
      mkdirSync(join(root, 'src'), { recursive: true });
      writeFileSync(join(root, 'src', 'a.ts'), 'export const a = 1;\n');
      const { code, text } = await captureStdout(() =>
        main(['export', '--base', 'HEAD~1', '--root', root], quietLogger),
      );
      expect(code).toBe(2);
      expect(text).toBe('');
    } finally {
      rmSync(scadaDir(root), { recursive: true, force: true });
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('--current --base 组合被接受（非 Git 目录下 base 解析失败也不算用法错）', async () => {
    const root = mkdtempSync(join(tmpdir(), 'scada-exportbase2-'));
    try {
      mkdirSync(join(root, 'src'), { recursive: true });
      writeFileSync(join(root, 'src', 'a.ts'), 'export const a = 1;\n');
      const { code } = await captureStdout(() =>
        main(['export', '--current', '--base', 'HEAD~1', '--root', root], quietLogger),
      );
      // 非 Git 目录里解析 HEAD~1 会失败 → 内部故障 1；关键是**不是**用法错 2
      expect(code).not.toBe(2);
    } finally {
      rmSync(scadaDir(root), { recursive: true, force: true });
      rmSync(root, { recursive: true, force: true });
    }
  });
});
