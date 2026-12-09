import { describe, expect, it } from 'vitest';

import { SnapshotBuilder } from '../index.js';

/**
 * 增量重算基准（SPEC §3.1 的 `<50ms` 目标）。
 *
 * 造一个 250 文件、带 `.js` 后缀导入（NodeNext 映射）的合成仓库，
 * 然后只改一个文件，测 `update()` 的实际耗时。
 *
 * 断言用**中位数**而不是单次最大值：GC 与调度抖动会让单次测量偶发尖峰，
 * 拿尖峰判红等于给 CI 埋一颗随机炸弹。
 */
const FILE_COUNT = 250;
const ROUNDS = 20;

function makeRepo(count: number): Map<string, string> {
  const files = new Map<string, string>();
  for (let index = 0; index < count; index += 1) {
    const lines: string[] = [];
    if (index > 0) {
      lines.push(`import { f${index - 1} } from './m${index - 1}.js';`);
    }
    lines.push(`export function f${index}(x: number): number {`);
    for (let j = 0; j < 10; j += 1) lines.push(`  const v${j} = x + ${j};`);
    lines.push(`  return f0 === undefined ? x : x;`, '}');
    lines.push(`export const c${index} = () => ${index};`);
    files.set(`src/m${index}.ts`, lines.join('\n'));
  }
  return files;
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle] ?? 0;
  const left = sorted[middle - 1] ?? 0;
  const right = sorted[middle] ?? 0;
  return (left + right) / 2;
}

describe('增量重算基准', () => {
  it(`250 文件仓库：单文件增量重算中位数 < 50ms`, () => {
    const repo = makeRepo(FILE_COUNT);
    const builder = new SnapshotBuilder();

    const fullStart = performance.now();
    const first = builder.update(repo);
    const fullMs = performance.now() - fullStart;

    expect(first.snapshot.files).toHaveLength(FILE_COUNT);
    expect(first.reparsed).toHaveLength(FILE_COUNT);

    const timings: number[] = [];
    const baseText = repo.get('src/m125.ts') ?? '';

    for (let round = 0; round < ROUNDS; round += 1) {
      const next = `${baseText}\n// round ${round}`;
      repo.set('src/m125.ts', next);
      const start = performance.now();
      const result = builder.update(new Map([['src/m125.ts', next]]));
      timings.push(performance.now() - start);

      // 增量必须真的只重解析这一个文件。
      expect(result.reparsed).toEqual(['src/m125.ts']);
      expect(result.snapshot.files).toHaveLength(FILE_COUNT);
    }

    const med = median(timings);
    const worst = Math.max(...timings);

    console.log(
      `[bench] files=${FILE_COUNT} imports=${first.snapshot.edges.length} ` +
        `full=${fullMs.toFixed(1)}ms incremental median=${med.toFixed(2)}ms ` +
        `p95≈${[...timings].sort((a, b) => a - b)[Math.floor(ROUNDS * 0.95)]?.toFixed(2)}ms ` +
        `worst=${worst.toFixed(2)}ms`,
    );

    expect(med).toBeLessThan(50);
  }, 60_000);
});
