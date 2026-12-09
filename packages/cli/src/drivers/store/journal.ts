/**
 * 意图日志：`.scada/journal.jsonl`，一行一条。
 *
 * 这是**双通道唯一的绑定点**：收到 `{feature, measures}` 的同一刻抓一次当刻
 * `StructuralDelta`，两者写进同一行。除此之外主观意图与客观信号完全独立——
 * 这样"我说我干了什么"永远无法污染"代码实际变成什么样"。
 */

import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { RefLabel, StructuralDelta } from '@code-scada/core';
import { journalFile, scadaDir } from './scada-dir.js';

export interface JournalEntry {
  /** 运行期时间戳。允许存在于此，**不允许**进 Snapshot。 */
  readonly at: string;
  readonly actor: string | null;
  readonly feature: string;
  readonly measures: string;
  readonly notes: string | null;
  readonly base: RefLabel;
  readonly head: RefLabel;
  readonly delta: StructuralDelta;
}

export interface JournalInput {
  readonly feature: string;
  readonly measures: string;
  readonly notes?: string | null;
  readonly actor?: string | null;
}

export class JournalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'JournalError';
  }
}

/** 校验上报内容。红线是"主观通道不收垃圾"：空 feature / 空 measures 直接拒绝。 */
export function normalizeJournalInput(input: unknown): JournalInput {
  if (input === null || typeof input !== 'object') {
    throw new JournalError('上报内容必须是对象');
  }
  const record = input as Record<string, unknown>;
  const feature = record['feature'];
  const measures = record['measures'];
  if (typeof feature !== 'string' || feature.trim() === '') {
    throw new JournalError('feature 必须是非空字符串');
  }
  if (typeof measures !== 'string' || measures.trim() === '') {
    throw new JournalError('measures 必须是非空字符串');
  }
  const notes = record['notes'];
  const actor = record['actor'];
  return {
    feature: feature.trim(),
    measures: measures.trim(),
    notes: typeof notes === 'string' && notes.trim() !== '' ? notes.trim() : null,
    actor: typeof actor === 'string' && actor.trim() !== '' ? actor.trim() : null,
  };
}

export function appendJournalEntry(root: string, entry: JournalEntry): void {
  mkdirSync(scadaDir(root), { recursive: true });
  appendFileSync(join(scadaDir(root), 'journal.jsonl'), `${JSON.stringify(entry)}\n`, 'utf8');
}

/** 读全部条目。损坏的行跳过而不是整体失败——日志是追加写的，半行是常态。 */
export function readJournalEntries(root: string): JournalEntry[] {
  const file = join(scadaDir(root), 'journal.jsonl');
  if (!existsSync(file)) return [];
  const entries: JournalEntry[] = [];
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const trimmed = line.trim();
    if (trimmed === '') continue;
    try {
      entries.push(JSON.parse(trimmed) as JournalEntry);
    } catch {
      continue;
    }
  }
  return entries;
}
