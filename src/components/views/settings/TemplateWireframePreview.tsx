import React, { useState } from 'react';
import { Maximize2 } from 'lucide-react';
import { getAppLocale, translate, useMessages, type AppLocale } from '../../../lib/i18n';
import { settingsCustomizationMessages } from '../../../lib/i18n/messages/settingsCustomization';
import { isTauriEnvironment } from '../../../lib/ipc/core';
import {
  pickGalleryPreviewUrl,
  type GalleryPreviewImagesMap,
} from '../../../lib/ipc/galleryPreviews';
import type { TemplateWireframeDto } from '../../../lib/ipc/templateCatalog';
import type {
  BottomDrawerVisibility,
  EffectiveLayoutStructure,
  LayoutBottomBand,
  LayoutTopBand,
  LayoutWorkspaceCompanion,
  ReadingMeasure,
  SidebarMode,
  SidebarVariant,
  StageArrangement,
  StagePreset,
  StatusBarMode,
  TemplateLayoutConfig,
  TemplateThemeDefaults,
} from '../../../lib/templates/templateSchema';
import {
  applyThemeCustomizationsToDocument,
  readThemeCustomizations,
  sanitizeThemeCustomizations,
  writeThemeCustomizations,
  type KiteThemeCustomizations,
} from '../../../lib/themeCustomizations';
import { useGalleryPreviewImage } from './useGalleryPreviewImage';

const SAFE_COLOR_RE = /^(?:#[0-9a-fA-F]{3,8}|(?:rgb|hsl)a?\(\s*[0-9.%\s,/]+\s*\))$/;

export type SelectedLayoutScope = 'global' | 'mode:code' | 'mode:chat' | 'workspace';

export interface LayoutApplyOptIns {
  applyRecommendedMods: boolean;
  applyThemeDefaults: boolean;
}

export interface WorkspaceContextInfo {
  currentWorkspaceId: string | null;
  namesById: Record<string, string>;
}

export interface DerivedWireframeGeometry {
  sidebarPosition: 'left' | 'right';
  sidebarVariant: SidebarVariant;
  sidebarMode: SidebarMode;
  dockPosition: 'right' | 'bottom';
  hasSideDock: boolean;
  isWideDock: boolean;
  sideDockSplit: boolean;
  bottomDrawerVisibility: BottomDrawerVisibility;
  stagePreset: StagePreset;
  stageArrangement: StageArrangement;
  readingMeasure: ReadingMeasure;
  statusBar: StatusBarMode;
  surfaceStyle: string;
  dockRatioPct: number | null;
  recommendedModsCount: number;
  topBand: LayoutTopBand;
  bottomBand: LayoutBottomBand;
  workspaceCompanion: LayoutWorkspaceCompanion;
  frameWorkspace: boolean;
}

export function safeCssColor(value?: string | null): string | undefined {
  if (!value) return undefined;
  const trimmed = value.trim();
  return SAFE_COLOR_RE.test(trimmed) ? trimmed : undefined;
}

export function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
  if (bytes < 1024) return `${Math.round(bytes)} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1).replace(/\.0$/, '')} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1).replace(/\.0$/, '')} MB`;
}

export function readWorkspaceContextInfo(): WorkspaceContextInfo {
  const namesById: Record<string, string> = {};
  let currentWorkspaceId: string | null = null;
  try {
    const rawId = localStorage.getItem('kite.selectedWorkspaceId');
    if (rawId?.trim()) currentWorkspaceId = rawId.trim();
    const rawCached = localStorage.getItem('kite.cached_workspaces');
    const parsed: unknown = rawCached ? JSON.parse(rawCached) : null;
    if (Array.isArray(parsed)) {
      for (const item of parsed) {
        const ws = item as { id?: unknown; name?: unknown } | null;
        if (ws && typeof ws.id === 'string' && typeof ws.name === 'string' && ws.id.trim() && ws.name.trim()) {
          namesById[ws.id.trim()] = ws.name.trim();
        }
      }
    }
  } catch {
    // Ignore restricted/corrupt workspace cache reads.
  }
  return { currentWorkspaceId, namesById };
}

