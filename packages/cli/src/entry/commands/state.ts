/**
 * `state`：一次性只读的全量结构态快照。
 *
 * 与 `dev` 的区别就三条：**不占端口、不挂 `fs.watch`、不弹浏览器**。
 * 它存在的理由很实际：Agent / CI 常常只想知道"现在到底有多少存量红灯、
 * 有没有解析诊断"，起一个 dev 再关掉太重了。
 *
 * 零门禁照旧：存量红灯再多，退出码也是 0；只有用法错（非法路径 / 非法 `--lang`）才返回 2。
 */

import { summarizeState } from '../../session/state-summary.js';
import { createRuntime } from '../../session/runtime-factory.js';
import type { LanguageId } from '../../shared/language-detect.js';
import type { Logger } from '../../shared/log.js';

export interface StateCommandOptions {
  readonly root: string;
  readonly scope: readonly string[];
  readonly tsconfigPath: string | null;
  readonly configPath: string | null;
  readonly includeTests: boolean | null;
  readonly lang: readonly LanguageId[] | null;
  readonly pythonPaths: readonly string[];
  readonly json: boolean;
  readonly logger: Logger;
}

function baselineText(label: { kind: string; ref?: string }, sha: string | null): string {
  if (label.kind === 'git') {
    return `Git ${label.ref ?? ''}${sha === null ? '' : `（已缓存 ${sha.slice(0, 7)}）`}`;
  }
  return '启动时刻快照（无 Git 仓库，版本轴不可用）';
}

export async function runState(options: StateCommandOptions): Promise<number> {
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

  const state = runtime.state;

  if (options.json) {
    process.stdout.write(`${JSON.stringify(summarizeState(state), null, 2)}\n`);
    return 0;
  }

  const lines: string[] = [];
  const red = state.alerts.filter((alert) => alert.severity === 'red');
  const amber = state.alerts.filter((alert) => alert.severity === 'amber');

  const byRule = new Map<string, number>();
  for (const alert of state.alerts) byRule.set(alert.rule, (byRule.get(alert.rule) ?? 0) + 1);
  const ruleText =
    byRule.size === 0
      ? ''
      : ` · ${[...byRule.entries()]
          .sort((left, right) => (left[0] < right[0] ? -1 : 1))
          .map(([rule, count]) => `${rule} ${count}`)
          .join(' · ')}`;

  lines.push('Code SCADA · 全量结构态（只读，一次性扫描，不监听）');
  lines.push(`  仓库      ${state.localRoot}`);
  lines.push(
    `  Git       ${
      state.git.isRepository && state.git.branch !== null
        ? `${state.git.branch}${state.git.head === null ? '' : ` @ ${state.git.head.slice(0, 7)}`}`
        : (state.git.reason ?? '非 Git 仓库')
    }`,
  );
  lines.push(`  基线      ${baselineText(state.baseline.label, state.baseline.sha)}`);
  lines.push(
    `  采样      ${state.snapshot.files.length} 文件 · ${state.snapshot.edges.length} 依赖 · ${state.projection.names.length} 层（${
      state.sampling.languages?.join('+') ?? 'ts'
    }，${state.sampling.includeTests ? '含测试' : '不含测试'}）`,
  );
  lines.push(`  配置      ${state.configSource ?? '零配置（按目录自动推导分层）'}`);
  lines.push(`  异变      ${state.delta.summary}`);

  lines.push('');
  lines.push('层间统计');
  for (const layer of state.projection.layers) {
    lines.push(
      `  ${layer.name.padEnd(14, ' ')} ${String(layer.files.length).padStart(3)} 文件 · ${String(layer.loc).padStart(5)} 行 · ${String(layer.declCount).padStart(3)} 声明 · 出 ${layer.edgeOut} / 入 ${layer.edgeIn}`,
    );
  }

  lines.push('');
  lines.push(
    state.alerts.length === 0
      ? '存量告警 0 条 —— 结构干净。'
      : `存量告警 ${state.alerts.length} 条（红 ${red.length} / 提示 ${amber.length}）${ruleText}`,
  );
  for (const alert of red) {
    const at = alert.line === null ? alert.from : `${alert.from}:${alert.line}`;
    const layers =
      alert.layerFrom === null || alert.layerTo === null
        ? ''
        : `（${alert.layerFrom} → ${alert.layerTo}）`;
    lines.push(`  ✖ [红] ${alert.rule}  ${at}${layers}`);
    lines.push(`      ${alert.message}`);
  }
  if (amber.length > 0) {
    lines.push(`  提示 ${amber.length} 条（仅亮灯不阻断，明细用 --json 看 alerts）`);
  }

  lines.push('');
  if (state.diagnostics.length === 0) {
    lines.push('诊断 0 条 —— 解析口径正常。');
  } else {
    lines.push(`诊断 ${state.diagnostics.length} 条（会影响"依赖是否解析得准"）`);
    for (const diagnostic of state.diagnostics) lines.push(`  ⚠ ${diagnostic}`);
  }

  if (state.proposals.length > 0) {
    lines.push('');
    const active = state.activeProposal;
    lines.push(
      `拟修改 ${state.proposals.length} 份${active === null ? '（未激活）' : ` · 正在预览「${active.proposal.title}」`}`,
    );
  }

  process.stdout.write(`${lines.join('\n')}\n`);
  return 0;
}
