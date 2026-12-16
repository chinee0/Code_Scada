/**
 * 模块说明符 → 仓库内相对路径的解析。
 *
 * 覆盖 SPEC + 用户 Step 1 契约里点名的真实场景：
 * 1. 省略扩展名（`./foo`）
 * 2. 目录 index（`./dir` → `dir/index.ts`）
 * 3. NodeNext ESM 映射（源码写 `./foo.js`，实际文件是 `foo.ts` / `foo.tsx` / `foo.d.ts`）
 * 4. tsconfig `baseUrl` 与 `paths` 别名（`@/*`）
 * 5. 解析不到时给 `confidence: 'maybe'`，绝不硬猜
 *
 * 纯函数：只吃 `fileSet: ReadonlySet<string>`，不碰文件系统。这样 Step 2 的
 * `git show` 纯内存历史解析可以直接复用——把历史版本的路径集合喂进来即可。
 */

import { compareStrings, dirnamePosix, joinPosix } from '../model/canonical.js';
import type { Confidence, PathMapping, TargetKind } from '../model/types.js';

export interface ResolveResult {
  readonly to: string;
  readonly targetKind: TargetKind;
  readonly confidence: Confidence;
}

/** 省略扩展名时的补全顺序。顺序固定即确定性。 */
const CANDIDATE_EXTS: readonly string[] = ['.ts', '.tsx', '.d.ts', '.mts', '.cts', '.js', '.jsx'];

/** 目录形式时的 index 补全顺序。 */
const INDEX_EXTS: readonly string[] = ['.ts', '.tsx', '.d.ts'];

/** 源码里写 `.js` 后缀时，实际可能是这些 TS 文件（NodeNext ESM 约定）。 */
const SCRIPT_TO_TS: Readonly<Record<string, readonly string[]>> = {
  '.js': ['.ts', '.tsx', '.d.ts'],
  '.jsx': ['.tsx', '.d.ts'],
  '.mjs': ['.mts', '.d.ts'],
  '.cjs': ['.cts', '.d.ts'],
};

/** 后缀按长度倒序，保证 `.jsx` / `.cjs` 先于 `.js` 命中。 */
const SCRIPT_SUFFIXES: readonly string[] = ['.jsx', '.mjs', '.cjs', '.js'];

interface Stem {
  readonly stem: string;
  readonly suffix: string;
}

/**
 * 把"相对 tsconfig 目录"的目标重基到"相对采样根"。
 *
 * 场景：`--root src/features/sample`，而 `tsconfig.json` 在仓库根、`@/* -> ['src/*']`。
 * `@/features/sample/core/a` 展开成 `src/features/sample/core/a`（相对 tsconfig 目录），
 * 剥掉 `src/features/sample/` 之后才是采样根里的 `core/a`。
 *
 * 不以 `stripPrefix` 开头的目标位于采样根之外：直接算外部，
 * 既不误报 `maybe`，也不会在树上连出一根不存在的线。
 */
