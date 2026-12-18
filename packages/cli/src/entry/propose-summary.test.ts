/**
 * propose summary-first 回归：
 * - 真实大 fixture（48 TS 文件）走 CLI --json 与 MCP propose_changes 默认路径，响应预算 ≤10KB；
 * - 默认摘要不含 virtualSnapshot / virtualProjection / overlay；
 * - 摘要数值与显式完整路径（CLI --include-raw / MCP includeRaw:true）逐项一致；
 * - 两条完整路径仍取回旧结构完整 evaluation。
 */

import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { silentLogger } from '../shared/log.js';
import { WorkspaceRuntime } from '../session/workspace-session.js';
import { main } from './cli.js';
import { handleMcpRequest } from './mcp/handler.js';

const quiet = { info() {}, warn() {}, error() {} };

interface FullCliPayload {
  readonly proposal: { readonly id: string; readonly title: string; readonly ops: Record<string, unknown> };
  readonly evaluation: {
    readonly virtualSnapshot: { readonly files: readonly unknown[]; readonly edges: readonly unknown[] };
    readonly virtualProjection: { readonly names: readonly string[] };
    readonly virtualAlerts: readonly { readonly rule: string; readonly severity: string }[];
    readonly delta: {
      readonly summary: string;
      readonly alertsRaised: readonly unknown[];
      readonly alertsCleared: readonly unknown[];
      readonly cyclesAdded: readonly unknown[];
      readonly cyclesRemoved: readonly unknown[];
    };
    readonly annotations: Record<string, unknown>;
    readonly warnings: readonly string[];
    readonly overlay: Record<string, unknown>;
  };
  readonly progress: Record<string, unknown>;
  readonly context: Record<string, unknown>;
  readonly delivery: Record<string, unknown>;
}

interface SummaryPayload {
  readonly id: string;
  readonly title: string;
  readonly summary: string;
  readonly proposal: { readonly id: string; readonly ops: Record<string, unknown> };
  readonly ops: Record<string, unknown>;
  readonly progress: Record<string, unknown>;
  readonly warnings: readonly string[];
  readonly virtualAlertsByRule: Record<string, number>;
  readonly virtualAlertsTotal: number;
  readonly delta: {
    readonly summary: string;
    readonly alertsRaised: readonly unknown[];
    readonly alertsCleared: readonly unknown[];
    readonly cyclesAdded: readonly unknown[];
    readonly cyclesRemoved: readonly unknown[];
  };
  readonly annotations: Record<string, unknown>;
  readonly context: Record<string, unknown>;
  readonly delivery: Record<string, unknown>;
  readonly evaluation?: unknown;
  readonly alertsRaised?: readonly string[];
  readonly pushedTo?: readonly string[];
  readonly activeProposalId?: string;
}

async function captureStdout(run: () => Promise<number>): Promise<{ readonly code: number; readonly text: string }> {
  const chunks: string[] = [];
  const original = process.stdout.write;
  const stub = ((chunk: unknown): boolean => {
    chunks.push(String(chunk));
    return true;
  }) as unknown as typeof process.stdout.write;
  process.stdout.write = stub;
  try {
    const code = await run();
    return { code, text: chunks.join('') };
  } finally {
    process.stdout.write = original;
  }
}

function countByRule(alerts: readonly { readonly rule: string }[]): Record<string, number> {
  const counts: Record<string, number> = {};
  for (const rule of [...new Set(alerts.map((alert) => alert.rule))].sort()) {
    counts[rule] = alerts.filter((alert) => alert.rule === rule).length;
  }
  return counts;
}

