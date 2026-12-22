// Kite Code — Embedded Browser & Live QA Choreography Capability Pack

import { z } from 'zod';
import { executeControlDockAction } from '../../executor/actions/directorControls';
import {
  executeBrowserControlModeAction,
  executeOpenBrowserAction,
} from '../../executor/actions/openBrowser';
import type { CapabilityPackSpec } from '../types';

export const browserPack: CapabilityPackSpec = {
  id: 'browser',
  title: 'Embedded Browser & Live QA Choreography',
  indexSummary: 'Abrir URLs o localhost en el browser embebido del RightDock, cerrarlo, pausar/reanudar control del agente o lanzar QA visual en vivo junto con un subagente browser.',
  scope: 'thread_local',
  directorOnly: true,
  operations: {
    open_url: {
      name: 'open_url',
      summary: 'Abrir una URL o puerto local en el navegador embebido de Kite.',
      paramsHint: '{ url: string, external?: boolean }',
      scope: 'thread_local',
      directorOnly: true,
      schema: z.object({
        url: z.string().min(2),
        external: z.boolean().optional(),
      }),
      execute: async (params, { actionIdx, context }) =>
        executeOpenBrowserAction(
          { url: params.url, external: params.external },
          actionIdx,
          context
        ),
    },
    close: {
      name: 'close',
      summary: 'Cerrar la pestaña del navegador embebido en el RightDock.',
      paramsHint: '{}',
      scope: 'thread_local',
      directorOnly: true,
      schema: z.object({}).passthrough(),
      execute: async (_params, { actionIdx, context }) =>
        executeControlDockAction(
          { operation: 'close', panel: 'browser', region: 'right-dock' },
          actionIdx,
          context
        ),
    },
    launch_qa_live: {
      name: 'launch_qa_live',
      summary: 'Desplegar el navegador embebido en la URL indicada y lanzar un subagente QA de browser en paralelo.',
      paramsHint: '{ task: string, url?: string }',
      scope: 'thread_local',
      directorOnly: true,
      schema: z.object({
        task: z.string().min(1),
        url: z.string().optional(),
      }),
      execute: async (params, { actionIdx, context }) =>
        executeOpenBrowserAction(
          {
            url: params.url || context?.stage?.browserUrl || 'http://localhost:5173',
            external: false,
            qaTask: params.task,
          },
          actionIdx,
          context
        ),
    },
    open_external: {
      name: 'open_external',
      summary: 'Abrir una URL en el navegador externo del sistema operativo.',
      paramsHint: '{ url: string }',
      scope: 'thread_local',
      directorOnly: true,
      schema: z.object({
        url: z.string().min(2),
      }),
      execute: async (params, { actionIdx, context }) =>
        executeOpenBrowserAction(
          { url: params.url, external: true },
          actionIdx,
          context
        ),
    },
    takeover: {
      name: 'takeover',
      summary: 'Pausar el control del agente en el navegador embebido para que el usuario tome el control.',
      paramsHint: '{ surfaceId?: string }',
      scope: 'thread_local',
      directorOnly: true,
      schema: z.object({
        surfaceId: z.string().optional(),
      }),
      execute: async (params, { actionIdx, context }) =>
        executeBrowserControlModeAction('takeover', params.surfaceId, actionIdx, context),
    },
    resume: {
      name: 'resume',
      summary: 'Devolver el control del navegador embebido al agente.',
      paramsHint: '{ surfaceId?: string }',
      scope: 'thread_local',
      directorOnly: true,
      schema: z.object({
        surfaceId: z.string().optional(),
      }),
      execute: async (params, { actionIdx, context }) =>
        executeBrowserControlModeAction('resume', params.surfaceId, actionIdx, context),
    },
  },
};
