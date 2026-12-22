// Kite Code — Stage Navigation & Workspace Capability Pack

import { z } from 'zod';
import {
  formatStageSnapshotForPrompt,
  getLiveStageSnapshot,
} from '../../context/stageSnapshot';
import { executeSwitchWorkspaceAction } from '../../executor/actions/switchWorkspace';
import { executeNavigateViewAction } from '../../executor/actions/workspaceOps';
import { captureInternalVisualSight } from '../../voice/visualSight';
import type { CapabilityPackSpec } from '../types';

const STAGE_VIEWS = [
  'threads',
  'code',
  'agents',
  'diffs',
  'tasks',
  'routines',
  'campaigns',
  'settings',
  'marketplace',
] as const;

export const stagePack: CapabilityPackSpec = {
  id: 'stage',
  title: 'Stage & Workspace Navigation',
  indexSummary: 'Cambiar vistas (threads, agents, code, tasks, settings), enfocar agente, cambiar workspace o consultar pantalla actual.',
  directorOnly: true,
  scope: 'argos_global',
  operations: {
    navigate: {
      name: 'navigate',
      summary: 'Cambiar la vista principal u overlay de Kite.',
      paramsHint: '{ view: threads|code|agents|diffs|tasks|routines|campaigns|settings|marketplace, threadId?, agentId?, agentQuery?, filePath?, taskId? }',
      directorOnly: true,
      schema: z.object({
        view: z.enum(STAGE_VIEWS),
        threadId: z.string().optional(),
        agentId: z.string().optional(),
        agentQuery: z.string().optional(),
        filePath: z.string().optional(),
        taskId: z.string().optional(),
      }),
      execute: async (params, { actionIdx, context }) =>
        executeNavigateViewAction(
          {
            type: 'navigate_view',
            ...params,
          },
          actionIdx,
          context
        ),
    },
    focus_agent: {
      name: 'focus_agent',
      summary: 'Abrir la vista Agents y seleccionar un agente autónomo por nombre o ID.',
      paramsHint: '{ agentQuery?: string, agentId?: string }',
      directorOnly: true,
      schema: z
        .object({
          agentId: z.string().optional(),
          agentQuery: z.string().optional(),
        })
        .refine((v) => Boolean(v.agentId?.trim() || v.agentQuery?.trim()), {
          message: 'Se requiere agentId o agentQuery',
        }),
      execute: async (params, { actionIdx, context }) =>
        executeNavigateViewAction(
          {
            type: 'navigate_view',
            view: 'agents',
            agentId: params.agentId,
            agentQuery: params.agentQuery,
          },
          actionIdx,
          context
        ),
    },
    switch_workspace: {
      name: 'switch_workspace',
      summary: 'Cambiar de proyecto o workspace activo.',
      paramsHint: '{ workspaceQuery: string, viewMode?: agents|code|threads }',
      directorOnly: true,
      schema: z.object({
        workspaceQuery: z.string().min(1),
        viewMode: z.enum(['agents', 'code', 'threads']).optional(),
      }),
      execute: async (params, { actionIdx, context }) =>
        executeSwitchWorkspaceAction(
          {
            type: 'switch_workspace',
            ...params,
          },
          actionIdx,
          context
        ),
    },
    close_overlay: {
      name: 'close_overlay',
      summary: 'Cerrar Ajustes, Rutinas, Campañas o Marketplace y volver a la vista de trabajo.',
      paramsHint: '{ targetView?: threads|code|agents }',
      directorOnly: true,
      schema: z.object({
        targetView: z.enum(['threads', 'code', 'agents']).optional(),
      }),
      execute: async (params, { actionIdx, context }) => {
        const snap = getLiveStageSnapshot();
        const fallbackView =
          params.targetView ||
          (snap.workMode === 'agent'
            ? 'agents'
            : snap.workMode === 'code'
              ? 'code'
              : 'threads');
        return executeNavigateViewAction(
          { type: 'navigate_view', view: fallbackView },
          actionIdx,
          context
        );
      },
    },
    get_stage: {
      name: 'get_stage',
      summary: 'Consultar qué vista, hilos divididos, agente y panel RightDock están visibles ahora.',
      paramsHint: '{}',
      directorOnly: true,
      scope: 'thread_local',
      schema: z.object({}).passthrough(),
      execute: async (_params, { actionIdx }) => {
        const snap = getLiveStageSnapshot();
        const compact = formatStageSnapshotForPrompt(snap);
        const spoken = `En pantalla está ${compact || 'la vista principal'}.`;
        return {
          actionIdx,
          type: 'run_capability',
          ok: true,
          summaryEs: spoken,
          spokenSummaryEs: spoken,
          data: snap,
        };
      },
    },
    capture_visual_sight: {
      name: 'capture_visual_sight',
      summary: 'Capturar bajo demanda el estado visual actual de Kite y una imagen del browser embebido si está abierto.',
      paramsHint: '{ includeBrowserScreenshot?: boolean, force?: boolean }',
      directorOnly: true,
      scope: 'thread_local',
      schema: z.object({
        includeBrowserScreenshot: z.boolean().optional(),
        force: z.boolean().optional(),
      }),
      execute: async (params, { actionIdx }) => {
        const sight = await captureInternalVisualSight({
          includeBrowserScreenshot: params.includeBrowserScreenshot,
          force: params.force,
        });
        const hasImg = Boolean(sight.imageJpegBase64);
        const summaryEs = hasImg
          ? `Capturé vista visual del browser (${sight.browserUrl || 'activo'}) y controles de pantalla.`
          : `Capturé el estado visual estructurado de pantalla (${sight.stageSummary}).`;
        return {
          actionIdx,
          type: 'run_capability',
          ok: sight.ok,
          summaryEs,
          spokenSummaryEs: hasImg
            ? 'Ya tomé una captura actual del navegador.'
            : 'Ya inspeccioné el estado actual en pantalla.',
          data: {
            source: sight.source,
            stageSummary: sight.stageSummary,
            domDigest: sight.domDigest,
            browserUrl: sight.browserUrl,
            unchanged: sight.unchanged,
            ...(sight.imageJpegBase64 ? { visualFrameJpegBase64: sight.imageJpegBase64 } : {}),
          },
        };
      },
    },
  },
};
