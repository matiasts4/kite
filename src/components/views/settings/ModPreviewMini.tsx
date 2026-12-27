import React, { useEffect, useMemo, useState } from 'react';
import { Maximize2 } from 'lucide-react';
import { pickLocale, useMessages, type AppLocale } from '../../../lib/i18n';
import {
  settingsCustomizationMessages,
  type SettingsCustomizationMessageKey,
} from '../../../lib/i18n/messages/settingsCustomization';
import {
  pickGalleryPreviewUrl,
  resolveExpectedPreviewSha256,
  type GalleryPreviewImagesMap,
} from '../../../lib/ipc/galleryPreviews';
import type {
  ModCategory,
  ModExtensionSlot,
  ModRegion,
  ModRuntimeKind,
  ModWidgetConfig,
} from '../../../lib/mods/modTypes';
import { useGalleryPreviewImage } from './useGalleryPreviewImage';
import './mod-preview-mini.css';

export type PreviewRegionKey = 'titlebar' | 'right-dock' | 'sidebar' | 'status-bar' | 'composer';
type PreviewTone = 'neutral' | 'accent' | 'ok' | 'warn' | 'running';
type PreviewRow = readonly [label: string, tag: string, tone: PreviewTone];

interface PreviewSpec {
  badge: string;
  tone: PreviewTone;
  dockRows: readonly PreviewRow[];
  sidebarLine: string;
  sidebarPill: string;
  statusText: string;
  meterClass?: string;
  sparkline?: boolean;
  studioGrid?: boolean;
}

const REGION_ORDER: readonly PreviewRegionKey[] = [
  'titlebar',
  'right-dock',
  'sidebar',
  'composer',
  'status-bar',
];
const REGION_TAB_KEYS: Record<PreviewRegionKey, SettingsCustomizationMessageKey> = {
  titlebar: 'slotCompactTitlebarPill',
  'right-dock': 'filterDock',
  sidebar: 'filterSidebar',
  composer: 'slotCompactComposer',
  'status-bar': 'filterStatusBar',
};
const SIDEBAR_SLOTS = new Set<string>([
  'sidebar', 'sidebar.top-bar', 'sidebar.mod-dock', 'sidebar.footer-slot',
  'thread-row.badge', 'workspace-row.badge', 'agent-row.badge',
]);

