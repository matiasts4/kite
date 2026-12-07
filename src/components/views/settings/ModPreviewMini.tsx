import React, { useEffect, useMemo, useState } from 'react';
import { Maximize2 } from 'lucide-react';
import {
  pickGalleryPreviewUrl,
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

export type PreviewRegionKey = 'right-dock' | 'sidebar' | 'status-bar';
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

const REGION_ORDER: readonly PreviewRegionKey[] = ['right-dock', 'sidebar', 'status-bar'];
const REGION_TAB_LABELS: Record<PreviewRegionKey, string> = {
  'right-dock': 'Dock',
  sidebar: 'Barra lateral',
  'status-bar': 'Estado',
};
const SIDEBAR_SLOTS = new Set<string>([
  'sidebar', 'sidebar.top-bar', 'sidebar.mod-dock', 'sidebar.footer-slot',
  'thread-row.badge', 'workspace-row.badge', 'agent-row.badge',
]);

const CURATED_SPECS: Record<string, PreviewSpec> = {
  'approvals-triage': { badge: '2 pendientes', tone: 'warn', dockRows: [['bash: npm test', 'Aprobar', 'ok'], ['Show: ¿Continuar?', 'Ir', 'accent']], sidebarLine: '2 aprobaciones', sidebarPill: 'Aprobar', statusText: '2 pendientes · Triage' },
  'git-worktree-pulse': { badge: 'feat/v2 ↑2', tone: 'accent', dockRows: [['App.tsx', '+42 -8', 'ok'], ['modRuntime.ts', '+14 -3', 'accent']], sidebarLine: 'feat/v2 · 2 worktrees', sidebarPill: '4M', statusText: 'feat/v2 ↑2 · 4M' },
  'swarm-mini-tree': { badge: '3 activos', tone: 'running', dockRows: [['coord → worker-1', 'Activo', 'running'], ['coord → worker-2', 'OK', 'ok']], sidebarLine: 'coord · 2 workers', sidebarPill: 'Swarm', statusText: 'Swarm 3/3 · Activo' },
  'quality-gate-pulse': { badge: 'PASS', tone: 'ok', dockRows: [['IPC · Diseño · TSC', 'OK', 'ok'], ['Vitest 42/42', 'Re-run', 'accent']], sidebarLine: 'Gate PASS · 0 err', sidebarPill: 'OK', statusText: 'Gate ✓ · 0 err' },
  'context-cost-meter': { badge: 'Ctx 64%', tone: 'warn', meterClass: 'mod-mini-bar__fill--64', sparkline: true, dockRows: [['Contexto activo', '64%', 'warn'], ['Acción rápida', '/compact', 'accent']], sidebarLine: 'Ctx 64% · Cuota 72%', sidebarPill: '64%', statusText: 'Ctx 64% · 72% cuota' },
  'local-ports-watcher': { badge: '2 puertos', tone: 'ok', dockRows: [[':5173 Vite Dev', 'Abrir', 'accent'], [':3000 API Local', 'Copiar', 'neutral']], sidebarLine: ':5173 · :3000', sidebarPill: '2 activos', statusText: '2 puertos · :5173' },
  'focus-timer': { badge: '25:00', tone: 'accent', meterClass: 'mod-mini-bar__fill--78', dockRows: [['Foco | Sprint', '25:00', 'accent'], ['Racha hoy', '3 ciclos', 'ok']], sidebarLine: '25:00 · Enfoque', sidebarPill: 'Sprint', statusText: '24:12 · Sprint' },
  scratchpad: { badge: '2 pins', tone: 'accent', dockRows: [['App.tsx:42', 'Pin', 'accent'], ['✓ Revisar filtros', '.md', 'ok']], sidebarLine: '+ Nota rápida · 2 pins', sidebarPill: '@file', statusText: '3 notas · 2 pins' },
  'odd-tracker': { badge: '7/10 T#', tone: 'accent', meterClass: 'mod-mini-bar__fill--70', dockRows: [['T11 · Core Mods', 'OK', 'ok'], ['T13 · Galería v2', 'Curso', 'accent']], sidebarLine: 'ODD 70% · 3 pend.', sidebarPill: '7/10', statusText: 'ODD 7/10' },
  show: { badge: 'Show', tone: 'accent', sparkline: true, dockRows: [['KPI + Gráfica', 'Canvas', 'accent'], ['1 pregunta abierta', 'Ver', 'warn']], sidebarLine: 'Show · 1 pregunta', sidebarPill: 'Live', statusText: 'Show · 1 pendiente' },
  quotas: { badge: '78% mín.', tone: 'ok', meterClass: 'mod-mini-bar__fill--78', dockRows: [['Sesión (5h)', '78%', 'ok'], ['Semanal', '32%', 'warn']], sidebarLine: 'Cuota 78% · 2h 15m', sidebarPill: 'OK', statusText: 'Cuota 78% · OK' },
  skills: { badge: '6 skills', tone: 'accent', dockRows: [['Diff Review', 'Usar', 'accent'], ['Quality Gate', 'Usar', 'ok']], sidebarLine: 'Diff · Gate · ODD', sidebarPill: 'Skills', statusText: '6 skills listas' },
  'kite-verse': { badge: 'Observatorio', tone: 'running', diorama: true, dockRows: [['3 pods en vivo', 'Showcase', 'running']], sidebarLine: 'Observatorio · 3 pods', sidebarPill: '3', statusText: 'Observatorio · 3 pods' },
};

export function resolvePreviewRegions(
  allowedRegions: readonly ModRegion[],
  allowedSlots?: readonly ModExtensionSlot[],
  defaultRegion?: ModRegion
): PreviewRegionKey[] {
  const combined = new Set<string>([...allowedRegions, ...(allowedSlots ?? [])]);
  const supported = REGION_ORDER.filter((region) => {
    if (region === 'right-dock') return combined.has('right-dock') || combined.has('bottom-drawer');
    if (region === 'sidebar') return Array.from(combined).some((slot) => SIDEBAR_SLOTS.has(slot));
    return combined.has('status-bar') || combined.has('composer.toolbar');
  });
  return supported.length > 0 ? supported : [defaultRegion ?? 'right-dock'];
}

function buildFallbackSpec(name: string, kind: ModRuntimeKind, widgets?: readonly ModWidgetConfig[]): PreviewSpec {
  if (kind === 'sandboxed-sidecar') {
    return { badge: 'Sidecar aislado', tone: 'running', dockRows: [['Sidecar aislado', 'Vista', 'running'], [name, 'Seguro', 'ok']], sidebarLine: 'Sidecar aislado', sidebarPill: 'Activo', statusText: `${name} · Sidecar` };
  }
  if (kind === 'sandboxed-mcp') {
    return { badge: 'App MCP aislada', tone: 'running', dockRows: [['App MCP aislada', 'MCP', 'running'], [name, 'CSP', 'ok']], sidebarLine: 'App MCP aislada', sidebarPill: 'MCP', statusText: `${name} · MCP` };
  }
  const first = widgets?.[0]?.label ?? name;
  return { badge: 'En vivo', tone: 'accent', dockRows: [[first, 'OK', 'accent'], [widgets?.[1]?.label ?? 'Estado en vivo', 'Activo', 'neutral']], sidebarLine: first, sidebarPill: 'OK', statusText: `${first} · OK` };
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
  onQuickPreview,
}) => {
  const regions = useMemo(
    () => resolvePreviewRegions(allowedRegions, allowedSlots, defaultRegion),
    [allowedRegions, allowedSlots, defaultRegion]
  );
  const initialRegion: PreviewRegionKey =
    defaultRegion && regions.includes(defaultRegion) ? defaultRegion : regions[0];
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
  const { dataUrl, containerRef } = useGalleryPreviewImage({
    kind: 'mod',
    id: modId,
    variant: selectedRegion,
    previewUrl: resolvedPreviewUrl,
    eager: false,
  });
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const showRealImg = Boolean(dataUrl && failedSrc !== dataUrl);

  const spec = CURATED_SPECS[modId] ?? buildFallbackSpec(name, runtimeKind, widgets);

  return (
    <div className="mod-mini" data-preview-region={selectedRegion} data-testid={`mod-preview-mini-${modId}`}>
      <div className="mod-mini__top">
        <div aria-label={`Vista previa por región de ${name}`} className="mod-mini__tabs" role="tablist">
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
              {REGION_TAB_LABELS[region]}
            </button>
          ))}
        </div>
      </div>

      <div
        ref={containerRef}
        aria-label={onQuickPreview ? `Abrir vista rápida de ${name}` : undefined}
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
            <span>Ampliar</span>
          </span>
        )}
        {showRealImg ? (
          <img
            alt={`Vista previa real de ${name || modId}`}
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
