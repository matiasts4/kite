// Kite Code — RightDock & Drawer Control Capability Pack

import { z } from 'zod';
import { executeControlDockAction } from '../../executor/actions/directorControls';
import type { CapabilityPackSpec } from '../types';

const DOCK_PANELS = [
  'agents',
  'browser',
  'files',
  'diffs',
  'terminal',
  'tasks',
  'prompts',
  'voice-transcript',
  'quotas',
  'skills',
  'odd-tracker',
  'project-roadmap',
  'show',
] as const;

const DockPanelParamsSchema = z.object({
  panel: z.enum(DOCK_PANELS),
  region: z.enum(['right-dock', 'bottom-drawer']).optional(),
  filePath: z.string().optional(),
  url: z.string().optional(),
  taskId: z.string().optional(),
  threadId: z.string().optional(),
});

export const dockPack: CapabilityPackSpec = {
  id: 'dock',
  title: 'Sidebars, RightDock & Panel Controls',
  indexSummary: 'Abrir, enfocar u ocultar la barra lateral izquierda, RightDock (agents, browser, diffs, files, terminal, tasks, voice-transcript) o bottom-drawer.',
  directorOnly: true,
  scope: 'argos_global',
  operations: {
    open_panel: {
      name: 'open_panel',
      summary: 'Abrir o mostrar un panel en RightDock o bottom-drawer.',
      paramsHint: '{ panel: browser|agents|files|diffs|terminal|tasks|prompts|voice-transcript|quotas|skills|odd-tracker|project-roadmap|show, region?, filePath?, url?, taskId? }',
      directorOnly: true,
      scope: 'thread_local',
      schema: DockPanelParamsSchema,
      execute: async (params, { actionIdx, context }) =>
        executeControlDockAction(
          { operation: 'open', ...params },
          actionIdx,
          context
        ),
    },
    close_panel: {
      name: 'close_panel',
      summary: 'Cerrar una pestaña del RightDock o drawer.',
      paramsHint: '{ panel, region? }',
      directorOnly: true,
      scope: 'thread_local',
      schema: z.object({
        panel: z.enum(DOCK_PANELS),
        region: z.enum(['right-dock', 'bottom-drawer']).optional(),
      }),
      execute: async (params, { actionIdx, context }) =>
        executeControlDockAction(
          { operation: 'close', ...params },
          actionIdx,
          context
        ),
    },
    focus_panel: {
      name: 'focus_panel',
      summary: 'Enfocar una pestaña ya abierta en el dock.',
      paramsHint: '{ panel, region? }',
      directorOnly: true,
      scope: 'thread_local',
      schema: z.object({
        panel: z.enum(DOCK_PANELS),
        region: z.enum(['right-dock', 'bottom-drawer']).optional(),
      }),
      execute: async (params, { actionIdx, context }) =>
        executeControlDockAction(
          { operation: 'focus', ...params },
          actionIdx,
          context
        ),
    },
    toggle_dock: {
      name: 'toggle_dock',
      summary: 'Mostrar, ocultar o alternar la barra izquierda, el RightDock derecho o el drawer inferior.',
      paramsHint: '{ visible?: boolean, region?: right-dock|bottom-drawer|left-sidebar }',
      directorOnly: true,
      scope: 'thread_local',
      schema: z.object({
        visible: z.boolean().optional(),
        region: z.enum(['right-dock', 'bottom-drawer', 'left-sidebar']).optional(),
      }),
      execute: async (params, { actionIdx, context }) =>
        executeControlDockAction(
          { operation: 'toggle_dock', ...params },
          actionIdx,
          context
        ),
    },
    toggle_sidebar: {
      name: 'toggle_sidebar',
      summary: 'Mostrar, minimizar u alternar la barra lateral izquierda de navegación y proyectos.',
      paramsHint: '{ visible?: boolean }',
      directorOnly: true,
      scope: 'argos_global',
      schema: z.object({
        visible: z.boolean().optional(),
      }),
      execute: async (params, { actionIdx, context }) =>
        executeControlDockAction(
          { operation: 'toggle_dock', region: 'left-sidebar', visible: params.visible },
          actionIdx,
          context
        ),
    },
    open_transcript: {
      name: 'open_transcript',
      summary: 'Abrir el panel de transcripción en vivo de Voice Mode en el RightDock.',
      paramsHint: '{ threadId?: string }',
      directorOnly: true,
      scope: 'thread_local',
      schema: z.object({
        threadId: z.string().optional(),
      }),
      execute: async (params, { actionIdx, context }) =>
        executeControlDockAction(
          {
            operation: 'open',
            panel: 'voice-transcript',
            region: 'right-dock',
            threadId: params.threadId ?? context?.boundThreadId,
          },
          actionIdx,
          context
        ),
    },
  },
};
