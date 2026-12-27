import { invokeFlatCommand, isTauriEnvironment } from './core';
import {
  DEFAULT_KITE_TEMPLATE,
  validateTemplateManifest,
  type BottomDrawerVisibility,
  type ChatComposerVariant,
  type GalleryPreviewImagesMap,
  type KiteTemplateManifest,
  type LayoutBottomBand,
  type LayoutRegionDirection,
  type LayoutRegionRole,
  type LayoutSurfaceTreeNode,
  type LayoutTopBand,
  type LayoutWorkspaceCompanion,
  type QuotasVisualizerVariant,
  type ReadingMeasure,
  type RegionVisibility,
  type SidebarMode,
  type SidebarVariant,
  type StageArrangement,
  type StagePreset,
  type StatusBarMode,
  type SubagentVisualizerVariant,
  type TemplateAssetsConfig,
  type TemplateBorderStyle,
  type TemplateDensity,
  type TemplateDockPosition,
  type TemplateIconProfile,
  type TemplateLayoutProportions,
  type TemplateLayoutRegionsTree,
  type TemplateOptionKind,
  type TemplateOptionValue,
  type TemplatePreviewWireframe,
  type TemplateRadiusOverrides,
  type TemplateShapeProfile,
  type TemplateSidebarPosition,
  type TemplateSlotsConfig,
  type TemplateSpacingOverrides,
  type TemplateSurfaceStyle,
  type TemplateTabStyle,
  type TemplateThemeDefaults,
} from '../templates/templateSchema';

export type TemplatePackKind = 'zip' | 'manifest';

export interface TemplateWireframeDto {
  sidebarPosition?: TemplateSidebarPosition | null;
  dockPosition?: TemplateDockPosition | null;
  surfaceStyle?: TemplateSurfaceStyle | null;
  stagePreset?: StagePreset | null;
  statusBar?: StatusBarMode | null;
  sidebarVariant?: SidebarVariant | null;
  sidebarMode?: SidebarMode | null;
  stageArrangement?: StageArrangement | null;
  readingMeasure?: ReadingMeasure | null;
  sideDockSplit?: boolean | null;
  bottomDrawerVisibility?: BottomDrawerVisibility | null;
  dockRatioPct?: number | null;
  topBand?: LayoutTopBand | null;
  bottomBand?: LayoutBottomBand | null;
  workspaceCompanion?: LayoutWorkspaceCompanion | null;
  frameWorkspace?: boolean | null;
  recommendedMods?: string[];
  accent?: string | null;
  surface?: string | null;
  ink?: string | null;
  muted?: string | null;
  palette?: string[];
  badge?: string | null;
}

export interface TemplateCatalogEntryDto {
  id: string;
  name: string;
  version: string;
  description: string;
  author?: string | null;
  minKiteVersion?: string | null;
  tags: string[];
  packKind: TemplatePackKind;
  downloadUrl: string;
  downloadSizeBytes: number;
  sha256: string;
  previewImageUrl?: string | null;
  previewImages?: GalleryPreviewImagesMap | null;
  previewImageSha256?: string | null;
  wireframe: TemplateWireframeDto;
  swatches: string[];
  installed: boolean;
  installedVersion?: string | null;
  updateAvailable: boolean;
}

export interface TemplateCatalogFetchResult {
  sourceUrl: string;
  entries: TemplateCatalogEntryDto[];
  offline: boolean;
  error?: string | null;
  fetchedAtUnixMs: number;
}

export interface InstalledTemplateDto {
  id: string;
  name: string;
  version: string;
  description: string;
  author?: string | null;
  tags: string[];
  diskSizeBytes: number;
  installedAt: number;
  previewWireframe: TemplateWireframeDto;
  swatches: string[];
  previewImageUrl?: string | null;
  previewImages?: GalleryPreviewImagesMap | null;
  previewImageSha256?: string | null;
  previewImageAsset?: string | null;
}

export interface InstalledTemplateAssetDto {
  relativePath: string;
  absolutePath: string;
  sizeBytes: number;
}

export interface BackendTemplateBottomDrawerDto {
  visibility: BottomDrawerVisibility;
  heightPx?: number | null;
  defaultPanels?: string[] | null;
}

