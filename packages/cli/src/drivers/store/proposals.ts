/**
 * 拟修改方案的本地存储：`<stateDir(root)>/proposals.json`。
 *
 * 为什么放用户级状态目录而不是仓库：方案是**工具的运行态**（像 journal 一样），
 * 写进别人的工作区会污染 `git status`，Agent 自己也会被自己的提案绊住脚。
 *
 * 容错口径：文件缺失 → 空数组；JSON 损坏 → 空数组（不抛）；单条非法 → 丢掉那一条，
 * 其余照常加载。宁可少一条方案，也不能让整个大盘因为一个坏字符起不来。
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

import { validateProposalInput } from '@code-scada/core';
import type { ArchitectureProposal } from '@code-scada/core';

import { scadaDir } from './scada-dir.js';

export function proposalsFile(root: string): string {
  return join(scadaDir(root), 'proposals.json');
}

export function readProposals(root: string): ArchitectureProposal[] {
  const file = proposalsFile(root);
  if (!existsSync(file)) return [];
  try {
    const raw: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (!Array.isArray(raw)) return [];
    const out: ArchitectureProposal[] = [];
    for (const item of raw) {
      try {
        out.push(validateProposalInput(item));
      } catch {
        // 单条坏了就丢，别连坐整份文件。
      }
    }
    return out;
  } catch {
    return [];
  }
}

export function writeProposals(root: string, list: readonly ArchitectureProposal[]): void {
  mkdirSync(scadaDir(root), { recursive: true });
  writeFileSync(proposalsFile(root), `${JSON.stringify(list, null, 2)}\n`, 'utf8');
}
