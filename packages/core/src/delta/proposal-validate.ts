/**
 * 拟修改方案的输入校验：任意 `unknown` → `ArchitectureProposal`。
 *
 * 为什么把校验单独一层：HTTP / CLI / MCP 三个入口收到的都是"外部 JSON"，
 * 结构、路径、声明种类、未知字段**必须同一套判据**。宿主只负责把 `ProposalError`
 * 翻成 400 / 退出码 2，不重复实现校验规则。
 *
 * 路径统一走 `toPosixRelPath`：绝对路径、盘符、`..` 逃逸在这里被拦下，
 * 后面 `applyProposal` 就可以假定"所有路径都是仓库内相对 POSIX 路径"。
 */

import { toPosixRelPath } from '../model/canonical.js';
import { ProposalError } from '../model/proposal.js';
import type {
  ArchitectureProposal,
  ProposalDeclInput,
  ProposalEdgeAdd,
  ProposalEdgeRemove,
  ProposalFileAdd,
  ProposalFileModify,
  ProposalFileMove,
  ProposalOps,
} from '../model/proposal.js';
import type { DeclKind, TargetKind } from '../model/types.js';

const DECL_KINDS: readonly DeclKind[] = ['const', 'function', 'class', 'interface', 'type'];

const OPS_KEYS = [
  'addFiles',
  'removeFiles',
  'moveFiles',
  'modifyFiles',
  'addEdges',
  'removeEdges',
] as const;

const PROPOSAL_KEYS = ['id', 'title', 'actor', 'summary', 'createdAt', 'updatedAt', 'ops'] as const;

function asRecord(value: unknown, what: string): Record<string, unknown> {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) {
    throw new ProposalError(`${what} 必须是对象`);
  }
  return value as Record<string, unknown>;
}

/** 拒绝未知字段：`op` 写成 `ops`、`addFile` 写成 `addFiles` 这类手误必须当场报出来。 */
function assertKnownKeys(
  record: Record<string, unknown>,
  allowed: readonly string[],
  what: string,
): void {
  for (const key of Object.keys(record)) {
    if (!allowed.includes(key)) {
      throw new ProposalError(`${what} 出现未知字段 ${key}（可用：${allowed.join(' / ')}）`);
    }
  }
}

function asString(value: unknown, what: string): string {
  if (typeof value !== 'string') throw new ProposalError(`${what} 必须是字符串`);
  const text = value.trim();
  if (text === '') throw new ProposalError(`${what} 不能为空`);
  return text;
}

function optString(value: unknown, what: string): string | undefined {
  return value === undefined ? undefined : asString(value, what);
}

function optBool(value: unknown, what: string): boolean | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'boolean') throw new ProposalError(`${what} 必须是布尔值`);
  return value;
}

function optInt(value: unknown, what: string): number | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'number' || !Number.isInteger(value)) {
    throw new ProposalError(`${what} 必须是整数`);
  }
  return value;
}

function asArray(value: unknown, what: string): readonly unknown[] {
  if (!Array.isArray(value)) throw new ProposalError(`${what} 必须是数组`);
  return value;
}

function optArray(value: unknown, what: string): readonly unknown[] {
  return value === undefined ? [] : asArray(value, what);
}

function pathOf(value: unknown, what: string): string {
  const text = asString(value, what);
  try {
    return toPosixRelPath(text);
  } catch {
    throw new ProposalError(`${what} 不是合法的仓库相对路径：${text}`);
  }
}

function declKindOf(value: unknown, what: string): DeclKind {
  if (typeof value !== 'string' || !DECL_KINDS.includes(value as DeclKind)) {
    throw new ProposalError(`${what} 必须是 ${DECL_KINDS.join(' / ')} 之一`);
  }
  return value as DeclKind;
}

function declOf(raw: unknown, what: string): ProposalDeclInput {
  const record = asRecord(raw, what);
  assertKnownKeys(record, ['kind', 'name', 'exported'], what);
  const exported = optBool(record['exported'], `${what}.exported`);
  return {
    kind: declKindOf(record['kind'], `${what}.kind`),
    name: asString(record['name'], `${what}.name`),
    ...(exported === undefined ? {} : { exported }),
  };
}

function declList(value: unknown, what: string): readonly ProposalDeclInput[] {
  return optArray(value, what).map((item, index) => declOf(item, `${what}[${index}]`));
}

function addFileOf(raw: unknown, what: string): ProposalFileAdd {
  const record = asRecord(raw, what);
  assertKnownKeys(record, ['path', 'decls', 'loc', 'note'], what);
  const decls = declList(record['decls'], `${what}.decls`);
  const loc = optInt(record['loc'], `${what}.loc`);
  const note = optString(record['note'], `${what}.note`);
  return {
    path: pathOf(record['path'], `${what}.path`),
    ...(decls.length === 0 ? {} : { decls }),
    ...(loc === undefined ? {} : { loc }),
    ...(note === undefined ? {} : { note }),
  };
}

function moveFileOf(raw: unknown, what: string): ProposalFileMove {
  const record = asRecord(raw, what);
  assertKnownKeys(record, ['from', 'to', 'note'], what);
  const note = optString(record['note'], `${what}.note`);
  return {
    from: pathOf(record['from'], `${what}.from`),
    to: pathOf(record['to'], `${what}.to`),
    ...(note === undefined ? {} : { note }),
  };
}

