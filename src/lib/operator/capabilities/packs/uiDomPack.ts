// Kite Code — In-App Semantic DOM & Visual Guide Capability Pack
// Gives Argos safe, zero-screenshot control and visual guidance over any visible
// non-sensitive control inside Kite Code (strictly behind Argos Director authority).

import { z } from 'zod';
import { clearStageOverlays } from '../../context/stageOverlayStore';
import {
  collectVisibleInteractiveElements,
  formatElementTableDigest,
  guideUiElement,
  interactWithUiElement,
  stripElementRef,
} from '../../dom/semanticResolver';
import type { CapabilityPackSpec } from '../types';

export const uiDomPack: CapabilityPackSpec = {
  id: 'ui_dom',
  title: 'In-App UI Controls & Visual Guide',
  indexSummary: 'Listar controles visibles (#N), pulsar/alternar/completar UI interna o señalar con Guía visual.',
  directorOnly: true,
  scope: 'argos_global',
  operations: {
    inspect_elements: {
      name: 'inspect_elements',
      summary: 'Listar controles interactivos visibles en Kite (#1..#N, sin contraseñas ni secretos).',
      paramsHint: '{ query?: string, limit?: number }',
      directorOnly: true,
      scope: 'thread_local',
      schema: z.object({
        query: z.string().optional(),
        limit: z.number().int().min(1).max(60).optional(),
      }),
      execute: async (params, { actionIdx }) => {
        const all = collectVisibleInteractiveElements({ limit: params.limit ?? 40 });
        const q = (params.query || '').trim().toLowerCase();
        const filtered = q
          ? all.filter(
              (el) =>
                el.label.toLowerCase().includes(q) ||
                (el.testId || '').toLowerCase().includes(q) ||
                el.role.toLowerCase().includes(q)
            )
          : all;
        const summaries = filtered.map(stripElementRef);
        const digest = formatElementTableDigest(summaries, params.limit ?? 25);
        const summaryEs =
          summaries.length > 0
            ? `Encontré ${summaries.length} controles visibles:\n${digest}`
            : 'No encontré controles visibles que coincidan.';
        return {
          actionIdx,
          type: 'run_capability',
          ok: true,
          summaryEs,
          spokenSummaryEs:
            summaries.length > 0
              ? `Veo ${summaries.length} controles interactivos en pantalla.`
              : 'No veo controles que coincidan en esta vista.',
          data: {
            count: summaries.length,
            elements: summaries,
          },
        };
      },
    },
    interact: {
      name: 'interact',
      summary: 'Hacer clic, alternar toggle/checkbox, enfocar o completar un control visible de Kite por nombre o #N.',
      paramsHint: '{ target: string, action?: click|toggle|focus|fill, text?: string, confirmed?: boolean }',
      directorOnly: true,
      scope: 'argos_global',
      schema: z.object({
        target: z.string().min(1),
        action: z.enum(['click', 'toggle', 'focus', 'fill']).optional(),
        text: z.string().max(500).optional(),
        confirmed: z.boolean().optional(),
      }),
      execute: async (params, { actionIdx, confirmed }) => {
        const res = interactWithUiElement({
          target: params.target,
          action: params.action ?? 'click',
          text: params.text,
          confirmed: Boolean(confirmed || params.confirmed),
        });
        return {
          actionIdx,
          type: 'run_capability',
          ok: res.ok,
          summaryEs: res.summaryEs,
          spokenSummaryEs: res.spokenSummaryEs,
          ...(res.error ? { error: res.error } : {}),
          data: {
            ref: res.ref,
            label: res.label,
            role: res.role,
            action: res.action,
            requiresConfirmation: res.requiresConfirmation,
            candidates: res.candidates,
          },
        };
      },
    },
    guide: {
      name: 'guide',
      summary: 'Modo Guía: señalar y resaltar un control en Kite con flecha/etiqueta sin hacer clic ni modificar nada.',
      paramsHint: '{ target: string, label?: string, style?: highlight|arrow|label, ttlMs?: number }',
      directorOnly: true,
      scope: 'thread_local',
      schema: z.object({
        target: z.string().min(1),
        label: z.string().max(120).optional(),
        style: z.enum(['highlight', 'arrow', 'label']).optional(),
        ttlMs: z.number().int().min(1000).max(20_000).optional(),
      }),
      execute: async (params, { actionIdx }) => {
        const res = guideUiElement({
          target: params.target,
          label: params.label,
          style: params.style ?? 'arrow',
          ttlMs: params.ttlMs,
        });
        return {
          actionIdx,
          type: 'run_capability',
          ok: res.ok,
          summaryEs: res.summaryEs,
          spokenSummaryEs: res.spokenSummaryEs,
          ...(res.error ? { error: res.error } : {}),
          data: {
            ref: res.ref,
            label: res.label,
            rect: res.rect,
            candidates: res.candidates,
          },
        };
      },
    },
    clear_guide: {
      name: 'clear_guide',
      summary: 'Limpiar inmediatamente todas las marcas visuales o guías de Argos en pantalla.',
      paramsHint: '{}',
      directorOnly: true,
      scope: 'thread_local',
      schema: z.object({}).passthrough(),
      execute: async (_params, { actionIdx }) => {
        const cleared = clearStageOverlays();
        return {
          actionIdx,
          type: 'run_capability',
          ok: true,
          summaryEs: cleared > 0 ? 'Limpié las marcas visuales de pantalla.' : 'No había marcas visuales activas.',
          spokenSummaryEs: 'Listo, limpié la pantalla.',
          data: { cleared, silentRealtimeAck: true },
        };
      },
    },
  },
};
