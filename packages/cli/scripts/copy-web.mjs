// 把 packages/web 的构建产物复制进 packages/cli/dist/web，实现"单包可发布"。
// 发布形态下 cli 不该依赖兄弟目录存在。
//
// 注意：这里刻意**不用** `fs.cpSync(..., {recursive:true})`。
// 在 Windows + Node 24.12.0 上它会让进程以 0xC0000409 直接崩掉（已实测复现），
// 所以改成手写递归 + `copyFileSync`——只有四个文件，不值得为它赌运行时行为。
import { existsSync, mkdirSync, readdirSync, rmdirSync, statSync, unlinkSync, copyFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const here = dirname(fileURLToPath(import.meta.url));
const cliRoot = resolve(here, '..');
const source = resolve(cliRoot, '..', 'web', 'dist');
const target = join(cliRoot, 'dist', 'web');

function copyTree(from, to) {
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const src = join(from, entry.name);
    const dst = join(to, entry.name);
    if (entry.isDirectory()) copyTree(src, dst);
    else if (entry.isFile()) copyFileSync(src, dst);
  }
}

if (!existsSync(join(source, 'index.html'))) {
  console.warn('[copy-web] 找不到 packages/web/dist/index.html，跳过复制');
  process.exit(0);
}

// 先清空再复制。这里的清理必须**验证**：Windows 上 `rmSync(recursive)` 会"报成功但没删干净"，
// 而且如果有进程正占用目标文件（典型场景：`code-scada dev` 正在托管 dist/web），
// 旧 hash 的 bundle 就会越积越多，最后被打进包里。
// 所以这里用 unlink/rmdir 原语递归，并在复制前确认目录真的没了。
function removeTree(path) {
  let stats;
  try {
    stats = statSync(path);
  } catch {
    return;
  }
  if (!stats.isDirectory()) {
    unlinkSync(path);
    return;
  }
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    const child = join(path, entry.name);
    if (entry.isDirectory()) removeTree(child);
    else unlinkSync(child);
  }
  rmdirSync(path);
}

removeTree(target);
if (existsSync(target)) {
  const leftovers = readdirSync(target);
  console.error(
    `[copy-web] 目标目录清不干净（残留 ${leftovers.length} 项）。` +
      '通常是有 code-scada dev 进程正在托管它，先停掉再构建。',
  );
  process.exit(1);
}

copyTree(source, target);
console.log(`[copy-web] ${source}  →  ${target}`);
