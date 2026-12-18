/**
 * 配置补全与校验。
 *
 * 边界（SPEC §3.1 + 用户 Step 1 契约 #1）：core **不读盘、不解析 YAML**。
 * `scada.yaml` → 对象的解析在 `packages/cli`（Step 2）完成，这里只吃已解析的普通对象。
 * 这样 `git show` 取出的历史 `scada.yaml` 也能走同一条路径，不必落盘。
 */

import type {
  DeclKind,
  ResolvedDisplayConfig,
  ResolvedConfig,
  ScadaConfigInput,
} from './types.js';

/** 配置结构非法时抛出。带上字段路径，便于 CLI 直接打印给用户。 */
export class ConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConfigError';
  }
}

const DECL_KINDS: readonly DeclKind[] = ['const', 'function', 'class', 'interface', 'type'];

function isDeclKind(value: unknown): value is DeclKind {
  return typeof value === 'string' && DECL_KINDS.includes(value as DeclKind);
}

function asStringArray(value: unknown, where: string): readonly string[] {
  if (!Array.isArray(value) || value.some((item) => typeof item !== 'string')) {
    throw new ConfigError(`${where} 必须是字符串数组`);
  }
  return value as readonly string[];
}

function normalizeDisplayPath(value: unknown, where: string): string {
  if (typeof value !== 'string') throw new ConfigError(`${where} 必须是字符串路径`);
  const posix = value
    .trim()
    .replace(/\\/g, '/')
    .replace(/^\.\/+/, '')
    .replace(/\/+/g, '/')
    .replace(/\/+$/g, '');
  if (posix === '' || posix.startsWith('/') || /^[A-Za-z]:\//.test(posix)) {
    throw new ConfigError(`${where} 必须是非空的仓库相对目录路径`);
  }
  if (posix.split('/').some((segment) => segment === '' || segment === '.' || segment === '..')) {
    throw new ConfigError(`${where} 不得包含空段、. 或 ..：${value}`);
  }
  return posix;
}

/** 解析可选 `display.groups`（独立展示分组；缺省/null/空组=null → 自动目录树）。 */
function resolveDisplay(raw: unknown): ResolvedDisplayConfig | null {
  if (raw === undefined || raw === null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new ConfigError('display 必须是 { groups: [...] } 对象');
  }
  const rawGroups = (raw as Record<string, unknown>)['groups'];
  if (rawGroups === undefined || rawGroups === null) return null;
  if (!Array.isArray(rawGroups)) throw new ConfigError('display.groups 必须是数组');
  if (rawGroups.length === 0) return null;

  const pathOwners = new Map<string, string>();
  const groups = rawGroups.map((entry, index) => {
    const where = `display.groups[${index}]`;
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      throw new ConfigError(`${where} 必须是对象`);
    }
    const record = entry as Record<string, unknown>;
    const name = typeof record['name'] === 'string' ? record['name'].trim() : '';
    if (name === '') throw new ConfigError(`${where}.name 必须是非空字符串`);
    const rawParent = record['parent'];
    if (rawParent !== undefined && rawParent !== null && typeof rawParent !== 'string') {
      throw new ConfigError(`${where}.parent 必须是字符串或 null`);
    }
    const parent = typeof rawParent === 'string' && rawParent.trim() !== '' ? rawParent.trim() : null;
    const rawPaths = record['paths'];
    if (rawPaths !== undefined && rawPaths !== null && !Array.isArray(rawPaths)) {
      throw new ConfigError(`${where}.paths 必须是目录前缀字符串数组`);
    }
    const paths: string[] = [];
    for (const item of (rawPaths as readonly unknown[] | undefined) ?? []) {
      const path = normalizeDisplayPath(item, `${where}.paths`);
      const owner = pathOwners.get(path);
      if (owner !== undefined) {
        throw new ConfigError(`${where}.paths 前缀 ${path} 与展示组 ${owner} 重复`);
      }
      pathOwners.set(path, name);
      paths.push(path);
    }
    return { name, parent, paths: paths.sort() };
  });
  const byName = new Map<string, ResolvedDisplayConfig['groups'][number]>();
  for (const group of groups) {
    if (byName.has(group.name)) throw new ConfigError(`display.groups 的 name 重复：${group.name}`);
    byName.set(group.name, group);
  }
  for (const group of groups) {
    if (group.parent === null) continue;
    if (!byName.has(group.parent)) {
      throw new ConfigError(`display.groups.${group.name}.parent 引用未知组：${group.parent}`);
    }
    const seen = new Set<string>([group.name]);
    let current: string | null = group.parent;
    while (current !== null) {
      if (seen.has(current)) throw new ConfigError(`display.groups 存在父子环：${group.name}`);
      seen.add(current);
      current = byName.get(current)?.parent ?? null;
    }
  }
  return { groups: groups.sort((left, right) => (left.name < right.name ? -1 : left.name > right.name ? 1 : 0)) };
}

