// Kite Code — Tasks, Routines, Memory & Code Inspection Capability Pack

import { z } from 'zod';
import {
  ManageMemoryActionSchema,
  ManageRoutinesActionSchema,
  ManageTasksActionSchema,
  PeekFilesActionSchema,
  PeekSearchActionSchema,
  ReadFindingActionSchema,
  RecallConversationsActionSchema,
} from '../../contract';
import { executeControlDockAction } from '../../executor/actions/directorControls';
import { executeManageMemoryAction } from '../../executor/actions/manageMemory';
import { executeManageRoutinesAction } from '../../executor/actions/manageRoutines';
import { executeManageTasksAction } from '../../executor/actions/manageTasks';
import {
  executePeekFilesAction,
  executePeekSearchAction,
  executeReadFindingAction,
  executeRecallConversationsAction,
} from '../../executor/actions/peekWorkspace';
import { executeNavigateViewAction } from '../../executor/actions/workspaceOps';
import { isArgosDirectorAuthorized } from '../authority';
import type { CapabilityPackSpec } from '../types';

export const planningPack: CapabilityPackSpec = {
  id: 'planning',
  title: 'Tasks, Routines, Memory & Deep Inspection',
  indexSummary: 'Gestionar tareas Kanban, rutinas programadas, notas de memoria, búsqueda en archivos y hallazgos CCR.',
  directorOnly: false,
  scope: 'argos_global',
  operations: {
    manage_tasks: {
      name: 'manage_tasks',
      summary: 'Listar, crear, actualizar o mover tareas en Kite Tasks.',
      paramsHint: '{ operation: list|create|update|move_state, title?, state?, taskId?, query?, priority?, reveal?: boolean }',
      directorOnly: false,
      schema: ManageTasksActionSchema.omit({ type: true }).extend({
        reveal: z.boolean().optional(),
      }),
      execute: async (params, { actionIdx, context }) => {
        if (params.reveal && isArgosDirectorAuthorized(context)) {
          await executeControlDockAction(
            { operation: 'open', panel: 'tasks', region: 'right-dock' },
            actionIdx,
            context
          );
        }
        return executeManageTasksAction(
          { type: 'manage_tasks', ...params },
          actionIdx,
          context
        );
      },
    },
    manage_routines: {
      name: 'manage_routines',
      summary: 'Listar, crear, activar/pausar o ejecutar rutinas programadas.',
      paramsHint: '{ operation: list|create|toggle|run_now, routineId?, routineQuery?, name?, agentQuery?, prompt?, confirmed?, reveal?: boolean }',
      directorOnly: false,
      schema: ManageRoutinesActionSchema.omit({ type: true }).extend({
        reveal: z.boolean().optional(),
      }),
      execute: async (params, { actionIdx, context }) => {
        if (params.reveal && isArgosDirectorAuthorized(context)) {
          await executeNavigateViewAction(
            { type: 'navigate_view', view: 'routines' },
            actionIdx,
            context
          );
        }
        return executeManageRoutinesAction(
          { type: 'manage_routines', ...params },
          actionIdx,
          context
        );
      },
    },
    manage_memory: {
      name: 'manage_memory',
      summary: 'Guardar, buscar u olvidar notas de memoria del asistente.',
      paramsHint: '{ operation: remember|search|forget, text?, query?, scope?: workspace|global }',
      directorOnly: false,
      schema: ManageMemoryActionSchema.omit({ type: true }),
      execute: async (params, { actionIdx, context }) =>
        executeManageMemoryAction(
          { type: 'manage_memory', ...params },
          actionIdx,
          context
        ),
    },
    recall_conversations: {
      name: 'recall_conversations',
      summary: 'Recordar decisiones o charlas previas de este proyecto.',
      paramsHint: '{ query?: string, limit?: number }',
      directorOnly: false,
      schema: RecallConversationsActionSchema.omit({ type: true }),
      execute: async (params, { actionIdx, context }) =>
        executeRecallConversationsAction(
          { type: 'recall_conversations', ...params },
          actionIdx,
          context
        ),
    },
    peek_files: {
      name: 'peek_files',
      summary: 'Leer firmas, mapa o líneas de archivos del proyecto (o de otro workspace registrado).',
      paramsHint: '{ path?, paths?, mode?: signatures|map|lines|full, startLine?, endLine?, workspaceId?, workspaceQuery? }',
      directorOnly: false,
      schema: PeekFilesActionSchema.omit({ type: true }),
      execute: async (params, { actionIdx, context }) =>
        executePeekFilesAction(
          { type: 'peek_files', ...params },
          actionIdx,
          context
        ),
    },
    peek_search: {
      name: 'peek_search',
      summary: 'Buscar texto o símbolos en el código fuente (del proyecto activo o de otro workspace registrado).',
      paramsHint: '{ query: string, path?, kind?: text|symbol, limit?, workspaceId?, workspaceQuery? }',
      directorOnly: false,
      schema: PeekSearchActionSchema.omit({ type: true }),
      execute: async (params, { actionIdx, context }) =>
        executePeekSearchAction(
          { type: 'peek_search', ...params },
          actionIdx,
          context
        ),
    },
    read_finding: {
      name: 'read_finding',
      summary: 'Leer un hallazgo CCR o resultado de subagente completo.',
      paramsHint: '{ hashOrThreadId: string, lines?, search? }',
      directorOnly: false,
      schema: ReadFindingActionSchema.omit({ type: true }),
      execute: async (params, { actionIdx, context }) =>
        executeReadFindingAction(
          { type: 'read_finding', ...params },
          actionIdx,
          context
        ),
    },
  },
};
