import react from '@vitejs/plugin-react';
import { defineConfig } from 'vite';

/**
 * 前端产物必须以**同源相对路径**加载：它由 `packages/cli` 的同一个 HTTP 端口托管，
 * 不是独立部署的站点。所以 `base: './'` 而不是 `'/'`。
 */
export default defineConfig({
  base: './',
  plugins: [react()],
  build: {
    outDir: 'dist',
    emptyOutDir: true,
    assetsDir: 'assets',
    target: 'es2022',
    sourcemap: false,
  },
  // Web Worker 用 ES module 形式打包，保证 worker 内部可以 import elkjs。
  worker: { format: 'es' },
  server: { port: 5174 },
});
