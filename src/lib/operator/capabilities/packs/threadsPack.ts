// Kite Code — Threads, Splits & Voice Materialization Capability Pack

import { z } from 'zod';
import {
  executeControlThreadLayoutAction,
  materializeVoiceSessionToThread,
  resolveThreadTargetByQuery,
} from '../../executor/actions/directorControls';
import { executeLaunchThreadAction } from '../../executor/actions/launchThread';
import {
  executePeekWorkStatusAction,
  executeSearchThreadsAction,
} from '../../executor/actions/peekWorkspace';
import type { CapabilityPackSpec } from '../types';

export const threadsPack: CapabilityPackSpec = {
  id: 'threads',
  title: 'Thread Navigation, Splits & Materialization',
  indexSummary: 'Listar hilos pendientes, abrir/splitear hilos en paralelo, enviar mensajes a un hilo o materializar la llamada de Argos en un thread.',
  directorOnly: true,
  scope: 'argos_global',
  operations: {
    list_pending: {
      name: 'list_pending',
      summary: 'Listar hilos en ejecución o esperando aprobación del usuario.',
      paramsHint: '{ query?: string }',
      directorOnly: true,
      schema: z.object({
        query: z.string().optional(),
      }),
      execute: async (params, { actionIdx, context }) => {
        if (params.query?.trim()) {
          return executeSearchThreadsAction(
            {
              type: 'search_threads',
              query: params.query,
              status: 'all',
              includePreview: true,
            },
            actionIdx,
            context
          );
        }
        return executePeekWorkStatusAction(
          {
            type: 'peek_work_status',
            scope: 'threads',
            onlyActive: true,
            includeReplies: true,
          },
          actionIdx,
          context
        );
      },
    },
    search: {
      name: 'search',
      summary: 'Buscar hilos del proyecto por tema, estado o proveedor.',
      paramsHint: '{ query?: string, status?: all|running|waiting|idle|error, provider?, workspaceId?, workspaceQuery?, limit? }',
      directorOnly: true,
      schema: z.object({
        query: z.string().optional(),
        status: z.enum(['all', 'running', 'waiting', 'idle', 'error']).optional(),
        provider: z.string().optional(),
        workspaceId: z.string().optional(),
        workspaceQuery: z.string().optional(),
        limit: z.number().int().min(1).max(12).optional(),
      }),
      execute: async (params, { actionIdx, context }) =>
        executeSearchThreadsAction(
          {
            type: 'search_threads',
            status: params.status ?? 'all',
            includePreview: true,
            query: params.query,
            provider: params.provider,
            workspaceId: params.workspaceId,
            workspaceQuery: params.workspaceQuery,
            limit: params.limit,
          },
          actionIdx,
          context
        ),
    },
    open: {
      name: 'open',
      summary: 'Abrir un hilo existente en la vista de Threads por ID o tema.',
      paramsHint: '{ threadId?: string, query?: string }',
      directorOnly: true,
      schema: z.object({
        threadId: z.string().optional(),
        query: z.string().optional(),
      }),
      execute: async (params, { actionIdx, context }) =>
        executeControlThreadLayoutAction(
          { operation: 'open', ...params },
          actionIdx,
          context
        ),
    },
    split_open: {
      name: 'split_open',
      summary: 'Mostrar un hilo al lado del actual en vista dividida (split pane).',
      paramsHint: '{ threadId?: string, query?: string, axis?: vertical|horizontal }',
      directorOnly: true,
      schema: z.object({
        threadId: z.string().optional(),
        query: z.string().optional(),
        axis: z.enum(['vertical', 'horizontal']).optional(),
      }),
      execute: async (params, { actionIdx, context }) =>
        executeControlThreadLayoutAction(
          { operation: 'split_open', ...params },
          actionIdx,
          context
        ),
    },
    split_new: {
      name: 'split_new',
      summary: 'Crear un hilo nuevo (con tarea o título opcional) y abrirlo dividido al lado.',
      paramsHint: '{ axis?: vertical|horizontal, title?, provider?, body? }',
      directorOnly: true,
      schema: z.object({
        axis: z.enum(['vertical', 'horizontal']).optional(),
        title: z.string().optional(),
        provider: z.string().optional(),
        body: z.string().optional(),
      }),
      execute: async (params, { actionIdx, context }) =>
        executeControlThreadLayoutAction(
          { operation: 'split_new', ...params },
          actionIdx,
          context
        ),
    },
    split_picker: {
      name: 'split_picker',
      summary: 'Abrir un panel vacío en split para elegir o crear hilo.',
      paramsHint: '{ axis?: vertical|horizontal }',
      directorOnly: true,
      schema: z.object({
        axis: z.enum(['vertical', 'horizontal']).optional(),
      }),
      execute: async (params, { actionIdx, context }) =>
        executeControlThreadLayoutAction(
          { operation: 'split_picker', axis: params.axis },
          actionIdx,
          context
        ),
    },
    equalize: {
      name: 'equalize',
      summary: 'Igualar tamaños de todos los paneles de hilos abiertos.',
      paramsHint: '{}',
      directorOnly: true,
      schema: z.object({}).passthrough(),
      execute: async (_params, { actionIdx, context }) =>
        executeControlThreadLayoutAction({ operation: 'equalize' }, actionIdx, context),
    },
    close_split: {
      name: 'close_split',
      summary: 'Cerrar el panel dividido de hilo actualmente enfocado.',
      paramsHint: '{}',
      directorOnly: true,
      schema: z.object({}).passthrough(),
      execute: async (_params, { actionIdx, context }) =>
        executeControlThreadLayoutAction({ operation: 'close_split' }, actionIdx, context),
    },
    remove_from_split: {
      name: 'remove_from_split',
      summary: 'Quitar o minimizar un hilo abierto en el grid dividido por ID o tema (solo entre los paneles abiertos).',
      paramsHint: '{ threadId?: string, query?: string }',
      directorOnly: true,
      schema: z.object({
        threadId: z.string().optional(),
        query: z.string().optional(),
      }),
      execute: async (params, { actionIdx, context }) =>
        executeControlThreadLayoutAction(
          { operation: 'remove_from_split', ...params },
          actionIdx,
          context
        ),
    },
    keep_only: {
      name: 'keep_only',
      summary: 'Dejar abiertos en split únicamente los hilos indicados y minimizar/cerrar los demás paneles.',
      paramsHint: '{ threadIds?: string[], queries?: string[] }',
      directorOnly: true,
      schema: z
        .object({
          threadIds: z.array(z.string()).optional(),
          queries: z.array(z.string()).optional(),
        })
        .refine((v) => Boolean(v.threadIds?.length || v.queries?.length), {
          message: 'Se requiere threadIds o queries',
        }),
      execute: async (params, { actionIdx, context }) =>
        executeControlThreadLayoutAction(
          { operation: 'keep_only', ...params },
          actionIdx,
          context
        ),
    },
    send_message: {
      name: 'send_message',
      summary: 'Enviar un mensaje a un hilo (por ID, tema o el hilo enfocado en pantalla).',
      paramsHint: '{ body: string, threadId?: string, query?: string, focusThread?: boolean }',
      directorOnly: true,
      schema: z.object({
        body: z.string().min(1),
        threadId: z.string().optional(),
        query: z.string().optional(),
        focusThread: z.boolean().optional(),
      }),
      execute: async (params, { actionIdx, context }) => {
        let targetId =
          params.threadId?.trim() ||
          (!params.query?.trim()
            ? context?.stage?.focusedThreadId || context?.stage?.selectedThreadId || undefined
            : undefined);

        if (!targetId && params.query?.trim()) {
          const resolved = await resolveThreadTargetByQuery(params.query, context);
          if (resolved.thread) {
            targetId = resolved.thread.id;
          } else if (resolved.candidates && resolved.candidates.length > 1) {
            const top = resolved.candidates
              .slice(0, 3)
              .map((c) => `"${c.title}"`)
              .join(', ');
            const msg = `Encontré varios hilos parecidos (${top}). ¿A cuál le envío el mensaje?`;
            return {
              actionIdx,
              type: 'launch_thread',
              ok: false,
              summaryEs: msg,
              spokenSummaryEs: msg,
              error: 'ambiguous_thread_target',
              data: { candidates: resolved.candidates.slice(0, 3) },
            };
          }
        }

        return executeLaunchThreadAction(
          {
            type: 'launch_thread',
            threadId: targetId,
            body: params.body,
            focusThread: params.focusThread,
          },
          actionIdx,
          context
        );
      },
    },
    materialize_voice_session: {
      name: 'materialize_voice_session',
      summary: 'Convertir esta llamada de voz de Argos en un hilo real o mostrar su transcripción en RightDock.',
      paramsHint: '{ target?: thread|split|dock, axis?: vertical|horizontal, title?: string }',
      directorOnly: true,
      schema: z.object({
        target: z.enum(['thread', 'split', 'dock']).optional(),
        axis: z.enum(['vertical', 'horizontal']).optional(),
        title: z.string().optional(),
      }),
      execute: async (params, { actionIdx, context }) =>
        materializeVoiceSessionToThread(params, actionIdx, context),
    },
  },
};
