import { app, BrowserWindow, dialog, ipcMain, shell } from 'electron';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WorkspaceManager, startServer } from '@code-scada/cli';
import type { ServerHandle } from '@code-scada/cli';
import { buildNativeEditorUri, isOwnServerUrl, parseInitialRoot } from './desktop-helpers.js';
const logger = { info: console.log, warn: console.warn, error: console.error };
async function bootstrap(): Promise<void> {
  const windows = new Set<BrowserWindow>();
  const preload = join(dirname(fileURLToPath(import.meta.url)), 'preload.cjs');
  const smokeMs = Number(process.env['CODE_SCADA_SMOKE_EXIT_MS'] ?? '');
  const isSmoke = Number.isFinite(smokeMs) && smokeMs > 0;
  let primary: BrowserWindow | null = null;
  let server: ServerHandle | null = null;
  const manager = WorkspaceManager.create({
    logger,
    initialRuntime: null,
    watch: true,
    persistSession: !isSmoke,
  });
  const initialRoot = parseInitialRoot(process.argv);
  try {
    if (initialRoot !== null) await manager.open({ root: initialRoot });
    else if (!isSmoke) await manager.restoreDesktopSession();
  } catch (error) {
    logger.warn(`初始工作区恢复失败（降级到欢迎页）: ${String(error)}`);
  }
  const createWindow = (url: string, onReady?: () => void): BrowserWindow => {
    const win = new BrowserWindow({
      width: 1440,
      height: 900,
      minWidth: 1024,
      minHeight: 680,
      title: 'Code SCADA',
      backgroundColor: '#0b0f14',
      autoHideMenuBar: true,
      webPreferences: { preload, contextIsolation: true, nodeIntegration: false, sandbox: true },
    });
    windows.add(win);
    win.on('closed', () => {
      windows.delete(win);
    });
    win.webContents.setWindowOpenHandler(({ url: target }) => {
      if (/^https?:\/\//.test(target)) void shell.openExternal(target);
      return { action: 'deny' };
    });
    if (onReady !== undefined) win.webContents.once('did-finish-load', onReady);
    void win.loadURL(url);
    return win;
  };
  server = await startServer({
    manager,
    port: 0,
    host: '127.0.0.1',
    logger,
    register: 'desktop',
    onOpenWindow: (url) => {
      if (server === null || !isOwnServerUrl(url, server.url)) return false;
      try {
        createWindow(url);
        return true;
      } catch (error) {
        logger.warn(`多窗口打开失败（已降级）: ${String(error)}`);
        return false;
      }
    },
  });
  let closing = false;
  const shutdown = async (): Promise<void> => {
    if (closing) return;
    closing = true;
    manager.close();
    if (server !== null) await server.close();
  };
  const pick = (parent: BrowserWindow | null) =>
    parent === null
      ? dialog.showOpenDialog({ title: '选择项目文件夹', properties: ['openDirectory'] })
      : dialog.showOpenDialog(parent, { title: '选择项目文件夹', properties: ['openDirectory'] });
  ipcMain.handle('scada:pickDirectory', async (event) => {
    const result = await pick(BrowserWindow.fromWebContents(event.sender) ?? primary);
    return result.canceled || result.filePaths.length === 0 ? null : result.filePaths[0];
  });
  ipcMain.handle('scada:openInEditor', async (_event, target: unknown) => {
    const uri = buildNativeEditorUri(target);
    if (uri !== null) await shell.openExternal(uri);
  });
  const finishSmoke = (): void => {
    if (!isSmoke) return;
    setTimeout(() => {
      void (async () => {
        const s = server;
        const w = primary;
        let health: boolean | undefined;
        let host: unknown;
        let ui = false;
        if (s !== null && w !== null && !w.isDestroyed()) {
          const body = (await (await fetch(`${s.url}/api/health`)).json()) as { ok?: boolean };
          health = body.ok;
          host = await w.webContents.executeJavaScript(
            'typeof window.__CODE_SCADA_HOST__?.pickDirectory',
          );
          ui =
            (await w.webContents.executeJavaScript(
              "document.querySelector('.app, .welcome') !== null",
            )) === true;
        }
        const ok = health === true && host === 'function' && ui;
        console.log(`[smoke] health=${health} host=${host} ok=${ok}`);
        await shutdown();
        app.exit(ok ? 0 : 1);
      })();
    }, smokeMs);
  };
  app.on('window-all-closed', () => {
    void shutdown().finally(() => app.quit());
  });
  app.on('before-quit', () => {
    void shutdown();
  });
  primary = createWindow(server.url, finishSmoke);
}
void app.whenReady().then(bootstrap).catch((error: unknown) => {
  logger.error(`桌面壳启动失败: ${String(error)}`);
  app.exit(1);
});