function getCuratedPreviewSpec(modId: string, locale: AppLocale): PreviewSpec | null {
  switch (modId) {
    case 'quick-notes':
      return pickLocale(
        {
          en: {
            badge: '3 open',
            tone: 'accent',
            dockRows: [
              ['Polish queued messages UI', 'Evolution', 'accent'],
              ['Sync mobile capture bar', 'Suggested', 'ok'],
            ],
            sidebarLine: '3 ideas · Mobile sync',
            sidebarPill: 'Add',
            statusText: 'Ideas 3 · 1 suggested',
          },
          es: {
            badge: '3 pendientes',
            tone: 'accent',
            dockRows: [
              ['Mejorar UI de mensajes en cola', 'Evolution', 'accent'],
              ['Sincronizar captura móvil', 'Sugerida', 'ok'],
            ],
            sidebarLine: '3 ideas · Sync móvil',
            sidebarPill: 'Anotar',
            statusText: 'Notas 3 · 1 sugerida',
          },
        },
        locale
      );
    case 'approvals-triage':
      return pickLocale(
        {
          en: {
            badge: '2 pending',
            tone: 'warn',
            dockRows: [['bash: npm test', 'Approve', 'ok'], ['Show: Continue?', 'Go', 'accent']],
            sidebarLine: '2 approvals',
            sidebarPill: 'Approve',
            statusText: '2 pending · Triage',
          },
          es: {
            badge: '2 pendientes',
            tone: 'warn',
            dockRows: [['bash: npm test', 'Aprobar', 'ok'], ['Show: ¿Continuar?', 'Ir', 'accent']],
            sidebarLine: '2 aprobaciones',
            sidebarPill: 'Aprobar',
            statusText: '2 pendientes · Triage',
          },
        },
        locale
      );
    case 'agent-radar':
      return pickLocale(
        {
          en: {
            badge: '3 active',
            tone: 'running',
            dockRows: [['coord → worker-1', 'Active', 'running'], ['5 files touched', 'Open', 'accent']],
            sidebarLine: 'coord · 2 workers',
            sidebarPill: 'Radar',
            statusText: 'Agents 3/3 · 5 files',
          },
          es: {
            badge: '3 activos',
            tone: 'running',
            dockRows: [['coord → worker-1', 'Activo', 'running'], ['5 archivos tocados', 'Abrir', 'accent']],
            sidebarLine: 'coord · 2 workers',
            sidebarPill: 'Radar',
            statusText: 'Agentes 3/3 · 5 archivos',
          },
        },
        locale
      );
    case 'mcp-hub':
      return pickLocale(
        {
          en: {
            badge: '4 ready',
            tone: 'ok',
            dockRows: [['GitHub MCP · 14 tools', 'Connected', 'ok'], ['Stripe MCP · HTTP', 'Setup', 'warn']],
            sidebarLine: 'MCP 4/5 · 38 tools',
            sidebarPill: 'Status',
            statusText: 'MCP 4/5 ready',
          },
          es: {
            badge: '4 listos',
            tone: 'ok',
            dockRows: [['GitHub MCP · 14 herr.', 'Conectado', 'ok'], ['Stripe MCP · HTTP', 'Config.', 'warn']],
            sidebarLine: 'MCP 4/5 · 38 herr.',
            sidebarPill: 'Estado',
            statusText: 'MCP 4/5 listos',
          },
        },
        locale
      );
    case 'context-radar':
      return pickLocale(
        {
          en: {
            badge: '42% ctx',
            tone: 'ok',
            dockRows: [['84k / 200k tokens', 'Healthy', 'ok'], ['kite ctx saved -31%', '/compact', 'accent']],
            sidebarLine: 'CTX 42% · -31% saved',
            sidebarPill: 'Status',
            statusText: 'CTX 42% · -31%',
          },
          es: {
            badge: '42% ctx',
            tone: 'ok',
            dockRows: [['84k / 200k tokens', 'Óptimo', 'ok'], ['kite ctx ahorró -31%', '/compact', 'accent']],
            sidebarLine: 'CTX 42% · -31% ahorro',
            sidebarPill: 'Estado',
            statusText: 'CTX 42% · -31%',
          },
        },
        locale
      );
    case 'git-workbench':
      return pickLocale(
        {
          en: {
            badge: '3 dirty · #42',
            tone: 'warn',
            dockRows: [['Working tree · 3 files', 'Diffs', 'warn'], ['PR #42 · 2/3 CI checks', 'Inspect', 'accent']],
            sidebarLine: 'feat/pilot · ↑2 ↓0 · 3M',
            sidebarPill: 'PR #42',
            statusText: 'feat/pilot ↑2 · 3M · #42',
          },
          es: {
            badge: '3 cambios · #42',
            tone: 'warn',
            dockRows: [['Árbol de trabajo · 3 arch.', 'Diffs', 'warn'], ['PR #42 · 2/3 CI checks', 'Ver', 'accent']],
            sidebarLine: 'feat/pilot · ↑2 ↓0 · 3M',
            sidebarPill: 'PR #42',
            statusText: 'feat/pilot ↑2 · 3M · #42',
          },
        },
        locale
      );
    case 'decisions-inbox':
      return pickLocale(
        {
          en: {
            badge: '2 asks',
            tone: 'warn',
            dockRows: [['Approve verify:gate push', '1–9', 'warn'], ['PR #142 ready to review', 'Open', 'accent']],
            sidebarLine: '2 asks · 3 finds · 1 PR',
            sidebarPill: '1–9',
            statusText: 'Decisions · 2 Asks',
          },
          es: {
            badge: '2 pendientes',
            tone: 'warn',
            dockRows: [['Aprobar push verify:gate', '1–9', 'warn'], ['PR #142 lista', 'Abrir', 'accent']],
            sidebarLine: '2 asks · 3 finds · 1 PR',
            sidebarPill: '1–9',
            statusText: 'Decisiones · 2',
          },
        },
        locale
      );
    case 'usage-insights':
      return pickLocale(
        {
          en: {
            badge: '42% ctx',
            tone: 'ok',
            meterClass: 'mod-mini-bar__fill--78',
            dockRows: [['Prompt cache · 91% hit', 'exp. 4m', 'ok'], ['53-week token heatmap', '64%', 'accent']],
            sidebarLine: 'CTX 42% · cache 91%',
            sidebarPill: 'exp 4m',
            statusText: 'CTX 42% · exp. 4m',
          },
          es: {
            badge: '42% ctx',
            tone: 'ok',
            meterClass: 'mod-mini-bar__fill--78',
            dockRows: [['Caché · 91% acierto', 'exp. 4m', 'ok'], ['Mapa 53 semanas', '64%', 'accent']],
            sidebarLine: 'CTX 42% · caché 91%',
            sidebarPill: 'exp 4m',
            statusText: 'CTX 42% · exp. 4m',
          },
        },
        locale
      );
    case 'kitespace-spaces':
      return pickLocale(
        {
          en: {
            badge: '2w/1a spaces',
            tone: 'ok',
            dockRows: [['+ New Space · Chat / Terminal', 'Warm +2', 'accent'], ['Solo refactor · 2 files', 'Land', 'ok']],
            sidebarLine: 'Spaces · 2w/1a · Land / Diff',
            sidebarPill: 'Spaces',
            statusText: 'Spaces 2w/1a · Warm Pool',
          },
          es: {
            badge: '2w/1a espacios',
            tone: 'ok',
            dockRows: [['+ Nuevo Espacio · Chat / Terminal', 'Warm +2', 'accent'], ['Solo refactor · 2 archivos', 'Land', 'ok']],
            sidebarLine: 'Espacios · 2w/1a · Land / Diff',
            sidebarPill: 'Espacios',
            statusText: 'Espacios 2w/1a · Warm Pool',
          },
        },
        locale
      );
    case 'kitespace-slots':
      return pickLocale(
        {
          en: {
            badge: '3w/2l slots',
            tone: 'ok',
            dockRows: [['KiteSpace · Warm Pool', 'Active', 'ok'], ['3 warm · 2 leased · 0 dirty', 'Prune', 'accent']],
            sidebarLine: 'KiteSpace · 3w/2l slots',
            sidebarPill: 'Slots',
            statusText: 'Space 3w/2l · Warm Pool',
          },
          es: {
            badge: '3w/2l slots',
            tone: 'ok',
            dockRows: [['KiteSpace · Warm Pool', 'Activo', 'ok'], ['3 warm · 2 uso · 0 sucios', 'Limpiar', 'accent']],
            sidebarLine: 'KiteSpace · 3w/2l slots',
            sidebarPill: 'Slots',
            statusText: 'Space 3w/2l · Warm Pool',
          },
        },
        locale
      );
    case 'peer-radar-mini':
      return pickLocale(
        {
          en: {
            badge: '2tx · ~180t',
            tone: 'warn',
            dockRows: [['@worker-1 · active tx', 'advisory', 'warn'], ['symbolConflicts · publicDeltas', 'Radar', 'accent']],
            sidebarLine: '2 txs · 1 advisory',
            sidebarPill: 'Peers',
            statusText: 'Peers 2tx · ~180 tok',
          },
          es: {
            badge: '2tx · ~180t',
            tone: 'warn',
            dockRows: [['@worker-1 · tx activa', 'advisory', 'warn'], ['symbolConflicts · publicDeltas', 'Radar', 'accent']],
            sidebarLine: '2 txs · 1 advisory',
            sidebarPill: 'Pares',
            statusText: 'Pares 2tx · ~180 tok',
          },
        },
        locale
      );
    case 'kitespace-bridge':
      return pickLocale(
        {
          en: {
            badge: 'KS × CTX',
            tone: 'ok',
            meterClass: 'mod-mini-bar__fill--78',
            dockRows: [['3w/2l slots · kite-ctx online', '-34%', 'ok'], ['Cache hit 78% · 19 entries', 'Refresh', 'accent']],
            sidebarLine: '3w/2l · -34% · 78% cache',
            sidebarPill: 'Pulse',
            statusText: 'KS 3w/2l · -34%',
          },
          es: {
            badge: 'KS × CTX',
            tone: 'ok',
            meterClass: 'mod-mini-bar__fill--78',
            dockRows: [['3w/2l slots · kite-ctx en línea', '-34%', 'ok'], ['Caché 78% · 19 entradas', 'Refrescar', 'accent']],
            sidebarLine: '3w/2l · -34% · 78% caché',
            sidebarPill: 'Pulso',
            statusText: 'KS 3w/2l · -34%',
          },
        },
        locale
      );
    case 'local-ports-watcher':
      return pickLocale(
        {
          en: {
            badge: '2 ports',
            tone: 'ok',
            dockRows: [[':5173 Vite Dev', 'Open', 'accent'], [':3000 Local API', 'Copy', 'neutral']],
            sidebarLine: ':5173 · :3000',
            sidebarPill: '2 active',
            statusText: '2 ports · :5173',
          },
          es: {
            badge: '2 puertos',
            tone: 'ok',
            dockRows: [[':5173 Vite Dev', 'Abrir', 'accent'], [':3000 API Local', 'Copiar', 'neutral']],
            sidebarLine: ':5173 · :3000',
            sidebarPill: '2 activos',
            statusText: '2 puertos · :5173',
          },
        },
        locale
      );
    case 'focus-timer':
      return pickLocale(
        {
          en: {
            badge: '25:00',
            tone: 'accent',
            meterClass: 'mod-mini-bar__fill--78',
            dockRows: [['Focus | Sprint', '25:00', 'accent'], ['Streak today', '3 cycles', 'ok']],
            sidebarLine: '25:00 · Focus',
            sidebarPill: 'Sprint',
            statusText: '24:12 · Sprint',
          },
          es: {
            badge: '25:00',
            tone: 'accent',
            meterClass: 'mod-mini-bar__fill--78',
            dockRows: [['Foco | Sprint', '25:00', 'accent'], ['Racha hoy', '3 ciclos', 'ok']],
            sidebarLine: '25:00 · Enfoque',
            sidebarPill: 'Sprint',
            statusText: '24:12 · Sprint',
          },
        },
        locale
      );
    case 'scratchpad':
      return pickLocale(
        {
          en: {
            badge: '2 pins',
            tone: 'accent',
            dockRows: [['App.tsx:42', 'Pin', 'accent'], ['✓ Review filters', '.md', 'ok']],
            sidebarLine: '+ Quick note · 2 pins',
            sidebarPill: '@file',
            statusText: '3 notes · 2 pins',
          },
          es: {
            badge: '2 pins',
            tone: 'accent',
            dockRows: [['App.tsx:42', 'Pin', 'accent'], ['✓ Revisar filtros', '.md', 'ok']],
            sidebarLine: '+ Nota rápida · 2 pins',
            sidebarPill: '@file',
            statusText: '3 notas · 2 pins',
          },
        },
        locale
      );
    case 'odd-tracker':
      return pickLocale(
        {
          en: {
            badge: '7/10 T#',
            tone: 'accent',
            meterClass: 'mod-mini-bar__fill--70',
            dockRows: [['T11 · Core Mods', 'OK', 'ok'], ['T13 · Gallery v2', 'Active', 'accent']],
            sidebarLine: 'ODD 70% · 3 open',
            sidebarPill: '7/10',
            statusText: 'ODD 7/10',
          },
          es: {
            badge: '7/10 T#',
            tone: 'accent',
            meterClass: 'mod-mini-bar__fill--70',
            dockRows: [['T11 · Core Mods', 'OK', 'ok'], ['T13 · Galería v2', 'Curso', 'accent']],
            sidebarLine: 'ODD 70% · 3 pend.',
            sidebarPill: '7/10',
            statusText: 'ODD 7/10',
          },
        },
        locale
      );
    case 'project-roadmap':
      return pickLocale(
        {
          en: {
            badge: 'WIP 2/2',
            tone: 'accent',
            meterClass: 'mod-mini-bar__fill--78',
            dockRows: [['Context & QA', 'Focus · 86%', 'accent'], ['Core Daemon', 'Focus · 85%', 'ok']],
            sidebarLine: 'Roadmap · WIP 2/2',
            sidebarPill: 'Focus',
            statusText: 'Roadmap: 4/9 modules · WIP 2/2',
          },
          es: {
            badge: 'WIP 2/2',
            tone: 'accent',
            meterClass: 'mod-mini-bar__fill--78',
            dockRows: [['Context & QA', 'Foco · 86%', 'accent'], ['Core Daemon', 'Foco · 85%', 'ok']],
            sidebarLine: 'Roadmap · WIP 2/2',
            sidebarPill: 'Foco',
            statusText: 'Roadmap: 4/9 módulos · WIP 2/2',
          },
        },
        locale
      );
    case 'show':
      return pickLocale(
        {
          en: {
            badge: 'Show',
            tone: 'accent',
            sparkline: true,
            dockRows: [['KPI + Chart', 'Canvas', 'accent'], ['1 open question', 'View', 'warn']],
            sidebarLine: 'Show · 1 question',
            sidebarPill: 'Live',
            statusText: 'Show · 1 pending',
          },
          es: {
            badge: 'Show',
            tone: 'accent',
            sparkline: true,
            dockRows: [['KPI + Gráfica', 'Canvas', 'accent'], ['1 pregunta abierta', 'Ver', 'warn']],
            sidebarLine: 'Show · 1 pregunta',
            sidebarPill: 'Live',
            statusText: 'Show · 1 pendiente',
          },
        },
        locale
      );
    case 'quotas':
      return pickLocale(
        {
          en: {
            badge: '78% min.',
            tone: 'ok',
            meterClass: 'mod-mini-bar__fill--78',
            dockRows: [['Session (5h)', '78%', 'ok'], ['Weekly', '32%', 'warn']],
            sidebarLine: 'Quota 78% · 2h 15m',
            sidebarPill: 'OK',
            statusText: 'Quota 78% · OK',
          },
          es: {
            badge: '78% mín.',
            tone: 'ok',
            meterClass: 'mod-mini-bar__fill--78',
            dockRows: [['Sesión (5h)', '78%', 'ok'], ['Semanal', '32%', 'warn']],
            sidebarLine: 'Cuota 78% · 2h 15m',
            sidebarPill: 'OK',
            statusText: 'Cuota 78% · OK',
          },
        },
        locale
      );
    case 'skills':
      return pickLocale(
        {
          en: {
            badge: '6 skills',
            tone: 'accent',
            dockRows: [['Diff Review', 'Use', 'accent'], ['Quality Gate', 'Use', 'ok']],
            sidebarLine: 'Diff · Gate · ODD',
            sidebarPill: 'Skills',
            statusText: '6 skills ready',
          },
          es: {
            badge: '6 skills',
            tone: 'accent',
            dockRows: [['Diff Review', 'Usar', 'accent'], ['Quality Gate', 'Usar', 'ok']],
            sidebarLine: 'Diff · Gate · ODD',
            sidebarPill: 'Skills',
            statusText: '6 skills listas',
          },
        },
        locale
      );
    case 'kite-verse':
      return pickLocale(
        {
          en: {
            badge: 'PixelFX Studio',
            tone: 'running',
            studioGrid: true,
            dockRows: [['Pack · Side Prowl', 'Cast', 'running']],
            sidebarLine: 'Studio · 4 zones',
            sidebarPill: '4',
            statusText: 'KiteVerse · Studio',
          },
          es: {
            badge: 'Estudio PixelFX',
            tone: 'running',
            studioGrid: true,
            dockRows: [['Pack · Side Prowl', 'Cast', 'running']],
            sidebarLine: 'Estudio · 4 zonas',
            sidebarPill: '4',
            statusText: 'KiteVerse · Estudio',
          },
        },
        locale
      );
    case 'scripts-runner':
      return pickLocale(
        {
          en: {
            badge: 'Gate + Scripts',
            tone: 'ok',
            dockRows: [['Verify · Typecheck · Test', 'Gate', 'ok'], ['npm run dev', 'Run', 'accent']],
            sidebarLine: 'verify:gate · test · dev',
            sidebarPill: 'Gate',
            statusText: 'Scripts · 4 ready',
          },
          es: {
            badge: 'Gate + Scripts',
            tone: 'ok',
            dockRows: [['Verify · Typecheck · Test', 'Gate', 'ok'], ['npm run dev', 'Correr', 'accent']],
            sidebarLine: 'verify:gate · test · dev',
            sidebarPill: 'Gate',
            statusText: 'Scripts · 4 listos',
          },
        },
        locale
      );
    case 'git-timeline':
      return {
        badge: 'feat/v4 · 4M',
        tone: 'accent',
        dockRows: [['Worktrees · Dirty (4M)', 'Review', 'warn'], ['HEAD · 16 commits ↑2', 'Diffs', 'accent']],
        sidebarLine: 'feat/v4 · 2 worktrees · 4M',
        sidebarPill: '↑2',
        statusText: 'feat/v4 ↑2 · 4M',
      };
    case 'prompt-deck':
      return pickLocale(
        {
          en: {
            badge: '4 macros',
            tone: 'accent',
            dockRows: [['Audit current diff', 'Insert', 'accent'], ['Run tests', 'Insert', 'ok']],
            sidebarLine: '4 macros · {{branch}}',
            sidebarPill: 'Prompts',
            statusText: '4 macros ready',
          },
          es: {
            badge: '4 macros',
            tone: 'accent',
            dockRows: [['Auditar diff actual', 'Insertar', 'accent'], ['Correr tests', 'Insertar', 'ok']],
            sidebarLine: '4 macros · {{branch}}',
            sidebarPill: 'Prompts',
            statusText: '4 macros listos',
          },
        },
        locale
      );
    default:
      return null;
  }
}

