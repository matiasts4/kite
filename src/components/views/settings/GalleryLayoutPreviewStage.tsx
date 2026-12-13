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
import { useMessages, type MessageParams } from '../../../lib/i18n';
import {
  settingsCustomizationMessages,
  type SettingsCustomizationMessageKey,
} from '../../../lib/i18n/messages/settingsCustomization';
import {
  pickGalleryPreviewUrl,
  resolveExpectedPreviewSha256,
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
  previewImageSha256?: string | null;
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

const SIDEBAR_MODE_KEYS: Record<DerivedWireframeGeometry['sidebarMode'], SettingsCustomizationMessageKey> = {
  'workspace-tree': 'sidebarModeWorkspaceTree',
  'files-first': 'sidebarModeFilesFirst',
  'icon-rail': 'sidebarModeIconRail',
  'triage-inbox': 'sidebarModeTriageInbox',
  hidden: 'sidebarModeHidden',
};

const BOTTOM_MODE_KEYS: Record<DerivedWireframeGeometry['bottomDrawerVisibility'], SettingsCustomizationMessageKey> = {
  open: 'bottomOpenLabel',
  'peek-strip': 'bottomPeekLabel',
  closed: 'bottomClosedLabel',
};

type TranslatorFn = (key: SettingsCustomizationMessageKey, params?: MessageParams) => string;

function getStageLabel(geo: DerivedWireframeGeometry, t: TranslatorFn): string {
  if (geo.workspaceCompanion === 'agent-board-left' || geo.topBand === 'agent-board') {
    return 'Agent Board | Live Workspace';
  }
  if (geo.workspaceCompanion === 'mission-array-right' || geo.topBand === 'mission-header') {
    return 'Command Feed | Agent Array';
  }
  if (geo.workspaceCompanion === 'zen-rail-left' || geo.topBand === 'zen-bar') {
    return 'Zen Rail | Focused Workspace';
  }
  if (geo.workspaceCompanion === 'plans-split' || geo.topBand === 'plans-strip') {
    return 'Plans | Live Thread | Spec';
  }
  if (geo.workspaceCompanion === 'code-editor-left' || geo.workspaceCompanion === 'code-editor-top') {
    return 'Code Viewer | Live Workspace';
  }
  if (geo.workspaceCompanion === 'review-diff-left') return 'Diff Split | Live Thread';
  if (geo.stagePreset === 'agent-board') return t('stageLabelAgentBoard');
  if (geo.stagePreset === 'review-studio') return t('stageLabelReviewStudio');
  if (geo.stageArrangement === 'command-center') return t('stageLabelCommandCenter');
  if (geo.stageArrangement === 'plans-board') return t('stageLabelPlansBoard');
  if (geo.stageArrangement === 'split-pair') return t('stageLabelSplitPair');
  if (geo.readingMeasure === 'focused') return t('stageLabelFocused');
  return t('stageLabelStandard');
}

function getDockLabel(geo: DerivedWireframeGeometry, t: TranslatorFn): string {
  if (!geo.hasSideDock) return geo.bottomDrawerVisibility === 'open' ? t('dockLabelInferior') : t('dockLabelHidden');
  if (geo.sideDockSplit) return t('dockLabelSplit');
  return geo.isWideDock && geo.dockRatioPct
    ? t('dockLabelWide', { pct: geo.dockRatioPct })
    : t('dockLabelSimple');
}

function getZoneDescription(
  zone: ZoneKey,
  geo: DerivedWireframeGeometry,
  mode: PreviewWorkMode,
  t: TranslatorFn
): string {
  switch (zone) {
    case 'sidebar':
      if (geo.sidebarMode === 'hidden') return t('zoneDescSidebarHidden');
      return t(mode === 'code' ? 'zoneDescSidebarCode' : 'zoneDescSidebarThread', {
        mode: t(SIDEBAR_MODE_KEYS[geo.sidebarMode]),
        side: geo.sidebarPosition === 'left' ? t('sideLeft') : t('sideRight'),
      });
    case 'main':
      return t(mode === 'code' ? 'zoneDescMainCode' : 'zoneDescMainThread', {
        stage: getStageLabel(geo, t),
      });
    case 'dock':
      return geo.hasSideDock
        ? t('zoneDescDockActive', { dock: getDockLabel(geo, t) })
        : t('zoneDescDockNone');
    case 'bottom':
      return geo.bottomDrawerVisibility === 'closed'
        ? t('zoneDescBottomClosed')
        : t('zoneDescBottomOpen', { label: t(BOTTOM_MODE_KEYS[geo.bottomDrawerVisibility]) });
    case 'statusbar':
      return geo.statusBar === 'visible' ? t('zoneDescStatusVisible') : t('zoneDescStatusHidden');
  }
}

export interface GalleryLayoutPreviewStageProps {
  item: LayoutQuickPreviewItem;
  activeTemplate: KiteTemplateManifest;
}

export const GalleryLayoutPreviewStage: React.FC<GalleryLayoutPreviewStageProps> = ({
  item,
  activeTemplate,
}) => {
  const { t } = useMessages(settingsCustomizationMessages);
  const displayName = item.isDefault ? t('defaultLayoutName') : item.name;
  const previewImages = item.previewImages ?? item.catalogEntry?.previewImages ?? null;
  const previewImageUrl = item.previewImageUrl ?? item.catalogEntry?.previewImageUrl ?? null;
  const previewImageSha256 =
    item.previewImageSha256 ?? item.catalogEntry?.previewImageSha256 ?? null;
  const initialPreviewMode: PreviewWorkMode =
    (item.id === 'workbench' || item.id === 'code-cockpit') && Boolean(previewImages?.code)
      ? 'code'
      : 'thread';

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
    expectedSha256: resolveExpectedPreviewSha256({
      variant: activeVariant,
      resolvedUrl: activePreviewUrl,
      previewImageUrl,
      previewImageSha256,
    }),
    eager: true,
  });

  const shouldFallbackToDefault =
    previewMode === 'code' && !activePreview.loading && activePreview.dataUrl === null;

  const defaultFallbackPreview = useGalleryPreviewImage({
    kind: 'layout',
    id: item.id,
    variant: 'default',
    previewUrl: defaultPreviewUrl,
    expectedSha256: resolveExpectedPreviewSha256({
      variant: 'default',
      resolvedUrl: defaultPreviewUrl,
      previewImageUrl,
      previewImageSha256,
    }),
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
    const curSidebar = `${t(SIDEBAR_MODE_KEYS[activeGeo.sidebarMode])} (${activeGeo.sidebarPosition === 'left' ? t('sideLeftShort') : t('sideRightShort')})`;
    const nextSidebar = `${t(SIDEBAR_MODE_KEYS[geo.sidebarMode])} (${geo.sidebarPosition === 'left' ? t('sideLeftShort') : t('sideRightShort')})`;
    if (curSidebar !== nextSidebar) rows.push({ label: t('diffSidebarLabel'), value: `${curSidebar} → ${nextSidebar}` });

    const curStage = getStageLabel(activeGeo, t);
    const nextStage = getStageLabel(geo, t);
    if (curStage !== nextStage) rows.push({ label: t('diffStageLabel'), value: `${curStage} → ${nextStage}` });

    const curDock = getDockLabel(activeGeo, t);
    const nextDock = getDockLabel(geo, t);
    if (curDock !== nextDock) rows.push({ label: t('diffDockLabel'), value: `${curDock} → ${nextDock}` });

    if (activeGeo.bottomDrawerVisibility !== geo.bottomDrawerVisibility) {
      rows.push({
        label: t('diffBottomLabel'),
        value: `${t(BOTTOM_MODE_KEYS[activeGeo.bottomDrawerVisibility])} → ${t(BOTTOM_MODE_KEYS[geo.bottomDrawerVisibility])}`,
      });
    }

    if (activeGeo.statusBar !== geo.statusBar) {
      rows.push({
        label: t('diffStatusBarLabel'),
        value: `${activeGeo.statusBar === 'visible' ? t('visibleLabel') : t('hiddenLabel')} → ${geo.statusBar === 'visible' ? t('visibleLabel') : t('hiddenLabel')}`,
      });
    }
    return rows;
  }, [activeGeo, geo, t]);

  const recommendedMods = item.recommendedMods ?? item.wireframe.recommendedMods ?? [];
  const zones: Array<{ key: ZoneKey; label: string }> = [
    { key: 'sidebar', label: t('slotSidebar') },
    { key: 'main', label: t('diffStageLabel') },
    { key: 'dock', label: t('slotRightDock') },
    { key: 'bottom', label: t('slotBottomDrawer') },
    { key: 'statusbar', label: t('slotStatusBar') },
  ];

  const zoneDescription = highlightedZone
    ? getZoneDescription(highlightedZone, geo, previewMode, t)
    : t('zoneDefaultCaption');

  return (
    <div className="gqp-stage" data-testid="gallery-layout-preview-stage">
      <div className="gqp-stage__bar">
        <div aria-label={t('layoutPreviewTypeAria')} className="gqp-segmented" role="group">
          <button
            aria-pressed={effectiveView === 'image'}
            className="gqp-segmented__btn"
            data-testid="layout-preview-view-image"
            disabled={!hasRealImage}
            onClick={() => handleSelectViewMode('image')}
            title={hasRealImage ? t('realCaptureAvailableTitle') : t('realCaptureUnavailableTitle')}
            type="button"
          >
            <ImageIcon aria-hidden="true" size={12} />
            <span>{t('realCaptureBtn')}</span>
          </button>
          <button
            aria-pressed={effectiveView === 'schematic'}
            className="gqp-segmented__btn"
            data-testid="layout-preview-view-schematic"
            onClick={() => handleSelectViewMode('schematic')}
            type="button"
          >
            <LayoutGrid aria-hidden="true" size={12} />
            <span>{t('schematicChangesBtn')}</span>
          </button>
        </div>

        <div className="gqp-stage__controls">
          <div aria-label={t('previewWorkModeAria')} className="gqp-segmented" role="group">
            <button
              aria-pressed={previewMode === 'thread'}
              className="gqp-segmented__btn"
              data-testid="layout-preview-mode-thread"
              onClick={() => handleSelectPreviewMode('thread')}
              type="button"
            >
              {t('modeThreadBtn')}
            </button>
            <button
              aria-pressed={previewMode === 'code'}
              className="gqp-segmented__btn"
              data-testid="layout-preview-mode-code"
              onClick={() => handleSelectPreviewMode('code')}
              type="button"
            >
              {t('modeCodeBtn')}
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
                  {`${displayName} · ${
                    isUsingPrimaryFallback
                      ? t('primaryCaptureFallbackLabel')
                      : previewMode === 'code'
                        ? t('modeCodeBtn')
                        : t('modeThreadBtn')
                  }`}
                </span>
              </div>

              <div className="gqp-real-frame__head-right">
                <button
                  aria-label={isZoomed ? t('zoomResetAria') : t('zoomInAria')}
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
                alt={t('realLayoutPreviewAlt', {
                  name: displayName,
                  mode: previewMode === 'code' ? t('modeCodeBtn') : t('modeThreadBtn'),
                })}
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
                {t('fallbackCodeCaption')}
              </div>
            )}
          </div>

          <div className="gqp-real-summary">
            <div className="gqp-real-summary__card" data-testid="layout-preview-diff">
              <span className="gqp-detail-label">
                {t('diffHeading', { name: activeTemplate.name })}
              </span>
              {diffs.length === 0 ? (
                <p className="gqp-detail-text">{t('diffSameBase')}</p>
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
              <span className="gqp-detail-label">{t('paletteModsHeading')}</span>
              <div className="gqp-real-summary__meta-row">
                <div className="gqp-swatches" aria-label={t('layoutPaletteAria')}>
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
                  <span className="gqp-detail-text">{t('noExtraModsShort')}</span>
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
            {previewMode === 'thread' ? t('shellPillThread') : t('shellPillCode')}
          </span>
          <span className="gqp-shell-zone__label">{displayName}</span>
        </div>

        <div className="gqp-shell-body">
          {geo.sidebarMode !== 'hidden' && (
            <div
              className={`gqp-shell-zone gqp-shell-zone--sidebar${highlightedZone === 'sidebar' ? ' gqp-shell-zone--highlight' : ''}`}
            >
              <div className="gqp-shell-zone__label">
                <span>
                  {geo.sidebarMode === 'icon-rail' ? t('shellRailLabel') : t(SIDEBAR_MODE_KEYS[geo.sidebarMode])}
                </span>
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
                  <div className="gqp-shell-item gqp-shell-item--accent">{t('shellTriageApprove')}</div>
                  <div className="gqp-shell-item">{t('shellTriageRefactor')}</div>
                  <div className="gqp-shell-item">{t('shellTriageTests')}</div>
                </>
              ) : (
                <>
                  <div className="gqp-shell-item gqp-shell-item--accent">{t('shellActiveThread')}</div>
                  <div className="gqp-shell-item">{t('shellSubagentsCount')}</div>
                  <div className="gqp-shell-item">{t('shellWorkspaceKite')}</div>
                </>
              )}
            </div>
          )}

          <div
            className={`gqp-shell-zone gqp-shell-zone--main${highlightedZone === 'main' ? ' gqp-shell-zone--highlight' : ''}`}
          >
            <div className="gqp-shell-zone__label">
              <span>{getStageLabel(geo, t)}</span>
              <Columns size={11} />
            </div>

            {geo.stagePreset === 'agent-board' ? (
              <div className="gqp-shell-kanban">
                <div className="gqp-shell-dock-pane">
                  <span className="gqp-shell-zone__label">{t('shellKanbanAttention')}</span>
                  <div className="gqp-shell-item gqp-shell-item--accent">{t('shellKanbanApproveBash')}</div>
                </div>
                <div className="gqp-shell-dock-pane">
                  <span className="gqp-shell-zone__label">{t('shellKanbanWorking')}</span>
                  <div className="gqp-shell-item">Refactor UI</div>
                </div>
                <div className="gqp-shell-dock-pane">
                  <span className="gqp-shell-zone__label">{t('shellKanbanReview')}</span>
                  <div className="gqp-shell-item">{t('shellKanbanDiffs')}</div>
                </div>
              </div>
            ) : geo.stagePreset === 'review-studio' ? (
              <div className="gqp-shell-split">
                <div className="gqp-shell-dock-pane">
                  <div className="gqp-shell-item gqp-shell-item--accent">M App.tsx (+42/-8)</div>
                  <div className="gqp-shell-item">M Sidebar.tsx (+18/-3)</div>
                </div>
                <div className="gqp-shell-dock-pane">
                  <div className="gqp-shell-item gqp-shell-item--accent">{t('shellDiffSplitUnified')}</div>
                  <div className="gqp-shell-item">{t('shellDiffRequestReview')}</div>
                </div>
              </div>
            ) : geo.stageArrangement === 'command-center' ? (
              <div className="gqp-shell-grid-2x2">
                <div className="gqp-shell-item gqp-shell-item--accent">{t('shellAgent1Active')}</div>
                <div className="gqp-shell-item">{t('shellAgent2Review')}</div>
                <div className="gqp-shell-item">Terminal · vitest</div>
                <div className="gqp-shell-item">Diffs · +42 -8</div>
              </div>
            ) : geo.stageArrangement === 'plans-board' ? (
              <div className="gqp-shell-kanban">
                <div className="gqp-shell-dock-pane">
                  <span className="gqp-shell-zone__label">{t('shellPlanPending')}</span>
                  <div className="gqp-shell-item">Spec S2</div>
                </div>
                <div className="gqp-shell-dock-pane">
                  <span className="gqp-shell-zone__label">{t('shellPlanInProgress')}</span>
                  <div className="gqp-shell-item gqp-shell-item--accent">Spec S1</div>
                </div>
                <div className="gqp-shell-dock-pane">
                  <span className="gqp-shell-zone__label">{t('shellPlanDone')}</span>
                  <div className="gqp-shell-item">Design Gate</div>
                </div>
              </div>
            ) : geo.stageArrangement === 'split-pair' ? (
              <div className="gqp-shell-split">
                <div className="gqp-shell-dock-pane">
                  <div className="gqp-shell-item gqp-shell-item--accent">
                    {previewMode === 'code' ? t('shellSplitEditor') : t('shellSplitMainThread')}
                  </div>
                  <div className="gqp-shell-item">{t('shellSplitContextDiff')}</div>
                </div>
                <div className="gqp-shell-dock-pane">
                  <div className="gqp-shell-item">
                    {previewMode === 'code' ? t('shellSplitSideBySide') : t('shellSplitSecondaryThread')}
                  </div>
                  <div className="gqp-shell-item">{t('shellSplitActiveComposer')}</div>
                </div>
              </div>
            ) : geo.readingMeasure === 'focused' ? (
              <div className="gqp-shell-focused">
                <div className="gqp-shell-item gqp-shell-item--accent">
                  {previewMode === 'code' ? t('shellFocusedCode') : t('shellFocusedThread')}
                </div>
                <div className="gqp-shell-item">{t('shellFocusedResponse')}</div>
                <div className="gqp-shell-item">{t('shellFocusedComposer')}</div>
              </div>
            ) : (
              <>
                <div className="gqp-shell-item gqp-shell-item--accent">
                  {previewMode === 'code' ? t('shellMainEditor') : t('shellMainConversation')}
                </div>
                <div className="gqp-shell-item">
                  {previewMode === 'code' ? t('shellMainFileTree') : t('shellMainToolBlocks')}
                </div>
                <div className="gqp-shell-item">{t('shellMainComposerPrompt')}</div>
              </>
            )}
          </div>

          {geo.hasSideDock && (
            <div
              className={`gqp-shell-zone gqp-shell-zone--dock${highlightedZone === 'dock' ? ' gqp-shell-zone--highlight' : ''}`}
            >
              <div className="gqp-shell-zone__label">
                <span>{geo.sideDockSplit ? t('shellDockSplitLabel') : t('shellDockRightLabel')}</span>
                <Layers size={11} />
              </div>
              {geo.sideDockSplit ? (
                <div className="gqp-shell-dock-split">
                  <div className="gqp-shell-dock-pane">
                    <div className="gqp-shell-item gqp-shell-item--accent">Show Canvas</div>
                  </div>
                  <div className="gqp-shell-dock-pane">
                    <div className="gqp-shell-item">
                      {previewMode === 'code' ? t('shellDockActiveDiffs') : t('previewChipSubagents')}
                    </div>
                  </div>
                </div>
              ) : (
                <>
                  <div className="gqp-shell-item gqp-shell-item--accent">
                    {previewMode === 'code' ? t('shellDockDiffsTerminal') : t('shellDockShowBrowser')}
                  </div>
                  <div className="gqp-shell-item">{t('shellDockContextInspector')}</div>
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
                    ? t('shellBottomStrip')
                    : t('shellBottomOpen')}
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
            <span>{t('shellStatusQuota')}</span>
            <span>Gate OK · Kite</span>
          </div>
        )}
      </div>

      <div aria-label={t('zoneLegendAria')} className="gqp-zone-legend" role="group">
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
              {t('diffHeading', { name: activeTemplate.name })}
            </span>
            {diffs.length === 0 ? (
              <p className="gqp-detail-text">{t('diffSameBase')}</p>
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
            <span className="gqp-detail-label">{t('paletteModsHeading')}</span>
            <div className="gqp-swatches" aria-label={t('layoutPaletteAria')}>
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
              <p className="gqp-detail-text">{t('noExtraModsRequired')}</p>
            )}
          </div>
        </div>
      </div>
        </>
      )}
    </div>
  );
};
