import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import {
  clearRecentWorkspaces,
  readRecentWorkspaces,
  recentWorkspacesFile,
  recordRecentWorkspace,
  removeRecentWorkspace,
} from './recent-workspaces.js';
import type { WorkspaceSpec } from './recent-workspaces.js';

let base = '';
let repoA = '';
let repoB = '';
let previousStateDir: string | undefined;

function spec(root: string): WorkspaceSpec {
  return {
    root,
    projectType: 'ts',
    scope: ['src'],
    configPath: null,
    tsconfigPath: null,
    includeTests: false,
    pythonPaths: [],
  };
}

beforeEach(() => {
  base = mkdtempSync(join(tmpdir(), 'scada-recent-store-'));
  previousStateDir = process.env['CODE_SCADA_STATE_DIR'];
  process.env['CODE_SCADA_STATE_DIR'] = join(base, 'state');
  repoA = join(base, 'repo-a');
  repoB = join(base, 'repo-b');
  mkdirSync(repoA, { recursive: true });
  mkdirSync(repoB, { recursive: true });
});

afterEach(() => {
  if (previousStateDir === undefined) delete process.env['CODE_SCADA_STATE_DIR'];
  else process.env['CODE_SCADA_STATE_DIR'] = previousStateDir;
  rmSync(base, { recursive: true, force: true });
});

describe('recent-workspaces · 移除与清空', () => {
  it('removeRecentWorkspace 按既有大小写/斜杠归一移除并保持原 schema，无 tmp 残留', () => {
    recordRecentWorkspace(spec(repoA));
    recordRecentWorkspace(spec(repoB));
    expect(readRecentWorkspaces().map((item) => item.root)).toEqual([resolve(repoB), resolve(repoA)]);

    const rawBefore = JSON.parse(readFileSync(recentWorkspacesFile(), 'utf8')) as Record<string, unknown>[];
    expect(Object.keys(rawBefore[0] ?? {}).sort()).toEqual([
      'configPath',
      'includeTests',
      'name',
      'openedAt',
      'projectType',
      'pythonPaths',
      'root',
      'scope',
      'tsconfigPath',
    ]);
    expect(rawBefore.some((item) => 'branch' in item)).toBe(false);

    const variant = process.platform === 'win32'
      ? `${repoA.replace(/\\/g, '/').toUpperCase()}/`
      : `${repoA.replace(/\\/g, '/')}/`;
    expect(removeRecentWorkspace(variant).map((item) => item.root)).toEqual([resolve(repoB)]);
    expect(readRecentWorkspaces().map((item) => item.root)).toEqual([resolve(repoB)]);
    expect(removeRecentWorkspace(join(base, 'unknown')).map((item) => item.root)).toEqual([resolve(repoB)]);

    const stateEntries = readdirSync(dirname(recentWorkspacesFile()));
    expect(stateEntries.filter((name) => name.endsWith('.tmp'))).toEqual([]);
    const rawAfter = JSON.parse(readFileSync(recentWorkspacesFile(), 'utf8')) as Record<string, unknown>[];
    expect(rawAfter).toHaveLength(1);
    expect(rawAfter[0]?.['branch']).toBeUndefined();
  });

  it('clearRecentWorkspaces 写入空数组并可继续记录新项目', () => {
    recordRecentWorkspace(spec(repoA));
    recordRecentWorkspace(spec(repoB));

    expect(clearRecentWorkspaces()).toEqual([]);
    expect(readRecentWorkspaces()).toEqual([]);
    expect(readFileSync(recentWorkspacesFile(), 'utf8').trim()).toBe('[]');
    expect(clearRecentWorkspaces()).toEqual([]);
    expect(readdirSync(dirname(recentWorkspacesFile())).filter((name) => name.endsWith('.tmp'))).toEqual([]);

    expect(recordRecentWorkspace(spec(repoA)).map((item) => item.root)).toEqual([resolve(repoA)]);
    expect(readRecentWorkspaces()).toHaveLength(1);
  });
});
