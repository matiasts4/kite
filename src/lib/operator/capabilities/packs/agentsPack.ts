// Kite Code — Autonomous Agents, Subagents & Swarm Capability Pack

import { z } from 'zod';
import * as ipc from '../../../ipc';
import {
  EngineSchema,
  ResolveProactiveItemActionSchema,
  SwarmMemberDraftSchema,
} from '../../contract';
import { executeControlDockAction } from '../../executor/actions/directorControls';
import {
  executeControlSubagentAction,
  executeCoordinateSwarmAction,
} from '../../executor/actions/controlSubagents';
import { listTrackedSubagents } from '../../subagentReturnWatcher';
import { executeLaunchAgentAction } from '../../executor/actions/launchAgent';
import { executePeekWorkStatusAction } from '../../executor/actions/peekWorkspace';
import { executeResolveProactiveAction } from '../../executor/actions/resolveProactive';
import { executeNavigateViewAction } from '../../executor/actions/workspaceOps';
import {
  buildConfirmationRequiredReceipt,
  isArgosDirectorAuthorized,
} from '../authority';
import type { CapabilityPackSpec } from '../types';

export const agentsPack: CapabilityPackSpec = {
  id: 'agents',
  title: 'Autonomous Agents, Subagents & Swarm',
  indexSummary: 'Ver agentes y subagentes en ejecución, enfocar un agente, delegar tareas, resolver Needs You o coordinar swarms.',
  directorOnly: false,
  scope: 'argos_global',
  operations: {
    list_running: {
      name: 'list_running',
      summary: 'Listar agentes y subagentes en ejecución y mostrar la vista Agents en pantalla.',
      paramsHint: '{ onlyActive?: boolean, reveal?: boolean }',
      directorOnly: false,
      schema: z.object({
        onlyActive: z.boolean().optional(),
        reveal: z.boolean().optional(),
      }),
      execute: async (params, { actionIdx, context }) => {
        if (params.reveal !== false && isArgosDirectorAuthorized(context)) {
          await executeNavigateViewAction(
            { type: 'navigate_view', view: 'agents' },
            actionIdx,
            context
          );
        }
        return executePeekWorkStatusAction(
          {
            type: 'peek_work_status',
            scope: 'agents',
            onlyActive: params.onlyActive ?? true,
            includeReplies: true,
          },
          actionIdx,
          context
        );
      },
    },
    inspect_agent: {
      name: 'inspect_agent',
      summary: 'Enfocar un agente autónomo en la vista Agents y resumir su estado y preguntas pendientes.',
      paramsHint: '{ agentQuery: string, reveal?: boolean }',
      directorOnly: false,
      schema: z.object({
        agentQuery: z.string().min(1),
        reveal: z.boolean().optional(),
      }),
      execute: async (params, { actionIdx, context }) => {
        if (params.reveal !== false && isArgosDirectorAuthorized(context)) {
          await executeNavigateViewAction(
            { type: 'navigate_view', view: 'agents', agentQuery: params.agentQuery },
            actionIdx,
            context
          );
        }
        return executePeekWorkStatusAction(
          {
            type: 'peek_work_status',
            scope: 'agents',
            onlyActive: false,
            includeReplies: true,
          },
          actionIdx,
          context
        );
      },
    },
    launch_agent: {
      name: 'launch_agent',
      summary: 'Enviar una tarea a un agente autónomo existente.',
      paramsHint: '{ body: string, agentQuery?: string, provider?, oddMode?: boolean, focusAgent?: boolean }',
      directorOnly: false,
      schema: z.object({
        body: z.string().min(1),
        agentQuery: z.string().optional(),
        provider: EngineSchema.optional(),
        oddMode: z.boolean().optional(),
        focusAgent: z.boolean().optional(),
      }),
      execute: async (params, { actionIdx, context }) =>
        executeLaunchAgentAction(
          { type: 'launch_agent', ...params },
          actionIdx,
          context
        ),
    },
    control_subagent: {
      name: 'control_subagent',
      summary: 'Enviar mensaje, leer hallazgo o cancelar un subagente activo.',
      paramsHint: '{ operation: send|cancel|read_finding, target: string|number, message?, lines?, confirmed?: boolean }',
      directorOnly: false,
      schema: z.object({
        operation: z.enum(['send', 'cancel', 'read_finding']),
        target: z.union([z.string(), z.number()]),
        message: z.string().optional(),
        lines: z.string().optional(),
        confirmed: z.boolean().optional(),
      }),
      execute: async (params, { actionIdx, context, confirmed }) => {
        if (params.operation === 'cancel' && !confirmed && !params.confirmed) {
          return buildConfirmationRequiredReceipt(
            'control_subagent',
            `cancelar subagente ${String(params.target)}`,
            actionIdx
          );
        }
        return executeControlSubagentAction(
          {
            type: 'control_subagent',
            operation: params.operation,
            target: params.target,
            message: params.message,
            lines: params.lines,
          },
          actionIdx,
          context
        );
      },
    },
    resolve_proactive: {
      name: 'resolve_proactive',
      summary: 'Responder un Needs You, aceptar/descartar sugerencia o aprobar una campaña.',
      paramsHint: '{ operation: answer_needs_you|accept_suggestion|dismiss_suggestion|approve_campaign_proposal, targetQuery: string, agentQuery?, answer?, optionId?, confirmed? }',
      directorOnly: false,
      schema: ResolveProactiveItemActionSchema.omit({ type: true }),
      execute: async (params, { actionIdx, context }) =>
        executeResolveProactiveAction(
          { type: 'resolve_proactive_item', ...params },
          actionIdx,
          context
        ),
    },
    coordinate_swarm: {
      name: 'coordinate_swarm',
      summary: 'Consultar o coordinar miembros de un swarm activo.',
      paramsHint: '{ operation: title|add|post|status|kill, swarmName?, members?, targetMember?, message?, channel?, confirmed?: boolean }',
      directorOnly: false,
      schema: z.object({
        operation: z.enum(['title', 'add', 'post', 'status', 'kill']),
        swarmName: z.string().optional(),
        members: z.array(SwarmMemberDraftSchema).optional(),
        targetMember: z.string().optional(),
        message: z.string().optional(),
        channel: z.string().optional(),
        confirmed: z.boolean().optional(),
      }),
      execute: async (params, { actionIdx, context, confirmed }) => {
        if (params.operation === 'kill' && !confirmed && !params.confirmed) {
          return buildConfirmationRequiredReceipt(
            'coordinate_swarm',
            'terminar miembro o swarm',
            actionIdx
          );
        }
        return executeCoordinateSwarmAction(
          { type: 'coordinate_swarm', ...params },
          actionIdx,
          context
        );
      },
    },
    open_subagent: {
      name: 'open_subagent',
      summary: 'Abrir o enfocar un subagente lanzado por Argos o por un hilo en el RightDock.',
      paramsHint: '{ childThreadId?: string, query?: string }',
      directorOnly: true,
      schema: z.object({
        childThreadId: z.string().optional(),
        query: z.string().optional(),
      }),
      execute: async (params, { actionIdx, context }) => {
        const cleanChildId = params.childThreadId?.trim();
        const cleanQuery = params.query?.trim().toLowerCase();
        const tracked = listTrackedSubagents();

        let targetThreadId: string | undefined;
        let targetSubagentId: string | undefined;
        let targetChildId: string | undefined;
        let roleLabel: string | undefined;

        if (cleanChildId) {
          const hit = tracked.find((t) => t.childThreadId === cleanChildId);
          targetChildId = cleanChildId;
          targetSubagentId = cleanChildId;
          targetThreadId = hit?.parentThreadId || cleanChildId;
          roleLabel = hit?.role;
        } else {
          const trackedHit = cleanQuery
            ? tracked.find(
                (t) =>
                  t.role.toLowerCase().includes(cleanQuery) ||
                  t.task.toLowerCase().includes(cleanQuery) ||
                  t.childThreadId.toLowerCase().includes(cleanQuery)
              )
            : tracked[0];
          if (trackedHit) {
            targetChildId = trackedHit.childThreadId;
            targetSubagentId = trackedHit.childThreadId;
            targetThreadId = trackedHit.parentThreadId || trackedHit.childThreadId;
            roleLabel = trackedHit.role;
          } else if (typeof ipc.listAllSubagentRuns === 'function') {
            const snap = await ipc
              .listAllSubagentRuns({ limit: 30, includeHistory: true })
              .catch(() => null);
            const entries = snap?.runs || [];
            const globalHit = cleanQuery
              ? entries.find((e) => {
                  const role = (e.run.role || '').toLowerCase();
                  const prompt = (e.run.prompt || '').toLowerCase();
                  const title = (e.threadTitle || '').toLowerCase();
                  const cid = (e.run.childThreadId || e.run.subagentId || '').toLowerCase();
                  return (
                    role.includes(cleanQuery) ||
                    prompt.includes(cleanQuery) ||
                    title.includes(cleanQuery) ||
                    cid.includes(cleanQuery)
                  );
                })
              : entries[0];
            if (globalHit) {
              targetThreadId = globalHit.threadId;
              targetSubagentId = globalHit.run.subagentId;
              targetChildId = globalHit.run.childThreadId || globalHit.run.subagentId;
              roleLabel = globalHit.run.role;
            }
          }
        }

        if (!targetThreadId || !targetSubagentId) {
          const msg = cleanQuery
            ? `No encontré ningún subagente que coincida con "${params.query}".`
            : 'No encontré ningún subagente reciente para abrir en el panel.';
          return {
            actionIdx,
            type: 'run_capability',
            ok: false,
            summaryEs: msg,
            spokenSummaryEs: msg,
            error: 'subagent_not_found',
          };
        }

        const dockRes = await executeControlDockAction(
          {
            operation: 'open',
            panel: 'agents',
            region: 'right-dock',
            threadId: targetThreadId,
            subagentId: targetSubagentId,
            childThreadId: targetChildId,
          },
          actionIdx,
          context
        );
        if (!dockRes.ok) {
          return dockRes;
        }
        const label = roleLabel ? `el subagente ${roleLabel}` : 'el subagente';
        const spoken = `Abrí ${label} en el panel lateral derecho.`;
        return {
          ...dockRes,
          summaryEs: spoken,
          spokenSummaryEs: spoken,
          data: {
            ...(typeof dockRes.data === 'object' && dockRes.data ? dockRes.data : {}),
            threadId: targetThreadId,
            subagentId: targetSubagentId,
            childThreadId: targetChildId,
            role: roleLabel,
          },
        };
      },
    },
  },
};
