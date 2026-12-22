// Kite Code — Code Mode Terminals, Pane Layout, Checks & Diffs Capability Pack

import { z } from 'zod';
import {
  EngineSchema,
  RunCheckActionSchema,
} from '../../contract';
import { executeCloseTerminalsAction } from '../../executor/actions/closeTerminals';
import { executeControlDockAction } from '../../executor/actions/directorControls';
import { executeInjectPromptAction } from '../../executor/actions/injectPrompt';
import { executeManagePaneLayoutAction } from '../../executor/actions/managePaneLayout';
import { executeNarrateAction } from '../../executor/actions/narrate';
import { executeOpenTerminalsAction } from '../../executor/actions/openTerminals';
import {
  executeReadDiffAction,
  executeRunCheckAction,
} from '../../executor/actions/workspaceOps';
import type { CapabilityPackSpec } from '../types';

export const codePanesPack: CapabilityPackSpec = {
  id: 'code_panes',
  title: 'Code Terminals, Pane Layout, Checks & Diffs',
  indexSummary: 'Abrir/cerrar terminales, inyectar comandos, narrar terminal, igualar/dividir paneles, leer diffs o correr checks.',
  directorOnly: true,
  scope: 'argos_global',
  operations: {
    open_terminals: {
      name: 'open_terminals',
      summary: 'Abrir 1 a 8 terminales shell o agentes CLI en modo Code.',
      paramsHint: '{ count?: number, engine?: powershell|grok|claude|codex|antigravity|opencode, prompts?: string[] }',
      directorOnly: true,
      schema: z.object({
        count: z.number().int().min(1).max(8).default(1),
        engine: EngineSchema.default('powershell'),
        prompts: z.array(z.string()).optional(),
      }),
      execute: async (params, { actionIdx, context }) =>
        executeOpenTerminalsAction(params, context, undefined, actionIdx),
    },
    close_terminals: {
      name: 'close_terminals',
      summary: 'Cerrar terminales activas o finalizadas (requiere confirmación).',
      paramsHint: '{ target: string|number, count?: number }',
      destructive: true,
      directorOnly: true,
      schema: z.object({
        target: z.union([z.string(), z.number(), z.array(z.union([z.string(), z.number()]))]).default('finished'),
        count: z.number().int().min(1).optional(),
      }),
      execute: async (params, { actionIdx, context }) =>
        executeCloseTerminalsAction(params, actionIdx, context),
    },
    inject_prompt: {
      name: 'inject_prompt',
      summary: 'Enviar un comando o prompt a una terminal abierta.',
      paramsHint: '{ prompt: string, target?: string|number }',
      directorOnly: true,
      schema: z.object({
        target: z.union([z.string(), z.number()]).default(1),
        prompt: z.string().min(1),
      }),
      execute: async (params, { actionIdx, context }) =>
        executeInjectPromptAction(params, actionIdx, context),
    },
    narrate_summary: {
      name: 'narrate_summary',
      summary: 'Resumir el contenido de una terminal abierta.',
      paramsHint: '{ target?: string|number }',
      directorOnly: true,
      schema: z.object({
        target: z.union([z.string(), z.number()]).optional(),
      }),
      execute: async (params, { actionIdx, context }) =>
        executeNarrateAction(params, actionIdx, context),
    },
    pane_layout: {
      name: 'pane_layout',
      summary: 'Igualar, dividir, enfocar o hacer zoom en paneles de terminales.',
      paramsHint: '{ operation: equalize|split-horizontal|split-vertical|focus|zoom, target?: string|number }',
      directorOnly: true,
      schema: z.object({
        operation: z.enum(['equalize', 'split-horizontal', 'split-vertical', 'focus', 'zoom']).default('equalize'),
        target: z.union([z.string(), z.number()]).optional(),
      }),
      execute: async (params, { actionIdx, context }) =>
        executeManagePaneLayoutAction(
          { type: 'manage_pane_layout', ...params },
          actionIdx,
          context
        ),
    },
    run_check: {
      name: 'run_check',
      summary: 'Ejecutar verificación allowlisted (tsc, vitest, cargo_check, cargo_test, sanitizer, verify_ipc, verify_design).',
      paramsHint: '{ preset: tsc|vitest|cargo_check|cargo_test|sanitizer|verify_ipc|verify_design, targetFilter?: string }',
      directorOnly: true,
      scope: 'thread_local',
      schema: RunCheckActionSchema.omit({ type: true }),
      execute: async (params, { actionIdx, context }) =>
        executeRunCheckAction(
          { type: 'run_check', ...params },
          actionIdx,
          context
        ),
    },
    read_diff: {
      name: 'read_diff',
      summary: 'Leer diffs git actuales y opcionalmente abrir el panel Diffs.',
      paramsHint: '{ path?: string, reveal?: boolean }',
      directorOnly: true,
      scope: 'thread_local',
      schema: z.object({
        path: z.string().optional(),
        workspaceId: z.string().optional(),
        reveal: z.boolean().optional(),
      }),
      execute: async (params, { actionIdx, context }) => {
        if (params.reveal) {
          await executeControlDockAction(
            { operation: 'open', panel: 'diffs', region: 'right-dock' },
            actionIdx,
            context
          );
        }
        return executeReadDiffAction(
          {
            type: 'read_diff',
            path: params.path,
            workspaceId: params.workspaceId,
          },
          actionIdx,
          context
        );
      },
    },
  },
};
