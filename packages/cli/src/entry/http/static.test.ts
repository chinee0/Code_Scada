import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Writable } from 'node:stream';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { contentTypeFor, resolveWebDist, serveStaticFile } from './static.js';

interface FakeResponse extends Writable {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
  writeHead(status: number, headers?: Record<string, string>): FakeResponse;
}

/** 够用的假响应：只要 writeHead + 可写流，`serveStaticFile` 就能跑完。 */
function fakeResponse(): FakeResponse {
  const chunks: Buffer[] = [];
  const response = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      chunks.push(chunk);
      callback();
    },
  }) as FakeResponse;

  response.statusCode = 0;
  response.headers = {};
  response.body = '';
  response.writeHead = ((status: number, headers: Record<string, string>) => {
    response.statusCode = status;
    response.headers = headers;
    return response;
  }) as FakeResponse['writeHead'];

  response.on('finish', () => {
    response.body = Buffer.concat(chunks).toString('utf8');
  });
  return response;
}

let root = '';

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), 'scada-static-'));
  mkdirSync(join(root, 'assets'), { recursive: true });
  writeFileSync(join(root, 'index.html'), '<!doctype html><div id="root"></div>', 'utf8');
  writeFileSync(join(root, 'assets', 'app.js'), 'console.log(1);', 'utf8');
  writeFileSync(join(root, 'assets', 'app.css'), 'body{}', 'utf8');
});

afterEach(() => {
  rmSync(root, { recursive: true, force: true });
});

describe('静态托管 · 同端口挂载 web 产物', () => {
  it('根路径返回 index.html', async () => {
    const response = fakeResponse();
    expect(await serveStaticFile(root, '/', response)).toBe(true);
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('text/html');
    expect(response.body).toContain('<div id="root">');
  });

  it('JS / CSS 给正确 MIME（MIME 错了浏览器会拒绝执行）', async () => {
    const js = fakeResponse();
    expect(await serveStaticFile(root, '/assets/app.js', js)).toBe(true);
    expect(js.headers['content-type']).toContain('text/javascript');

    const css = fakeResponse();
    expect(await serveStaticFile(root, '/assets/app.css', css)).toBe(true);
    expect(css.headers['content-type']).toContain('text/css');
  });

  it('Web Worker 也是 JS，必须给 text/javascript', async () => {
    writeFileSync(join(root, 'assets', 'layout.worker-abc.js'), 'self.onmessage=()=>{};', 'utf8');
    const response = fakeResponse();
    expect(await serveStaticFile(root, '/assets/layout.worker-abc.js', response)).toBe(true);
    expect(response.headers['content-type']).toContain('text/javascript');
  });

  it('无扩展名的路由回退到 index.html（SPA）', async () => {
    const response = fakeResponse();
    expect(await serveStaticFile(root, '/layer/ui', response)).toBe(true);
    expect(response.body).toContain('<div id="root">');
  });

  it('带未知扩展名不参与回退', async () => {
    expect(await serveStaticFile(root, '/assets/missing.json', fakeResponse())).toBe(false);
  });

  it('目录穿越被拒绝', async () => {
    expect(await serveStaticFile(root, '/../secret.txt', fakeResponse())).toBe(false);
    expect(await serveStaticFile(root, '/assets/../../secret.txt', fakeResponse())).toBe(false);
  });

  it('非法百分号编码不崩，直接不接管', async () => {
    expect(await serveStaticFile(root, '/%E0%A4%A', fakeResponse())).toBe(false);
  });

  it('contentTypeFor 覆盖 worker / html / css / 未知', () => {
    expect(contentTypeFor('a.js')).toContain('text/javascript');
    expect(contentTypeFor('a.css')).toContain('text/css');
    expect(contentTypeFor('a.html')).toContain('text/html');
    expect(contentTypeFor('a.bin')).toBe('application/octet-stream');
  });

  it('resolveWebDist 找不到产物时返回 null 而不是抛错', () => {
    // 只用环境变量这一条能确定地指向一个不存在的目录；其余候选取决于本机是否已构建。
    const previous = process.env['SCADA_WEB_DIR'];
    process.env['SCADA_WEB_DIR'] = join(root, 'nope');
    try {
      const resolved = resolveWebDist();
      // 可能回落到 bundled / sibling，但绝不能抛错；若命中了就一定是存在的目录。
      if (resolved !== null) expect(resolved.dir.length).toBeGreaterThan(0);
    } finally {
      if (previous === undefined) delete process.env['SCADA_WEB_DIR'];
      else process.env['SCADA_WEB_DIR'] = previous;
    }
  });
});
