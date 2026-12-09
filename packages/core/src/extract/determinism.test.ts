import { createHash } from 'node:crypto';

import { describe, expect, it } from 'vitest';

import { SnapshotBuilder, buildSnapshot, serializeSnapshot } from '../index.js';

function sha256(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

const FILES: Record<string, string> = {
  'src/index.ts': [
    "export { createStore } from './store.js';",
    "export type { Store } from './types';",
    "import type { Store } from './types';",
    "import { helper } from '@/helper';",
    "export const bootstrap = (): Store | null => null;",
  ].join('\n'),
  'src/store.ts': [
    "import type { Store } from './types';",
    'export function createStore(): Store {',
    '  return { value: 0 };',
    '}',
  ].join('\n'),
  'src/types.ts': ['export interface Store {', '  value: number;', '}'].join('\n'),
  'src/helper/index.ts': ['export const helper = (x: number): number => x * 2;'].join('\n'),
  'src/app/view.tsx': [
    "import React from 'react';",
    "import { createStore } from '../store';",
    'export const View = () => null;',
  ].join('\n'),
};

const MAPPING = { baseUrl: '.', paths: { '@/*': ['src/*'] } } as const;

describe('确定性 · 同代码两次产出逐字节相同', () => {
  it('构建顺序打乱不影响输出字节', () => {
    const forward = new Map(Object.entries(FILES));
    const reversed = new Map(Object.entries(FILES).reverse());

    const first = serializeSnapshot(buildSnapshot(forward, { mapping: MAPPING }));
    const second = serializeSnapshot(buildSnapshot(reversed, { mapping: MAPPING }));

    expect(second).toBe(first);
    expect(sha256(second)).toBe(sha256(first));
    console.log(`[determinism] snapshot sha256 = ${sha256(first)}`);
  });

  it('连跑 5 次哈希全部一致', () => {
    const hashes = new Set<string>();
    for (let round = 0; round < 5; round += 1) {
      hashes.add(sha256(serializeSnapshot(buildSnapshot(new Map(Object.entries(FILES)), { mapping: MAPPING }))));
    }
    expect(hashes.size).toBe(1);
  });

  it('增量构建与一次性构建产出完全一致', () => {
    const builder = new SnapshotBuilder({ mapping: MAPPING });
    builder.update(new Map(Object.entries(FILES)));
    const incremental = serializeSnapshot(builder.snapshot());
    const oneShot = serializeSnapshot(buildSnapshot(new Map(Object.entries(FILES)), { mapping: MAPPING }));

    expect(incremental).toBe(oneShot);
  });

  it('文本未变时不重解析（增量是真增量）', () => {
    const builder = new SnapshotBuilder({ mapping: MAPPING });
    builder.update(new Map(Object.entries(FILES)));

    const unchanged = builder.update(new Map([['src/store.ts', FILES['src/store.ts'] ?? '']]));
    expect(unchanged.reparsed).toEqual([]);
    expect(unchanged.skipped).toBe(1);

    const changed = builder.update(new Map([['src/store.ts', `${FILES['src/store.ts'] ?? ''}\n// touched`]]));
    expect(changed.reparsed).toEqual(['src/store.ts']);
    expect(changed.skipped).toBe(0);
  });

  it('删除文件后快照随之收缩', () => {
    const builder = new SnapshotBuilder({ mapping: MAPPING });
    builder.update(new Map(Object.entries(FILES)));
    const result = builder.update(new Map([['src/app/view.tsx', null]]));
    expect(result.removed).toEqual(['src/app/view.tsx']);
    expect(result.snapshot.files.map((file) => file.path)).not.toContain('src/app/view.tsx');
  });
});

describe('确定性 · 快照内容契约', () => {
  it('路径全为 POSIX 相对路径，不含盘符或反斜杠', () => {
    const snapshot = buildSnapshot(new Map(Object.entries(FILES)), { mapping: MAPPING });
    for (const file of snapshot.files) {
      expect(file.path).not.toMatch(/^[A-Za-z]:/);
      expect(file.path).not.toContain('\\');
      expect(file.path.startsWith('/')).toBe(false);
    }
  });

  it('不含 generatedAt / layer 字段', () => {
    const text = serializeSnapshot(buildSnapshot(new Map(Object.entries(FILES)), { mapping: MAPPING }));
    expect(text).not.toContain('generatedAt');
    expect(text).not.toContain('"layer"');
  });

  it('别名 @/* 与 NodeNext 的 .js 后缀都被解析成仓库内相对路径', () => {
    const snapshot = buildSnapshot(new Map(Object.entries(FILES)), { mapping: MAPPING });
    const targets = snapshot.edges.map((edge) => edge.to);
    expect(targets).toContain('src/helper/index.ts');
    expect(targets).toContain('src/store.ts');
    expect(snapshot.edges.every((edge) => edge.confidence === 'certain')).toBe(true);
  });
});
