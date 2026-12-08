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

export type PreviewRegionKey = 'right-dock' | 'sidebar' | 'status-bar' | 'composer';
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
  diorama?: boolean;
}

const REGION_ORDER: readonly PreviewRegionKey[] = ['right-dock', 'sidebar', 'composer', 'status-bar'];
const REGION_TAB_KEYS: Record<PreviewRegionKey, SettingsCustomizationMessageKey> = {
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
    case 'git-worktree-pulse':
      return {
        badge: 'feat/v2 ↑2',
        tone: 'accent',
        dockRows: [['App.tsx', '+42 -8', 'ok'], ['modRuntime.ts', '+14 -3', 'accent']],
        sidebarLine: 'feat/v2 · 2 worktrees',
        sidebarPill: '4M',
        statusText: 'feat/v2 ↑2 · 4M',
      };
    case 'swarm-mini-tree':
      return pickLocale(
        {
          en: {
            badge: '3 active',
            tone: 'running',
            dockRows: [['coord → worker-1', 'Active', 'running'], ['coord → worker-2', 'OK', 'ok']],
            sidebarLine: 'coord · 2 workers',
            sidebarPill: 'Swarm',
            statusText: 'Swarm 3/3 · Active',
          },
          es: {
            badge: '3 activos',
            tone: 'running',
            dockRows: [['coord → worker-1', 'Activo', 'running'], ['coord → worker-2', 'OK', 'ok']],
            sidebarLine: 'coord · 2 workers',
            sidebarPill: 'Swarm',
            statusText: 'Swarm 3/3 · Activo',
          },
        },
        locale
      );
    case 'quality-gate-pulse':
      return {
        badge: 'PASS',
        tone: 'ok',
        dockRows: [
          [pickLocale({ en: 'IPC · Design · TSC', es: 'IPC · Diseño · TSC' }, locale), 'OK', 'ok'],
          ['Vitest 42/42', 'Re-run', 'accent'],
        ],
        sidebarLine: 'Gate PASS · 0 err',
        sidebarPill: 'OK',
        statusText: 'Gate ✓ · 0 err',
      };
    case 'context-cost-meter':
      return pickLocale(
        {
          en: {
            badge: 'Ctx 64%',
            tone: 'warn',
            meterClass: 'mod-mini-bar__fill--64',
            sparkline: true,
            dockRows: [['Active context', '64%', 'warn'], ['Quick action', '/compact', 'accent']],
            sidebarLine: 'Ctx 64% · Quota 72%',
            sidebarPill: '64%',
            statusText: 'Ctx 64% · 72% quota',
          },
          es: {
            badge: 'Ctx 64%',
            tone: 'warn',
            meterClass: 'mod-mini-bar__fill--64',
            sparkline: true,
            dockRows: [['Contexto activo', '64%', 'warn'], ['Acción rápida', '/compact', 'accent']],
            sidebarLine: 'Ctx 64% · Cuota 72%',
            sidebarPill: '64%',
            statusText: 'Ctx 64% · 72% cuota',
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
            badge: 'Observatory',
            tone: 'running',
            diorama: true,
            dockRows: [['3 live pods', 'Showcase', 'running']],
            sidebarLine: 'Observatory · 3 pods',
            sidebarPill: '3',
            statusText: 'Observatory · 3 pods',
          },
          es: {
            badge: 'Observatorio',
            tone: 'running',
            diorama: true,
            dockRows: [['3 pods en vivo', 'Showcase', 'running']],
            sidebarLine: 'Observatorio · 3 pods',
            sidebarPill: '3',
            statusText: 'Observatorio · 3 pods',
          },
        },
        locale
      );
    case 'scripts-runner':
      return pickLocale(
        {
          en: {
            badge: '4 scripts',
            tone: 'accent',
            dockRows: [['verify:gate', 'Run', 'ok'], ['vitest run', 'Run', 'accent']],
            sidebarLine: 'dev · test · verify:gate',
            sidebarPill: 'Scripts',
            statusText: 'Scripts · 4 ready',
          },
          es: {
            badge: '4 scripts',
            tone: 'accent',
            dockRows: [['verify:gate', 'Ejecutar', 'ok'], ['vitest run', 'Ejecutar', 'accent']],
            sidebarLine: 'dev · test · verify:gate',
            sidebarPill: 'Scripts',
            statusText: 'Scripts · 4 listos',
          },
        },
        locale
      );
    case 'git-timeline':
      return {
        badge: '16 commits',
        tone: 'accent',
        dockRows: [['feat/agents-v4 · ↑2', 'HEAD', 'accent'], ['src/quota.ts', '+14 -3', 'ok']],
        sidebarLine: 'feat/v4 · 16 commits',
        sidebarPill: 'Git',
        statusText: 'feat/v4 · ↑2',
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
    case 'agent-trail':
      return pickLocale(
        {
          en: {
            badge: '3 active',
            tone: 'running',
            dockRows: [['coordinator · App.tsx', 'Active', 'running'], ['5 files touched', 'Open', 'accent']],
            sidebarLine: '3 agents · 5 files',
            sidebarPill: 'Trail',
            statusText: 'Trail · 5 files',
          },
          es: {
            badge: '3 activos',
            tone: 'running',
            dockRows: [['coordinator · App.tsx', 'Activo', 'running'], ['5 archivos tocados', 'Abrir', 'accent']],
            sidebarLine: '3 agentes · 5 archivos',
            sidebarPill: 'Trail',
            statusText: 'Trail · 5 archivos',
          },
        },
        locale
      );
    case 'session-radar':
      return pickLocale(
        {
          en: {
            badge: 'Ctx 42%',
            tone: 'ok',
            meterClass: 'mod-mini-bar__fill--78',
            sparkline: true,
            dockRows: [['Context · 42%', '/compact', 'ok'], ['Claude quota 78%', 'OK', 'accent']],
            sidebarLine: 'Ctx 42% · Quota 78%',
            sidebarPill: '78%',
            statusText: 'Ctx 42% · Quota 78%',
          },
          es: {
            badge: 'Ctx 42%',
            tone: 'ok',
            meterClass: 'mod-mini-bar__fill--78',
            sparkline: true,
            dockRows: [['Contexto · 42%', '/compact', 'ok'], ['Cuota Claude 78%', 'OK', 'accent']],
            sidebarLine: 'Ctx 42% · Cuota 78%',
            sidebarPill: '78%',
            statusText: 'Ctx 42% · Cuota 78%',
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
  defaultRegion?: ModRegion
): PreviewRegionKey[] {
  const hasExplicitSlots = Array.isArray(allowedSlots) && allowedSlots.length > 0;
  const combined = new Set<string>(hasExplicitSlots ? allowedSlots : allowedRegions);
  const supported = REGION_ORDER.filter((region) => {
    if (region === 'right-dock') return combined.has('right-dock') || combined.has('bottom-drawer');
    if (region === 'sidebar') return Array.from(combined).some((slot) => SIDEBAR_SLOTS.has(slot));
    if (region === 'composer') return combined.has('composer.toolbar') || combined.has('composer');
    return combined.has('status-bar');
  });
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
  defaultRegion?: ModRegion;
  widgets?: readonly ModWidgetConfig[];
  previewImageUrl?: string | null;
  previewImages?: GalleryPreviewImagesMap | null;
  previewImageSha256?: string | null;
  onQuickPreview?: () => void;
}

export const ModPreviewMini: React.FC<ModPreviewMiniProps> = ({
  modId,
  name,
  runtimeKind,
  allowedRegions,
  allowedSlots,
  defaultRegion,
  widgets,
  previewImageUrl,
  previewImages,
  previewImageSha256,
  onQuickPreview,
}) => {
  const { locale, t } = useMessages(settingsCustomizationMessages);
  const regions = useMemo(
    () => resolvePreviewRegions(allowedRegions, allowedSlots, defaultRegion),
    [allowedRegions, allowedSlots, defaultRegion]
  );
  const initialRegion: PreviewRegionKey =
    defaultRegion && regions.includes(defaultRegion as PreviewRegionKey)
      ? (defaultRegion as PreviewRegionKey)
      : regions[0];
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
            {selectedRegion === 'right-dock' && (
          <div className="mod-mini__dock">
            <div className="mod-mini__head">
              <span className="mod-mini__title-wrap">
                <span className={`mod-mini__dot mod-mini__dot--${spec.tone}`} />
                <span className="mod-mini__title">{name}</span>
              </span>
              <span className={`mod-mini__pill mod-mini__pill--${spec.tone}`}>{spec.badge}</span>
            </div>
            {spec.diorama ? (
              <svg aria-hidden="true" className="mod-mini__diorama" data-preview-diorama={modId} viewBox="0 0 180 42">
                <line className="mod-mini__dio-link" x1="36" x2="90" y1="26" y2="14" />
                <line className="mod-mini__dio-link" x1="90" x2="144" y1="14" y2="26" />
                <circle className="mod-mini__dio-pod mod-mini__dio-pod--ok" cx="36" cy="26" r="7" />
                <circle className="mod-mini__dio-pod mod-mini__dio-pod--accent" cx="90" cy="14" r="9" />
                <circle className="mod-mini__dio-pod mod-mini__dio-pod--run" cx="144" cy="26" r="7" />
              </svg>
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