function expectSummaryMatchesFull(summary: SummaryPayload, full: FullCliPayload): void {
  const evaluation = full.evaluation;
  expect(summary.id).toBe(summary.proposal.id);
  expect(summary.title).toBe(full.proposal.title);
  expect(summary.ops).toEqual(full.proposal.ops);
  expect(summary.proposal.ops).toEqual(full.proposal.ops);
  expect(summary.progress['proposalId']).toBe(summary.id);
  const summaryProgress = { ...summary.progress };
  const fullProgress = { ...full.progress };
  delete summaryProgress['proposalId'];
  delete fullProgress['proposalId'];
  expect(summaryProgress).toEqual(fullProgress);
  expect(summary.warnings).toEqual(evaluation.warnings);
  expect(summary.virtualAlertsByRule).toEqual(countByRule(evaluation.virtualAlerts));
  expect(summary.virtualAlertsTotal).toBe(evaluation.virtualAlerts.length);
  expect(summary.delta).toEqual({
    summary: evaluation.delta.summary,
    alertsRaised: evaluation.delta.alertsRaised,
    alertsCleared: evaluation.delta.alertsCleared,
    cyclesAdded: evaluation.delta.cyclesAdded,
    cyclesRemoved: evaluation.delta.cyclesRemoved,
  });
  expect(summary.annotations).toEqual(evaluation.annotations);
  expect(summary.context).toEqual(full.context);
  expect(summary.delivery).toEqual(full.delivery);
  expect(summary.evaluation).toBeUndefined();
}