/**
 * 补默认值。
 *
 * 零配置（`input` 缺省）时的语义刻意与 SPEC §2.3 一致：
 * **不设分层、不设白名单、不设禁区**，只开内置稳态观测（运行时环 + 大文件）。
 * 也就是说零配置永不产生跨层红灯——因为根本没有"层规矩"可违反。
 */
export function resolveConfig(input?: ScadaConfigInput | null): ResolvedConfig {
  if (input === null || input === undefined) {
    return {
      layers: null,
      display: null,
      allowed: null,
      forbidden: [],
      noCycles: true,
      deferredCycles: false,
      fileKinds: [],
      typeOnlyCrossLayer: false,
      unlayered: 'notice',
      steadyState: { enabled: true, largeFileLoc: 400, largeFileLocByLayer: {} },
    };
  }
  if (typeof input !== 'object') {
    throw new ConfigError('配置必须是对象');
  }

  let layers: Readonly<Record<string, readonly string[]>> | null = null;
  if (input.layers !== undefined) {
    if (typeof input.layers !== 'object' || input.layers === null) {
      throw new ConfigError('layers 必须是 { 层名: [前缀...] } 对象');
    }
    const normalized: Record<string, readonly string[]> = {};
    for (const [name, prefixes] of Object.entries(input.layers)) {
      if (name.trim() === '') throw new ConfigError('layers 的层名不得为空');
      normalized[name] = asStringArray(prefixes, `layers.${name}`);
    }
    layers = normalized;
  }
  const display = resolveDisplay(input.display);

  const rules = input.rules ?? {};
  if (typeof rules !== 'object' || rules === null) {
    throw new ConfigError('rules 必须是对象');
  }

  let allowed: ResolvedConfig['allowed'] = null;
  if (rules.allowed !== undefined) {
    if (!Array.isArray(rules.allowed)) throw new ConfigError('rules.allowed 必须是数组');
    allowed = rules.allowed.map((entry, index) => {
      if (typeof entry !== 'object' || entry === null) {
        throw new ConfigError(`rules.allowed[${index}] 必须是对象`);
      }
      if (typeof entry.from !== 'string') {
        throw new ConfigError(`rules.allowed[${index}].from 必须是字符串`);
      }
      return { from: entry.from, to: asStringArray(entry.to, `rules.allowed[${index}].to`) };
    });
  }

  const forbidden: ResolvedConfig['forbidden'][number][] = [];
  if (rules.forbidden !== undefined) {
    if (!Array.isArray(rules.forbidden)) throw new ConfigError('rules.forbidden 必须是数组');
    rules.forbidden.forEach((entry, index) => {
      if (typeof entry !== 'object' || entry === null) {
        throw new ConfigError(`rules.forbidden[${index}] 必须是对象`);
      }
      if (typeof entry.from !== 'string') {
        throw new ConfigError(`rules.forbidden[${index}].from 必须是字符串`);
      }
      forbidden.push({
        from: entry.from,
        to: asStringArray(entry.to, `rules.forbidden[${index}].to`),
        reason: typeof entry.reason === 'string' ? entry.reason : null,
      });
    });
  }

  const fileKinds: ResolvedConfig['fileKinds'][number][] = [];
  if (rules.fileKinds !== undefined) {
    if (!Array.isArray(rules.fileKinds)) throw new ConfigError('rules.fileKinds 必须是数组');
    rules.fileKinds.forEach((entry, index) => {
      const where = `rules.fileKinds[${index}]`;
      if (typeof entry !== 'object' || entry === null) {
        throw new ConfigError(`${where} 必须是对象`);
      }
      if (typeof entry.pattern !== 'string' || entry.pattern.trim() === '') {
        throw new ConfigError(`${where}.pattern 必须是非空字符串`);
      }
      const allow =
        entry.allow === undefined
          ? null
          : asStringArray(entry.allow, `${where}.allow`).map((kind) => {
              if (!isDeclKind(kind)) throw new ConfigError(`${where}.allow 含未知种类 ${kind}`);
              return kind;
            });
      const forbid =
        entry.forbid === undefined
          ? []
          : asStringArray(entry.forbid, `${where}.forbid`).map((kind) => {
              if (!isDeclKind(kind)) throw new ConfigError(`${where}.forbid 含未知种类 ${kind}`);
              return kind;
            });
      if (allow === null && forbid.length === 0) {
        throw new ConfigError(`${where} 必须至少给 allow 或 forbid 之一`);
      }
      // allow 与 forbid 语义并不互斥：`allow: [interface, type]` + `forbid: [const, function]`
      // 是完全自洽的（前者是白名单，后者是明确禁掉、并给出更清楚的灯语）。
      // **只有同一个 kind 同时出现在两边才是自相矛盾**，此时无法判定该亮红灯还是放行。
      if (allow !== null) {
        const overlap = DECL_KINDS.filter(
          (kind) => allow.includes(kind) && forbid.includes(kind),
        );
        if (overlap.length > 0) {
          throw new ConfigError(
            `${where} 的 allow 与 forbid 同时包含 ${overlap.join('/')}，无法判定放行还是禁止`,
          );
        }
      }
      fileKinds.push({ pattern: entry.pattern, allow, forbid });
    });
  }

  const unlayered = rules.unlayered ?? 'notice';
  if (unlayered !== 'silent' && unlayered !== 'notice') {
    throw new ConfigError("rules.unlayered 只能是 'silent' 或 'notice'");
  }

  const typeOnlyCrossLayer = rules.typeOnlyCrossLayer ?? false;
  if (typeof typeOnlyCrossLayer !== 'boolean') {
    throw new ConfigError('rules.typeOnlyCrossLayer 必须是布尔值');
  }
  const noCycles = rules.noCycles ?? true;
  if (typeof noCycles !== 'boolean') {
    throw new ConfigError('rules.noCycles 必须是布尔值');
  }
  const deferredCycles = rules.deferredCycles ?? false;
  if (typeof deferredCycles !== 'boolean') {
    throw new ConfigError('rules.deferredCycles 必须是布尔值');
  }

  const steady = input.steadyState ?? {};
  const largeFileLoc = steady.largeFileLoc ?? 400;
  if (typeof largeFileLoc !== 'number' || !Number.isFinite(largeFileLoc) || largeFileLoc <= 0) {
    throw new ConfigError('steadyState.largeFileLoc 必须是正数');
  }
  const steadyEnabled = steady.enabled ?? true;
  if (typeof steadyEnabled !== 'boolean') {
    throw new ConfigError('steadyState.enabled 必须是布尔值');
  }

  // 按层阈值：只允许"层名 → 正数"。写错一个键就让整份看板失真，所以这里严格校验。
  const rawByLayer = steady.largeFileLocByLayer ?? {};
  if (typeof rawByLayer !== 'object' || rawByLayer === null || Array.isArray(rawByLayer)) {
    throw new ConfigError('steadyState.largeFileLocByLayer 必须是对象');
  }
  const largeFileLocByLayer: Record<string, number> = {};
  for (const [layer, value] of Object.entries(rawByLayer as Record<string, unknown>)) {
    if (layer.trim() === '') {
      throw new ConfigError('steadyState.largeFileLocByLayer 的键不能为空');
    }
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
      throw new ConfigError(`steadyState.largeFileLocByLayer.${layer} 必须是正数`);
    }
    largeFileLocByLayer[layer] = value;
  }

  return {
    layers,
    display,
    allowed,
    forbidden,
    noCycles,
    deferredCycles,
    fileKinds,
    typeOnlyCrossLayer,
    unlayered,
    steadyState: { enabled: steadyEnabled, largeFileLoc, largeFileLocByLayer },
  };
}

/** 零配置常量，便于测试与文档引用（不可变）。 */
export const ZERO_CONFIG: ResolvedConfig = resolveConfig(null);