function modifyFileOf(raw: unknown, what: string): ProposalFileModify {
  const record = asRecord(raw, what);
  assertKnownKeys(record, ['path', 'addDecls', 'removeDecls', 'locDelta', 'note'], what);
  const addDecls = declList(record['addDecls'], `${what}.addDecls`);
  const removeDecls = optArray(record['removeDecls'], `${what}.removeDecls`).map((item, index) =>
    asString(item, `${what}.removeDecls[${index}]`),
  );
  const locDelta = optInt(record['locDelta'], `${what}.locDelta`);
  const note = optString(record['note'], `${what}.note`);
  return {
    path: pathOf(record['path'], `${what}.path`),
    ...(addDecls.length === 0 ? {} : { addDecls }),
    ...(removeDecls.length === 0 ? {} : { removeDecls }),
    ...(locDelta === undefined ? {} : { locDelta }),
    ...(note === undefined ? {} : { note }),
  };
}

function addEdgeOf(raw: unknown, what: string): ProposalEdgeAdd {
  const record = asRecord(raw, what);
  assertKnownKeys(record, ['from', 'to', 'typeOnly', 'deferred', 'targetKind', 'note'], what);
  const typeOnly = optBool(record['typeOnly'], `${what}.typeOnly`);
  const deferred = optBool(record['deferred'], `${what}.deferred`);
  const note = optString(record['note'], `${what}.note`);
  const rawTarget = record['targetKind'];
  if (rawTarget !== undefined && rawTarget !== 'internal' && rawTarget !== 'external') {
    throw new ProposalError(`${what}.targetKind 必须是 internal 或 external`);
  }
  return {
    from: pathOf(record['from'], `${what}.from`),
    to: pathOf(record['to'], `${what}.to`),
    ...(typeOnly === undefined ? {} : { typeOnly }),
    ...(deferred === undefined ? {} : { deferred }),
    ...(rawTarget === undefined ? {} : { targetKind: rawTarget as TargetKind }),
    ...(note === undefined ? {} : { note }),
  };
}

function removeEdgeOf(raw: unknown, what: string): ProposalEdgeRemove {
  const record = asRecord(raw, what);
  assertKnownKeys(record, ['from', 'to', 'typeOnly'], what);
  const typeOnly = optBool(record['typeOnly'], `${what}.typeOnly`);
  return {
    from: pathOf(record['from'], `${what}.from`),
    to: pathOf(record['to'], `${what}.to`),
    ...(typeOnly === undefined ? {} : { typeOnly }),
  };
}

function opsOf(raw: unknown): ProposalOps {
  const record = asRecord(raw, 'proposal.ops');
  assertKnownKeys(record, OPS_KEYS, 'proposal.ops');

  const addFiles = optArray(record['addFiles'], 'ops.addFiles').map((item, index) =>
    addFileOf(item, `ops.addFiles[${index}]`),
  );
  const removeFiles = optArray(record['removeFiles'], 'ops.removeFiles').map((item, index) =>
    pathOf(item, `ops.removeFiles[${index}]`),
  );
  const moveFiles = optArray(record['moveFiles'], 'ops.moveFiles').map((item, index) =>
    moveFileOf(item, `ops.moveFiles[${index}]`),
  );
  const modifyFiles = optArray(record['modifyFiles'], 'ops.modifyFiles').map((item, index) =>
    modifyFileOf(item, `ops.modifyFiles[${index}]`),
  );
  const addEdges = optArray(record['addEdges'], 'ops.addEdges').map((item, index) =>
    addEdgeOf(item, `ops.addEdges[${index}]`),
  );
  const removeEdges = optArray(record['removeEdges'], 'ops.removeEdges').map((item, index) =>
    removeEdgeOf(item, `ops.removeEdges[${index}]`),
  );

  const total =
    addFiles.length +
    removeFiles.length +
    moveFiles.length +
    modifyFiles.length +
    addEdges.length +
    removeEdges.length;
  if (total === 0) throw new ProposalError('proposal.ops 至少需要一条操作（空方案没有预演意义）');

  return {
    ...(addFiles.length === 0 ? {} : { addFiles }),
    ...(removeFiles.length === 0 ? {} : { removeFiles }),
    ...(moveFiles.length === 0 ? {} : { moveFiles }),
    ...(modifyFiles.length === 0 ? {} : { modifyFiles }),
    ...(addEdges.length === 0 ? {} : { addEdges }),
    ...(removeEdges.length === 0 ? {} : { removeEdges }),
  };
}

/** 纯 JS 的 32 位 FNV-1a：id 派生用它，避免为一行哈希引入 `node:crypto`。 */
function hash32(text: string): string {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash.toString(16).padStart(8, '0');
}

/** 严格校验任意输入 → `ArchitectureProposal`；任何结构/路径/种类问题抛 `ProposalError`。 */
export function validateProposalInput(raw: unknown): ArchitectureProposal {
  const record = asRecord(raw, 'proposal');
  assertKnownKeys(record, PROPOSAL_KEYS, 'proposal');

  const title = asString(record['title'], 'proposal.title');
  const explicitId = record['id'];
  const id = explicitId === undefined ? `p-${hash32(title)}` : asString(explicitId, 'proposal.id');
  const actor = optString(record['actor'], 'proposal.actor');
  const summary = optString(record['summary'], 'proposal.summary');
  const createdAt = optString(record['createdAt'], 'proposal.createdAt');
  const updatedAt = optString(record['updatedAt'], 'proposal.updatedAt');
  const ops = opsOf(record['ops']);

  return {
    id,
    title,
    ...(actor === undefined ? {} : { actor }),
    ...(summary === undefined ? {} : { summary }),
    ...(createdAt === undefined ? {} : { createdAt }),
    ...(updatedAt === undefined ? {} : { updatedAt }),
    ops,
  };
}
