/**
 * `HostBridge` —— 前端对宿主环境的**全部**依赖面。
 *
 * 红线（SPEC §1.5）：前端严禁出现 `window.require` / `ipcRenderer` /
 * `process.versions.electron`。所有本地路径跳转都必须经过这里，
 * 于是 M2 的 Electron 薄壳只需要换一个实现，`cli(server) + web` 原样复用。
 *
 * 本文件是**纯函数**：不读 `window`、不发请求，方便单测直接断言字符串。
 */

export type EditorScheme = 'vscode' | 'cursor' | 'idea';

export interface EditorTarget {
  readonly scheme: string;
  /** 运行期由 `/api/state` 注入的仓库根（本机绝对路径，可能是 Windows 盘符）。 */
  readonly localRoot: string;
  /** 仓库内相对路径（POSIX 或 Windows 分隔符都接受）。 */
  readonly relPath: string;
  readonly line: number;
}

export interface HostBridge {
  openInEditor(relPath: string, line: number): void;
  getLocalRoot(): Promise<string>;
}

/** 归一化根路径：统一正斜杠、去掉尾部斜杠。不动盘符大小写。 */
export function normalizeLocalRoot(localRoot: string): string {
  return localRoot.replace(/\\/g, '/').replace(/\/+$/, '');
}

/**
 * 组装编辑器 URI。
 *
 * 规则来自 VS Code 的 `file` 授权格式：`vscode://file/<绝对路径>:<行号>`，
 * Windows 必须写成 `/C:/Users/...`（盘符前那个斜杠不能少），否则会被当成相对路径。
 */
export function buildEditorUri(target: EditorTarget): string {
  const rel = target.relPath.replace(/\\/g, '/').replace(/^\.?\/+/, '');
  const root = normalizeLocalRoot(target.localRoot);
  const line = Math.max(1, Math.trunc(target.line));

  let absolute: string;
  if (root === '') {
    absolute = `/${rel}`;
  } else if (/^[A-Za-z]:/.test(root)) {
    absolute = `/${root}/${rel}`;
  } else if (root.startsWith('/')) {
    absolute = `${root}/${rel}`;
  } else {
    absolute = `/${root}/${rel}`;
  }

  return `${target.scheme}://file${encodeURI(absolute)}:${line}`;
}

/**
 * 浏览器版实现：没有宿主能力，只能把 URI 交给操作系统。
 * Electron 版会换成 `shell.openExternal(uri)`，其余代码不变。
 */
export function createBrowserHostBridge(
  target: Pick<EditorTarget, 'localRoot'> & { readonly scheme?: string },
): HostBridge {
  const scheme = target.scheme ?? 'vscode';
  return {
    openInEditor(relPath: string, line: number): void {
      const uri = buildEditorUri({ scheme, localRoot: target.localRoot, relPath, line });
      if (typeof window !== 'undefined') window.location.href = uri;
    },
    async getLocalRoot(): Promise<string> {
      return target.localRoot;
    },
  };
}
