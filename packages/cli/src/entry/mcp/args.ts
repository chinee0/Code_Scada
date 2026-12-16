/** MCP 工具参数的小工具：类型校验与记录判定（handler 与 tool-actions 共用）。 */

export function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

/** 参数类型校验：客户端传错类型时抛错（由 handler 转成 `isError`），而不是静默退回默认值。 */
export function typedArg(
  args: Record<string, unknown>,
  key: string,
  type: 'string' | 'boolean' | 'number',
): unknown {
  const value = args[key];
  if (value === undefined) return undefined;
  if (typeof value !== type) throw new Error(`${key} 必须是 ${type}，收到 ${typeof value}`);
  return value;
}