export function applyLayoutThemeDefaults(defaults: TemplateThemeDefaults): void {
  const cur = readThemeCustomizations();
  const next = sanitizeThemeCustomizations({
    ...cur,
    ...(defaults.appearanceMode ? { appearanceMode: defaults.appearanceMode } : {}),
    ...(defaults.darkThemeId ? { darkThemeId: defaults.darkThemeId } : {}),
    ...(defaults.lightThemeId ? { lightThemeId: defaults.lightThemeId } : {}),
    backdrop: {
      ...cur.backdrop,
      ...(defaults.backdropPreset
        ? { preset: defaults.backdropPreset as KiteThemeCustomizations['backdrop']['preset'] }
        : {}),
    },
    surface: {
      ...cur.surface,
      ...(typeof defaults.surfaceTranslucent === 'boolean' ? { translucent: defaults.surfaceTranslucent } : {}),
      ...(typeof defaults.surfaceOpacity === 'number' ? { opacity: defaults.surfaceOpacity } : {}),
      ...(typeof defaults.surfaceBlur === 'number' ? { blur: defaults.surfaceBlur } : {}),
      ...(typeof defaults.surfaceContrast === 'number' ? { contrast: defaults.surfaceContrast } : {}),
    },
    overrides: {
      ...cur.overrides,
      ...(defaults.accent !== undefined ? { accent: defaults.accent } : {}),
      ...(typeof defaults.surface === 'string' ? { surface: defaults.surface } : {}),
      ...(typeof defaults.ink === 'string' ? { ink: defaults.ink } : {}),
      ...(typeof defaults.diffAdded === 'string' ? { diffAdded: defaults.diffAdded } : {}),
      ...(typeof defaults.diffRemoved === 'string' ? { diffRemoved: defaults.diffRemoved } : {}),
      ...(typeof defaults.daltonizedDiffs === 'boolean' ? { daltonizedDiffs: defaults.daltonizedDiffs } : {}),
      ...(typeof defaults.uiFont === 'string' ? { uiFont: defaults.uiFont } : {}),
      ...(typeof defaults.codeFont === 'string' ? { codeFont: defaults.codeFont } : {}),
    },
  });
  writeThemeCustomizations(next);
  const applied = applyThemeCustomizationsToDocument(next);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('kite:theme-changed', {
        detail: {
          theme: applied.resolvedMode,
          palette: applied.activePalette,
          appearanceMode: next.appearanceMode,
          customizations: next,
        },
      })
    );
  }
}

