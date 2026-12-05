import React, { useEffect, useMemo, useState } from 'react';
import { Columns, FolderTree, Inbox, Layers, Terminal } from 'lucide-react';
import type { TemplateCatalogEntryDto, TemplateWireframeDto } from '../../../lib/ipc/templateCatalog';
import type {
  EffectiveLayoutStructure,
  KiteTemplateManifest,
  TemplateLayoutConfig,
  TemplateThemeDefaults,
} from '../../../lib/templates/templateSchema';
import { deriveWireframeGeometry, safeCssColor, type DerivedWireframeGeometry } from './TemplateMarketplaceCards';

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
type ZoneKey = 'sidebar' | 'main' | 'dock' | 'bottom' | 'statusbar';

const SIDEBAR_LABELS: Record<DerivedWireframeGeometry['sidebarMode'], string> = {
  'workspace-tree': 'Árbol de workspaces',
  'icon-rail': 'Icon Rail compacto',
  'triage-inbox': 'Bandeja Triage Inbox',
  hidden: 'Oculta',
};

const STAGE_LABELS = (geo: DerivedWireframeGeometry): string => {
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
  const [previewMode, setPreviewMode] = useState<PreviewWorkMode>('thread');
  const [pinnedZone, setPinnedZone] = useState<ZoneKey | null>(null);
  const [hoveredZone, setHoveredZone] = useState<ZoneKey | null>(null);
  const highlightedZone = hoveredZone ?? pinnedZone;

  useEffect(() => {
    setPinnedZone(null);
    setHoveredZone(null);
  }, [item.id]);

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
        <span className="gqp-stage__hint">
          Previsualización estructural completa en Modo Thread y Modo Code
        </span>
        <div aria-label="Modo de previsualización" className="gqp-segmented" role="group">
          <button
            aria-pressed={previewMode === 'thread'}
            className="gqp-segmented__btn"
            data-testid="layout-preview-mode-thread"
            onClick={() => setPreviewMode('thread')}
            type="button"
          >
            Modo Thread
          </button>
          <button
            aria-pressed={previewMode === 'code'}
            className="gqp-segmented__btn"
            data-testid="layout-preview-mode-code"
            onClick={() => setPreviewMode('code')}
            type="button"
          >
            Modo Code
          </button>
        </div>
      </div>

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
              ) : previewMode === 'code' ? (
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

            {geo.stageArrangement === 'command-center' ? (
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
    </div>
  );
};
