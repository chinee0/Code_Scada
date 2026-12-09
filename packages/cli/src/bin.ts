#!/usr/bin/env node
/**
 * 可执行入口。逻辑全在 `cli.ts`（便于测试直接调 `main()`，不必 spawn 进程）。
 */

import { main } from './entry/cli.js';

main(process.argv.slice(2))
  .then((code) => {
    process.exitCode = code;
  })
  .catch((error: unknown) => {
    const message = error instanceof Error ? (error.stack ?? error.message) : String(error);
    process.stderr.write(`[error] ${message}\n`);
    process.exitCode = 1;
  });
