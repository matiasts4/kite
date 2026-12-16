import { isDarkThemeId, isLightThemeId } from '../themeCustomizations';
import {
  CHAT_COMPOSER_VARIANTS,
  DEFAULT_KITE_TEMPLATE,
  GALLERY_PREVIEW_VARIANTS,
  KNOWN_DOCK_PANEL_IDS,
  LAYOUT_PROPORTIONS_BOUNDS,
  LAYOUT_REGION_DIRECTIONS,
  LAYOUT_REGION_ROLES,
  LAYOUT_REGION_WEIGHT_BOUNDS,
  MAX_LAYOUT_REGIONS,
  MAX_RECOMMENDED_MODS,
  MAX_TEMPLATE_TAGS,
  QUOTAS_VISUALIZER_VARIANTS,
  READING_MEASURES,
  REGION_VISIBILITIES,
  SIDEBAR_MODES,
  SIDEBAR_VARIANTS,
  SPACING_OVERRIDES_BOUNDS,
  STAGE_ARRANGEMENTS,
  STAGE_PRESETS,
  STATUS_BAR_MODES,
  SUBAGENT_VISUALIZER_VARIANTS,
  SUPPORTED_TEMPLATE_SCHEMA_VERSIONS,
  TEMPLATE_BORDER_STYLES,
  TEMPLATE_DENSITIES,
  TEMPLATE_DOCK_POSITIONS,
  TEMPLATE_ICON_PROFILES,
  TEMPLATE_PREVIEW_WIREFRAMES,
  TEMPLATE_RADIUS_BOUNDS,
  TEMPLATE_SHAPE_PROFILES,
  TEMPLATE_SIDEBAR_POSITIONS,
  TEMPLATE_SURFACE_STYLES,
  TEMPLATE_TAB_STYLES,
  TRUSTED_GALLERY_PREVIEW_HOSTS,
  type GalleryPreviewImagesMap,
  type GalleryPreviewVariant,
  type KiteTemplateManifest,
  type TemplateAssetsConfig,
  type TemplateLayoutProportions,
  type TemplateLayoutRegionItem,
  type TemplateLayoutRegionsTree,
  type TemplateRadiusOverrides,
  type TemplateRadiusTier,
  type TemplateSchemaVersion,
  type TemplateSlotsConfig,
  type TemplateSpacingOverrides,
  type TemplateThemeDefaults,
  type ValidateTemplateOptions,
  sanitizeSurfaceTree,
} from './templateTypes';
import {
  sanitizeBottomDrawer,
  sanitizeShellComposition,
  sanitizeTemplateOptions,
} from './templateOptionValidation';

const RADIUS_KEYS = new Set<TemplateRadiusTier>(['xs', 'sm', 'md', 'lg', 'xl']);
const PROPORTIONS_KEYS = new Set<keyof TemplateLayoutProportions>([
  'sidebarWidthPx',
  'dockRatioPct',
  'bottomDockHeightPx',
]);

const TEMPLATE_ID_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const COLOR_RE = /^(?:#[0-9a-fA-F]{3,8}|(?:rgb|hsl)a?\(\s*[0-9.%\s,/]+\s*\))$/;
const RELATIVE_ASSET_PATH_RE = /^[a-zA-Z0-9._-]+(?:\/[a-zA-Z0-9._-]+)*$/;
const PREVIEW_RASTER_EXT_RE = /\.(?:webp|png)$/i;
const SHA256_HEX_RE = /^[0-9a-fA-F]{64}$/;
const TRUSTED_PREVIEW_HOST_SET = new Set<string>(TRUSTED_GALLERY_PREVIEW_HOSTS);
const INJECTION_RE =
  /(?:url\s*\(|@import|expression\s*\(|javascript\s*:|vbscript\s*:|data\s*:\s*text\/html|data\s*:\s*image\/svg\+xml|[;{}<>]|[\x00-\x1f\x7f])/i;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isSafeString(value: unknown, minLen: number, maxLen: number): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (trimmed.length < minLen || trimmed.length > maxLen) return false;
  return !INJECTION_RE.test(trimmed);
}

function isSafeColor(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || INJECTION_RE.test(trimmed)) return false;
  return COLOR_RE.test(trimmed);
}

function isSafeHttpsUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 512 || INJECTION_RE.test(trimmed) || /\s/.test(trimmed)) {
    return false;
  }
  try {
    const parsed = new URL(trimmed);
    return (
      parsed.protocol === 'https:' &&
      parsed.username === '' &&
      parsed.password === '' &&
      parsed.hostname.length > 0
    );
  } catch {
    return false;
  }
}

