import React, { useEffect, useMemo, useState } from 'react';
import {
  Columns,
  FolderTree,
  Image as ImageIcon,
  Inbox,
  LayoutGrid,
  Layers,
  Terminal,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import {
  pickGalleryPreviewUrl,
  type GalleryPreviewImagesMap,
  type GalleryPreviewVariant,
} from '../../../lib/ipc/galleryPreviews';
import type { TemplateCatalogEntryDto, TemplateWireframeDto } from '../../../lib/ipc/templateCatalog';
import type {
  EffectiveLayoutStructure,
  KiteTemplateManifest,
  TemplateLayoutConfig,
  TemplateThemeDefaults,
} from '../../../lib/templates/templateSchema';
import { deriveWireframeGeometry, safeCssColor, type DerivedWireframeGeometry } from './TemplateMarketplaceCards';
import { useGalleryPreviewImage } from './useGalleryPreviewImage';

export interface LayoutQuickPreviewItem {
  kind: 'layout';
  id: string;
  name: string;
  version: string;
  description: string;
  sizeLabel: string;
  wireframe: TemplateWireframeDto;
  layout?: TemplateLayoutConfig | EffectiveLayoutStructure | null;
  swatches: string[];
  tags: string[];
  previewImageUrl?: string | null;
  previewImages?: GalleryPreviewImagesMap | null;
  allowRemoteImage: boolean;
  isInstalled: boolean;
  isActive: boolean;
  hasUpdate: boolean;
  isDefault?: boolean;
  themeDefaults?: TemplateThemeDefaults | null;
  recommendedMods?: readonly string[];
  catalogEntry?: TemplateCatalogEntryDto;
}

type PreviewWorkMode = 'thread' | 'code';
type LayoutPreviewViewMode = 'image' | 'schematic';
type ZoneKey = 'sidebar' | 'main' | 'dock' | 'bottom' | 'statusbar';

const SIDEBAR_LABELS: Record<DerivedWireframeGeometry['sidebarMode'], string> = {
  'workspace-tree': 'Árbol de workspaces',
  'files-first': 'Explorador de archivos',
  'icon-rail': 'Icon Rail compacto',
  'triage-inbox': 'Bandeja Triage Inbox',
  hidden: 'Oculta',
};

const STAGE_LABELS = (geo: DerivedWireframeGeometry): string => {
  if (geo.stagePreset === 'agent-board') return 'Agent Board (Kanban)';
  if (geo.stagePreset === 'review-studio') return 'Review Studio (Diffs)';
  if (geo.stageArrangement === 'command-center') return 'Command Center (2×2)';
  if (geo.stageArrangement === 'plans-board') return 'Plans Board (Kanban)';
  if (geo.stageArrangement === 'split-pair') return 'Split Par (2 paneles)';
  if (geo.readingMeasure === 'focused') return 'Lectura enfocada (780px)';
  return 'Estándar (fluido)';
};

const DOCK_LABELS = (geo: DerivedWireframeGeometry): string => {
  if (!geo.hasSideDock) return geo.bottomDrawerVisibility === 'open' ? 'Inferior' : 'Oculto';
  if (geo.sideDockSplit) return 'Dock derecho dividido';
  return geo.isWideDock && geo.dockRatioPct ? `Dock derecho ancho (${geo.dockRatioPct}%)` : 'Dock derecho simple';
};

const BOTTOM_LABELS: Record<DerivedWireframeGeometry['bottomDrawerVisibility'], string> = {
  open: 'Abierto (Terminal / Diffs)',
  'peek-strip': 'Tira compacta (Peek strip)',
  closed: 'Cerrado',
};

const ZONE_DESCRIPTIONS: Record<ZoneKey, (geo: DerivedWireframeGeometry, mode: PreviewWorkMode) => string> = {
  sidebar: (geo, mode) =>
    geo.sidebarMode === 'hidden'
      ? 'La barra lateral permanece oculta para maximizar el área de lectura y edición.'
      : mode === 'code'
        ? `Barra lateral (${SIDEBAR_LABELS[geo.sidebarMode]}) en ${geo.sidebarPosition === 'left' ? 'izquierda' : 'derecha'} con archivos del proyecto y ramas.`
        : `Barra lateral (${SIDEBAR_LABELS[geo.sidebarMode]}) en ${geo.sidebarPosition === 'left' ? 'izquierda' : 'derecha'} con hilos, agentes y workspaces.`,
  main: (geo, mode) =>
    mode === 'code'
      ? `Escenario principal en ${STAGE_LABELS(geo)} priorizando código, diffs y terminal.`
      : `Escenario principal en ${STAGE_LABELS(geo)} optimizado para conversar con agentes.`,
  dock: (geo) =>
    geo.hasSideDock
      ? `${DOCK_LABELS(geo)} para Show Canvas, diffs en vivo, navegador o subagentes.`
      : 'Sin dock lateral fijo; el foco queda en el escenario central.',
  bottom: (geo) =>
    geo.bottomDrawerVisibility === 'closed'
      ? 'Drawer inferior cerrado por defecto (disponible bajo demanda).'
      : `Drawer inferior: ${BOTTOM_LABELS[geo.bottomDrawerVisibility]}.`,
  statusbar: (geo) =>
    geo.statusBar === 'visible'
      ? 'Barra de estado visible con rama Git, cuotas y mods compactos.'
      : 'Barra de estado oculta para un lienzo más limpio.',
};

export interface GalleryLayoutPreviewStageProps {
  item: LayoutQuickPreviewItem;
  activeTemplate: KiteTemplateManifest;
}

export const GalleryLayoutPreviewStage: React.FC<GalleryLayoutPreviewStageProps> = ({
  item,
  activeTemplate,
}) => {
  const previewImages = item.previewImages ?? item.catalogEntry?.previewImages ?? null;
  const previewImageUrl = item.previewImageUrl ?? item.catalogEntry?.previewImageUrl ?? null;
  const initialPreviewMode: PreviewWorkMode =
    item.id === 'code-cockpit' && Boolean(previewImages?.code) ? 'code' : 'thread';

  const [previewMode, setPreviewMode] = useState<PreviewWorkMode>(initialPreviewMode);
  const [userViewMode, setUserViewMode] = useState<LayoutPreviewViewMode | null>(null);
  const [isZoomed, setIsZoomed] = useState(false);
  const [failedDataUrl, setFailedDataUrl] = useState<string | null>(null);
  const [pinnedZone, setPinnedZone] = useState<ZoneKey | null>(null);
  const [hoveredZone, setHoveredZone] = useState<ZoneKey | null>(null);
  const highlightedZone = hoveredZone ?? pinnedZone;

  useEffect(() => {
    setPreviewMode(initialPreviewMode);
    setUserViewMode(null);
    setIsZoomed(false);
    setFailedDataUrl(null);
    setPinnedZone(null);
    setHoveredZone(null);
  }, [item.id, initialPreviewMode]);

  const activeVariant: GalleryPreviewVariant = previewMode === 'code' ? 'code' : 'default';
  const activePreviewUrl = pickGalleryPreviewUrl({
    kind: 'layout',
    variant: activeVariant,
    previewImages,
    previewImageUrl,
  });
  const defaultPreviewUrl = pickGalleryPreviewUrl({
    kind: 'layout',
    variant: 'default',
    previewImages,
    previewImageUrl,
  });

  const activePreview = useGalleryPreviewImage({
    kind: 'layout',
    id: item.id,
    variant: activeVariant,
    previewUrl: activePreviewUrl,
    eager: true,
  });

  const shouldFallbackToDefault =
    previewMode === 'code' && !activePreview.loading && activePreview.dataUrl === null;

  const defaultFallbackPreview = useGalleryPreviewImage({
    kind: 'layout',
    id: item.id,
    variant: 'default',
    previewUrl: defaultPreviewUrl,
    eager: true,
    enabled: shouldFallbackToDefault,
  });

  const rawDataUrl =
    activePreview.dataUrl ?? (shouldFallbackToDefault ? defaultFallbackPreview.dataUrl : null);
  const displayDataUrl = rawDataUrl && rawDataUrl !== failedDataUrl ? rawDataUrl : null;
  const isUsingPrimaryFallback =
    shouldFallbackToDefault && activePreview.dataUrl === null && displayDataUrl !== null;
  const hasRealImage = displayDataUrl !== null;
  const effectiveView: LayoutPreviewViewMode =
    userViewMode === 'schematic' ? 'schematic' : hasRealImage ? 'image' : 'schematic';

  const handleSelectPreviewMode = (nextMode: PreviewWorkMode) => {
    setPreviewMode(nextMode);
    setIsZoomed(false);
    setFailedDataUrl(null);
  };

  const handleSelectViewMode = (nextView: LayoutPreviewViewMode) => {
    setUserViewMode(nextView);
    setIsZoomed(false);
  };

  const geo = useMemo(
    () => deriveWireframeGeometry(item.wireframe, item.layout),
    [item.wireframe, item.layout]
  );

  const activeGeo = useMemo(
    () => deriveWireframeGeometry({}, activeTemplate.layout),
    [activeTemplate.layout]
  );

  const accent = safeCssColor(item.wireframe.accent) ?? safeCssColor(item.swatches[2]);
  const surface = safeCssColor(item.wireframe.surface) ?? safeCssColor(item.swatches[0]);
  const ink = safeCssColor(item.wireframe.ink) ?? safeCssColor(item.swatches[3]);
  const muted = safeCssColor(item.wireframe.muted) ?? safeCssColor(item.swatches[1]);

  const shellVars = {
    ...(accent ? { '--tpl-accent': accent } : {}),
    ...(surface ? { '--tpl-surface': surface } : {}),
    ...(ink ? { '--tpl-ink': ink } : {}),
    ...(muted ? { '--tpl-muted': muted } : {}),
  } as React.CSSProperties;

  const diffs = useMemo(() => {
    const rows: Array<{ label: string; value: string }> = [];
    const curSidebar = `${SIDEBAR_LABELS[activeGeo.sidebarMode]} (${activeGeo.sidebarPosition === 'left' ? 'izq.' : 'der.'})`;
    const nextSidebar = `${SIDEBAR_LABELS[geo.sidebarMode]} (${geo.sidebarPosition === 'left' ? 'izq.' : 'der.'})`;
    if (curSidebar !== nextSidebar) rows.push({ label: 'Barra lateral', value: `${curSidebar} → ${nextSidebar}` });

    const curStage = STAGE_LABELS(activeGeo);
    const nextStage = STAGE_LABELS(geo);
    if (curStage !== nextStage) rows.push({ label: 'Escenario', value: `${curStage} → ${nextStage}` });

    const curDock = DOCK_LABELS(activeGeo);
    const nextDock = DOCK_LABELS(geo);
    if (curDock !== nextDock) rows.push({ label: 'Dock', value: `${curDock} → ${nextDock}` });

    if (activeGeo.bottomDrawerVisibility !== geo.bottomDrawerVisibility) {
      rows.push({
        label: 'Drawer inferior',
        value: `${BOTTOM_LABELS[activeGeo.bottomDrawerVisibility]} → ${BOTTOM_LABELS[geo.bottomDrawerVisibility]}`,
      });
    }

    if (activeGeo.statusBar !== geo.statusBar) {
      rows.push({
        label: 'Barra de estado',
        value: `${activeGeo.statusBar === 'visible' ? 'Visible' : 'Oculta'} → ${geo.statusBar === 'visible' ? 'Visible' : 'Oculta'}`,
      });
    }
    return rows;
  }, [activeGeo, geo]);

  const recommendedMods = item.recommendedMods ?? item.wireframe.recommendedMods ?? [];
  const zones: Array<{ key: ZoneKey; label: string }> = [
    { key: 'sidebar', label: 'Barra lateral' },
    { key: 'main', label: 'Escenario' },
    { key: 'dock', label: 'Dock derecho' },
    { key: 'bottom', label: 'Drawer inferior' },
    { key: 'statusbar', label: 'Barra de estado' },
  ];

  const zoneDescription = highlightedZone
    ? ZONE_DESCRIPTIONS[highlightedZone](geo, previewMode)
    : 'Pasa o haz clic sobre una zona para ver qué muestra este layout sin aplicarlo.';

  return (
    <div className="gqp-stage" data-testid="gallery-layout-preview-stage">
      <div className="gqp-stage__bar">
        <div aria-label="Tipo de vista previa del layout" className="gqp-segmented" role="group">
          <button
            aria-pressed={effectiveView === 'image'}
            className="gqp-segmented__btn"
            data-testid="layout-preview-view-image"
            disabled={!hasRealImage}
            onClick={() => handleSelectViewMode('image')}
            title={hasRealImage ? 'Ver captura real del escritorio' : 'Captura real no disponible para este layout'}
            type="button"
          >
            <ImageIcon aria-hidden="true" size={12} />
            <span>Captura real</span>
          </button>
          <button
            aria-pressed={effectiveView === 'schematic'}
            className="gqp-segmented__btn"
            data-testid="layout-preview-view-schematic"
            onClick={() => handleSelectViewMode('schematic')}
            type="button"
          >
            <LayoutGrid aria-hidden="true" size={12} />
            <span>Esquema y cambios</span>
          </button>
        </div>

        <div className="gqp-stage__controls">
          <div aria-label="Modo de previsualización" className="gqp-segmented" role="group">
            <button
              aria-pressed={previewMode === 'thread'}
              className="gqp-segmented__btn"
              data-testid="layout-preview-mode-thread"
              onClick={() => handleSelectPreviewMode('thread')}
              type="button"
            >
              Modo Thread
            </button>
            <button
              aria-pressed={previewMode === 'code'}
              className="gqp-segmented__btn"
              data-testid="layout-preview-mode-code"
              onClick={() => handleSelectPreviewMode('code')}
              type="button"
            >
              Modo Code
            </button>
          </div>
        </div>
      </div>

      {effectiveView === 'image' && displayDataUrl ? (
        <>
          <div
            className="gqp-real-frame"
            data-preview-mode={previewMode}
            data-testid="layout-real-preview-frame"
            data-zoomed={isZoomed ? 'true' : 'false'}
          >
            <div className="gqp-real-frame__head">
              <div className="gqp-real-frame__head-left">
                <div aria-hidden="true" className="gqp-shell-lights">
                  <span className="gqp-shell-light" />
                  <span className="gqp-shell-light" />
                  <span className="gqp-shell-light" />
                </div>
                <span className="gqp-real-frame__title">
                  {`${item.name} · ${
                    isUsingPrimaryFallback
                      ? 'Captura principal (Modo Thread)'
                      : previewMode === 'code'
                        ? 'Modo Code'
                        : 'Modo Thread'
                  }`}
                </span>
              </div>

              <div className="gqp-real-frame__head-right">
                <button
                  aria-label={isZoomed ? 'Restaurar zoom 1x' : 'Acercar captura 1.5x'}
                  aria-pressed={isZoomed}
                  className="gqp-zoom-btn"
                  data-testid="layout-preview-zoom-toggle"
                  onClick={() => setIsZoomed((z) => !z)}
                  type="button"
                >
                  {isZoomed ? <ZoomOut aria-hidden="true" size={13} /> : <ZoomIn aria-hidden="true" size={13} />}
                  <span>{isZoomed ? '1.5×' : '1×'}</span>
                </button>
              </div>
            </div>

            <div
              className={`gqp-real-frame__viewport${isZoomed ? ' gqp-real-frame__viewport--zoomed' : ''}`}
            >
              <img
                alt={`Vista previa real del layout ${item.name} (${previewMode === 'code' ? 'Modo Code' : 'Modo Thread'})`}
                className={`gqp-real-frame__img${isZoomed ? ' gqp-real-frame__img--zoomed' : ''}`}
                data-preview-mode={previewMode}
                data-testid="layout-real-preview-img"
                data-variant={isUsingPrimaryFallback ? 'default' : activeVariant}
                decoding="async"
                onClick={() => setIsZoomed((z) => !z)}
                onError={() => setFailedDataUrl(displayDataUrl)}
                src={displayDataUrl}
              />
            </div>

            {isUsingPrimaryFallback && (
              <div className="gqp-real-frame__caption" data-testid="layout-preview-fallback-caption">
                Mostrando la captura principal (Modo Thread): este layout no incluye una captura dedicada para Modo Code.
              </div>
            )}
          </div>

          <div className="gqp-real-summary">
            <div className="gqp-real-summary__card" data-testid="layout-preview-diff">
              <span className="gqp-detail-label">
                {`Qué cambia vs tu layout actual (${activeTemplate.name})`}
              </span>
              {diffs.length === 0 ? (
                <p className="gqp-detail-text">
                  Comparte la misma estructura base que tu layout activo.
                </p>
              ) : (
                <div className="gqp-real-summary__diffs">
                  {diffs.map((row) => (
                    <span key={row.label} className="gqp-real-diff-pill" title={`${row.label}: ${row.value}`}>
                      <span className="gqp-real-diff-pill__key">{row.label}:</span>
                      <span className="gqp-real-diff-pill__val">{row.value}</span>
                    </span>
                  ))}
                </div>
              )}
            </div>

            <div className="gqp-real-summary__card">
              <span className="gqp-detail-label">Paleta y mods sugeridos</span>
              <div className="gqp-real-summary__meta-row">
                <div className="gqp-swatches" aria-label="Paleta del layout">
                  {item.swatches.slice(0, 4).map((sw, idx) => {
                    const safe = safeCssColor(sw);
                    if (!safe) return null;
                    return (
                      <span
                        key={`${sw}-${idx}`}
                        className="gqp-swatch"
                        style={{ '--swatch-color': safe } as React.CSSProperties}
                        title={safe}
                      />
                    );
                  })}
                </div>
                {recommendedMods.length > 0 ? (
                  <div className="gqp-chip-list">
                    {recommendedMods.map((modId) => (
                      <span key={modId} className="gqp-meta-chip gqp-meta-chip--accent">
                        +{modId}
                      </span>
                    ))}
                  </div>
                ) : (
                  <span className="gqp-detail-text">Sin mods adicionales.</span>
                )}
              </div>
            </div>
          </div>
        </>
      ) : (
        <>
          <div
            className="gqp-shell-frame"
            data-bottom-drawer={geo.bottomDrawerVisibility}
            data-dock-wide={geo.isWideDock ? 'true' : 'false'}
            data-has-side-dock={geo.hasSideDock ? 'true' : 'false'}
            data-highlighted-zone={highlightedZone ?? 'none'}
            data-preview-mode={previewMode}
            data-sidebar={geo.sidebarPosition}
            data-sidebar-mode={geo.sidebarMode}
            data-sidebar-variant={geo.sidebarVariant}
            style={shellVars}
          >
        <div className="gqp-shell-titlebar">
          <div className="gqp-shell-lights" aria-hidden="true">
            <span className="gqp-shell-light" />
            <span className="gqp-shell-light" />
            <span className="gqp-shell-light" />
          </div>
          <span className="gqp-shell-pill">
            {previewMode === 'thread' ? 'Thread · Agentes' : 'Code · Workspace'}
          </span>
          <span className="gqp-shell-zone__label">{item.name}</span>
        </div>

        <div className="gqp-shell-body">
          {geo.sidebarMode !== 'hidden' && (
            <div
              className={`gqp-shell-zone gqp-shell-zone--sidebar${highlightedZone === 'sidebar' ? ' gqp-shell-zone--highlight' : ''}`}
            >
              <div className="gqp-shell-zone__label">
                <span>{geo.sidebarMode === 'icon-rail' ? 'Rail' : SIDEBAR_LABELS[geo.sidebarMode]}</span>
                {geo.sidebarMode === 'triage-inbox' ? <Inbox size={11} /> : <FolderTree size={11} />}
              </div>
              {geo.sidebarMode === 'icon-rail' ? (
                <>
                  <div className="gqp-shell-item gqp-shell-item--accent">H</div>
                  <div className="gqp-shell-item">A</div>
                  <div className="gqp-shell-item">F</div>
                </>
              ) : previewMode === 'code' || geo.sidebarMode === 'files-first' ? (
                <>
                  <div className="gqp-shell-item gqp-shell-item--accent">src/App.tsx</div>
                  <div className="gqp-shell-item">src/views/settings</div>
                  <div className="gqp-shell-item">src-tauri/src</div>
                </>
              ) : geo.sidebarMode === 'triage-inbox' ? (
                <>
                  <div className="gqp-shell-item gqp-shell-item--accent">! Aprobar gate</div>
                  <div className="gqp-shell-item">• Refactor UI</div>
                  <div className="gqp-shell-item">✓ Tests OK</div>
                </>
              ) : (
                <>
                  <div className="gqp-shell-item gqp-shell-item--accent">Hilo activo</div>
                  <div className="gqp-shell-item">Subagentes (3)</div>
                  <div className="gqp-shell-item">Workspace kite</div>
                </>
              )}
            </div>
          )}

          <div
            className={`gqp-shell-zone gqp-shell-zone--main${highlightedZone === 'main' ? ' gqp-shell-zone--highlight' : ''}`}
          >
            <div className="gqp-shell-zone__label">
              <span>{STAGE_LABELS(geo)}</span>
              <Columns size={11} />
            </div>

            {geo.stagePreset === 'agent-board' ? (
              <div className="gqp-shell-kanban">
                <div className="gqp-shell-dock-pane">
                  <span className="gqp-shell-zone__label">Atención</span>
                  <div className="gqp-shell-item gqp-shell-item--accent">Aprobar bash</div>
                </div>
                <div className="gqp-shell-dock-pane">
                  <span className="gqp-shell-zone__label">Trabajando</span>
                  <div className="gqp-shell-item">Refactor UI</div>
                </div>
                <div className="gqp-shell-dock-pane">
                  <span className="gqp-shell-zone__label">Revisar</span>
                  <div className="gqp-shell-item">6 diffs</div>
                </div>
              </div>
            ) : geo.stagePreset === 'review-studio' ? (
              <div className="gqp-shell-split">
                <div className="gqp-shell-dock-pane">
                  <div className="gqp-shell-item gqp-shell-item--accent">M App.tsx (+42/-8)</div>
                  <div className="gqp-shell-item">M Sidebar.tsx (+18/-3)</div>
                </div>
                <div className="gqp-shell-dock-pane">
                  <div className="gqp-shell-item gqp-shell-item--accent">Diff Split / Unificado</div>
                  <div className="gqp-shell-item">Pedir revisión al agente</div>
                </div>
              </div>
            ) : geo.stageArrangement === 'command-center' ? (
              <div className="gqp-shell-grid-2x2">
                <div className="gqp-shell-item gqp-shell-item--accent">Agente 1 · Activo</div>
                <div className="gqp-shell-item">Agente 2 · Revisión</div>
                <div className="gqp-shell-item">Terminal · vitest</div>
                <div className="gqp-shell-item">Diffs · +42 -8</div>
              </div>
            ) : geo.stageArrangement === 'plans-board' ? (
              <div className="gqp-shell-kanban">
                <div className="gqp-shell-dock-pane">
                  <span className="gqp-shell-zone__label">Pendiente</span>
                  <div className="gqp-shell-item">Spec S2</div>
                </div>
                <div className="gqp-shell-dock-pane">
                  <span className="gqp-shell-zone__label">En curso</span>
                  <div className="gqp-shell-item gqp-shell-item--accent">Spec S1</div>
                </div>
                <div className="gqp-shell-dock-pane">
                  <span className="gqp-shell-zone__label">Listo</span>
                  <div className="gqp-shell-item">Design Gate</div>
                </div>
              </div>
            ) : geo.stageArrangement === 'split-pair' ? (
              <div className="gqp-shell-split">
                <div className="gqp-shell-dock-pane">
                  <div className="gqp-shell-item gqp-shell-item--accent">
                    {previewMode === 'code' ? 'Editor · App.tsx' : 'Hilo principal'}
                  </div>
                  <div className="gqp-shell-item">Contexto y diff</div>
                </div>
                <div className="gqp-shell-dock-pane">
                  <div className="gqp-shell-item">
                    {previewMode === 'code' ? 'Diff lado a lado' : 'Hilo secundario'}
                  </div>
                  <div className="gqp-shell-item">Compositor activo</div>
                </div>
              </div>
            ) : geo.readingMeasure === 'focused' ? (
              <div className="gqp-shell-focused">
                <div className="gqp-shell-item gqp-shell-item--accent">
                  {previewMode === 'code' ? 'Vista enfocada 780px · Código' : 'Columna centrada 780px · Lectura'}
                </div>
                <div className="gqp-shell-item">Respuesta estructurada sin distracciones</div>
                <div className="gqp-shell-item">Compositor flotante</div>
              </div>
            ) : (
              <>
                <div className="gqp-shell-item gqp-shell-item--accent">
                  {previewMode === 'code' ? 'Editor principal · Workspace' : 'Conversación con el agente'}
                </div>
                <div className="gqp-shell-item">
                  {previewMode === 'code' ? 'Árbol de archivos y símbolos' : 'Bloques de herramientas y progreso'}
                </div>
                <div className="gqp-shell-item">Compositor · Enviar prompt</div>
              </>
            )}
          </div>

          {geo.hasSideDock && (
            <div
              className={`gqp-shell-zone gqp-shell-zone--dock${highlightedZone === 'dock' ? ' gqp-shell-zone--highlight' : ''}`}
            >
              <div className="gqp-shell-zone__label">
                <span>{geo.sideDockSplit ? 'Dock dividido' : 'Dock derecho'}</span>
                <Layers size={11} />
              </div>
              {geo.sideDockSplit ? (
                <div className="gqp-shell-dock-split">
                  <div className="gqp-shell-dock-pane">
                    <div className="gqp-shell-item gqp-shell-item--accent">Show Canvas</div>
                  </div>
                  <div className="gqp-shell-dock-pane">
                    <div className="gqp-shell-item">
                      {previewMode === 'code' ? 'Diffs activos' : 'Subagentes'}
                    </div>
                  </div>
                </div>
              ) : (
                <>
                  <div className="gqp-shell-item gqp-shell-item--accent">
                    {previewMode === 'code' ? 'Diffs / Terminal' : 'Show / Navegador'}
                  </div>
                  <div className="gqp-shell-item">Inspector de contexto</div>
                </>
              )}
            </div>
          )}

          {geo.bottomDrawerVisibility !== 'closed' && (
            <div
              className={`gqp-shell-zone gqp-shell-zone--bottom${highlightedZone === 'bottom' ? ' gqp-shell-zone--highlight' : ''}`}
            >
              <div className="gqp-shell-zone__label">
                <span>
                  {geo.bottomDrawerVisibility === 'peek-strip'
                    ? 'Tira inferior · Terminal · Diffs · Tareas'
                    : 'Drawer inferior · Terminal'}
                </span>
                <Terminal size={11} />
              </div>
              {geo.bottomDrawerVisibility === 'open' && (
                <div className="gqp-shell-item">$ npm run verify:gate → PASS</div>
              )}
            </div>
          )}
        </div>

        {geo.statusBar === 'visible' && (
          <div
            className={`gqp-shell-statusbar${highlightedZone === 'statusbar' ? ' gqp-shell-zone--highlight' : ''}`}
          >
            <span>feat/agents-platform-v4 · Cuota 78%</span>
            <span>Gate OK · Kite</span>
          </div>
        )}
      </div>

      <div aria-label="Leyenda interactiva de zonas" className="gqp-zone-legend" role="group">
        {zones.map((z) => (
          <button
            key={z.key}
            aria-pressed={pinnedZone === z.key}
            className="gqp-zone-pill"
            onClick={() => setPinnedZone((cur) => (cur === z.key ? null : z.key))}
            onMouseEnter={() => setHoveredZone(z.key)}
            onMouseLeave={() => setHoveredZone((cur) => (cur === z.key ? null : cur))}
            type="button"
          >
            {z.label}
          </button>
        ))}
      </div>

      <div className="gqp-zone-caption" data-testid="layout-preview-zone-caption">
        {zoneDescription}
      </div>

      <div className="gqp-layout-bottom-grid">
        <div className="gqp-detail-card" data-testid="layout-preview-diff">
          <div className="gqp-detail-section">
            <span className="gqp-detail-label">
              {`Qué cambia vs tu layout actual (${activeTemplate.name})`}
            </span>
            {diffs.length === 0 ? (
              <p className="gqp-detail-text">
                Comparte la misma estructura base que tu layout activo.
              </p>
            ) : (
              <div className="gqp-diff-list">
                {diffs.map((row) => (
                  <div key={row.label} className="gqp-diff-row">
                    <span className="gqp-diff-row__label">{row.label}</span>
                    <span className="gqp-diff-row__val">{row.value}</span>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        <div className="gqp-detail-card">
          <div className="gqp-detail-section">
            <span className="gqp-detail-label">Paleta y mods sugeridos</span>
            <div className="gqp-swatches" aria-label="Paleta del layout">
              {item.swatches.slice(0, 4).map((sw, idx) => {
                const safe = safeCssColor(sw);
                if (!safe) return null;
                return (
                  <span
                    key={`${sw}-${idx}`}
                    className="gqp-swatch"
                    style={{ '--swatch-color': safe } as React.CSSProperties}
                    title={safe}
                  />
                );
              })}
            </div>
            {recommendedMods.length > 0 ? (
              <div className="gqp-chip-list">
                {recommendedMods.map((modId) => (
                  <span key={modId} className="gqp-meta-chip gqp-meta-chip--accent">
                    +{modId}
                  </span>
                ))}
              </div>
            ) : (
              <p className="gqp-detail-text">Sin mods adicionales requeridos.</p>
            )}
          </div>
        </div>
      </div>
        </>
      )}
    </div>
  );
};