export function resolvePreviewRegions(
  allowedRegions: readonly ModRegion[],
  allowedSlots?: readonly ModExtensionSlot[],
  defaultRegion?: ModRegion,
  defaultSlots?: readonly ModExtensionSlot[]
): PreviewRegionKey[] {
  const hasExplicitSlots = Array.isArray(allowedSlots) && allowedSlots.length > 0;
  const combined = new Set<string>(hasExplicitSlots ? allowedSlots : allowedRegions);
  if (Array.isArray(defaultSlots)) {
    for (const slot of defaultSlots) combined.add(slot);
  }
  const supported = REGION_ORDER.filter((region) => {
    if (region === 'titlebar') return combined.has('titlebar.pill') || combined.has('titlebar');
    if (region === 'right-dock') return combined.has('right-dock') || combined.has('bottom-drawer');
    if (region === 'sidebar') return Array.from(combined).some((slot) => SIDEBAR_SLOTS.has(slot));
    if (region === 'composer') return combined.has('composer.toolbar') || combined.has('composer');
    return combined.has('status-bar');
  });
  if (defaultSlots?.includes('titlebar.pill') && supported.includes('titlebar')) {
    const rest = supported.filter((r) => r !== 'titlebar');
    return ['titlebar', ...rest];
  }
  if (supported.length === 0 && combined.has('command-palette.commands')) {
    return ['status-bar'];
  }
  return supported.length > 0 ? supported : [(defaultRegion as PreviewRegionKey) ?? 'right-dock'];
}

