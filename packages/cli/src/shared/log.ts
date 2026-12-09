/**
 * 日志：**一律写 stderr**。
 *
 * 这不是洁癖，是 MCP 模式的硬要求：`stdio` 传输的 JSON-RPC 帧走 `stdout`，
 * 任何一句普通日志混进去都会让客户端解析失败。把"诊断走 stderr"上升为全局不变式后，
 * MCP 路径就不需要再记得"别 print"——它天然干净。
 *
 * 不变式：**stdout 只放命令结果**（diff 摘要、export 正文、JSON-RPC 帧）。
 */

export interface Logger {
  info(message: string): void;
  warn(message: string): void;
  error(message: string): void;
}

function write(prefix: string, message: string): void {
  process.stderr.write(`${prefix}${message}\n`);
}

export const stderrLogger: Logger = {
  info: (message) => write('', message),
  warn: (message) => write('[warn] ', message),
  error: (message) => write('[error] ', message),
};

export const silentLogger: Logger = {
  info: () => undefined,
  warn: () => undefined,
  error: () => undefined,
};

/** 收集日志而不输出，供测试断言。 */
export function createMemoryLogger(): Logger & { readonly lines: readonly string[] } {
  const lines: string[] = [];
  const push = (prefix: string, message: string): void => {
    lines.push(`${prefix}${message}`);
  };
  return {
    get lines() {
      return lines;
    },
    info: (message) => push('', message),
    warn: (message) => push('[warn] ', message),
    error: (message) => push('[error] ', message),
  };
}