export function deriveWireframeGeometry(
  wireframe: TemplateWireframeDto,
  layout?: TemplateLayoutConfig | EffectiveLayoutStructure | null
): DerivedWireframeGeometry {
  const sidebarPosition: 'left' | 'right' = layout?.sidebarPosition ?? wireframe.sidebarPosition ?? 'left';
  const sidebarVariant: SidebarVariant = layout?.sidebarVariant ?? wireframe.sidebarVariant ?? 'full';
  const sidebarMode: SidebarMode =
    layout?.sidebarVisibility === 'hidden'
      ? 'hidden'
      : layout?.sidebarMode ?? wireframe.sidebarMode ?? 'workspace-tree';
  const stagePreset: StagePreset = layout?.stagePreset ?? wireframe.stagePreset ?? 'default';
  const fallbackArrangement: StageArrangement =
    stagePreset === 'command-center' ? 'command-center' : stagePreset === 'plans-board' ? 'plans-board' : 'single';
  const stageArrangement: StageArrangement =
    layout?.stageArrangement ?? wireframe.stageArrangement ?? fallbackArrangement;
  const readingMeasure: ReadingMeasure = layout?.readingMeasure ?? wireframe.readingMeasure ?? 'fluid';
  const dockPosition: 'right' | 'bottom' = layout?.dockPosition ?? wireframe.dockPosition ?? 'right';
  const dockVisibility = layout?.dockVisibility ?? 'visible';
  const hasSideDock = dockPosition === 'right' && dockVisibility !== 'hidden' && dockVisibility !== 'collapsed';
  const sideDockSplit = hasSideDock && Boolean(layout?.sideDockSplit ?? wireframe.sideDockSplit);
  const bottomDrawerVisibility: BottomDrawerVisibility =
    layout?.bottomDrawer?.visibility ??
    wireframe.bottomDrawerVisibility ??
    (dockPosition === 'bottom' ? 'open' : 'closed');
  const dockRatioPct = layout?.proportions?.dockRatioPct ?? wireframe.dockRatioPct ?? null;
  const isWideDock = hasSideDock && (dockRatioPct ?? 0) >= 36;
  const statusBar: StatusBarMode = layout?.statusBar ?? wireframe.statusBar ?? 'hidden';
  const surfaceStyle = wireframe.surfaceStyle ?? 'islands';
  const recommendedModsCount = (layout?.recommendedMods ?? wireframe.recommendedMods ?? []).length;
  const topBand: LayoutTopBand = layout?.shellComposition?.topBand ?? wireframe.topBand ?? 'none';
  const bottomBand: LayoutBottomBand =
    layout?.shellComposition?.bottomBand ?? wireframe.bottomBand ?? 'none';
  const workspaceCompanion: LayoutWorkspaceCompanion =
    layout?.shellComposition?.workspaceCompanion ?? wireframe.workspaceCompanion ?? 'none';
  const frameWorkspace = Boolean(
    layout?.shellComposition?.frameWorkspace ?? wireframe.frameWorkspace
  );

  return {
    sidebarPosition,
    sidebarVariant,
    sidebarMode,
    dockPosition,
    hasSideDock,
    isWideDock,
    sideDockSplit,
    bottomDrawerVisibility,
    stagePreset,
    stageArrangement,
    readingMeasure,
    statusBar,
    surfaceStyle,
    dockRatioPct,
    recommendedModsCount,
    topBand,
    bottomBand,
    workspaceCompanion,
    frameWorkspace,
  };
}

