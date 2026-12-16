/**
 * `report`：上报一条主观意图，服务端自动绑定当刻客观异变。
 *
 * 落盘路径按优先级：
 * 1. `--url` 明确指定 → 直接 POST；
 * 2. 未指定时自动探测本机默认端口上的 `dev`，但**必须核对 `localRoot` 与当前 root 一致**
 *    —— 否则会把改动上报到另一个仓库的 dev 进程里，而且没有任何报错；
 * 3. 都不成立 → 建会话、算一次异变、追加写 `.scada/journal.jsonl`。
 *
 * 探测与投递都在 `session/report-client.ts`，本文件只负责参数与输出。
 */

import { detectDevServer, postJournal } from '../../session/report-client.js';
import type { ReportPayload } from '../../session/report-client.js';
import { discoverLiveServers } from '../../session/live-bridge.js';
import { createRuntime } from '../../session/runtime-factory.js';
import { DETECT_TIMEOUT_MS } from '../../shared/constants.js';
import type { LanguageId } from '../../shared/language-detect.js';
import type { Logger } from '../../shared/log.js';

export interface ReportOptions {
  readonly root: string;
  readonly url: string | null;
  /** 自动探测用的端口；缺省走 `DEFAULT_PORT`。 */
  readonly port?: number;
  readonly timeoutMs?: number;
  readonly feature: string;
  readonly measures: string;
  readonly notes: string | null;
  readonly actor: string | null;
  readonly includeTests: boolean | null;
  readonly configPath: string | null;
  /** 子树聚焦（--scope），与 scada.yaml 的 sampling.include 取并集。 */
  readonly scope: readonly string[];
  /** 显式 tsconfig（--tsconfig）；null 表示从 root 逐级向上查找。 */
  readonly tsconfigPath: string | null;
  readonly lang: readonly LanguageId[] | null;
  readonly pythonPaths: readonly string[];
  readonly logger: Logger;
}

export async function runReport(options: ReportOptions): Promise<number> {
  const payload: ReportPayload = {
    feature: options.feature,
    measures: options.measures,
    ...(options.notes === null ? {} : { notes: options.notes }),
    ...(options.actor === null ? {} : { actor: options.actor }),
  };

  let targetUrl = options.url;
  if (targetUrl === null) {
    // 显式指定端口 → 保持老行为；否则走运行中服务注册表，自动命中 Electron 随机端口，
    // 固定端口 6205 由 discoverLiveServers 作为兜底候选保留。
    const detected =
      options.port !== undefined
        ? await detectDevServer(options.root, options.port, options.timeoutMs ?? DETECT_TIMEOUT_MS)
        : (await discoverLiveServers(options.root, {
            timeoutMs: options.timeoutMs ?? DETECT_TIMEOUT_MS,
          }))[0] ?? null;
    if (detected !== null) {
      options.logger.info(`检测到同仓库的运行中服务 ${detected}，走 HTTP 上报（会触发大屏实时推送）`);
      targetUrl = detected;
    }
  }

  if (targetUrl !== null) {
    const posted = await postJournal(targetUrl, payload, options.logger);
    if (posted) {
      process.stdout.write(`已上报到 ${targetUrl}：${options.feature}\n`);
      return 0;
    }
    options.logger.warn('改为直接写 .scada/journal.jsonl（未绑定运行中服务的内存状态）');
  }

  const runtime = await createRuntime({
    root: options.root,
    includeTests: options.includeTests,
    configPath: options.configPath,
    scope: options.scope,
    tsconfigPath: options.tsconfigPath,
    logger: options.logger,
    lang: options.lang,
    pythonPaths: options.pythonPaths,
  });
  const entry = runtime.reportIntent(payload);

  process.stdout.write(
    [
      `已记录意图：${entry.feature}`,
      `声称改动：${entry.measures}`,
      `结构异变：${entry.delta.summary}`,
      `新增告警：${entry.delta.alertsRaised.length} 条`,
      `写入：.scada/journal.jsonl`,
      '',
    ].join('\n'),
  );
  return 0;
}
