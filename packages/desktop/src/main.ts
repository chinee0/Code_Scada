import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { WorkspaceManager, startServer } from '@code-scada/cli';
import { buildNativeEditorUri, parseInitialRoot } from './desktop-helpers.js';

const logger = { info: console.log, warn: console.warn, error: console.error };

async function bootstrap(): Promise<void> {
  let win: BrowserWindow | null = null;
  const manager = WorkspaceManager.create({ logger, initialRuntime: null, watch: true });
  const initialRoot = parseInitialRoot(process.argv);
  if (initialRoot !== null) {
    try {
      await manager.open({ root: initialRoot });
    } catch (error) {
      logger.warn(`初始仓库打开失败（降级到欢迎页）: ${String(error)}`);
    }
  }

  const server = await startServer({ manager, port: 0, host: '127.0.0.1', logger, register: 'desktop' });
  let closing = false;
  const shutdown = async (): Promise<void> => {
    if (closing) return;
    closing = true;
    manager.close();
    await server.close();
  };

  ipcMain.handle('scada:pickDirectory', async () => {
    const result = await dialog.showOpenDialog(win!, {
      title: '选择项目文件夹',
      properties: ['openDirectory'],
    });
    return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0];
  });
  ipcMain.handle('scada:openInEditor', async (_event, target: unknown) => {
    const uri = buildNativeEditorUri(target);
    if (uri !== null) await shell.openExternal(uri);
  });
  win = new BrowserWindow({
    width: 1440,
    height: 900,
    minWidth: 1024,
    minHeight: 680,
    title: 'Code SCADA',
    backgroundColor: '#0b0f14',
    autoHideMenuBar: true,
    webPreferences: {
      preload: join(dirname(fileURLToPath(import.meta.url)), 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
    },
  });

  win.webContents.setWindowOpenHandler(({ url }) => {
    if (/^https?:\/\//.test(url)) void shell.openExternal(url);
    return { action: 'deny' };
  });
  win.webContents.once('did-finish-load', () => {
    const delay = Number(process.env['CODE_SCADA_SMOKE_EXIT_MS'] ?? '');
    if (!Number.isFinite(delay) || delay <= 0) return;
    setTimeout(() => {
      void (async () => {
        const health = (await (await fetch(`${server.url}/api/health`)).json()) as { ok?: boolean };
        const host = await win!.webContents.executeJavaScript(
          'typeof window.__CODE_SCADA_HOST__?.pickDirectory',
        );
        const ok = health.ok === true && host === 'function';
        console.log(`[smoke] health=${health.ok} host=${host} ok=${ok}`);
        await shutdown();
        app.exit(ok ? 0 : 1);
      })();
    }, delay);
  });
  app.on('window-all-closed', () => {
    void shutdown().finally(() => app.quit());
  });
  app.on('before-quit', () => {
    void shutdown();
  });
  await win.loadURL(server.url);
}

void app.whenReady().then(bootstrap).catch((error: unknown) => {
  logger.error(`桌面壳启动失败: ${String(error)}`);
  app.exit(1);
});