function rebaseToRoot(
  target: string,
  stripPrefix: string | undefined,
): { readonly rel: string } | { readonly outside: true } {
  const clean = target.replace(/^\.\//, '').replace(/\/+$/, '');
  if (stripPrefix === undefined || stripPrefix === '') return { rel: clean };
  if (clean === stripPrefix) return { rel: '' };
  if (clean.startsWith(`${stripPrefix}/`)) {
    return { rel: clean.slice(stripPrefix.length + 1) };
  }
  return { outside: true };
}

function stripScriptSuffix(base: string): Stem | null {
  for (const suffix of SCRIPT_SUFFIXES) {
    if (base.endsWith(suffix)) {
      return { stem: base.slice(0, base.length - suffix.length), suffix };
    }
  }
  return null;
}

function probe(base: string, fileSet: ReadonlySet<string>): string | null {
  const clean = base.replace(/\/+$/, '');
  if (clean === '') return null;

  if (fileSet.has(clean)) return clean;

  // NodeNext：`./foo.js` → `foo.ts`
  const stem = stripScriptSuffix(clean);
  if (stem !== null) {
    for (const ext of SCRIPT_TO_TS[stem.suffix] ?? []) {
      if (fileSet.has(stem.stem + ext)) return stem.stem + ext;
    }
  }

  for (const ext of CANDIDATE_EXTS) {
    if (fileSet.has(clean + ext)) return clean + ext;
  }

  for (const ext of INDEX_EXTS) {
    if (fileSet.has(`${clean}/index${ext}`)) return `${clean}/index${ext}`;
  }

  return null;
}

/**
 * `paths` 匹配。
 *
 * 优先级固定：精确键（无 `*`）> 通配键；通配键之间按"字面前缀更长者优先"，
 * 再按码点序。这样 `@/features/*` 会先于 `@/*` 命中，符合直觉且确定。
 */
function matchPaths(
  specifier: string,
  paths: Readonly<Record<string, readonly string[]>>,
): readonly string[] | null {
  const keys = Object.keys(paths).sort((a, b) => {
    const aWild = a.includes('*');
    const bWild = b.includes('*');
    if (aWild !== bWild) return aWild ? 1 : -1;
    if (aWild) {
      const aPrefix = a.slice(0, a.indexOf('*'));
      const bPrefix = b.slice(0, b.indexOf('*'));
      const byLength = bPrefix.length - aPrefix.length;
      if (byLength !== 0) return byLength;
    }
    return compareStrings(a, b);
  });

  for (const key of keys) {
    if (!key.includes('*')) {
      if (key === specifier) return paths[key] ?? null;
      continue;
    }
    const starIndex = key.indexOf('*');
    const prefix = key.slice(0, starIndex);
    const suffix = key.slice(starIndex + 1);
    if (
      specifier.length >= prefix.length + suffix.length &&
      specifier.startsWith(prefix) &&
      specifier.endsWith(suffix)
    ) {
      const captured = specifier.slice(prefix.length, specifier.length - suffix.length);
      const targets = paths[key] ?? [];
      return targets.map((target) => target.replace('*', captured));
    }
  }
  return null;
}

/**
 * 解析一条说明符。
 *
 * 返回的 `to` 在 `confidence: 'maybe'` 时是"最可能的目标推测值"，仅供 UI 画虚线；
 * `AlertEngine` 不会基于 maybe 边亮任何红灯。
 */
export function resolveModuleSpecifier(
  specifier: string,
  importer: string,
  fileSet: ReadonlySet<string>,
  mapping: PathMapping | null,
): ResolveResult {
  const spec = specifier.trim().replace(/\\/g, '/');

  if (spec === '') {
    return { to: importer, targetKind: 'internal', confidence: 'maybe' };
  }

  // ① 相对路径
  if (spec.startsWith('./') || spec.startsWith('../') || spec === '.' || spec === '..') {
    const base = joinPosix(dirnamePosix(importer), spec);
    const hit = probe(base, fileSet);
    if (hit !== null) return { to: hit, targetKind: 'internal', confidence: 'certain' };
    return { to: base, targetKind: 'internal', confidence: 'maybe' };
  }

  // ② tsconfig paths 别名
  if (mapping !== null && Object.keys(mapping.paths).length > 0) {
    const targets = matchPaths(spec, mapping.paths);
    if (targets !== null && targets.length > 0) {
      let insideFallback: string | null = null;
      for (const target of targets) {
        const base = mapping.baseUrl === null ? joinPosix(target) : joinPosix(mapping.baseUrl, target);
        const rebased = rebaseToRoot(base, mapping.stripPrefix);
        if ('outside' in rebased) continue;
        if (insideFallback === null) insideFallback = rebased.rel;
        const hit = probe(rebased.rel, fileSet);
        if (hit !== null) return { to: hit, targetKind: 'internal', confidence: 'certain' };
      }
      // 所有候选都落在采样根之外 → 这是仓库里别处的文件，按外部处理。
      if (insideFallback === null) {
        return { to: spec, targetKind: 'external', confidence: 'certain' };
      }
      return { to: insideFallback, targetKind: 'internal', confidence: 'maybe' };
    }
  }

  // ③ baseUrl 直接寻址
  if (mapping !== null && mapping.baseUrl !== null) {
    const rebased = rebaseToRoot(joinPosix(mapping.baseUrl, spec), mapping.stripPrefix);
    if ('outside' in rebased) {
      return { to: spec, targetKind: 'external', confidence: 'certain' };
    }
    const hit = probe(rebased.rel, fileSet);
    if (hit !== null) return { to: hit, targetKind: 'internal', confidence: 'certain' };
  }

  // ④ 裸模块 → 外部（不假装自己查过 node_modules；这里只声明"这是外部"）
  return { to: spec, targetKind: 'external', confidence: 'certain' };
}
