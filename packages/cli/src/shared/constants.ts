/** 运行期常量。集中放一处，避免 `cli.ts` 与 `commands/report.ts` 互相 import 造成循环。 */

export const DEFAULT_HOST = '127.0.0.1';
export const DEFAULT_PORT = 6205;

/** 探测运行中 `dev` 服务的超时（毫秒）。刻意很短：探测不该拖慢上报。 */
export const DETECT_TIMEOUT_MS = 300;