function buildFallbackSpec(
  name: string,
  kind: ModRuntimeKind,
  t: (key: SettingsCustomizationMessageKey) => string,
  widgets?: readonly ModWidgetConfig[]
): PreviewSpec {
  if (kind === 'sandboxed-sidecar') {
    const label = t('fallbackSidecarBadge');
    return {
      badge: label,
      tone: 'running',
      dockRows: [[label, t('fallbackViewTag'), 'running'], [name, t('fallbackSafeTag'), 'ok']],
      sidebarLine: label,
      sidebarPill: t('fallbackActiveTag'),
      statusText: `${name} · Sidecar`,
    };
  }
  if (kind === 'sandboxed-mcp') {
    const label = t('fallbackMcpBadge');
    return {
      badge: label,
      tone: 'running',
      dockRows: [[label, 'MCP', 'running'], [name, 'CSP', 'ok']],
      sidebarLine: label,
      sidebarPill: 'MCP',
      statusText: `${name} · MCP`,
    };
  }
  const first = widgets?.[0]?.label ?? name;
  return {
    badge: t('fallbackLiveBadge'),
    tone: 'accent',
    dockRows: [
      [first, 'OK', 'accent'],
      [widgets?.[1]?.label ?? t('fallbackLiveStatus'), t('fallbackActiveTag'), 'neutral'],
    ],
    sidebarLine: first,
    sidebarPill: 'OK',
    statusText: `${first} · OK`,
  };
}