describe('propose / propose_changes summary-first 大 fixture 回归', () => {
  it('默认 CLI JSON 与 MCP 响应 ≤10KB、无 raw；摘要与 full 数值一致且 full 可取回旧结构', async () => {
    const root = mkdtempSync(join(tmpdir(), 'scada-propose-summary-fixture-'));
    const stateDir = mkdtempSync(join(tmpdir(), 'scada-propose-summary-state-'));
    const previousState = process.env['CODE_SCADA_STATE_DIR'];
    process.env['CODE_SCADA_STATE_DIR'] = stateDir;
    try {
      writeFileSync(
        join(root, 'scada.yaml'),
        "layers:\n  ui: ['src/ui']\n  core: ['src/core']\nrules:\n  forbidden:\n    - { from: ui, to: [core] }\n",
      );
      const paths: string[] = [];
      for (const area of ['ui', 'core'] as const) {
        for (let i = 0; i < 24; i += 1) {
          const group = `g${i % 4}`;
          const dir = join(root, 'src', area, group);
          mkdirSync(dir, { recursive: true });
          const path = `src/${area}/${group}/${area === 'ui' ? `u${i}` : `c${i}`}.ts`;
          const file = area === 'ui' ? `u${i}.ts` : `c${i}.ts`;
          const stem = `${area}_${i}`;
          let source = '';
          for (let j = 0; j < 12; j += 1) {
            source += `export const ${stem}_${j} = ${j};\nexport function ${stem}_fn${j}(x: number): number { return x + ${j}; }\n`;
          }
          writeFileSync(join(dir, file), source);
          paths.push(path);
        }
      }
      // 让 virtualAlertsByRule 有非空、可比较的规则计数（纯 modifyFiles 仍是零结构异变）。
      const u0 = join(root, 'src/ui/g0/u0.ts');
      writeFileSync(
        u0,
        `import { core_0_0 } from '../../core/g0/c0';\nexport const crossLayerUse = core_0_0;\n${readFileSync(u0, 'utf8')}`,
      );
      const proposal = {
        id: 'p-summary-cli',
        title: '大 fixture 摘要预算',
        ops: {
          modifyFiles: paths
            .filter((path) => path.startsWith('src/ui/'))
            .slice(0, 5)
            .map((path) => ({ path, note: 'summary 预算校验' })),
        },
      };
      const proposalFile = join(root, 'proposal.json');
      writeFileSync(proposalFile, JSON.stringify(proposal));

      const cliDefault = await captureStdout(() =>
        main(['propose', '--file', proposalFile, '--root', root, '--json'], quiet),
      );
      expect(cliDefault.code).toBe(0);
      expect(Buffer.byteLength(cliDefault.text, 'utf8')).toBeLessThanOrEqual(10_000);

      const fullResult = await captureStdout(() =>
        main(['propose', '--file', proposalFile, '--root', root, '--json', '--include-raw'], quiet),
      );
      expect(fullResult.code).toBe(0);
      expect(Buffer.byteLength(fullResult.text, 'utf8')).toBeGreaterThan(50_000);
      const full = JSON.parse(fullResult.text) as FullCliPayload;
      const cliSummary = JSON.parse(cliDefault.text) as SummaryPayload;
      expect(cliDefault.text).not.toContain('"virtualSnapshot"');
      expect(cliDefault.text).not.toContain('"virtualProjection"');
      expect(cliDefault.text).not.toContain('"evaluation"');
      expect(cliDefault.text).not.toContain('"overlay"');
      expect(full.evaluation.virtualSnapshot.files.length).toBe(48);
      expect(full.evaluation.virtualProjection.names.length).toBeGreaterThan(0);
      expect(full.evaluation.virtualAlerts.some((alert) => alert.rule === 'crossLayerForbidden')).toBe(true);
      expect(cliSummary.id).toBe(full.proposal.id);
      expect(cliSummary.proposal.id).toBe('p-summary-cli');
      expectSummaryMatchesFull(cliSummary, full);

      const runtime = WorkspaceRuntime.create({ root, logger: silentLogger });
      {
        const callMcp = async (
          args: Record<string, unknown>,
        ): Promise<{ readonly payload: SummaryPayload; readonly text: string }> => {
          const response = await handleMcpRequest(
            { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'propose_changes', arguments: args } },
            runtime,
          );
          const result = response?.['result'] as { content?: { text?: string }[] } | undefined;
          const text = result?.content?.[0]?.text ?? '';
          return { payload: JSON.parse(text) as SummaryPayload, text };
        };
        const baseArgs = { title: proposal.title, ops: proposal.ops, activate: false };
        const mcpDefault = await callMcp({ ...baseArgs, id: 'p-summary-mcp' });
        expect(Buffer.byteLength(mcpDefault.text, 'utf8')).toBeLessThanOrEqual(10_000);
        expect(mcpDefault.text).not.toContain('"virtualSnapshot"');
        expect(mcpDefault.text).not.toContain('"virtualProjection"');
        expect(mcpDefault.text).not.toContain('"evaluation"');
        expect(mcpDefault.text).not.toContain('"overlay"');
        expect(mcpDefault.payload.pushedTo).toEqual([]);
        expect(mcpDefault.payload.activeProposalId).toBe('p-summary-mcp');
        expectSummaryMatchesFull(mcpDefault.payload, full);

        const mcpFull = await callMcp({ ...baseArgs, id: 'p-summary-mcp', includeRaw: true });
        expect(Buffer.byteLength(mcpFull.text, 'utf8')).toBeGreaterThan(50_000);
        const raw = mcpFull.payload as unknown as {
          readonly proposal: { readonly id: string };
          readonly evaluation: FullCliPayload['evaluation'];
          readonly progress: Record<string, unknown>;
          readonly context: Record<string, unknown>;
          readonly delivery: Record<string, unknown>;
        };
        expect(raw.proposal.id).toBe('p-summary-mcp');
        expect(raw.evaluation.virtualSnapshot.files.length).toBe(48);
        expect(raw.evaluation.virtualProjection.names.length).toBeGreaterThan(0);
        expect(raw.evaluation.overlay).toBeDefined();
        expect(raw.evaluation.virtualAlerts).toEqual(full.evaluation.virtualAlerts);
        expect(raw.evaluation.annotations).toEqual(full.evaluation.annotations);
        expect(raw.progress['proposalId']).toBe('p-summary-mcp');
        const rawProgress = { ...raw.progress };
        const fullProgress = { ...full.progress };
        delete rawProgress['proposalId'];
        delete fullProgress['proposalId'];
        expect(rawProgress).toEqual(fullProgress);
        expect(raw.context).toEqual(full.context);
        expect(raw.delivery).toEqual(full.delivery);

        const listed = await handleMcpRequest({ jsonrpc: '2.0', id: 2, method: 'tools/list' }, runtime);
        const tools = (listed?.['result'] as { tools: { name: string; description: string; inputSchema: { properties: Record<string, { type?: string }> } }[] }).tools;
        const tool = tools.find((item) => item.name === 'propose_changes');
        expect(tool?.description).toContain('includeRaw');
        expect(tool?.description).toContain('summary-first');
        expect(tool?.inputSchema.properties['includeRaw']?.type).toBe('boolean');
      }
    } finally {
      if (previousState === undefined) delete process.env['CODE_SCADA_STATE_DIR'];
      else process.env['CODE_SCADA_STATE_DIR'] = previousState;
      for (const dir of [root, stateDir]) rmSync(dir, { recursive: true, force: true });
    }
  }, 30_000);
});