export interface BackendTemplateShellCompositionDto {
  topBand?: LayoutTopBand | null;
  topBandHeightPx?: number | null;
  bottomBand?: LayoutBottomBand | null;
  bottomBandHeightPx?: number | null;
  workspaceCompanion?: LayoutWorkspaceCompanion | null;
  companionRatioPct?: number | null;
  frameWorkspace?: boolean | null;
}

export interface BackendTemplateLayoutPatchDto {
  sidebarMode?: SidebarMode | null;
  sidebarVisibility?: RegionVisibility | null;
  stageArrangement?: StageArrangement | null;
  readingMeasure?: ReadingMeasure | null;
  sideDockSplit?: boolean | null;
  bottomDrawer?: BackendTemplateBottomDrawerDto | null;
  dockVisibility?: RegionVisibility | null;
  statusBar?: StatusBarMode | null;
  shellComposition?: BackendTemplateShellCompositionDto | null;
  surfaceTree?: LayoutSurfaceTreeNode | null;
}

export interface BackendTemplateOptionChoiceDto {
  value: string;
  label: string;
  patch: BackendTemplateLayoutPatchDto;
}

export interface BackendTemplateOptionDto {
  id: string;
  label: string;
  kind: TemplateOptionKind;
  defaultValue: TemplateOptionValue;
  choices?: BackendTemplateOptionChoiceDto[] | null;
  truePatch?: BackendTemplateLayoutPatchDto | null;
  falsePatch?: BackendTemplateLayoutPatchDto | null;
}

export interface BackendTemplateManifestDto {
  schemaVersion: number;
  id: string;
  name: string;
  version: string;
  description: string;
  author?: string | null;
  minKiteVersion?: string | null;
  tags?: string[];
  preview: {
    wireframe: TemplateWireframeDto;
    swatches?: string[];
    previewImageUrl?: string | null;
    previewImages?: GalleryPreviewImagesMap | null;
    previewImageSha256?: string | null;
    previewImageAsset?: string | null;
  };
  shapes: {
    radiusPreset: TemplateShapeProfile;
    borderProfile: TemplateBorderStyle;
    radiusOverrides?: {
      xs?: number | null;
      sm?: number | null;
      control?: number | null;
      card?: number | null;
      dialog?: number | null;
    } | null;
  };
  density: TemplateDensity;
  spacing?: {
    panelGapPx?: number | null;
    controlHeightSmPx?: number | null;
    controlHeightMdPx?: number | null;
    controlHeightLgPx?: number | null;
  } | null;
  surfaceStyle: {
    chrome: TemplateSurfaceStyle;
    tabStrip: TemplateTabStyle;
  };
  iconProfile: TemplateIconProfile;
  layout: {
    sidebarPosition: TemplateSidebarPosition;
    dockPosition: TemplateDockPosition;
    sidebarVariant?: SidebarVariant | null;
    sidebarMode?: SidebarMode | null;
    stagePreset?: StagePreset | null;
    stageArrangement?: StageArrangement | null;
    readingMeasure?: ReadingMeasure | null;
    sidebarVisibility?: RegionVisibility | null;
    dockVisibility?: RegionVisibility | null;
    sideDockSplit?: boolean | null;
    bottomDrawer?: BackendTemplateBottomDrawerDto | null;
    statusBar?: StatusBarMode | null;
    proportions?: {
      sidebarWidthPx?: number | null;
      dockRatioPct?: number | null;
      bottomDockHeightPx?: number | null;
    } | null;
    recommendedMods?: string[] | null;
    shellComposition?: BackendTemplateShellCompositionDto | null;
    regions?: {
      direction: LayoutRegionDirection;
      regions: Array<{
        role: LayoutRegionRole;
        weight?: number | null;
        panelIds?: string[] | null;
      }>;
    } | null;
    surfaceTree?: LayoutSurfaceTreeNode | null;
    defaultDockPanels?: string[];
  };
  options?: BackendTemplateOptionDto[] | null;
  slots?: {
    subagentVisualizer?: SubagentVisualizerVariant | null;
    chatComposer?: ChatComposerVariant | null;
    quotasVisualizer?: QuotasVisualizerVariant | null;
  } | null;
  themeDefaults?: {
    appearanceMode?: 'dark' | 'light' | 'system' | null;
    darkThemeId?: string | null;
    lightThemeId?: string | null;
    accent?: string | null;
    surface?: string | null;
    ink?: string | null;
    diffAdded?: string | null;
    diffRemoved?: string | null;
    daltonizedDiffs?: boolean | null;
    surfaceTranslucent?: boolean | null;
    surfaceOpacity?: number | null;
    surfaceBlur?: number | null;
    surfaceContrast?: number | null;
    translucent?: boolean | null;
    opacity?: number | null;
    blur?: number | null;
    contrast?: number | null;
    backdropPreset?: string | null;
    uiFont?: string | null;
    codeFont?: string | null;
  } | null;
  assets?: {
    previewImage?: string | null;
    backdropImage?: string | null;
    thumbnail?: string | null;
  } | null;
}

