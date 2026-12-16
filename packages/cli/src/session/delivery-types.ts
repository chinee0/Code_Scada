/** 投送结果与入参类型（`proposal-delivery.ts` 与调用方共用；单独成文件为控制单文件行数）。 */

import type { ArchitectureProposal } from '@code-scada/core';

import type { ProjectType } from '../drivers/store/recent-workspaces.js';

export interface DeliveryResult {
  readonly target: string;
  readonly delivered: boolean;
  readonly tabId: string | null;
  readonly url: string | null;
  readonly readonlyUrl: string | null;
  readonly windowOpened: boolean;
  readonly desktopActiveUnchanged: boolean;
  readonly reason?: string;
}

export interface DeliverySpec {
  readonly root: string;
  readonly projectType?: ProjectType;
  readonly scope?: readonly string[];
  readonly configPath?: string | null;
  readonly tsconfigPath?: string | null;
  readonly includeTests?: boolean | null;
  readonly pythonPaths?: readonly string[];
}

export interface StandaloneEndpoint {
  readonly url: string;
  readonly readonlyUrl: string;
  readonly tabId: string | null;
}

export interface DeliverProposalInput {
  readonly target: string;
  readonly spec?: DeliverySpec;
  readonly proposal?: ArchitectureProposal | null;
  readonly activate?: boolean;
  /** `target='standalone'` 时由调用方注入（entry 层才能 import HTTP server）。 */
  readonly openStandalone?: (
    proposal: ArchitectureProposal | null,
    activate: boolean,
  ) => Promise<StandaloneEndpoint>;
  readonly timeoutMs?: number;
}

export interface DeliverClearInput {
  readonly target: string;
  readonly id?: string;
  readonly delete?: boolean;
  readonly timeoutMs?: number;
}