export interface ModPreviewMiniProps {
  modId: string;
  name: string;
  category: ModCategory;
  runtimeKind: ModRuntimeKind;
  allowedRegions: readonly ModRegion[];
  allowedSlots?: readonly ModExtensionSlot[];
  defaultSlots?: readonly ModExtensionSlot[];
  defaultRegion?: ModRegion;
  widgets?: readonly ModWidgetConfig[];
  previewImageUrl?: string | null;
  previewImages?: GalleryPreviewImagesMap | null;
  previewImageSha256?: string | null;
  onQuickPreview?: () => void;
}

export function resolveInitialPreviewRegion(
  regions: readonly PreviewRegionKey[],
  defaultRegion?: ModRegion | string,
  defaultSlots?: readonly ModExtensionSlot[]
): PreviewRegionKey {
  if (defaultSlots?.includes('titlebar.pill') && regions.includes('titlebar')) {
    return 'titlebar';
  }
  if (
    (defaultSlots?.[0] === 'composer.toolbar' ||
      defaultRegion === 'composer.toolbar' ||
      defaultSlots?.includes('composer.toolbar')) &&
    regions.includes('composer')
  ) {
    return 'composer';
  }
  if (defaultRegion && regions.includes(defaultRegion as PreviewRegionKey)) {
    return defaultRegion as PreviewRegionKey;
  }
  return regions[0];
}

