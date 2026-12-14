/**
 * 会话工厂：语言探测、Python WASM 懒加载、适配器注册表与运行时创建的统一入口。
 *
 * `WorkspaceRuntime.create` 保持同步；只有需要 Python 的调用方走这里。
 * 纯 TS 仓库不会 require Tree-sitter，也不会初始化任何 WASM。
 */

import { typescriptAdapter } from '@code-scada/core';
import type { LanguageAdapter, PythonResolveOptions } from '@code-scada/core';

import { loadConfig } from '../shared/config-load.js';
import { detectLanguages } from '../shared/language-detect.js';
import type { LanguageId, ProjectLanguageHint } from '../shared/language-detect.js';
import type { Logger } from '../shared/log.js';
import { loadPythonOptions } from '../shared/python-config.js';
import { loadPythonAdapter } from '../drivers/python/tree-sitter.js';
import { WorkspaceRuntime } from './workspace-session.js';

export interface CreateRuntimeOptions {
  readonly root: string;
  readonly includeTests?: boolean | null;
  readonly configPath?: string | null;
  readonly scope?: readonly string[];
  readonly tsconfigPath?: string | null;
  readonly logger: Logger;
  readonly editorScheme?: string;
  /** `--lang` 解析结果；null/缺省表示按配置或自动探测。 */
  readonly lang?: readonly LanguageId[] | null;
  /** 桌面端项目类型（auto 不覆盖配置）。 */
  readonly projectType?: ProjectLanguageHint | null;
  /** `--python-path`，原值保留给 Git 历史重新合并。 */
  readonly pythonPaths?: readonly string[];
}

export async function createRuntime(options: CreateRuntimeOptions): Promise<WorkspaceRuntime> {
  const config = loadConfig(options.root, options.configPath ?? null);
  const scope = [...(config.sampling.include ?? []), ...(options.scope ?? [])];
  const languages = detectLanguages({
    root: options.root,
    scope,
    explicit: options.lang ?? null,
    config: config.sampling.languages ?? null,
    projectType: options.projectType ?? null,
  });

  let pythonOptions: PythonResolveOptions | null = null;
  const adapters: LanguageAdapter[] = [];
  if (languages.includes('ts')) adapters.push(typescriptAdapter);
  if (languages.includes('python')) {
    adapters.push(await loadPythonAdapter());
    pythonOptions = loadPythonOptions(
      options.root,
      options.pythonPaths ?? [],
      config.pythonSourceRoots,
    );
  }

  return WorkspaceRuntime.create({
    root: options.root,
    ...(options.includeTests === undefined ? {} : { includeTests: options.includeTests }),
    ...(options.configPath === undefined ? {} : { configPath: options.configPath }),
    ...(options.scope === undefined ? {} : { scope: options.scope }),
    ...(options.tsconfigPath === undefined ? {} : { tsconfigPath: options.tsconfigPath }),
    logger: options.logger,
    ...(options.editorScheme === undefined ? {} : { editorScheme: options.editorScheme }),
    languages,
    adapters,
    pythonOptions,
    pythonPaths: options.pythonPaths ?? [],
  });
}
