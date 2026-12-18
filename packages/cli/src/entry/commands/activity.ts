/**
 * `activity`：上报一条实时编辑活动（或打印开箱即用的极薄 Hook 命令）。
 *
 * 默认走运行中服务注册表投送给匹配仓库的可写 desktop/dev；`--url` 可直推。
 * `--print-hook` 输出直接指向已构建 `dist/entry/hook-emit.js` 的命令，不走重 CLI。
 */
import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isAgentWorkStage } from '../../session/agent-work.js';
import { pushActivityToLiveServers } from '../../session/live-bridge.js';
import type { Logger } from '../../shared/log.js';

export interface ActivityOptions {
  readonly root: string;
  readonly file: string | null;
  readonly phase: string | null;
  readonly stage: string | null;
  readonly summary: string | null;
  readonly targets: string | null;
  readonly session: string | null;
  readonly actor: string | null;
  readonly kind: string | null;
  readonly url: string | null;
  readonly printHook: boolean;
  readonly logger: Logger;
}

function printHook(options: ActivityOptions): void {
  const hookPath = resolve(dirname(fileURLToPath(import.meta.url)), '../../../dist/entry/hook-emit.js');
  const rootFlag = ` --root "${options.root}"`;
  const command = `node "${hookPath}" --phase editing --file <FILE> --session <SESSION_ID> --actor <ACTOR>${rootFlag}`;
  const stdinCommand = `node "${hookPath}"${rootFlag}`;
  process.stdout.write(
    [
      '极薄 Hook（零外部依赖，直连 dist/entry/hook-emit.js，不走重 CLI；异常/超时恒 exit 0）：',
      '',
      '  单条命令（ZCode / DSH / Gemini CLI / Claude Code 的文件写入 Hook 均可直接粘贴；<FILE> 换成绝对路径或宿主变量）：',
      `    ${command}`,
      '',
      '  通用 stdin JSON 模式（宿主将 Hook 事件 JSON 管道送入；自动识别 Pre/Post 与 edit/write/patch 类工具，read/grep/glob/bash 零请求）：',
      `    ${stdinCommand}`,
      '',
      '  选项：--file <path> --phase editing|saved|idle --stage thinking|planning|reading|coding|writing-test|running-test|verifying|blocked|done --summary <text> --targets <dir1,dir2>',
      '        --session <id> --actor <name> --kind agent|human --root <dir> --tool <name> --ttl <ms> --timeout <ms>',
      '  Hook 动作轨迹：默认 CODE_SCADA_HOOK_ACTIONS=writes（仅写工具）；读/搜/命令需显式设 reads、commands 或 all；只发送安全命令摘要。',
      '',
    ].join('\n'),
  );
}

export async function runActivity(options: ActivityOptions): Promise<number> {
  if (options.printHook) {
    printHook(options);
    return 0;
  }
  const hasFile = options.file !== null && options.file.trim() !== '';
  const stage = options.stage?.trim() || null;
  if (stage !== null && !isAgentWorkStage(stage)) {
    options.logger.error(`--stage 非法: ${stage}`);
    return 2;
  }
  if (!hasFile && stage === null) {
    options.logger.error('activity 需要 --file <path> 或 --stage <阶段>');
    return 2;
  }
  let phase: string | null = null;
  if (hasFile) {
    phase = options.phase ?? 'editing';
    if (phase !== 'editing' && phase !== 'saved' && phase !== 'idle') {
      options.logger.error(`--phase 只能是 editing / saved / idle，收到: ${phase}`);
      return 2;
    }
  } else if (options.phase !== null) {
    options.logger.error('--phase 需要 --file <path>');
    return 2;
  }
  const kind = options.kind ?? 'agent';
  if (kind !== 'agent' && kind !== 'human') {
    options.logger.error(`--kind 只能是 agent / human，收到: ${kind}`);
    return 2;
  }
  const file = hasFile
    ? isAbsolute(options.file as string)
      ? resolve(options.file as string)
      : resolve(options.root, options.file as string)
    : null;
  const targets = options.targets
    ?.split(',')
    .map((item) => item.trim())
    .filter((item) => item !== '');
  const payload: Record<string, unknown> = {
    sessionId: options.session ?? `cli-${process.pid}`,
    actor: options.actor ?? (kind === 'human' ? 'human' : 'cli'),
    kind,
    root: options.root,
    ...(file === null ? {} : { file }),
    ...(phase === null ? {} : { phase }),
    ...(stage === null ? {} : { stage }),
    ...(options.summary === null ? {} : { summary: options.summary }),
    ...(targets === undefined || targets.length === 0 ? {} : { targets }),
  };

  if (options.url !== null) {
    const base = options.url.replace(/\/+$/, '');
    try {
      const response = await fetch(`${base}/api/activity`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(2000),
      });
      const text = await response.text();
      if (!response.ok) {
        options.logger.error(`上报失败 ${response.status}: ${text.trim()}`);
        return 1;
      }
      let parsed: unknown = text;
      try {
        parsed = JSON.parse(text);
      } catch {
        // 非 JSON 响应原样输出
      }
      process.stdout.write(`${JSON.stringify(parsed)}\n`);
      return 0;
    } catch (error) {
      options.logger.error(`POST ${base}/api/activity 失败: ${error instanceof Error ? error.message : String(error)}`);
      return 1;
    }
  }

  const result = await pushActivityToLiveServers(options.root, payload);
  process.stdout.write(
    `${JSON.stringify({
      matchedTabs: result.matchedTabs,
      conflicts: result.conflicts,
      ignored: result.matchedTabs.length === 0,
    })}\n`,
  );
  return 0;
}
