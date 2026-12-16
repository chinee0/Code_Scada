/**
 * `dev`：监听 + 服务 +（可选）MCP。
 *
 * 参数 `--mcp` 时**只**跑 MCP（stdio），不起 HTTP —— 两套输出混在一个进程里必然打架。
 *
 * 本文件只做"接线 + 打印"：监听启停交给会话（`startWatching`），
 * 不再直接 import watcher 驱动。
 */

import { spawn } from 'node:child_process';

import { createRuntime } from '../../session/runtime-factory.js';
import { WorkspaceManager } from '../../session/workspace-manager.js';
import type { RuntimeState } from '../../session/workspace-session.js';
import type { LanguageId } from '../../shared/language-detect.js';
import type { Logger } from '../../shared/log.js';
import { serveMcp } from '../mcp/serve.js';
import { startServer } from '../http/server.js';

export interface DevOptions {
  readonly root: string;
  readonly port: number;
  readonly includeTests: boolean | null;
  readonly configPath: string | null;
  /** 子树聚焦（--scope），与 scada.yaml 的 sampling.include 取并集。 */
  readonly scope: readonly string[];
  /** 显式 tsconfig（--tsconfig）；null 表示从 root 逐级向上查找。 */
  readonly tsconfigPath: string | null;
  readonly open: boolean;
  readonly mcp: boolean;
  readonly lang: readonly LanguageId[] | null;
  readonly pythonPaths: readonly string[];
  readonly logger: Logger;
}

function describeBaseline(state: RuntimeState): string {
  const { label, sha } = state.baseline;
  if (label.kind === 'git') {
    return `Git ${label.ref.slice(0, 7)}${sha === null ? '' : '（已缓存）'}`;
  }
  return '启动时刻快照（无 Git 仓库或空仓，版本轴不可用）';
}

function openBrowser(url: string, logger: Logger): void {
  const platform = process.platform;
  const command = platform === 'win32' ? 'cmd' : platform === 'darwin' ? 'open' : 'xdg-open';
  const args = platform === 'win32' ? ['/c', 'start', '', url] : [url];
  try {
    const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', (error) => logger.warn(`打开浏览器失败（不影响使用）: ${error.message}`));
    child.unref();
  } catch (error) {
    logger.warn(`打开浏览器失败（不影响使用）: ${String(error)}`);
  }
}

export async function runDev(options: DevOptions): Promise<number> {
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

  if (options.mcp) {
    // 交给 Manager：启动即打开该目录，同时保留 open_workspace 动态切仓的能力。
    const manager = WorkspaceManager.create({
      logger: options.logger,
      initialRuntime: runtime,
      recordRecent: false,
    });
    options.logger.info('MCP stdio 模式：stdout 只输出 JSON-RPC 帧，诊断全部走 stderr');
    await serveMcp({ manager, logger: options.logger });
    return 0;
  }

  const server = await startServer({
    runtime,
    port: options.port,
    logger: options.logger,
    register: 'dev',
  });

  runtime.startWatching();

  // 采样/解析层面的可操作提示（例如"疑似路径别名没加载"）：启动就该说清楚，
  // 否则面板上一句"外部包 468 / 未解析 0"会让人误以为依赖树是完整的。
  for (const diagnostic of runtime.state.diagnostics) {
    options.logger.warn(diagnostic);
  }

  const state = runtime.state;
  const gitLine =
    state.git.isRepository && state.git.branch !== null
      ? `${state.git.branch}${state.git.head === null ? '' : ` @ ${state.git.head.slice(0, 7)}`}`
      : (state.git.reason ?? '非 Git 仓库');

  options.logger.info('');
  options.logger.info(`Code SCADA 正在监听 ${options.root}`);
  options.logger.info(`  仓库      ${gitLine}`);
  options.logger.info(`  基线      ${describeBaseline(state)}`);
  options.logger.info(`  采样      ${state.snapshot.files.length} 文件（语言 ${state.sampling.languages?.join('+') ?? 'ts'}）${state.sampling.includeTests ? '（含测试）' : '（不含测试）'}`);
  options.logger.info(`  接口      ${server.url}/api/state`);
  options.logger.info(`  WS        ${server.url.replace('http', 'ws')}/ws`);
  options.logger.info(`  配置      ${state.configSource ?? '零配置（按目录自动推导分层）'}`);
  options.logger.info('');
  options.logger.info('按 Ctrl+C 结束。');

  if (options.open) openBrowser(server.url, options.logger);

  await new Promise<void>((resolvePromise) => {
    const shutdown = (): void => {
      options.logger.info('正在关闭…');
      runtime.stopWatching();
      void server.close().then(() => resolvePromise());
    };
    process.once('SIGINT', shutdown);
    process.once('SIGTERM', shutdown);
  });

  return 0;
}