export interface InstalledTemplateManifestDto {
  id: string;
  manifest: BackendTemplateManifestDto;
  packDir: string;
  assets: InstalledTemplateAssetDto[];
  diskSizeBytes: number;
}

export interface UninstallTemplateResultDto {
  id: string;
  removed: boolean;
  activeTemplateId: string;
  revertedToDefault: boolean;
}

function resolveWireframeVariant(
  wireframe: TemplateWireframeDto | undefined,
  surfaceStyle: TemplateSurfaceStyle,
  density: TemplateDensity
): TemplatePreviewWireframe {
  const style = wireframe?.surfaceStyle ?? surfaceStyle;
  if (style === 'flush-ide') return 'flush-columns';
  if (style === 'editorial-minimal') return 'editorial-canvas';
  if (density === 'compact') return 'compact-grid';
  return 'split-islands';
}

function normalizeBackendBottomDrawer(
  raw?: BackendTemplateBottomDrawerDto | null
): Record<string, unknown> | undefined {
  if (!raw) return undefined;
  return {
    visibility: raw.visibility,
    ...(typeof raw.heightPx === 'number' ? { heightPx: raw.heightPx } : {}),
    ...(Array.isArray(raw.defaultPanels) ? { defaultPanels: raw.defaultPanels } : {}),
  };
}

function normalizeBackendShellComposition(
  raw?: BackendTemplateShellCompositionDto | null
): Record<string, unknown> | undefined {
  if (!raw) return undefined;
  const out: Record<string, unknown> = {
    ...(raw.topBand != null ? { topBand: raw.topBand } : {}),
    ...(typeof raw.topBandHeightPx === 'number' ? { topBandHeightPx: raw.topBandHeightPx } : {}),
    ...(raw.bottomBand != null ? { bottomBand: raw.bottomBand } : {}),
    ...(typeof raw.bottomBandHeightPx === 'number'
      ? { bottomBandHeightPx: raw.bottomBandHeightPx }
      : {}),
    ...(raw.workspaceCompanion != null ? { workspaceCompanion: raw.workspaceCompanion } : {}),
    ...(typeof raw.companionRatioPct === 'number'
      ? { companionRatioPct: raw.companionRatioPct }
      : {}),
    ...(typeof raw.frameWorkspace === 'boolean' ? { frameWorkspace: raw.frameWorkspace } : {}),
  };
  return Object.keys(out).length > 0 ? out : undefined;
}

function normalizeBackendLayoutPatch(
  raw?: BackendTemplateLayoutPatchDto | null
): Record<string, unknown> | undefined {
  if (!raw) return undefined;
  const bottomDrawer = normalizeBackendBottomDrawer(raw.bottomDrawer);
  const shellComposition = normalizeBackendShellComposition(raw.shellComposition);
  return {
    ...(raw.sidebarMode != null ? { sidebarMode: raw.sidebarMode } : {}),
    ...(raw.sidebarVisibility != null ? { sidebarVisibility: raw.sidebarVisibility } : {}),
    ...(raw.stageArrangement != null ? { stageArrangement: raw.stageArrangement } : {}),
    ...(raw.readingMeasure != null ? { readingMeasure: raw.readingMeasure } : {}),
    ...(typeof raw.sideDockSplit === 'boolean' ? { sideDockSplit: raw.sideDockSplit } : {}),
    ...(bottomDrawer !== undefined ? { bottomDrawer } : {}),
    ...(raw.dockVisibility != null ? { dockVisibility: raw.dockVisibility } : {}),
    ...(raw.statusBar != null ? { statusBar: raw.statusBar } : {}),
    ...(shellComposition !== undefined ? { shellComposition } : {}),
    ...(raw.surfaceTree != null ? { surfaceTree: raw.surfaceTree } : {}),
  };
}

