/**
 * 静态托管：把 `packages/web` 的构建产物挂在**同一个 HTTP 端口**上。
 *
 * 为什么不另起一个静态服务器：`dev` 必须是一条命令拉起全部（SPEC §3.3），
 * 两个端口意味着 CORS、两个进程、两套退出逻辑，全是纯成本。
 *
 * 产物定位优先级：
 * 1. `SCADA_WEB_DIR` 环境变量（调试 / 自定义构建时用）
 * 2. `<cli>/dist/web` —— 发布形态，`pnpm build` 会把 web 产物复制进来
 * 3. `<repo>/packages/web/dist` —— monorepo 里直接跑时的兄弟目录
 */

import { createReadStream, existsSync, statSync } from 'node:fs';
import type { ServerResponse } from 'node:http';
import { dirname, extname, join, normalize, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Writable } from 'node:stream';

/**
 * 只要求"能写头 + 能当可写流"。
 *
 * 刻意不收窄成 `ServerResponse`：那个类型带着一堆可选属性，在
 * `exactOptionalPropertyTypes` 下会让测试里的最小假响应无法赋值。
 * 结构化的最小接口既够用，也让这条路径可被单测直接驱动。
 */
export interface StaticSink extends Writable {
  writeHead(status: number, headers: Record<string, string>): unknown;
}

const MIME: Readonly<Record<string, string>> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};

/** `dist/server/static.js` → `packages/cli` */
/**
 * `dist/entry/http/static.js` → `packages/cli`
 *
 * 注意层数：文件在 `src/` 下移了一层（原 `server/static.ts`），编译产物也跟着深了一层，
 * 所以这里必须写成**三级 `..`**。少一级的话 `dev` 起来后 `dist/web` 找不到，
 * `/` 直接 404——而且只在打包后复现，`vite dev` 下看不出来。
 */
const CLI_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');

export interface WebDist {
  readonly dir: string;
  readonly source: 'env' | 'bundled' | 'sibling';
}

export function resolveWebDist(): WebDist | null {
  const candidates: WebDist[] = [];
  const fromEnv = process.env['SCADA_WEB_DIR'];
  if (fromEnv !== undefined && fromEnv !== '') {
    candidates.push({ dir: resolve(fromEnv), source: 'env' });
  }
  candidates.push({ dir: join(CLI_ROOT, 'dist', 'web'), source: 'bundled' });
  candidates.push({ dir: join(CLI_ROOT, '..', 'web', 'dist'), source: 'sibling' });

  for (const candidate of candidates) {
    if (existsSync(join(candidate.dir, 'index.html'))) return candidate;
  }
  return null;
}

export function contentTypeFor(filePath: string): string {
  return MIME[extname(filePath).toLowerCase()] ?? 'application/octet-stream';
}

/**
 * 尝试把一个 GET/HEAD 请求当静态资源处理。
 * 返回 true 表示已经接管响应；false 表示这个路径不归静态托管管。
 */
export async function serveStaticFile(
  dir: string,
  urlPath: string,
  response: StaticSink,
): Promise<boolean> {
  let decoded: string;
  try {
    decoded = decodeURIComponent(urlPath);
  } catch {
    return false; // 非法百分号编码：不是静态资源
  }

  const root = normalize(dir);
  const relative = decoded.replace(/^\/+/, '');
  const target = normalize(join(root, relative));

  // 目录穿越防线：必须还在 root 里面（比较时带上分隔符，避免 `web-evil` 这种前缀误判）。
  if (target !== root && !target.startsWith(`${root}${sep}`)) return false;

  let filePath = target;
  const missing = !existsSync(filePath);
  const isDirectory = !missing && statSync(filePath).isDirectory();

  if (relative === '' || missing || isDirectory) {
    // SPA 回退：只有"看起来是路由"（无扩展名）的路径才给 index.html。
    if (relative !== '' && extname(relative) !== '') return false;
    filePath = join(root, 'index.html');
  }

  if (!existsSync(filePath) || statSync(filePath).isDirectory()) return false;

  const stat = statSync(filePath);
  response.writeHead(200, {
    'content-type': contentTypeFor(filePath),
    'content-length': String(stat.size),
    // 开发态工具：宁可多拉一次，也别让人看到旧界面。
    'cache-control': 'no-store',
  });

  await new Promise<void>((resolvePromise, reject) => {
    const stream = createReadStream(filePath);
    stream.on('error', (error) => {
      reject(error);
    });
    stream.on('end', () => {
      resolvePromise();
    });
    stream.pipe(response);
  });
  return true;
}
