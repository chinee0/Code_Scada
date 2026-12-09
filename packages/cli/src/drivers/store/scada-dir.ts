/**
 * `.scada/` 本地目录：位置、路径拼装、以及"要不要提醒用户加 .gitignore"。
 *
 * 单独成文件的理由：`snapshot-cache` 与 `journal` 原来互相 import（一个借 `scadaDir`，
 * 一个借 `journalFile`），形成一条谁也不需要、但会挡住分层的横线。
 * 把目录知识抽成最底层的一块之后，两个 store 驱动各自只依赖它。
 */

import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

import type { Logger } from '../../shared/log.js';

export function scadaDir(root: string): string {
  return join(root, '.scada');
}

export function journalFile(root: string): string {
  return join(scadaDir(root), 'journal.jsonl');
}

export function cacheDir(root: string): string {
  return join(scadaDir(root), 'cache');
}

/**
 * 提示用户把 `.scada/` 加进 `.gitignore`。
 *
 * 只提示、**不代改**：`.gitignore` 是用户的文件，工具悄悄重写它比不写更让人意外。
 */
export function warnIfScadaNotIgnored(root: string, logger: Logger): void {
  const gitignore = join(root, '.gitignore');
  if (!existsSync(gitignore)) {
    logger.warn('.scada/ 是本地运行态（快照缓存与意图日志），建议加进 .gitignore');
    return;
  }
  try {
    const text = readFileSync(gitignore, 'utf8');
    const ignored = text
      .split('\n')
      .map((line) => line.trim())
      .some((line) => line === '.scada/' || line === '.scada' || line === '/.scada/');
    if (!ignored) {
      logger.warn('.scada/ 未被 .gitignore 忽略，建议加一行 `.scada/`（工具不会代改你的 .gitignore）');
    }
  } catch {
    // 读不到就不用提示了，不值得因此中断 dev
  }
}
