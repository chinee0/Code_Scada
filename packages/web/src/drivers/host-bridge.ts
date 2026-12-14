/**
 * `HostBridge` —— 前端对宿主环境的**全部**依赖面。
 *
 * 红线（SPEC §1.5）：前端不直接调用任何桌面运行时接口，只读宿主注入的通用对象
 * `globalThis.__CODE_SCADA_HOST__`。所有本地路径选择与编辑器跳转都经过这里，
 * 于是桌面薄壳只需要提供这组能力，`cli(server) + web` 原样复用。
 *
 * 本文件不做 HTTP：只做能力适配，方便单测直接断言参数。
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

/** 宿主（桌面壳）可选注入的原生能力；没有它时自动退化为浏览器实现。 */
export interface NativeHostCapabilities {
  readonly pickDirectory?: () => Promise<string | null>;
  readonly openInEditor?: (target: {
    readonly scheme: string;
    readonly localRoot: string;
    readonly relPath: string;
    readonly line: number;
  }) => void | Promise<void>;
}

export interface HostBridge {
  readonly canPickDirectory: boolean;
  pickDirectory(): Promise<string | null>;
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

type BridgeTarget = Pick<EditorTarget, 'localRoot'> & { readonly scheme?: string };

/**
 * 浏览器版实现：没有原生宿主能力，只能把 URI 交给操作系统。
 * 目录选择明确返回 null，UI 据此置灰按钮而不是弹一个假对话框。
 */
export function createBrowserHostBridge(target: BridgeTarget): HostBridge {
  const scheme = target.scheme ?? 'vscode';
  return {
    canPickDirectory: false,
    async pickDirectory(): Promise<string | null> {
      return null;
    },
    openInEditor(relPath: string, line: number): void {
      const uri = buildEditorUri({ scheme, localRoot: target.localRoot, relPath, line });
      if (typeof window !== 'undefined') window.location.href = uri;
    },
    async getLocalRoot(): Promise<string> {
      return target.localRoot;
    },
  };
}

function createNativeHostBridge(
  target: BridgeTarget,
  capabilities: NativeHostCapabilities,
): HostBridge {
  const scheme = target.scheme ?? 'vscode';
  const fallback = createBrowserHostBridge(target);
  return {
    canPickDirectory: typeof capabilities.pickDirectory === 'function',
    async pickDirectory(): Promise<string | null> {
      if (typeof capabilities.pickDirectory !== 'function') return null;
      return capabilities.pickDirectory();
    },
    openInEditor(relPath: string, line: number): void {
      if (typeof capabilities.openInEditor !== 'function') {
        fallback.openInEditor(relPath, line);
        return;
      }
      try {
        const result = capabilities.openInEditor({
          scheme,
          localRoot: target.localRoot,
          relPath,
          line,
        });
        void Promise.resolve(result).catch(() => undefined);
      } catch {
        fallback.openInEditor(relPath, line);
      }
    },
    async getLocalRoot(): Promise<string> {
      return target.localRoot;
    },
  };
}

/**
 * 解析当前宿主桥：优先用宿主注入的原生能力，没有就退化为浏览器实现。
 * 注入对象是通用契约，不含任何桌面运行时专有 API。
 */
export function resolveHostBridge(target: BridgeTarget): HostBridge {
  const capabilities = (
    globalThis as typeof globalThis & { __CODE_SCADA_HOST__?: NativeHostCapabilities }
  ).__CODE_SCADA_HOST__;
  if (capabilities === undefined || capabilities === null) return createBrowserHostBridge(target);
  return createNativeHostBridge(target, capabilities);
}
