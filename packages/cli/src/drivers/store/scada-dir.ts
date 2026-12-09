/**
 * `.scada/` 本地目录：位置、路径拼装、以及"要不要提醒用户加 .gitignore"。
 *
 * 单独成文件的理由：`snapshot-cache` 与 `journal` 原来互相 import（一个借 `scadaDir`，
 * 一个借 `journalFile`），形成一条谁也不需要、但会挡住分层的横线。
 * 把目录知识抽成最底层的一块之后，两个 store 驱动各自只依赖它。
 */

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';

import { findGitRoot } from '../git/repo.js';

import type { Logger } from '../../shared/log.js';

/**
 * 运行态目录（快照缓存 + 意图日志 + 报告）。
 *
 * **默认不写进目标仓库**：工具读别人的代码，不该在人家工作区里留 `.scada/`。
 * 状态放在用户级缓存目录下，每个仓库一个子目录（`<名字>-<路径哈希>`）。
 *
 * 优先级：`CODE_SCADA_STATE_DIR` → 平台缓存目录 `code-scada/`。
 * 刻意不用 `os.tmpdir()`：系统清理 temp 会让缓存与 journal 一起消失。
 */
export function stateRoot(): string {
  const explicit = process.env['CODE_SCADA_STATE_DIR'];
  if (explicit !== undefined && explicit.trim() !== '') return resolve(explicit);

  const base =
    process.platform === 'win32'
      ? (process.env['LOCALAPPDATA'] ?? join(homedir(), '.cache'))
      : (process.env['XDG_CACHE_HOME'] ?? join(homedir(), '.cache'));
  return join(base, 'code-scada');
}

/** 仓库路径归一化：Windows 折小写并统一斜杠，保证大小写/斜杠差异命中同一目录。 */
function normalizeRepoPath(root: string): string {
  const posix = resolve(root).replace(/\\/g, '/').replace(/\/+$/, '');
  return process.platform === 'win32' ? posix.toLowerCase() : posix;
}

/** 某个仓库的运行态目录。 */
export function scadaDir(root: string): string {
  const normalized = normalizeRepoPath(root);
  const digest = createHash('sha1').update(normalized, 'utf8').digest('hex').slice(0, 12);
  const name =
    basename(normalized)
      .replace(/[^A-Za-z0-9._-]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'repo';
  return join(stateRoot(), `${name}-${digest}`);
}

/** 状态目录是否真的落在仓库内部（只有这种情况才需要提醒 .gitignore）。 */
export function scadaDirLivesInRepo(root: string): boolean {
  const dir = normalizeRepoPath(scadaDir(root));
  const base = normalizeRepoPath(root);
  return dir === base || dir.startsWith(`${base}/`);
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
  const start = resolve(root);
  const gitRoot = findGitRoot(start);

  /**
   * 检查范围：从采样根一路向上，直到**仓库根**（含该层）。
   *
   * 只查 `join(root, '.gitignore')` 是错的：`--root` 指到 `repo/apps/webapp` 时，
   * 用户通常只在 `repo/.gitignore` 写一行 `.scada/`，此时会被误报"未忽略"。
   */
  const levels: string[] = [];
  let dir = start;
  for (let depth = 0; depth < 16; depth += 1) {
    levels.push(dir);
    if (gitRoot === null || dir === gitRoot) break;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }

  let sawGitignore = false;
  for (const level of levels) {
    const file = join(level, '.gitignore');
    if (!existsSync(file)) continue;
    sawGitignore = true;
    try {
      const text = readFileSync(file, 'utf8');
      const ignored = text
        .split('\n')
        .map((line) => line.trim())
        .some(
          (line) =>
            line === '.scada/' ||
            line === '.scada' ||
            (level === start && (line === '/.scada/' || line === '/.scada')),
        );
      // 任意一层忽略即可，不再继续提示。
      if (ignored) return;
    } catch {
      // 读不到就跳过这一层，不值得因此中断 dev
    }
  }

  if (!sawGitignore) {
    logger.warn('.scada/ 是本地运行态（快照缓存与意图日志），建议加进 .gitignore');
    return;
  }
  logger.warn('.scada/ 未被 .gitignore 忽略，建议加一行 `.scada/`（工具不会代改你的 .gitignore）');
}
