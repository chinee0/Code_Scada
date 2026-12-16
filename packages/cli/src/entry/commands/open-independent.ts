/** `open --independent`：本进程起独立观察实例（`register:'standalone'`，只读可选），驻留至退出。 */

import { spawn } from 'node:child_process';

import { ProposalError } from '@code-scada/core';

import { WorkspaceManager, WorkspaceSwitchError } from '../../session/workspace-manager.js';
import type { WorkspaceOpenInput } from '../../session/workspace-manager.js';
import type { Logger } from '../../shared/log.js';
import { startServer } from '../http/server.js';
import { waitForShutdown } from '../shutdown.js';
import type { OpenOptions, OpenSpecFields, ProposalRef } from './open.js';

function openBrowser(url: string, logger: Logger): void {
  try {
    const platform = process.platform;
    const command = platform === 'win32' ? 'cmd' : platform === 'darwin' ? 'open' : 'xdg-open';
    const args = platform === 'win32' ? ['/c', 'start', '', url] : [url];
    const child = spawn(command, args, { detached: true, stdio: 'ignore', windowsHide: true });
    child.on('error', () => logger.warn('无法自动打开浏览器，请手动复制上面的地址'));
    child.unref();
  } catch {
    logger.warn('无法自动打开浏览器，请手动复制上面的地址');
  }
}

export async function runIndependent(
  options: OpenOptions,
  spec: OpenSpecFields,
  proposal: ProposalRef,
): Promise<number> {
  const manager = WorkspaceManager.create({
    logger: options.logger,
    watch: !options.readonly,
    recordRecent: false,
  });
  try {
    const input: WorkspaceOpenInput = {
      ...spec,
      proposal,
      recordRecent: false,
      activateTab: true,
    };
    const opened = await manager.openTab(input);
    const tabId = opened.tab.tabId;
    const server = await startServer({
      manager,
      port: options.port ?? 0,
      host: '127.0.0.1',
      logger: options.logger,
      register: 'standalone',
      readonly: options.readonly,
    });
    const tabUrl = `${server.url}/?tab=${encodeURIComponent(tabId)}`;
    const url = options.readonly ? `${tabUrl}&readonly=1` : tabUrl;
    const readonlyUrl = `${tabUrl}&readonly=1`;
    const activeProposalId = manager.stateFor(tabId)?.activeProposal?.proposal.id ?? null;

    if (options.json) {
      process.stdout.write(
        `${JSON.stringify(
          {
            mode: 'independent',
            url,
            readonlyUrl,
            pid: process.pid,
            tabId,
            activeProposalId,
            readonly: options.readonly,
          },
          null,
          2,
        )}\n`,
      );
    } else {
      const lines = [
        `Code SCADA 独立${options.readonly ? '只读' : ''}观察实例已启动（PID ${process.pid}）`,
        `  地址      ${url}`,
        `  只读链接  ${readonlyUrl}`,
        `  标签      ${tabId}${activeProposalId === null ? '' : `（方案 ${activeProposalId}）`}`,
        '按 Ctrl+C 关闭。',
      ];
      process.stdout.write(`${lines.join('\n')}\n`);
    }
    if (options.openBrowser && !options.json) openBrowser(url, options.logger);
    await waitForShutdown(options.signal);
    await server.close();
    manager.close();
    return 0;
  } catch (error) {
    manager.close();
    if (error instanceof ProposalError || error instanceof WorkspaceSwitchError) {
      options.logger.error(error.message);
      return 2;
    }
    throw error;
  }
}