export function getWireframeFeatureChips(
  wireframe: TemplateWireframeDto,
  layout?: TemplateLayoutConfig | EffectiveLayoutStructure | null,
  locale: AppLocale = getAppLocale()
): string[] {
  const tr = (
    key: keyof typeof settingsCustomizationMessages.en,
    params?: Record<string, string | number>
  ) => translate(settingsCustomizationMessages, key, params, locale);
  const geo = deriveWireframeGeometry(wireframe, layout);
  const chips: string[] = [];
  if (geo.topBand === 'agent-board') chips.push('Agent Board');
  else if (geo.topBand === 'mission-header') chips.push('Mission Control');
  else if (geo.topBand === 'zen-bar') chips.push('Zen Focus');
  else if (geo.topBand === 'plans-strip') chips.push('Plans Strip');
  else if (geo.topBand === 'threads-header') chips.push('Threads Header');
  else if (geo.stagePreset === 'agent-board') chips.push('Agent Board');
  else if (geo.stagePreset === 'review-studio') chips.push('Review Studio');
  else if (geo.stageArrangement === 'command-center') chips.push('Command Center');
  else if (geo.stageArrangement === 'plans-board') chips.push('Plans Board');
  else if (geo.stageArrangement === 'split-pair') chips.push(tr('chipSplitPair'));
  if (geo.workspaceCompanion === 'code-editor-left' || geo.workspaceCompanion === 'code-editor-top') {
    chips.push('Code + Live Agent');
  } else if (geo.workspaceCompanion === 'agent-board-left') {
    chips.push('Agent Board');
  } else if (geo.workspaceCompanion === 'mission-array-right') {
    chips.push('Agent Array');
  } else if (geo.workspaceCompanion === 'zen-rail-left') {
    chips.push('Zen Dot Rail');
  } else if (geo.workspaceCompanion === 'plans-split') {
    chips.push('Plans + Spec Split');
  } else if (geo.workspaceCompanion === 'review-diff-left') {
    chips.push('Diff + Live Thread');
  } else if (geo.workspaceCompanion === 'spec-preview-right') {
    chips.push('Spec Preview');
  }
  if (geo.bottomBand === 'mission-array') chips.push('Agent Array');
  else if (geo.bottomBand === 'zen-dots') chips.push('Agent Dots');
  else if (geo.bottomBand === 'ide-status-strip') chips.push('IDE Status');
  if (geo.sidebarMode === 'icon-rail') chips.push('Icon Rail');
  else if (geo.sidebarMode === 'triage-inbox') chips.push('Triage Inbox');
  else if (geo.sidebarMode === 'files-first') chips.push(tr('chipFilesFirst'));
  else if (geo.sidebarMode === 'hidden') chips.push(tr('chipHiddenSidebar'));
  else if (geo.sidebarVariant === 'compact-rail') chips.push(tr('chipCompactRail'));
  if (geo.sideDockSplit) chips.push(tr('chipSplitDock'));
  else if (geo.isWideDock && geo.dockRatioPct) chips.push(tr('chipWideDock', { pct: geo.dockRatioPct }));
  if (geo.bottomDrawerVisibility === 'open') chips.push(geo.hasSideDock ? tr('chipBottomDrawer') : tr('chipBottomDock'));
  else if (geo.bottomDrawerVisibility === 'peek-strip') chips.push(tr('chipBottomStrip'));
  if (geo.readingMeasure === 'focused') chips.push(tr('chipFocusedReading'));
  if (geo.statusBar === 'visible') chips.push(tr('chipStatusBar'));
  if (geo.recommendedModsCount > 0) {
    chips.push(
      tr(geo.recommendedModsCount === 1 ? 'chipModSingular' : 'chipModPlural', {
        count: geo.recommendedModsCount,
      })
    );
  }
  if (chips.length === 0) chips.push(tr('chipSplitPanels'), tr('chipRightDock'));
  return chips.slice(0, 4);
}

export interface WireframePreviewProps {
  id: string;
  name: string;
  wireframe: TemplateWireframeDto;
  layout?: TemplateLayoutConfig | EffectiveLayoutStructure | null;
  swatches: string[];
  previewImageUrl?: string | null;
  previewImages?: GalleryPreviewImagesMap | null;
  allowRemoteImage: boolean;
  imageFailed: boolean;
  onImageError: (id: string) => void;
  onQuickPreview?: () => void;
}