export const ModPreviewMini: React.FC<ModPreviewMiniProps> = ({
  modId,
  name,
  runtimeKind,
  allowedRegions,
  allowedSlots,
  defaultSlots,
  defaultRegion,
  widgets,
  previewImageUrl,
  previewImages,
  previewImageSha256,
  onQuickPreview,
}) => {
  const { locale, t } = useMessages(settingsCustomizationMessages);
  const regions = useMemo(
    () => resolvePreviewRegions(allowedRegions, allowedSlots, defaultRegion, defaultSlots),
    [allowedRegions, allowedSlots, defaultRegion, defaultSlots]
  );
  const initialRegion = resolveInitialPreviewRegion(regions, defaultRegion, defaultSlots);
  const [selectedRegion, setSelectedRegion] = useState<PreviewRegionKey>(initialRegion);

  useEffect(() => {
    if (!regions.includes(selectedRegion)) setSelectedRegion(initialRegion);
  }, [regions, selectedRegion, initialRegion]);

  const resolvedPreviewUrl = pickGalleryPreviewUrl({
    kind: 'mod',
    variant: selectedRegion,
    previewImages,
    previewImageUrl,
  });
  const expectedSha256 = resolveExpectedPreviewSha256({
    variant: selectedRegion,
    resolvedUrl: resolvedPreviewUrl,
    previewImageUrl,
    previewImageSha256,
  });
  const { dataUrl, containerRef } = useGalleryPreviewImage({
    kind: 'mod',
    id: modId,
    variant: selectedRegion,
    previewUrl: resolvedPreviewUrl,
    expectedSha256,
    eager: false,
  });
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const showRealImg = Boolean(dataUrl && failedSrc !== dataUrl);

  const spec = getCuratedPreviewSpec(modId, locale) ?? buildFallbackSpec(name, runtimeKind, t, widgets);

  return (
    <div className="mod-mini" data-preview-region={selectedRegion} data-testid={`mod-preview-mini-${modId}`}>
      <div className="mod-mini__top">
        <div aria-label={t('regionPreviewAria', { name })} className="mod-mini__tabs" role="tablist">
          {regions.map((region) => (
            <button
              key={region}
              aria-selected={selectedRegion === region}
              className="mod-mini__tab"
              data-preview-switch={region}
              onClick={() => setSelectedRegion(region)}
              role="tab"
              type="button"
            >
              {t(REGION_TAB_KEYS[region])}
            </button>
          ))}
        </div>
      </div>

      <div
        ref={containerRef}
        aria-label={onQuickPreview ? t('openQuickPreviewAria', { name }) : undefined}
        className={`mod-mini__stage${showRealImg ? ' mod-mini__stage--image' : ''}${onQuickPreview ? ' mod-mini__stage--interactive' : ''}`}
        data-preview-frame={selectedRegion}
        data-preview-mode={showRealImg ? 'image' : 'schematic'}
        onClick={onQuickPreview}
        onKeyDown={
          onQuickPreview
            ? (e) => {
                if (e.key === 'Enter' || e.key === ' ') {
                  e.preventDefault();
                  onQuickPreview();
                }
              }
            : undefined
        }
        role={onQuickPreview ? 'button' : undefined}
        tabIndex={onQuickPreview ? 0 : undefined}
      >
        {onQuickPreview && (
          <span aria-hidden="true" className="mod-mini__expand-pill">
            <Maximize2 size={11} />
            <span>{t('expandLabel')}</span>
          </span>
        )}
        {showRealImg ? (
          <img
            alt={t('realModPreviewAlt', { name: name || modId })}
            className="mod-mini__thumb-img"
            data-preview-region={selectedRegion}
            data-preview-variant={selectedRegion}
            data-testid={`mod-preview-img-${modId}`}
            decoding="async"
            loading="lazy"
            onError={() => setFailedSrc(dataUrl)}
            src={dataUrl!}
          />
        ) : (
          <>
            {selectedRegion === 'titlebar' && (
          <div className="mod-mini__titlebar-wrap" data-preview-titlebar={modId}>
            <div className="mod-mini__titlebar-strip">
              <span className="mod-mini__meta">Kite</span>
              <span className={`mod-mini__pill mod-mini__pill--${spec.tone}`}>
                <span className={`mod-mini__dot mod-mini__dot--${spec.tone}`} />
                <span>{spec.badge}</span>
              </span>
            </div>
            <div className="mod-mini__rows">
              {spec.dockRows.map(([label, tag, tone]) => (
                <div key={label} className="mod-mini__row">
                  <span className="mod-mini__text">{label}</span>
                  <span className={`mod-mini__pill mod-mini__pill--${tone}`}>{tag}</span>
                </div>
              ))}
            </div>
          </div>
        )}

            {selectedRegion === 'right-dock' && (
          <div className="mod-mini__dock">
            <div className="mod-mini__head">
              <span className="mod-mini__title-wrap">
                <span className={`mod-mini__dot mod-mini__dot--${spec.tone}`} />
                <span className="mod-mini__title">{name}</span>
              </span>
              <span className={`mod-mini__pill mod-mini__pill--${spec.tone}`}>{spec.badge}</span>
            </div>
            {spec.studioGrid ? (
              <div className="mod-mini__studio-grid" data-preview-diorama={modId}>
                {pickLocale(
                  {
                    en: [
                      ['Command', 'running'],
                      ['Lab', 'accent'],
                      ['Review', 'warn'],
                      ['Lounge', 'ok'],
                    ],
                    es: [
                      ['Comando', 'running'],
                      ['Lab', 'accent'],
                      ['Revisión', 'warn'],
                      ['Sala', 'ok'],
                    ],
                  },
                  locale
                ).map(([label, dotTone]) => (
                  <div key={label} className="mod-mini__studio-cell">
                    <span className={`mod-mini__dot mod-mini__dot--${dotTone}`} />
                    <span className="mod-mini__text">{label}</span>
                  </div>
                ))}
              </div>
            ) : (
              <>
                {spec.meterClass && (
                  <div className="mod-mini-bar"><span className={`mod-mini-bar__fill ${spec.meterClass}`} /></div>
                )}
                <div className="mod-mini__rows">
                  {spec.dockRows.map(([label, tag, tone]) => (
                    <div key={label} className="mod-mini__row">
                      <span className="mod-mini__text">{label}</span>
                      <span className={`mod-mini__pill mod-mini__pill--${tone}`}>{tag}</span>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        )}

        {selectedRegion === 'sidebar' && (
          <div className="mod-mini__sidebar">
            <div className="mod-mini__box">
              <span className="mod-mini__ghost" />
              <div className="mod-mini__sb-card">
                <span className={`mod-mini__dot mod-mini__dot--${spec.tone}`} />
                <span className="mod-mini__text">{spec.sidebarLine}</span>
                <span className={`mod-mini__pill mod-mini__pill--${spec.tone}`}>{spec.sidebarPill}</span>
              </div>
              {spec.sparkline && (
                <div aria-hidden="true" className="mod-mini__spark">
                  <span className="mod-mini__spark-b mod-mini__spark-b--1" />
                  <span className="mod-mini__spark-b mod-mini__spark-b--2" />
                  <span className="mod-mini__spark-b mod-mini__spark-b--3" />
                  <span className="mod-mini__spark-b mod-mini__spark-b--4" />
                </div>
              )}
            </div>
            <div aria-hidden="true" className="mod-mini__box">
              <span className="mod-mini__ghost" />
              <span className="mod-mini__ghost mod-mini__ghost--short" />
            </div>
          </div>
        )}

        {selectedRegion === 'composer' && (
          <div className="mod-mini__status-wrap">
            <div aria-hidden="true" className="mod-mini__status-canvas"><span className="mod-mini__ghost" /></div>
            <div className="mod-mini__statusbar">
              <span className={`mod-mini__pill mod-mini__pill--${spec.tone}`}>
                <span className={`mod-mini__dot mod-mini__dot--${spec.tone}`} />
                <span>{spec.badge}</span>
              </span>
              <span className="mod-mini__meta">{spec.sidebarPill}</span>
            </div>
          </div>
        )}

        {selectedRegion === 'status-bar' && (
          <div className="mod-mini__status-wrap">
            <div aria-hidden="true" className="mod-mini__status-canvas"><span className="mod-mini__ghost" /></div>
            <div className="mod-mini__statusbar">
              <span className={`mod-mini__pill mod-mini__pill--${spec.tone}`}>
                <span className={`mod-mini__dot mod-mini__dot--${spec.tone}`} />
                <span>{spec.statusText}</span>
              </span>
              <span className="mod-mini__meta">Kite</span>
            </div>
          </div>
        )}
          </>
        )}
      </div>
    </div>
  );
};
