/**
 * 运行中服务注册表：`stateRoot()/active-servers.json`。
 *
 * 解决一件事：Electron 桌面端内嵌服务监听随机端口（`port: 0`），CLI / MCP 靠固定
 * 端口 `6205` 探测根本找不到它。服务启动后把真实端口与当前打开的 `localRoot` 登记进来，
 * 同仓库的 CLI / MCP 据此发现并热推（大屏毫秒级刷新，无需重启、无需手找端口）。
 *
 * 放在 `drivers/store`：与 `recent-workspaces` / `journal` 同性质——用户级运行态清单，
 * 目标仓库零写入，读侧一切异常都按空列表容错。
 */

import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { stateRoot } from './scada-dir.js';

export type ActiveServerKind = 'desktop' | 'dev' | 'standalone';

/** 多标签宿主中的一个标签（注册表登记用；用于按标签找服务 / 跨仓投送）。 */
export interface ActiveServerTab {
  readonly tabId: string;
  readonly localRoot: string;
  readonly configPath: string | null;
  readonly scope: readonly string[];
  readonly activeProposalId: string | null;
  /** Git 公共目录（v0.10-A）：跨 worktree 投送用；旧记录缺省为 undefined。 */
  readonly gitCommonDir?: string | null;
}

export interface ActiveServerRecord {
  readonly id: string;
  readonly pid: number;
  readonly url: string;
  readonly port: number;
  readonly host: string;
  readonly kind: ActiveServerKind;
  readonly localRoot: string | null;
  readonly startedAt: string;
  readonly updatedAt: string;
  /** 只读观察实例：任何写操作一律 403，投送时也跳过它。 */
  readonly readonly?: boolean;
  /** 该服务当前持有的全部标签；旧记录无此字段。 */
  readonly tabs?: readonly ActiveServerTab[];
}

export function activeServersFile(): string {
  return join(stateRoot(), 'active-servers.json');
}

/** 进程是否还活着：`process.kill(pid, 0)` 不发信号，只探存在性。 */
export function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // EPERM = 进程存在但没权限；ESRCH = 不存在。
    return (error as NodeJS.ErrnoException).code === 'EPERM';
  }
}

function readNullableString(value: unknown): string | null | undefined {
  if (value === null) return null;
  if (typeof value === 'string') return value;
  return undefined;
}

function parseTab(value: unknown): ActiveServerTab | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const r = value as Record<string, unknown>;
  const tabId = r['tabId'];
  const localRoot = r['localRoot'];
  if (typeof tabId !== 'string' || tabId.trim() === '') return null;
  if (typeof localRoot !== 'string' || localRoot.trim() === '') return null;
  const scope = r['scope'];
  return {
    tabId,
    localRoot,
    configPath: typeof r['configPath'] === 'string' ? r['configPath'] : null,
    scope: Array.isArray(scope) && scope.every((item) => typeof item === 'string') ? (scope as string[]) : [],
    activeProposalId: typeof r['activeProposalId'] === 'string' ? r['activeProposalId'] : null,
    ...(typeof r['gitCommonDir'] === 'string'
      ? { gitCommonDir: r['gitCommonDir'] }
      : r['gitCommonDir'] === null ? { gitCommonDir: null } : {}),
  };
}

function parseRecord(value: unknown): ActiveServerRecord | null {
  if (value === null || typeof value !== 'object' || Array.isArray(value)) return null;
  const record = value as Record<string, unknown>;
  const id = record['id'];
  const pid = record['pid'];
  const url = record['url'];
  const port = record['port'];
  const host = record['host'];
  const kind = record['kind'];
  const localRoot = readNullableString(record['localRoot']);
  const startedAt = record['startedAt'];
  const updatedAt = record['updatedAt'];
  const rawTabs = record['tabs'];

  if (typeof id !== 'string' || id.trim() === '') return null;
  if (typeof pid !== 'number' || !Number.isInteger(pid) || pid <= 0) return null;
  if (typeof url !== 'string' || !/^https?:\/\//.test(url)) return null;
  if (typeof port !== 'number' || !Number.isInteger(port) || port < 0 || port > 65535) return null;
  if (typeof host !== 'string' || host.trim() === '') return null;
  if (kind !== 'desktop' && kind !== 'dev' && kind !== 'standalone') return null;
  if (localRoot === undefined) return null;
  if (typeof startedAt !== 'string' || startedAt.trim() === '') return null;
  if (typeof updatedAt !== 'string' || updatedAt.trim() === '') return null;

  let tabs: readonly ActiveServerTab[] | undefined;
  if (Array.isArray(rawTabs)) {
    tabs = rawTabs.map(parseTab).filter((item): item is ActiveServerTab => item !== null);
  }
  return {
    id,
    pid,
    url,
    port,
    host,
    kind,
    localRoot,
    startedAt,
    updatedAt,
    ...(record['readonly'] === true ? { readonly: true } : {}),
    ...(tabs === undefined ? {} : { tabs }),
  };
}

/** 文件不存在 / JSON 损坏 / 顶层不是数组 → `[]`（不是错误）。逐条校验，非法项丢弃。 */
export function readActiveServers(): ActiveServerRecord[] {
  const file = activeServersFile();
  if (!existsSync(file)) return [];
  try {
    const parsed: unknown = JSON.parse(readFileSync(file, 'utf8'));
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map((entry) => parseRecord(entry))
      .filter((entry): entry is ActiveServerRecord => entry !== null);
  } catch {
    return [];
  }
}

/**
 * 原子写盘：先写同目录 `.tmp.<pid>.<rand>` 再 `renameSync`。
 * Windows 上目标文件被短暂占用时 rename 可能 `EPERM`/`EBUSY`：回退直接覆盖写并清掉 tmp。
 * 任何磁盘异常都吞掉——注册表只是便利设施，不该阻断服务启动 / 退出。
 */
function writeServers(records: readonly ActiveServerRecord[]): void {
  const file = activeServersFile();
  const payload = `${JSON.stringify(records, null, 2)}\n`;
  try {
    mkdirSync(dirname(file), { recursive: true });
    const tmp = join(
      dirname(file),
      `.active-servers.tmp.${process.pid}.${Math.random().toString(36).slice(2, 10)}`,
    );
    writeFileSync(tmp, payload, 'utf8');
    try {
      renameSync(tmp, file);
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      if (code !== 'EPERM' && code !== 'EBUSY') throw error;
      try {
        writeFileSync(file, payload, 'utf8');
      } finally {
        try {
          unlinkSync(tmp);
        } catch {
          // 残留 tmp 清理失败不影响主流程
        }
      }
    }
  } catch {
    // 见上：注册表故障不冒泡
  }
}

/** 裁剪死 PID 与同 id 旧项，追加新记录后原子写盘。 */
export function upsertActiveServer(record: ActiveServerRecord): void {
  const next = readActiveServers().filter(
    (item) => item.id !== record.id && isPidAlive(item.pid),
  );
  next.push(record);
  writeServers(next);
}

/** 注销该 id（并顺手清理死 PID）。列表变空也写 `[]`，便于外部断言"已无残留"。 */
export function removeActiveServer(id: string): void {
  const next = readActiveServers().filter(
    (item) => item.id !== id && isPidAlive(item.pid),
  );
  writeServers(next);
}