function normalizeBackendOptions(
  raw?: BackendTemplateOptionDto[] | null
): Array<Record<string, unknown>> | undefined {
  if (!Array.isArray(raw)) return undefined;
  return raw.map((opt) => {
    const truePatch = normalizeBackendLayoutPatch(opt.truePatch);
    const falsePatch = normalizeBackendLayoutPatch(opt.falsePatch);
    const choices = Array.isArray(opt.choices)
      ? opt.choices.map((choice) => ({
          value: choice.value,
          label: choice.label,
          patch: normalizeBackendLayoutPatch(choice.patch) ?? {},
        }))
      : undefined;
    return {
      id: opt.id,
      label: opt.label,
      kind: opt.kind,
      defaultValue: opt.defaultValue,
      ...(choices !== undefined ? { choices } : {}),
      ...(truePatch !== undefined ? { truePatch } : {}),
      ...(falsePatch !== undefined ? { falsePatch } : {}),
    };
  });
}

/**
 * Normalizes a backend-validated `InstalledTemplateManifestDto` into Kite's strict
 * frontend `KiteTemplateManifest` contract and re-validates it (defense in depth).
 */
export function normalizeBackendTemplateManifest(
  dto: InstalledTemplateManifestDto
): KiteTemplateManifest | null {
  const raw = dto?.manifest;
  if (!raw) return null;

  const radiusOverrides: TemplateRadiusOverrides | undefined = raw.shapes?.radiusOverrides
    ? {
        ...(typeof raw.shapes.radiusOverrides.xs === 'number'
          ? { xs: raw.shapes.radiusOverrides.xs }
          : {}),
        ...(typeof raw.shapes.radiusOverrides.sm === 'number'
          ? { sm: raw.shapes.radiusOverrides.sm }
          : {}),
        ...(typeof raw.shapes.radiusOverrides.control === 'number'
          ? { md: raw.shapes.radiusOverrides.control }
          : {}),
        ...(typeof raw.shapes.radiusOverrides.card === 'number'
          ? { lg: raw.shapes.radiusOverrides.card }
          : {}),
        ...(typeof raw.shapes.radiusOverrides.dialog === 'number'
          ? { xl: raw.shapes.radiusOverrides.dialog }
          : {}),
      }
    : undefined;

  const hasRadiusOverrides = Boolean(radiusOverrides && Object.keys(radiusOverrides).length > 0);

  const spacing: TemplateSpacingOverrides | undefined = raw.spacing
    ? {
        ...(typeof raw.spacing.panelGapPx === 'number'
          ? { panelGapPx: raw.spacing.panelGapPx }
          : {}),
        ...(typeof raw.spacing.controlHeightSmPx === 'number'
          ? { controlHeightSmPx: raw.spacing.controlHeightSmPx }
          : {}),
        ...(typeof raw.spacing.controlHeightMdPx === 'number'
          ? { controlHeightMdPx: raw.spacing.controlHeightMdPx }
          : {}),
        ...(typeof raw.spacing.controlHeightLgPx === 'number'
          ? { controlHeightLgPx: raw.spacing.controlHeightLgPx }
          : {}),
      }
    : undefined;
  const hasSpacing = Boolean(spacing && Object.keys(spacing).length > 0);

  const themeDefaults: TemplateThemeDefaults | undefined = raw.themeDefaults
    ? {
        ...(raw.themeDefaults.appearanceMode
          ? { appearanceMode: raw.themeDefaults.appearanceMode }
          : {}),
        ...(raw.themeDefaults.darkThemeId ? { darkThemeId: raw.themeDefaults.darkThemeId } : {}),
        ...(raw.themeDefaults.lightThemeId ? { lightThemeId: raw.themeDefaults.lightThemeId } : {}),
        ...(typeof raw.themeDefaults.surfaceTranslucent === 'boolean'
          ? { surfaceTranslucent: raw.themeDefaults.surfaceTranslucent }
          : typeof raw.themeDefaults.translucent === 'boolean'
            ? { surfaceTranslucent: raw.themeDefaults.translucent }
            : {}),
        ...(typeof raw.themeDefaults.surfaceOpacity === 'number'
          ? { surfaceOpacity: raw.themeDefaults.surfaceOpacity }
          : typeof raw.themeDefaults.opacity === 'number'
            ? { surfaceOpacity: raw.themeDefaults.opacity }
            : {}),
        ...(typeof raw.themeDefaults.surfaceBlur === 'number'
          ? { surfaceBlur: raw.themeDefaults.surfaceBlur }
          : typeof raw.themeDefaults.blur === 'number'
            ? { surfaceBlur: raw.themeDefaults.blur }
            : {}),
        ...(typeof raw.themeDefaults.surfaceContrast === 'number'
          ? { surfaceContrast: raw.themeDefaults.surfaceContrast }
          : typeof raw.themeDefaults.contrast === 'number'
            ? { surfaceContrast: raw.themeDefaults.contrast }
            : {}),
        ...(raw.themeDefaults.accent === null
          ? { accent: null }
          : typeof raw.themeDefaults.accent === 'string'
            ? { accent: raw.themeDefaults.accent }
            : {}),
        ...(typeof raw.themeDefaults.surface === 'string'
          ? { surface: raw.themeDefaults.surface }
          : {}),
        ...(typeof raw.themeDefaults.ink === 'string' ? { ink: raw.themeDefaults.ink } : {}),
        ...(typeof raw.themeDefaults.diffAdded === 'string'
          ? { diffAdded: raw.themeDefaults.diffAdded }
          : {}),
        ...(typeof raw.themeDefaults.diffRemoved === 'string'
          ? { diffRemoved: raw.themeDefaults.diffRemoved }
          : {}),
        ...(typeof raw.themeDefaults.daltonizedDiffs === 'boolean'
          ? { daltonizedDiffs: raw.themeDefaults.daltonizedDiffs }
          : {}),
        ...(typeof raw.themeDefaults.backdropPreset === 'string'
          ? { backdropPreset: raw.themeDefaults.backdropPreset }
          : {}),
        ...(typeof raw.themeDefaults.uiFont === 'string'
          ? { uiFont: raw.themeDefaults.uiFont }
          : {}),
        ...(typeof raw.themeDefaults.codeFont === 'string'
          ? { codeFont: raw.themeDefaults.codeFont }
          : {}),
      }
    : undefined;

  const assets: TemplateAssetsConfig | undefined = raw.assets
    ? {
        ...(typeof raw.assets.previewImage === 'string'
          ? { previewImage: raw.assets.previewImage }
          : {}),
        ...(typeof raw.assets.backdropImage === 'string'
          ? { backdropImage: raw.assets.backdropImage }
          : {}),
        ...(typeof raw.assets.thumbnail === 'string' ? { thumbnail: raw.assets.thumbnail } : {}),
      }
    : undefined;
  const hasAssets = Boolean(assets && Object.keys(assets).length > 0);

  const surfaceStyle = raw.surfaceStyle?.chrome ?? 'islands';
  const tabStyle = raw.surfaceStyle?.tabStrip ?? 'pills';
  const density = raw.density ?? 'balanced';
  const swatches =
    Array.isArray(raw.preview?.swatches) && raw.preview.swatches.length > 0
      ? raw.preview.swatches
      : Array.isArray(raw.preview?.wireframe?.palette) && raw.preview.wireframe.palette.length > 0
        ? raw.preview.wireframe.palette
        : [...DEFAULT_KITE_TEMPLATE.preview.swatches];

  const slots: TemplateSlotsConfig | undefined = raw.slots
    ? {
        ...(raw.slots.subagentVisualizer != null
          ? { subagentVisualizer: raw.slots.subagentVisualizer }
          : {}),
        ...(raw.slots.chatComposer != null ? { chatComposer: raw.slots.chatComposer } : {}),
        ...(raw.slots.quotasVisualizer != null
          ? { quotasVisualizer: raw.slots.quotasVisualizer }
          : {}),
      }
    : undefined;

  const proportions: TemplateLayoutProportions | undefined = raw.layout?.proportions
    ? {
        ...(typeof raw.layout.proportions.sidebarWidthPx === 'number'
          ? { sidebarWidthPx: raw.layout.proportions.sidebarWidthPx }
          : {}),
        ...(typeof raw.layout.proportions.dockRatioPct === 'number'
          ? { dockRatioPct: raw.layout.proportions.dockRatioPct }
          : {}),
        ...(typeof raw.layout.proportions.bottomDockHeightPx === 'number'
          ? { bottomDockHeightPx: raw.layout.proportions.bottomDockHeightPx }
          : {}),
      }
    : undefined;
  const hasProportions = Boolean(proportions && Object.keys(proportions).length > 0);

  const recommendedMods = Array.isArray(raw.layout?.recommendedMods)
    ? raw.layout.recommendedMods
    : undefined;

  const bottomDrawer = normalizeBackendBottomDrawer(raw.layout?.bottomDrawer);
  const shellComposition = normalizeBackendShellComposition(raw.layout?.shellComposition);
  const options = normalizeBackendOptions(raw.options);
  const tags = Array.isArray(raw.tags) && raw.tags.length > 0 ? raw.tags : undefined;

  const regions: TemplateLayoutRegionsTree | undefined =
    raw.layout?.regions && Array.isArray(raw.layout.regions.regions)
      ? {
          direction: raw.layout.regions.direction,
          regions: raw.layout.regions.regions.map((item) => ({
            role: item.role,
            ...(typeof item.weight === 'number' ? { weight: item.weight } : {}),
            ...(Array.isArray(item.panelIds) ? { panelIds: item.panelIds } : {}),
          })),
        }
      : undefined;

  const candidate: Record<string, unknown> = {
    schemaVersion: raw.schemaVersion,
    id: raw.id,
    name: raw.name,
    version: raw.version,
    description: raw.description,
    author: raw.author?.trim() || 'Kite Code',
    minKiteVersion: raw.minKiteVersion?.trim() || '0.1.0',
    ...(tags !== undefined ? { tags } : {}),
    preview: {
      wireframe: resolveWireframeVariant(raw.preview?.wireframe, surfaceStyle, density),
      swatches,
      ...(raw.preview?.previewImageUrl ? { previewImageUrl: raw.preview.previewImageUrl } : {}),
      ...(raw.preview?.previewImages != null ? { previewImages: raw.preview.previewImages } : {}),
      ...(raw.preview?.previewImageSha256
        ? { previewImageSha256: raw.preview.previewImageSha256 }
        : {}),
      ...(raw.preview?.previewImageAsset
        ? { previewAssetPath: raw.preview.previewImageAsset }
        : {}),
    },
    shapes: {
      profile: raw.shapes?.radiusPreset ?? 'default',
      borderStyle: raw.shapes?.borderProfile ?? 'hairline',
      ...(hasRadiusOverrides ? { radiusOverrides } : {}),
    },
    density,
    ...(hasSpacing ? { spacing } : {}),
    surfaceStyle,
    tabStyle,
    iconProfile: raw.iconProfile ?? 'lucide-default',
    layout: {
      sidebarPosition: raw.layout?.sidebarPosition ?? 'left',
      dockPosition: raw.layout?.dockPosition ?? 'right',
      ...(raw.layout?.sidebarVariant != null
        ? { sidebarVariant: raw.layout.sidebarVariant }
        : {}),
      ...(raw.layout?.sidebarMode != null ? { sidebarMode: raw.layout.sidebarMode } : {}),
      ...(raw.layout?.stagePreset != null ? { stagePreset: raw.layout.stagePreset } : {}),
      ...(raw.layout?.stageArrangement != null
        ? { stageArrangement: raw.layout.stageArrangement }
        : {}),
      ...(raw.layout?.readingMeasure != null ? { readingMeasure: raw.layout.readingMeasure } : {}),
      ...(raw.layout?.sidebarVisibility != null
        ? { sidebarVisibility: raw.layout.sidebarVisibility }
        : {}),
      ...(raw.layout?.dockVisibility != null ? { dockVisibility: raw.layout.dockVisibility } : {}),
      ...(typeof raw.layout?.sideDockSplit === 'boolean'
        ? { sideDockSplit: raw.layout.sideDockSplit }
        : {}),
      ...(bottomDrawer !== undefined ? { bottomDrawer } : {}),
      ...(raw.layout?.statusBar != null ? { statusBar: raw.layout.statusBar } : {}),
      ...(hasProportions ? { proportions } : {}),
      ...(recommendedMods !== undefined ? { recommendedMods } : {}),
      ...(shellComposition !== undefined ? { shellComposition } : {}),
      ...(regions !== undefined ? { regions } : {}),
      ...(raw.layout?.surfaceTree != null ? { surfaceTree: raw.layout.surfaceTree } : {}),
      defaultDockPanels: Array.isArray(raw.layout?.defaultDockPanels)
        ? raw.layout.defaultDockPanels
        : ['agents'],
    },
    ...(options !== undefined ? { options } : {}),
    ...(slots && Object.keys(slots).length > 0 ? { slots } : {}),
    ...(themeDefaults && Object.keys(themeDefaults).length > 0 ? { themeDefaults } : {}),
    ...(hasAssets ? { assets } : {}),
  };

  const validated = validateTemplateManifest(candidate);
  return validated.ok ? validated.manifest : null;
}

