/**
 * 身份键（identity key）的唯一真相。
 *
 * 这四个函数原本分散在 `alert.ts` 与 `diff.ts` 里，导致 `delta` 必须 import `analyze`
 * ——那是一条纯为了复用 8 行字符串拼接而产生的横连。把它们下沉到 `model/` 后：
 *
 * - `alert` 只定义"什么算告警"，`delta` 只算"告警集合怎么变"，两者互不认识；
 * - 键的语义只有一处定义，不会出现"改了一边忘了另一边"的悄悄漂移。
 *
 * 所有键都**只由稳定字段构成**（不含行号、不含动态文本），理由见各自注释。
 */

import type { Alert, CycleChange, SnapshotEdge, TopLevelDecl } from './types.js';
/**
 * 声明身份：`(kind, name)`。
 *
 * **不含行号**：顶部插一行注释就会让所有声明行号 +1，若行号进身份键，
 * 一次无关改动会刷出一整批假的"删除 + 新增"。
 */
export function declKey(decl: TopLevelDecl): string {
  return `${decl.kind}|${decl.name}`;
}

/**
 * 边身份：`(from, to, type, typeOnly)`。
 *
 * 同样**不含行号**，理由同上。
 */
export function edgeKey(edge: SnapshotEdge): string {
  return `${edge.from}|${edge.to}|${edge.type}|${edge.typeOnly ? '1' : '0'}`;
}

/**
 * 告警身份：`(rule, severity, from, to, members, declKind, declName)`。
 *
 * 刻意排除 `line`（会随无关改动漂移）与 `message`（`largeFile` 的文本带行数、
 * `fileKind` 的文本带声明名）。于是 `largeFile` 退化为 `(rule, from)`，
 * `fileKind` 靠 `(declKind, declName)` 定位到具体声明。
 */
export function alertKey(alert: Alert): string {
  return [
    alert.rule,
    alert.severity,
    alert.from,
    alert.to ?? '',
    (alert.members ?? []).join(','),
    alert.declKind ?? '',
    alert.declName ?? '',
  ].join('\u0000');
}

/** 环身份：`(scope, members)`。 */
export function cycleKey(cycle: CycleChange): string {
  return `${cycle.scope}\u0000${cycle.members.join('\u0000')}`;
}
