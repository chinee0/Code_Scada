/**
 * AlertEngine —— 纯告警评估。
 *
 * **零门禁**（红线 2）：本模块只产出 `Alert[]`，不产出退出码、不抛业务异常、
 * 不决定谁该被拦住。调用方愿意怎么显示都行，但"让构建失败"不在本模块能力范围内。
 *
 * 六条判定口径（SPEC §3.1，逐条在下面落成注释）：
 * 1. 同层默认允许；
 * 2. `targetKind === 'external'` 不触发跨层告警；
 * 3. 未命中任何层的内部文件归 `_unlayered`，按配置静默或提示；
 * 4. `typeOnly: true` 默认不触发跨层红灯（`typeOnlyCrossLayer` 可开）；
 * 5. `noCycles` 只查文件级**运行时** imports 与**层间**循环；
 * 6. `fileKinds` 只看 `topLevelDecls`，不重读源码。
 *
 * 额外一条自加的口径（顺带把"零误报"落地）：`confidence: 'maybe'` 的边一律不判。
 */

import { compareStrings } from '../model/canonical.js';
import { resolveConfig } from '../model/config.js';
import { detectCycles } from './cycles.js';
import type { RuntimeEdge } from './cycles.js';
import { UNLAYERED } from './projector.js';
import type {
  Alert,
  AlertRule,
  AlertSeverity,
  DeclKind,
  LayerProjection,
  ResolvedConfig,
  Snapshot,
} from '../model/types.js';

export interface AlertInput {
  readonly snapshot: Snapshot;
  readonly projection: LayerProjection;
  /** 缺省 = 零配置（只开稳态观测，不产生任何跨层红灯）。 */
  readonly config?: ResolvedConfig | null;
}

function severityRank(severity: AlertSeverity): number {
  return severity === 'red' ? 0 : 1;
}

function compareAlerts(a: Alert, b: Alert): number {
  return (
    compareStrings(a.rule, b.rule) ||
    severityRank(a.severity) - severityRank(b.severity) ||
    compareStrings(a.from, b.from) ||
    compareStrings(a.to ?? '', b.to ?? '') ||
    (a.line ?? -1) - (b.line ?? -1) ||
    compareStrings(a.message, b.message)
  );
}

/* ------------------------------------------------------------------ */
/* fileKinds 的简易 glob                                               */
/* ------------------------------------------------------------------ */

const REGEX_SPECIALS = /[.*+?^${}()|[\]\\]/g;

function globToRegExp(pattern: string): RegExp {
  let source = '';
  for (const char of pattern) {
    if (char === '*') source += '.*';
    else if (char === '?') source += '.';
    else source += char.replace(REGEX_SPECIALS, '\\$&');
  }
  return new RegExp(`^${source}$`);
}

function basename(path: string): string {
  const index = path.lastIndexOf('/');
  return index === -1 ? path : path.slice(index + 1);
}

/* ------------------------------------------------------------------ */
/* 主流程                                                              */
/* ------------------------------------------------------------------ */

