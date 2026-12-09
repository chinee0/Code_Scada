// 构建前清空 dist。
//
// 三次踩坑，逐条记下来（这些都是"看起来对、实际不干活"的坑）：
// 1. 内联 `node -e "..."` 在 Windows 下 `\"` 会被 shell 吃掉，命令静默不生效；
//    → 落到独立脚本文件。
// 2. `fs.rmSync(dir, {recursive:true, force:true})` 在 Windows 上**可能报成功但一个文件都没删**
//    （本机实测：`rm ok` 之后目录里还剩 4 项，且不抛错）；
//    → 改用 `unlinkSync` / `rmdirSync` 原语自己递归，删完再验证。
// 3. 有进程正在托管 dist（比如 `code-scada dev`）时文件被占用；
//    → 删不干净就让构建失败，宁可停下也不发一份带三个 app bundle 的包。
import { lstatSync, readdirSync, rmdirSync, unlinkSync } from 'node:fs';
import { join } from 'node:path';

const target = 'dist';

function removeTree(path) {
  let stats;
  try {
    stats = lstatSync(path);
  } catch {
    return; // 不存在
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

const exists = () => {
  try {
    lstatSync(target);
    return true;
  } catch {
    return false;
  }
};

if (!exists()) process.exit(0);

for (let attempt = 1; attempt <= 3; attempt += 1) {
  try {
    removeTree(target);
  } catch (error) {
    // 被占用：等一下再试
    if (attempt === 3) {
      console.error(`[clean] 删除 dist 失败：${error && error.message ? error.message : error}`);
      process.exit(1);
    }
  }
  if (!exists()) process.exit(0);
  Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 150);
}

const leftovers = exists() ? readdirSync(target) : [];
console.error(`[clean] dist 删不干净（残留：${leftovers.join(', ')}），可能有进程占用，构建中止`);
process.exit(1);