function isSafeAssetPath(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 200 || INJECTION_RE.test(trimmed)) return false;
  if (
    trimmed.includes('..') ||
    trimmed.includes('\\') ||
    trimmed.startsWith('/') ||
    /%2e/i.test(trimmed) ||
    /%5c/i.test(trimmed) ||
    /%2f/i.test(trimmed)
  ) {
    return false;
  }
  return RELATIVE_ASSET_PATH_RE.test(trimmed);
}

function isSafePreviewRef(value: unknown): value is string {
  if (isSafeHttpsUrl(value)) {
    try {
      const parsed = new URL(value.trim());
      return TRUSTED_PREVIEW_HOST_SET.has(parsed.hostname.toLowerCase());
    } catch {
      return false;
    }
  }
  if (!isSafeAssetPath(value)) return false;
  const trimmed = value.trim();
  if (!trimmed.startsWith('previews/') || trimmed.includes(':') || /\s/.test(trimmed)) {
    return false;
  }
  const segments = trimmed.split('/');
  if (segments.some((seg) => !seg || seg.startsWith('.'))) return false;
  return PREVIEW_RASTER_EXT_RE.test(trimmed);
}

function sanitizePreviewImagesMap(raw: unknown): GalleryPreviewImagesMap | undefined {
  if (!isPlainObject(raw)) return undefined;
  const clean: GalleryPreviewImagesMap = {};
  for (const variant of GALLERY_PREVIEW_VARIANTS) {
    const val = raw[variant];
    if (isSafePreviewRef(val)) {
      clean[variant as GalleryPreviewVariant] = val.trim();
    }
  }
  return Object.keys(clean).length > 0 ? clean : undefined;
}

function isEnumValue<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value);
}

function clampInt(value: unknown, min: number, max: number, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return fallback;
  return Math.min(max, Math.max(min, Math.round(value)));
}

/**
 * Normalizes and clamps a manifest candidate into safe bounds, stripping any unsafe
 * strings/URIs/unknown panels and falling back to DEFAULT_KITE_TEMPLATE if core
 * identity or security invariants fail.
 */