export function evaluateAlerts(input: AlertInput): Alert[] {
  const { snapshot, projection } = input;
  const config = input.config ?? resolveConfig(null);
  const fileLayer = projection.fileLayer;
  const alerts: Alert[] = [];

  /* ---- ①②③④ 跨层 ---- */
  for (const edge of snapshot.edges) {
    if (edge.type !== 'imports') continue;
    if (edge.targetKind !== 'internal') continue; // ② node_modules 不参与
    if (edge.confidence !== 'certain') continue; // maybe 边不判红
    if (edge.typeOnly && !config.typeOnlyCrossLayer) continue; // ④ 默认放过 type-only
    const layerFrom = fileLayer[edge.from];
    const layerTo = fileLayer[edge.to];
    if (layerFrom === undefined || layerTo === undefined) continue;
    if (layerFrom === layerTo) continue; // ① 同层默认允许

    if (layerFrom === UNLAYERED || layerTo === UNLAYERED) {
      // ③ 归入 _unlayered 的边不套用层规矩：一边没有层，谈"跨层"没有意义。
      if (config.unlayered === 'notice') {
        alerts.push({
          rule: 'unlayeredEdge',
          severity: 'amber',
          from: edge.from,
          to: edge.to,
          line: edge.line,
          layerFrom,
          layerTo,
          message: `依赖进出未归层文件（${layerFrom === UNLAYERED ? edge.from : edge.to}）`,
        });
      }
      continue;
    }

    const forbidden = config.forbidden.find(
      (rule) => rule.from === layerFrom && rule.to.includes(layerTo),
    );
    if (forbidden !== undefined) {
      const base = `${layerFrom} 不得依赖 ${layerTo}`;
      alerts.push({
        rule: 'crossLayerForbidden',
        severity: 'red',
        from: edge.from,
        to: edge.to,
        line: edge.line,
        layerFrom,
        layerTo,
        // 配置里的 reason 常常就是这句话本身。原样拼会得到
        // "ui 不得依赖 session：ui 不得依赖 session"，看起来像 bug。
        message:
          forbidden.reason === null || forbidden.reason === base
            ? base
            : `${base}：${forbidden.reason}`,
      });
      continue;
    }

    if (config.allowed !== null) {
      const entry = config.allowed.find((rule) => rule.from === layerFrom);
      if (entry === undefined || !entry.to.includes(layerTo)) {
        alerts.push({
          rule: 'crossLayerNotAllowed',
          severity: 'red',
          from: edge.from,
          to: edge.to,
          line: edge.line,
          layerFrom,
          layerTo,
          message: `${layerFrom} → ${layerTo} 未在 allowed 中声明`,
        });
      }
    }
  }

  /* ---- ⑤ 环 ---- */
  if (config.noCycles) {
    const runtimeEdges: RuntimeEdge[] = snapshot.edges
      .filter(
        (edge) =>
          edge.type === 'imports' &&
          edge.targetKind === 'internal' &&
          edge.confidence === 'certain' &&
          !edge.typeOnly,
      )
      .map((edge) => ({ from: edge.from, to: edge.to, line: edge.line }));

    // 环的识别与告警措辞分家：Tarjan 在 cycles.ts，措辞留在这里。
    const detected = detectCycles({
      nodes: snapshot.files.map((file) => file.path),
      runtimeEdges,
      layerNames: projection.names,
      layerOf: (path) => fileLayer[path] ?? null,
    });

    for (const cycle of detected) {
      const message =
        cycle.scope === 'layer'
          ? `层间循环依赖：${cycle.members.join(' → ')} → ${cycle.from}`
          : cycle.members.length === 1
            ? `运行时自引用循环：${cycle.from} → ${cycle.from}`
            : `运行时循环依赖：${cycle.members.join(' → ')} → ${cycle.from}`;
      alerts.push({
        rule: cycle.scope === 'file' ? 'fileCycle' : 'layerCycle',
        severity: 'red',
        from: cycle.from,
        to: cycle.to,
        line: cycle.line,
        layerFrom: cycle.layerFrom,
        layerTo: cycle.layerTo,
        message,
        members: cycle.members,
      });
    }
  }

  /* ---- ⑥ fileKinds：只看 topLevelDecls ---- */
  if (config.fileKinds.length > 0) {
    for (const file of snapshot.files) {
      const name = basename(file.path);
      for (const rule of config.fileKinds) {
        const matcher = globToRegExp(rule.pattern);
        const target = rule.pattern.includes('/') ? file.path : name;
        if (!matcher.test(target)) continue;

        for (const decl of file.topLevelDecls) {
          const kind: DeclKind = decl.kind;
          if (rule.forbid.includes(kind)) {
            alerts.push({
              rule: 'fileKind',
              severity: 'red',
              from: file.path,
              to: null,
              line: decl.line,
              layerFrom: fileLayer[file.path] ?? null,
              layerTo: null,
              message: `${name} 禁止声明 ${kind}（${decl.name}）`,
              declKind: kind,
              declName: decl.name,
            });
            continue;
          }
          if (rule.allow !== null && !rule.allow.includes(kind)) {
            alerts.push({
              rule: 'fileKind',
              severity: 'amber',
              from: file.path,
              to: null,
              line: decl.line,
              layerFrom: fileLayer[file.path] ?? null,
              layerTo: null,
              message: `${name} 只允许 ${rule.allow.join('/')}，但出现 ${kind}（${decl.name}）`,
              declKind: kind,
              declName: decl.name,
            });
          }
        }
      }
    }
  }

  /* ---- 稳态观测：大文件 ---- */
  if (config.steadyState.enabled) {
    for (const file of snapshot.files) {
      if (file.loc < config.steadyState.largeFileLoc) continue;
      alerts.push({
        rule: 'largeFile',
        severity: 'amber',
        from: file.path,
        to: null,
        line: null,
        layerFrom: fileLayer[file.path] ?? null,
        layerTo: null,
        message: `文件 ${file.loc} 行，超过阈值 ${config.steadyState.largeFileLoc}`,
      });
    }
  }

  return alerts.sort(compareAlerts);
}

/** 便捷：按严重度过滤。UI 首屏只需要红灯。 */
export function redAlerts(alerts: readonly Alert[]): readonly Alert[] {
  return alerts.filter((alert) => alert.severity === 'red');
}

/** 便捷：按规则过滤。 */
export function alertsOfRule(alerts: readonly Alert[], rule: AlertRule): readonly Alert[] {
  return alerts.filter((alert) => alert.rule === rule);
}