export async function listTemplateCatalog(
  catalogUrl?: string | null
): Promise<TemplateCatalogFetchResult> {
  if (!isTauriEnvironment()) {
    return {
      sourceUrl: catalogUrl?.trim() || 'offline',
      entries: [],
      offline: true,
      error: 'Template Marketplace requires the desktop runtime.',
      fetchedAtUnixMs: Date.now(),
    };
  }
  return invokeFlatCommand<TemplateCatalogFetchResult>('list_template_catalog', {
    catalogUrl: catalogUrl ?? null,
  });
}

export async function listInstalledTemplates(): Promise<InstalledTemplateDto[]> {
  if (!isTauriEnvironment()) return [];
  return invokeFlatCommand<InstalledTemplateDto[]>('list_installed_templates');
}

export async function installTemplatePack(
  id: string,
  catalogUrl?: string | null
): Promise<InstalledTemplateDto> {
  return invokeFlatCommand<InstalledTemplateDto>('install_template_pack', {
    id,
    catalogUrl: catalogUrl ?? null,
  });
}

export async function uninstallTemplatePack(id: string): Promise<UninstallTemplateResultDto> {
  return invokeFlatCommand<UninstallTemplateResultDto>('uninstall_template_pack', { id });
}

export async function readInstalledTemplateManifest(
  id: string
): Promise<InstalledTemplateManifestDto> {
  return invokeFlatCommand<InstalledTemplateManifestDto>('read_installed_template_manifest', {
    id,
  });
}

export async function getActiveTemplateId(): Promise<string> {
  if (!isTauriEnvironment()) return DEFAULT_KITE_TEMPLATE.id;
  return invokeFlatCommand<string>('get_active_template_id');
}

export async function setActiveTemplateId(id: string): Promise<string> {
  if (!isTauriEnvironment()) return id;
  return invokeFlatCommand<string>('set_active_template_id', { id });
}

/**
 * Loads and validates a single installed template manifest for runtime hydration.
 * Never touches inactive templates or fetches remote catalog feeds.
 */
export async function loadInstalledTemplateForRuntime(
  id: string
): Promise<KiteTemplateManifest | null> {
  if (!id || id === DEFAULT_KITE_TEMPLATE.id) {
    return DEFAULT_KITE_TEMPLATE;
  }
  if (!isTauriEnvironment()) {
    return null;
  }
  try {
    const dto = await readInstalledTemplateManifest(id);
    return normalizeBackendTemplateManifest(dto);
  } catch (err) {
    console.warn(`[TemplateCatalog] Failed loading installed template '${id}':`, err);
    return null;
  }
}
