// Kite Code — Capability Registry Types (Progressive Disclosure for Argos Voice Mode)

import type { z } from 'zod';
import type { ActionReceipt, TurnContext } from '../contract';
import type { CapabilityScope } from './authority';

export type CapabilityPackId =
  | 'stage'
  | 'dock'
  | 'threads'
  | 'browser'
  | 'agents'
  | 'code_panes'
  | 'planning'
  | 'ui_dom';

export interface CapabilityExecContext {
  actionIdx: number;
  context?: TurnContext;
  confirmed?: boolean;
}

export interface CapabilityOperationSpec<TParams = Record<string, unknown>> {
  name: string;
  summary: string;
  paramsHint: string;
  destructive?: boolean;
  directorOnly?: boolean;
  scope?: CapabilityScope;
  schema: z.ZodType<TParams>;
  execute: (params: TParams, ctx: CapabilityExecContext) => Promise<ActionReceipt>;
}

export interface CapabilityPackSpec {
  id: CapabilityPackId;
  title: string;
  indexSummary: string;
  directorOnly?: boolean;
  scope?: CapabilityScope;
  operations: Record<string, CapabilityOperationSpec<any>>;
}