export function sanitizeTemplateManifest(
  input: unknown,
  options?: ValidateTemplateOptions
): KiteTemplateManifest {
  if (!isPlainObject(input)) return DEFAULT_KITE_TEMPLATE;
  if (typeof input.id !== 'string' || !TEMPLATE_ID_RE.test(input.id)) {
    return DEFAULT_KITE_TEMPLATE;
  }

  const allowedPanels = options?.allowedPanelIds ?? KNOWN_DOCK_PANEL_IDS;
  const rawPreview = isPlainObject(input.preview) ? input.preview : {};
  const rawSwatches = Array.isArray(rawPreview.swatches)
    ? rawPreview.swatches.filter((s): s is string => isSafeColor(s)).map((s) => s.trim()).slice(0, 8)
    : [];

  const rawShapes = isPlainObject(input.shapes) ? input.shapes : {};
  const rawRadii = isPlainObject(rawShapes.radiusOverrides) ? rawShapes.radiusOverrides : null;
  const radiusOverrides: TemplateRadiusOverrides = {};
  if (rawRadii) {
    for (const tier of RADIUS_KEYS) {
      const val = rawRadii[tier];
      if (typeof val === 'number' && Number.isFinite(val)) {
        const bounds = TEMPLATE_RADIUS_BOUNDS[tier];
        radiusOverrides[tier] = clampInt(val, bounds.min, bounds.max, bounds.default);
      }
    }
  }

  const rawLayout = isPlainObject(input.layout) ? input.layout : {};
  const sanitizedPanels = Array.isArray(rawLayout.defaultDockPanels)
    ? Array.from(
        new Set(
          rawLayout.defaultDockPanels.filter(
            (p): p is string => typeof p === 'string' && allowedPanels.has(p)
          )
        )
      ).slice(0, 12)
    : [];

  const rawProportions = isPlainObject(rawLayout.proportions) ? rawLayout.proportions : null;
  const sanitizedProportions: TemplateLayoutProportions = {};
  if (rawProportions) {
    for (const key of PROPORTIONS_KEYS) {
      const val = rawProportions[key];
      if (typeof val === 'number' && Number.isFinite(val)) {
        const bounds = LAYOUT_PROPORTIONS_BOUNDS[key];
        sanitizedProportions[key] = clampInt(val, bounds.min, bounds.max, bounds.min);
      }
    }
  }

  const sanitizedRecommendedMods = Array.isArray(rawLayout.recommendedMods)
    ? Array.from(
        new Set(
          rawLayout.recommendedMods.filter(
            (m): m is string =>
              typeof m === 'string' &&
              TEMPLATE_ID_RE.test(m) &&
              m !== 'default' &&
              !m.includes('..')
          )
        )
      ).slice(0, MAX_RECOMMENDED_MODS)
    : undefined;

  const rawRegions = isPlainObject(rawLayout.regions) ? rawLayout.regions : null;
  let sanitizedRegions: TemplateLayoutRegionsTree | undefined;
  if (
    rawRegions &&
    isEnumValue(rawRegions.direction, LAYOUT_REGION_DIRECTIONS) &&
    Array.isArray(rawRegions.regions)
  ) {
    const cleanItems: TemplateLayoutRegionItem[] = [];
    for (const item of rawRegions.regions.slice(0, MAX_LAYOUT_REGIONS)) {
      if (!isPlainObject(item) || !isEnumValue(item.role, LAYOUT_REGION_ROLES)) continue;
      const weight =
        typeof item.weight === 'number' && Number.isFinite(item.weight)
          ? clampInt(
              item.weight,
              LAYOUT_REGION_WEIGHT_BOUNDS.min,
              LAYOUT_REGION_WEIGHT_BOUNDS.max,
              50
            )
          : undefined;
      const panelIds = Array.isArray(item.panelIds)
        ? Array.from(
            new Set(
              item.panelIds.filter(
                (pid): pid is string => typeof pid === 'string' && allowedPanels.has(pid)
              )
            )
          ).slice(0, 12)
        : undefined;
      cleanItems.push({
        role: item.role,
        ...(weight !== undefined ? { weight } : {}),
        ...(panelIds !== undefined ? { panelIds } : {}),
      });
    }
    if (cleanItems.length > 0) {
      sanitizedRegions = {
        direction: rawRegions.direction,
        regions: cleanItems,
      };
    }
  }

  const rawSlots = isPlainObject(input.slots) ? input.slots : null;
  const slots: TemplateSlotsConfig | undefined = rawSlots
    ? {
        ...(isEnumValue(rawSlots.subagentVisualizer, SUBAGENT_VISUALIZER_VARIANTS)
          ? { subagentVisualizer: rawSlots.subagentVisualizer }
          : {}),
        ...(isEnumValue(rawSlots.chatComposer, CHAT_COMPOSER_VARIANTS)
          ? { chatComposer: rawSlots.chatComposer }
          : {}),
        ...(isEnumValue(rawSlots.quotasVisualizer, QUOTAS_VISUALIZER_VARIANTS)
          ? { quotasVisualizer: rawSlots.quotasVisualizer }
          : {}),
      }
    : undefined;

  const rawTheme = isPlainObject(input.themeDefaults) ? input.themeDefaults : null;
  const rawSurfaceTranslucent = rawTheme
    ? typeof rawTheme.surfaceTranslucent === 'boolean'
      ? rawTheme.surfaceTranslucent
      : typeof rawTheme.translucent === 'boolean'
        ? rawTheme.translucent
        : undefined
    : undefined;
  const rawSurfaceOpacity = rawTheme
    ? rawTheme.surfaceOpacity !== undefined
      ? rawTheme.surfaceOpacity
      : rawTheme.opacity
    : undefined;
  const rawSurfaceBlur = rawTheme
    ? rawTheme.surfaceBlur !== undefined
      ? rawTheme.surfaceBlur
      : rawTheme.blur
    : undefined;
  const rawSurfaceContrast = rawTheme
    ? rawTheme.surfaceContrast !== undefined
      ? rawTheme.surfaceContrast
      : rawTheme.contrast
    : undefined;
  const themeDefaults: TemplateThemeDefaults | undefined = rawTheme
    ? {
        ...(isEnumValue(rawTheme.appearanceMode, ['dark', 'light', 'system'] as const)
          ? { appearanceMode: rawTheme.appearanceMode }
          : {}),
        ...(typeof rawTheme.darkThemeId === 'string' && isDarkThemeId(rawTheme.darkThemeId)
          ? { darkThemeId: rawTheme.darkThemeId }
          : {}),
        ...(typeof rawTheme.lightThemeId === 'string' && isLightThemeId(rawTheme.lightThemeId)
          ? { lightThemeId: rawTheme.lightThemeId }
          : {}),
        ...(rawSurfaceTranslucent !== undefined
          ? { surfaceTranslucent: rawSurfaceTranslucent }
          : {}),
        ...(rawSurfaceOpacity !== undefined
          ? { surfaceOpacity: clampInt(rawSurfaceOpacity, 15, 95, 56) }
          : {}),
        ...(rawSurfaceBlur !== undefined
          ? { surfaceBlur: clampInt(rawSurfaceBlur, 0, 32, 20) }
          : {}),
        ...(rawSurfaceContrast !== undefined
          ? { surfaceContrast: clampInt(rawSurfaceContrast, 0, 100, 50) }
          : {}),
        ...(rawTheme.accent !== undefined
          ? { accent: isSafeColor(rawTheme.accent) ? rawTheme.accent.trim() : null }
          : {}),
        ...(isSafeColor(rawTheme.surface) ? { surface: rawTheme.surface.trim() } : {}),
        ...(isSafeColor(rawTheme.ink) ? { ink: rawTheme.ink.trim() } : {}),
        ...(isSafeColor(rawTheme.diffAdded) ? { diffAdded: rawTheme.diffAdded.trim() } : {}),
        ...(isSafeColor(rawTheme.diffRemoved) ? { diffRemoved: rawTheme.diffRemoved.trim() } : {}),
        ...(typeof rawTheme.daltonizedDiffs === 'boolean'
          ? { daltonizedDiffs: rawTheme.daltonizedDiffs }
          : {}),
        ...(typeof rawTheme.backdropPreset === 'string' && TEMPLATE_ID_RE.test(rawTheme.backdropPreset)
          ? { backdropPreset: rawTheme.backdropPreset }
          : {}),
        ...(isSafeString(rawTheme.uiFont, 1, 128) ? { uiFont: rawTheme.uiFont.trim() } : {}),
        ...(isSafeString(rawTheme.codeFont, 1, 128) ? { codeFont: rawTheme.codeFont.trim() } : {}),
      }
    : undefined;

  const sanitizedTags = Array.isArray(input.tags)
    ? input.tags
        .filter((t): t is string => isSafeString(t, 1, 32))
        .map((t) => t.trim())
        .slice(0, MAX_TEMPLATE_TAGS)
    : undefined;

  const rawSpacing = isPlainObject(input.spacing) ? input.spacing : null;
  const sanitizedSpacing: TemplateSpacingOverrides = {};
  if (rawSpacing) {
    for (const key of [
      'panelGapPx',
      'controlHeightSmPx',
      'controlHeightMdPx',
      'controlHeightLgPx',
    ] as const) {
      const val = rawSpacing[key];
      if (typeof val === 'number' && Number.isFinite(val)) {
        const bounds = SPACING_OVERRIDES_BOUNDS[key];
        sanitizedSpacing[key] = clampInt(val, bounds.min, bounds.max, bounds.min);
      }
    }
  }

  const rawAssets = isPlainObject(input.assets) ? input.assets : null;
  const sanitizedAssets: TemplateAssetsConfig = {};
  if (rawAssets) {
    for (const key of ['previewImage', 'backdropImage', 'thumbnail'] as const) {
      const val = rawAssets[key];
      if (isSafeAssetPath(val)) {
        sanitizedAssets[key] = val.trim();
      }
    }
  }

  const sanitizedBottomDrawer = sanitizeBottomDrawer(rawLayout.bottomDrawer, allowedPanels);
  const sanitizedShellComposition = sanitizeShellComposition(rawLayout.shellComposition);
  const sanitizedSurfaceTree = sanitizeSurfaceTree(rawLayout.surfaceTree);
  const sanitizedOptions = sanitizeTemplateOptions(input.options, allowedPanels);
  const schemaVersion: TemplateSchemaVersion =
    typeof input.schemaVersion === 'number' &&
    (SUPPORTED_TEMPLATE_SCHEMA_VERSIONS as readonly number[]).includes(input.schemaVersion)
      ? (input.schemaVersion as TemplateSchemaVersion)
      : 1;

  const sanitizedPreviewImages = sanitizePreviewImagesMap(rawPreview.previewImages);
  const sanitizedPreviewSha256 =
    typeof rawPreview.previewImageSha256 === 'string' &&
    SHA256_HEX_RE.test(rawPreview.previewImageSha256.trim())
      ? rawPreview.previewImageSha256.trim().toLowerCase()
      : undefined;

  return {
    schemaVersion,
    id: input.id,
    name: isSafeString(input.name, 1, 64) ? input.name.trim() : DEFAULT_KITE_TEMPLATE.name,
    version:
      typeof input.version === 'string' && SEMVER_RE.test(input.version)
        ? input.version
        : DEFAULT_KITE_TEMPLATE.version,
    description: isSafeString(input.description, 1, 280)
      ? input.description.trim()
      : DEFAULT_KITE_TEMPLATE.description,
    author: isSafeString(input.author, 1, 64)
      ? input.author.trim()
      : DEFAULT_KITE_TEMPLATE.author,
    minKiteVersion:
      typeof input.minKiteVersion === 'string' && SEMVER_RE.test(input.minKiteVersion)
        ? input.minKiteVersion
        : DEFAULT_KITE_TEMPLATE.minKiteVersion,
    ...(sanitizedTags && sanitizedTags.length > 0 ? { tags: sanitizedTags } : {}),
    preview: {
      wireframe: isEnumValue(rawPreview.wireframe, TEMPLATE_PREVIEW_WIREFRAMES)
        ? rawPreview.wireframe
        : DEFAULT_KITE_TEMPLATE.preview.wireframe,
      swatches:
        rawSwatches.length > 0 ? rawSwatches : [...DEFAULT_KITE_TEMPLATE.preview.swatches],
      ...(isSafePreviewRef(rawPreview.previewImageUrl)
        ? { previewImageUrl: rawPreview.previewImageUrl.trim() }
        : {}),
      ...(sanitizedPreviewImages ? { previewImages: sanitizedPreviewImages } : {}),
      ...(sanitizedPreviewSha256 ? { previewImageSha256: sanitizedPreviewSha256 } : {}),
      ...(isSafeAssetPath(rawPreview.previewAssetPath)
        ? { previewAssetPath: rawPreview.previewAssetPath.trim() }
        : {}),
    },
    shapes: {
      profile: isEnumValue(rawShapes.profile, TEMPLATE_SHAPE_PROFILES)
        ? rawShapes.profile
        : DEFAULT_KITE_TEMPLATE.shapes.profile,
      borderStyle: isEnumValue(rawShapes.borderStyle, TEMPLATE_BORDER_STYLES)
        ? rawShapes.borderStyle
        : DEFAULT_KITE_TEMPLATE.shapes.borderStyle,
      ...(Object.keys(radiusOverrides).length > 0 ? { radiusOverrides } : {}),
    },
    density: isEnumValue(input.density, TEMPLATE_DENSITIES)
      ? input.density
      : DEFAULT_KITE_TEMPLATE.density,
    ...(Object.keys(sanitizedSpacing).length > 0 ? { spacing: sanitizedSpacing } : {}),
    surfaceStyle: isEnumValue(input.surfaceStyle, TEMPLATE_SURFACE_STYLES)
      ? input.surfaceStyle
      : DEFAULT_KITE_TEMPLATE.surfaceStyle,
    tabStyle: isEnumValue(input.tabStyle, TEMPLATE_TAB_STYLES)
      ? input.tabStyle
      : DEFAULT_KITE_TEMPLATE.tabStyle,
    iconProfile: isEnumValue(input.iconProfile, TEMPLATE_ICON_PROFILES)
      ? input.iconProfile
      : DEFAULT_KITE_TEMPLATE.iconProfile,
    layout: {
      sidebarPosition: isEnumValue(rawLayout.sidebarPosition, TEMPLATE_SIDEBAR_POSITIONS)
        ? rawLayout.sidebarPosition
        : DEFAULT_KITE_TEMPLATE.layout.sidebarPosition,
      dockPosition: isEnumValue(rawLayout.dockPosition, TEMPLATE_DOCK_POSITIONS)
        ? rawLayout.dockPosition
        : DEFAULT_KITE_TEMPLATE.layout.dockPosition,
      ...(isEnumValue(rawLayout.sidebarVariant, SIDEBAR_VARIANTS)
        ? { sidebarVariant: rawLayout.sidebarVariant }
        : {}),
      ...(isEnumValue(rawLayout.sidebarMode, SIDEBAR_MODES)
        ? { sidebarMode: rawLayout.sidebarMode }
        : {}),
      ...(isEnumValue(rawLayout.stagePreset, STAGE_PRESETS)
        ? { stagePreset: rawLayout.stagePreset }
        : {}),
      ...(isEnumValue(rawLayout.stageArrangement, STAGE_ARRANGEMENTS)
        ? { stageArrangement: rawLayout.stageArrangement }
        : {}),
      ...(isEnumValue(rawLayout.readingMeasure, READING_MEASURES)
        ? { readingMeasure: rawLayout.readingMeasure }
        : {}),
      ...(isEnumValue(rawLayout.sidebarVisibility, REGION_VISIBILITIES)
        ? { sidebarVisibility: rawLayout.sidebarVisibility }
        : {}),
      ...(isEnumValue(rawLayout.dockVisibility, REGION_VISIBILITIES)
        ? { dockVisibility: rawLayout.dockVisibility }
        : {}),
      ...(typeof rawLayout.sideDockSplit === 'boolean'
        ? { sideDockSplit: rawLayout.sideDockSplit }
        : {}),
      ...(sanitizedBottomDrawer ? { bottomDrawer: sanitizedBottomDrawer } : {}),
      ...(isEnumValue(rawLayout.statusBar, STATUS_BAR_MODES)
        ? { statusBar: rawLayout.statusBar }
        : {}),
      ...(Object.keys(sanitizedProportions).length > 0
        ? { proportions: sanitizedProportions }
        : {}),
      ...(sanitizedRecommendedMods && sanitizedRecommendedMods.length > 0
        ? { recommendedMods: sanitizedRecommendedMods }
        : {}),
      ...(sanitizedShellComposition ? { shellComposition: sanitizedShellComposition } : {}),
      ...(sanitizedRegions ? { regions: sanitizedRegions } : {}),
      ...(sanitizedSurfaceTree ? { surfaceTree: sanitizedSurfaceTree } : {}),
      defaultDockPanels:
        sanitizedPanels.length > 0
          ? sanitizedPanels
          : [...DEFAULT_KITE_TEMPLATE.layout.defaultDockPanels],
    },
    ...(sanitizedOptions ? { options: sanitizedOptions } : {}),
    ...(slots && Object.keys(slots).length > 0 ? { slots } : {}),
    ...(themeDefaults && Object.keys(themeDefaults).length > 0 ? { themeDefaults } : {}),
    ...(Object.keys(sanitizedAssets).length > 0 ? { assets: sanitizedAssets } : {}),
  };
}