export const WireframePreview: React.FC<WireframePreviewProps> = ({
  id,
  name,
  wireframe,
  layout,
  swatches,
  previewImageUrl,
  previewImages,
  allowRemoteImage,
  imageFailed,
  onImageError,
  onQuickPreview,
}) => {
  const { t } = useMessages(settingsCustomizationMessages);
  const accent = safeCssColor(wireframe.accent) ?? safeCssColor(swatches[2]);
  const surface = safeCssColor(wireframe.surface) ?? safeCssColor(swatches[0]);
  const ink = safeCssColor(wireframe.ink) ?? safeCssColor(swatches[3]);
  const muted = safeCssColor(wireframe.muted) ?? safeCssColor(swatches[1]);
  const wireframeVars = {
    ...(accent ? { '--tpl-accent': accent } : {}),
    ...(surface ? { '--tpl-surface': surface } : {}),
    ...(ink ? { '--tpl-ink': ink } : {}),
    ...(muted ? { '--tpl-muted': muted } : {}),
  } as React.CSSProperties;

  const resolvedPreviewUrl = pickGalleryPreviewUrl({
    kind: 'layout',
    variant: 'default',
    previewImages,
    previewImageUrl,
  });
  const { dataUrl, containerRef } = useGalleryPreviewImage({
    kind: 'layout',
    id,
    variant: 'default',
    previewUrl: resolvedPreviewUrl,
    eager: false,
  });
  const [failedSrc, setFailedSrc] = useState<string | null>(null);

  const fallbackRemoteSrc =
    !isTauriEnvironment() &&
    allowRemoteImage &&
    resolvedPreviewUrl &&
    /^https:\/\//i.test(resolvedPreviewUrl)
      ? resolvedPreviewUrl
      : null;
  const candidateImgSrc = dataUrl ?? fallbackRemoteSrc;
  const showRealImg = Boolean(candidateImgSrc && !imageFailed && failedSrc !== candidateImgSrc);
  const geo = deriveWireframeGeometry(wireframe, layout);

  return (
    <div
      ref={containerRef}
      aria-label={onQuickPreview ? t('openQuickPreviewAria', { name }) : undefined}
      className={`tpl-card__preview${showRealImg ? ' tpl-card__preview--has-image' : ''}${onQuickPreview ? ' tpl-card__preview--interactive' : ''}`}
      data-preview-mode={showRealImg ? 'image' : 'wireframe'}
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
      style={wireframeVars}
      tabIndex={onQuickPreview ? 0 : undefined}
    >
      {onQuickPreview && (
        <span aria-hidden="true" className="tpl-card__preview-pill">
          <Maximize2 size={11} />
          <span>{t('expandLabel')}</span>
        </span>
      )}
      {showRealImg ? (
        <img
          alt={t('realPreviewAlt', { name })}
          className="tpl-card__thumb-img"
          data-testid={`layout-preview-img-${id}`}
          decoding="async"
          loading="lazy"
          onError={() => {
            setFailedSrc(candidateImgSrc);
            onImageError(id);
          }}
          src={candidateImgSrc!}
        />
      ) : (
        <div
          aria-hidden="true"
          className="tpl-wireframe"
          data-bottom-drawer={geo.bottomDrawerVisibility}
          data-dock={geo.dockPosition}
          data-dock-wide={geo.isWideDock ? 'true' : 'false'}
          data-has-side-dock={geo.hasSideDock ? 'true' : 'false'}
          data-reading-measure={geo.readingMeasure}
          data-side-dock-split={geo.sideDockSplit ? 'true' : 'false'}
          data-sidebar={geo.sidebarPosition}
          data-sidebar-mode={geo.sidebarMode}
          data-sidebar-variant={geo.sidebarVariant}
          data-stage={geo.stagePreset}
          data-stage-arrangement={geo.stageArrangement}
          data-status-bar={geo.statusBar}
          data-surface={geo.surfaceStyle}
          data-testid={`template-wireframe-${id}`}
        >
          <div className="tpl-wireframe__body">
            {geo.sidebarMode !== 'hidden' && (
              <div
                className={`tpl-wireframe__sidebar tpl-wireframe__sidebar--${geo.sidebarMode}`}
                data-wireframe-sidebar={geo.sidebarMode}
              >
                {geo.sidebarMode === 'icon-rail' ? (
                  [0, 1, 2, 3].map((dot) => (
                    <span
                      key={dot}
                      className={`tpl-wireframe__rail-dot${dot === 0 ? ' tpl-wireframe__rail-dot--accent' : ''}`}
                    />
                  ))
                ) : geo.sidebarMode === 'triage-inbox' ? (
                  [0, 1, 2].map((row) => (
                    <span
                      key={row}
                      className={`tpl-wireframe__triage-card${row === 0 ? ' tpl-wireframe__triage-card--urgent' : ''}`}
                    >
                      <span
                        className={`tpl-wireframe__triage-pip${row === 0 ? ' tpl-wireframe__triage-pip--accent' : ''}`}
                      />
                      <span
                        className={`tpl-wireframe__bar${row === 0 ? ' tpl-wireframe__bar--accent' : row === 2 ? ' tpl-wireframe__bar--short' : ''}`}
                      />
                    </span>
                  ))
                ) : (
                  <>
                    <span className="tpl-wireframe__bar tpl-wireframe__bar--accent" />
                    <span className="tpl-wireframe__bar" />
                    <span className="tpl-wireframe__bar tpl-wireframe__bar--short" />
                  </>
                )}
              </div>
            )}

            <div className="tpl-wireframe__main">
              {geo.workspaceCompanion === 'agent-board-left' ||
              geo.workspaceCompanion === 'review-diff-left' ||
              geo.workspaceCompanion === 'code-editor-left' ||
              geo.workspaceCompanion === 'mission-array-right' ||
              geo.workspaceCompanion === 'plans-split' ? (
                <div
                  className="tpl-wireframe__split-pair"
                  data-wireframe-stage={geo.workspaceCompanion}
                >
                  <div className="tpl-wireframe__split-col">
                    <span className="tpl-wireframe__bar tpl-wireframe__bar--accent" />
                    <span className="tpl-wireframe__bar" />
                    <span className="tpl-wireframe__bar tpl-wireframe__bar--short" />
                  </div>
                  <div className="tpl-wireframe__split-col">
                    <span className="tpl-wireframe__bar tpl-wireframe__bar--accent" />
                    <span className="tpl-wireframe__bar" />
                    <span className="tpl-wireframe__pill" />
                  </div>
                </div>
              ) : geo.stagePreset === 'agent-board' ? (
                <div className="tpl-wireframe__kanban" data-wireframe-stage="agent-board">
                  <div className="tpl-wireframe__kanban-col">
                    <span className="tpl-wireframe__kanban-card tpl-wireframe__kanban-card--accent" />
                    <span className="tpl-wireframe__kanban-card" />
                  </div>
                  <div className="tpl-wireframe__kanban-col">
                    <span className="tpl-wireframe__kanban-card" />
                    <span className="tpl-wireframe__kanban-card tpl-wireframe__kanban-card--accent" />
                  </div>
                  <div className="tpl-wireframe__kanban-col">
                    <span className="tpl-wireframe__kanban-card" />
                  </div>
                </div>
              ) : geo.stagePreset === 'review-studio' ? (
                <div className="tpl-wireframe__split-pair" data-wireframe-stage="review-studio">
                  <div className="tpl-wireframe__split-col">
                    <span className="tpl-wireframe__bar tpl-wireframe__bar--accent" />
                    <span className="tpl-wireframe__bar" />
                    <span className="tpl-wireframe__bar tpl-wireframe__bar--short" />
                  </div>
                  <div className="tpl-wireframe__split-col">
                    <span className="tpl-wireframe__bar tpl-wireframe__bar--accent" />
                    <span className="tpl-wireframe__bar" />
                    <span className="tpl-wireframe__pill" />
                  </div>
                </div>
              ) : geo.stageArrangement === 'command-center' ? (
                <div className="tpl-wireframe__stage-grid" data-wireframe-stage="command-center">
                  {[0, 1, 2, 3].map((idx) => (
                    <span key={idx} className="tpl-wireframe__stage-tile">
                      <span className={`tpl-wireframe__bar${idx % 2 === 0 ? ' tpl-wireframe__bar--accent' : ''}`} />
                      <span className="tpl-wireframe__bar tpl-wireframe__bar--short" />
                    </span>
                  ))}
                </div>
              ) : geo.stageArrangement === 'plans-board' ? (
                <div className="tpl-wireframe__kanban" data-wireframe-stage="plans-board">
                  <div className="tpl-wireframe__kanban-col">
                    <span className="tpl-wireframe__kanban-card tpl-wireframe__kanban-card--accent" />
                    <span className="tpl-wireframe__kanban-card" />
                  </div>
                  <div className="tpl-wireframe__kanban-col">
                    <span className="tpl-wireframe__kanban-card" />
                    <span className="tpl-wireframe__kanban-card tpl-wireframe__kanban-card--accent" />
                  </div>
                  <div className="tpl-wireframe__kanban-col">
                    <span className="tpl-wireframe__kanban-card" />
                  </div>
                </div>
              ) : geo.stageArrangement === 'split-pair' ? (
                <div className="tpl-wireframe__split-pair" data-wireframe-stage="split-pair">
                  <div className="tpl-wireframe__split-col">
                    <span className="tpl-wireframe__bar tpl-wireframe__bar--accent" />
                    <span className="tpl-wireframe__bar" />
                    <span className="tpl-wireframe__pill" />
                  </div>
                  <div className="tpl-wireframe__split-col">
                    <span className="tpl-wireframe__bar" />
                    <span className="tpl-wireframe__bar tpl-wireframe__bar--short" />
                    <span className="tpl-wireframe__bar" />
                  </div>
                </div>
              ) : geo.readingMeasure === 'focused' ? (
                <div className="tpl-wireframe__focused-col" data-wireframe-measure="focused" data-wireframe-stage="single">
                  <span className="tpl-wireframe__bar tpl-wireframe__bar--accent" />
                  <span className="tpl-wireframe__bar" />
                  <span className="tpl-wireframe__bar tpl-wireframe__bar--short" />
                  <span className="tpl-wireframe__pill" />
                </div>
              ) : (
                <div className="tpl-wireframe__single-col" data-wireframe-stage="single">
                  <span className="tpl-wireframe__bar" />
                  <span className="tpl-wireframe__bar tpl-wireframe__bar--short" />
                  <span className="tpl-wireframe__pill" />
                </div>
              )}
            </div>

            {geo.hasSideDock && (
              <div
                className={`tpl-wireframe__dock${geo.sideDockSplit ? ' tpl-wireframe__dock--split' : ''}`}
                data-wireframe-dock="side"
                data-wireframe-dock-split={geo.sideDockSplit ? 'true' : 'false'}
              >
                {geo.sideDockSplit ? (
                  [0, 1].map((pane) => (
                    <div key={pane} className="tpl-wireframe__dock-pane">
                      <span className={`tpl-wireframe__bar${pane === 0 ? ' tpl-wireframe__bar--accent' : ''}`} />
                      <span className="tpl-wireframe__bar tpl-wireframe__bar--short" />
                    </div>
                  ))
                ) : (
                  <>
                    <span className="tpl-wireframe__bar tpl-wireframe__bar--accent" />
                    <span className="tpl-wireframe__bar" />
                    <span className="tpl-wireframe__bar tpl-wireframe__bar--short" />
                  </>
                )}
              </div>
            )}

            {geo.bottomDrawerVisibility !== 'closed' && (
              <div
                className={`tpl-wireframe__bottom-drawer tpl-wireframe__bottom-drawer--${geo.bottomDrawerVisibility}`}
                data-wireframe-bottom-drawer={geo.bottomDrawerVisibility}
              >
                {geo.bottomDrawerVisibility === 'peek-strip' ? (
                  <>
                    <span className="tpl-wireframe__peek-chip tpl-wireframe__peek-chip--accent" />
                    <span className="tpl-wireframe__peek-chip" />
                    <span className="tpl-wireframe__peek-chip" />
                  </>
                ) : (
                  <>
                    <div className="tpl-wireframe__bottom-tabs">
                      <span className="tpl-wireframe__peek-chip tpl-wireframe__peek-chip--accent" />
                      <span className="tpl-wireframe__peek-chip" />
                    </div>
                    <span className="tpl-wireframe__bar tpl-wireframe__bar--short" />
                  </>
                )}
              </div>
            )}
          </div>

          {geo.statusBar === 'visible' && (
            <div className="tpl-wireframe__statusbar" data-wireframe-statusbar="true">
              <span className="tpl-wireframe__bar tpl-wireframe__bar--accent" />
              <span className="tpl-wireframe__bar tpl-wireframe__bar--short" />
            </div>
          )}
        </div>
      )}
    </div>
  );
};
