import { isDarkThemeId, isLightThemeId } from '../themeCustomizations';
import {
  CHAT_COMPOSER_VARIANTS, GALLERY_PREVIEW_VARIANTS, KNOWN_DOCK_PANEL_IDS,
  LAYOUT_PROPORTIONS_BOUNDS, LAYOUT_REGION_DIRECTIONS, LAYOUT_REGION_ROLES,
  LAYOUT_REGION_WEIGHT_BOUNDS, MAX_LAYOUT_REGIONS, MAX_RECOMMENDED_MODS,
  MAX_TEMPLATE_MANIFEST_BYTES, MAX_TEMPLATE_TAGS, normalizeDockPanelId,
  QUOTAS_VISUALIZER_VARIANTS, READING_MEASURES, REGION_VISIBILITIES,
  SIDEBAR_MODES, SIDEBAR_VARIANTS, SPACING_OVERRIDES_BOUNDS,
  STAGE_ARRANGEMENTS, STAGE_PRESETS, STATUS_BAR_MODES, SUBAGENT_VISUALIZER_VARIANTS,
  SUPPORTED_TEMPLATE_SCHEMA_VERSIONS, TEMPLATE_BORDER_STYLES, TEMPLATE_DENSITIES,
  TEMPLATE_DOCK_POSITIONS, TEMPLATE_ICON_PROFILES, TEMPLATE_PREVIEW_WIREFRAMES,
  TEMPLATE_RADIUS_BOUNDS, TEMPLATE_SHAPE_PROFILES, TEMPLATE_SIDEBAR_POSITIONS,
  TEMPLATE_SURFACE_STYLES, TEMPLATE_TAB_STYLES, TRUSTED_GALLERY_PREVIEW_HOSTS,
  type GalleryPreviewImagesMap, type GalleryPreviewVariant, type ReadingMeasure,
  type RegionVisibility, type SidebarMode, type SidebarVariant, type StageArrangement,
  type StagePreset, type StatusBarMode, type TemplateAssetsConfig, type TemplateDensity,
  type TemplateIconProfile, type TemplateLayoutConfig, type TemplateLayoutProportions,
  type TemplateLayoutRegionItem, type TemplateLayoutRegionsTree, type TemplatePreviewDescriptor,
  type TemplateRadiusOverrides, type TemplateRadiusTier, type TemplateSchemaVersion,
  type TemplateShapesConfig, type TemplateSlotsConfig, type TemplateSpacingOverrides,
  type TemplateSurfaceStyle, type TemplateTabStyle, type TemplateThemeDefaults,
  type TemplateValidationResult,
  type ValidateTemplateOptions,
  validateSurfaceTree,
  type LayoutSurfaceTreeNode,
} from './templateTypes';
import {
  validateBottomDrawer,
  validateShellComposition,
  validateTemplateOptions,
} from './templateOptionValidation';

export * from './templateTypes';
export { sanitizeTemplateManifest } from './templateSanitizer';

const TOP_LEVEL_KEYS = new Set([
  'schemaVersion',
  'id',
  'name',
  'version',
  'description',
  'author',
  'minKiteVersion',
  'tags',
  'preview',
  'shapes',
  'density',
  'spacing',
  'surfaceStyle',
  'tabStyle',
  'iconProfile',
  'layout',
  'options',
  'slots',
  'themeDefaults',
  'assets',
]);

const PREVIEW_KEYS = new Set([
  'wireframe',
  'swatches',
  'previewImageUrl',
  'previewImages',
  'previewImageSha256',
  'previewAssetPath',
]);
const PREVIEW_VARIANT_KEY_SET = new Set<string>(GALLERY_PREVIEW_VARIANTS);
const TRUSTED_PREVIEW_HOST_SET = new Set<string>(TRUSTED_GALLERY_PREVIEW_HOSTS);
const SHAPES_KEYS = new Set(['profile', 'borderStyle', 'radiusOverrides']);
const RADIUS_KEYS = new Set<TemplateRadiusTier>(['xs', 'sm', 'md', 'lg', 'xl']);
const SPACING_KEYS = new Set<keyof TemplateSpacingOverrides>([
  'panelGapPx',
  'controlHeightSmPx',
  'controlHeightMdPx',
  'controlHeightLgPx',
]);
const LAYOUT_KEYS = new Set([
  'sidebarPosition',
  'dockPosition',
  'sidebarVariant',
  'sidebarMode',
  'stagePreset',
  'stageArrangement',
  'readingMeasure',
  'sidebarVisibility',
  'dockVisibility',
  'sideDockSplit',
  'bottomDrawer',
  'statusBar',
  'proportions',
  'recommendedMods',
  'shellComposition',
  'regions',
  'surfaceTree',
  'defaultDockPanels',
]);
const PROPORTIONS_KEYS = new Set<keyof TemplateLayoutProportions>([
  'sidebarWidthPx',
  'dockRatioPct',
  'bottomDockHeightPx',
]);
const REGIONS_TREE_KEYS = new Set(['direction', 'regions']);
const REGION_ITEM_KEYS = new Set(['role', 'weight', 'panelIds']);
const SLOTS_KEYS = new Set(['subagentVisualizer', 'chatComposer', 'quotasVisualizer']);
const THEME_DEFAULT_KEYS = new Set([
  'appearanceMode',
  'darkThemeId',
  'lightThemeId',
  'surfaceTranslucent',
  'surfaceOpacity',
  'surfaceBlur',
  'surfaceContrast',
  'accent',
  'surface',
  'ink',
  'diffAdded',
  'diffRemoved',
  'daltonizedDiffs',
  'backdropPreset',
  'uiFont',
  'codeFont',
]);
const ASSETS_KEYS = new Set<keyof TemplateAssetsConfig>([
  'previewImage',
  'backdropImage',
  'thumbnail',
]);

const PROTOTYPE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const EXECUTABLE_KEY_RE =
  /^(?:script|code|js|html|css|stylesheet|eval|component|render|on[A-Z].*)$/;
const TEMPLATE_ID_RE = /^[a-z0-9][a-z0-9-]{0,62}$/;
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/;
const COLOR_RE = /^(?:#[0-9a-fA-F]{3,8}|(?:rgb|hsl)a?\(\s*[0-9.%\s,/]+\s*\))$/;
const RELATIVE_ASSET_PATH_RE = /^[a-zA-Z0-9._-]+(?:\/[a-zA-Z0-9._-]+)*$/;
const RASTER_IMAGE_EXT_RE = /\.(?:webp|png|jpe?g)$/i;
const SHA256_HEX_RE = /^[0-9a-fA-F]{64}$/;
const INJECTION_RE =
  /(?:url\s*\(|@import|expression\s*\(|javascript\s*:|vbscript\s*:|data\s*:\s*text\/html|data\s*:\s*image\/svg\+xml|[;{}<>]|[\x00-\x1f\x7f])/i;

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function measureUtf8Bytes(text: string): number {
  if (typeof TextEncoder !== 'undefined') {
    return new TextEncoder().encode(text).byteLength;
  }
  return text.length * 3;
}

function checkObjectKeys(
  obj: Record<string, unknown>,
  allowed: ReadonlySet<string>,
  path: string,
  errors: string[]
): void {
  for (const key of Object.getOwnPropertyNames(obj)) {
    if (PROTOTYPE_KEYS.has(key)) {
      errors.push(`${path}: forbidden prototype key "${key}"`);
      continue;
    }
    if (!allowed.has(key)) {
      if (EXECUTABLE_KEY_RE.test(key)) {
        errors.push(`${path}: forbidden executable/style key "${key}"`);
      } else {
        errors.push(`${path}: unknown key "${key}"`);
      }
    }
  }
}

function hasUnsafeContent(value: string): boolean {
  return INJECTION_RE.test(value);
}

function isSafeString(value: unknown, minLen: number, maxLen: number): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (trimmed.length < minLen || trimmed.length > maxLen) return false;
  return !hasUnsafeContent(trimmed);
}

function isSafeColor(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || hasUnsafeContent(trimmed)) return false;
  return COLOR_RE.test(trimmed);
}

function isSafeHttpsUrl(value: unknown): value is string {
  if (typeof value !== 'string') return false;
  const trimmed = value.trim();
  if (!trimmed || trimmed.length > 512 || hasUnsafeContent(trimmed) || /\s/.test(trimmed)) {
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
  if (!trimmed || trimmed.length > 200 || hasUnsafeContent(trimmed)) return false;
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

function isSafePreviewRelativePath(value: unknown): value is string {
  if (!isSafeAssetPath(value)) return false;
  const trimmed = value.trim();
  if (trimmed.includes(':') || /\s/.test(trimmed)) return false;
  const segments = trimmed.split('/');
  if (segments.some((seg) => !seg || seg.startsWith('.'))) return false;
  return RASTER_IMAGE_EXT_RE.test(trimmed);
}

function isTrustedPreviewHttpsUrl(value: unknown): value is string {
  if (!isSafeHttpsUrl(value)) return false;
  try {
    const parsed = new URL(value.trim());
    return TRUSTED_PREVIEW_HOST_SET.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function isValidSha256Hex(value: unknown): value is string {
  return typeof value === 'string' && SHA256_HEX_RE.test(value.trim());
}

function isEnumValue<T extends string>(value: unknown, allowed: readonly T[]): value is T {
  return typeof value === 'string' && (allowed as readonly string[]).includes(value);
}

function resolveAllowedDockPanelId(
  panelId: unknown,
  allowedPanels: ReadonlySet<string>
): string | null {
  if (typeof panelId !== 'string') return null;
  const normalized = normalizeDockPanelId(panelId);
  if (allowedPanels.has(normalized)) return normalized;
  if (allowedPanels.has(panelId)) return panelId;
  return null;
}

function validatePreview(raw: unknown, errors: string[]): TemplatePreviewDescriptor | null {
  if (!isPlainObject(raw)) {
    errors.push('preview must be an object');
    return null;
  }
  checkObjectKeys(raw, PREVIEW_KEYS, 'preview', errors);

  if (!isEnumValue(raw.wireframe, TEMPLATE_PREVIEW_WIREFRAMES)) {
    errors.push(`preview.wireframe must be one of: ${TEMPLATE_PREVIEW_WIREFRAMES.join(', ')}`);
  }

  const swatches: string[] = [];
  if (!Array.isArray(raw.swatches) || raw.swatches.length === 0 || raw.swatches.length > 8) {
    errors.push('preview.swatches must be an array of 1 to 8 valid color strings');
  } else {
    raw.swatches.forEach((item, index) => {
      if (!isSafeColor(item)) {
        errors.push(`preview.swatches[${index}] must be a valid color without injection`);
      } else {
        swatches.push(item.trim());
      }
    });
  }

  let previewImageUrl: string | undefined;
  if (raw.previewImageUrl !== undefined) {
    if (!isSafeHttpsUrl(raw.previewImageUrl) && !isSafePreviewRelativePath(raw.previewImageUrl)) {
      errors.push(
        'preview.previewImageUrl must be a safe https:// URL or relative raster image path'
      );
    } else {
      previewImageUrl = raw.previewImageUrl.trim();
    }
  }

  let previewImages: GalleryPreviewImagesMap | undefined;
  if (raw.previewImages !== undefined) {
    if (!isPlainObject(raw.previewImages)) {
      errors.push('preview.previewImages must be an object');
    } else {
      checkObjectKeys(raw.previewImages, PREVIEW_VARIANT_KEY_SET, 'preview.previewImages', errors);
      const cleanMap: GalleryPreviewImagesMap = {};
      for (const variant of GALLERY_PREVIEW_VARIANTS) {
        const entryVal = raw.previewImages[variant];
        if (entryVal === undefined) continue;
        if (!isTrustedPreviewHttpsUrl(entryVal) && !isSafePreviewRelativePath(entryVal)) {
          errors.push(
            `preview.previewImages.${variant} must be a trusted https:// URL or safe relative raster image path`
          );
        } else {
          cleanMap[variant as GalleryPreviewVariant] = entryVal.trim();
        }
      }
      previewImages = cleanMap;
    }
  }

  let previewImageSha256: string | undefined;
  if (raw.previewImageSha256 !== undefined) {
    if (!isValidSha256Hex(raw.previewImageSha256)) {
      errors.push('preview.previewImageSha256 must be a 64-character hexadecimal SHA-256 digest');
    } else {
      previewImageSha256 = raw.previewImageSha256.trim().toLowerCase();
    }
  }

  let previewAssetPath: string | undefined;
  if (raw.previewAssetPath !== undefined) {
    if (!isSafeAssetPath(raw.previewAssetPath)) {
      errors.push('preview.previewAssetPath must be a safe relative path without traversal');
    } else {
      previewAssetPath = raw.previewAssetPath.trim();
    }
  }

  return {
    wireframe: isEnumValue(raw.wireframe, TEMPLATE_PREVIEW_WIREFRAMES)
      ? raw.wireframe
      : 'split-islands',
    swatches,
    ...(previewImageUrl ? { previewImageUrl } : {}),
    ...(previewImages !== undefined ? { previewImages } : {}),
    ...(previewImageSha256 ? { previewImageSha256 } : {}),
    ...(previewAssetPath ? { previewAssetPath } : {}),
  };
}

function validateShapes(raw: unknown, errors: string[]): TemplateShapesConfig | null {
  if (!isPlainObject(raw)) {
    errors.push('shapes must be an object');
    return null;
  }
  checkObjectKeys(raw, SHAPES_KEYS, 'shapes', errors);

  if (!isEnumValue(raw.profile, TEMPLATE_SHAPE_PROFILES)) {
    errors.push(`shapes.profile must be one of: ${TEMPLATE_SHAPE_PROFILES.join(', ')}`);
  }
  if (!isEnumValue(raw.borderStyle, TEMPLATE_BORDER_STYLES)) {
    errors.push(`shapes.borderStyle must be one of: ${TEMPLATE_BORDER_STYLES.join(', ')}`);
  }

  let radiusOverrides: TemplateRadiusOverrides | undefined;
  if (raw.radiusOverrides !== undefined) {
    if (!isPlainObject(raw.radiusOverrides)) {
      errors.push('shapes.radiusOverrides must be an object');
    } else {
      checkObjectKeys(raw.radiusOverrides, RADIUS_KEYS, 'shapes.radiusOverrides', errors);
      const validated: TemplateRadiusOverrides = {};
      for (const tier of RADIUS_KEYS) {
        const val = raw.radiusOverrides[tier];
        if (val === undefined) continue;
        const bounds = TEMPLATE_RADIUS_BOUNDS[tier];
        if (typeof val !== 'number' || !Number.isFinite(val)) {
          errors.push(`shapes.radiusOverrides.${tier} must be a finite number`);
        } else if (val < bounds.min || val > bounds.max) {
          errors.push(
            `shapes.radiusOverrides.${tier} must be between ${bounds.min} and ${bounds.max}`
          );
        } else {
          validated[tier] = Math.round(val);
        }
      }
      if (Object.keys(validated).length > 0) {
        radiusOverrides = validated;
      }
    }
  }

  return {
    profile: isEnumValue(raw.profile, TEMPLATE_SHAPE_PROFILES) ? raw.profile : 'default',
    borderStyle: isEnumValue(raw.borderStyle, TEMPLATE_BORDER_STYLES)
      ? raw.borderStyle
      : 'hairline',
    ...(radiusOverrides ? { radiusOverrides } : {}),
  };
}

function validateLayout(
  raw: unknown,
  allowedPanels: ReadonlySet<string>,
  errors: string[]
): TemplateLayoutConfig | null {
  if (!isPlainObject(raw)) {
    errors.push('layout must be an object');
    return null;
  }
  checkObjectKeys(raw, LAYOUT_KEYS, 'layout', errors);

  if (!isEnumValue(raw.sidebarPosition, TEMPLATE_SIDEBAR_POSITIONS)) {
    errors.push('layout.sidebarPosition must be "left" or "right"');
  }
  if (!isEnumValue(raw.dockPosition, TEMPLATE_DOCK_POSITIONS)) {
    errors.push('layout.dockPosition must be "right" or "bottom"');
  }

  let sidebarVariant: SidebarVariant | undefined;
  if (raw.sidebarVariant !== undefined) {
    if (!isEnumValue(raw.sidebarVariant, SIDEBAR_VARIANTS)) {
      errors.push(`layout.sidebarVariant must be one of: ${SIDEBAR_VARIANTS.join(', ')}`);
    } else {
      sidebarVariant = raw.sidebarVariant;
    }
  }

  let sidebarMode: SidebarMode | undefined;
  if (raw.sidebarMode !== undefined) {
    if (!isEnumValue(raw.sidebarMode, SIDEBAR_MODES)) {
      errors.push(`layout.sidebarMode must be one of: ${SIDEBAR_MODES.join(', ')}`);
    } else {
      sidebarMode = raw.sidebarMode;
    }
  }

  let stagePreset: StagePreset | undefined;
  if (raw.stagePreset !== undefined) {
    if (!isEnumValue(raw.stagePreset, STAGE_PRESETS)) {
      errors.push(`layout.stagePreset must be one of: ${STAGE_PRESETS.join(', ')}`);
    } else {
      stagePreset = raw.stagePreset;
    }
  }

  let stageArrangement: StageArrangement | undefined;
  if (raw.stageArrangement !== undefined) {
    if (!isEnumValue(raw.stageArrangement, STAGE_ARRANGEMENTS)) {
      errors.push(`layout.stageArrangement must be one of: ${STAGE_ARRANGEMENTS.join(', ')}`);
    } else {
      stageArrangement = raw.stageArrangement;
    }
  }

  let readingMeasure: ReadingMeasure | undefined;
  if (raw.readingMeasure !== undefined) {
    if (!isEnumValue(raw.readingMeasure, READING_MEASURES)) {
      errors.push(`layout.readingMeasure must be one of: ${READING_MEASURES.join(', ')}`);
    } else {
      readingMeasure = raw.readingMeasure;
    }
  }

  let sidebarVisibility: RegionVisibility | undefined;
  if (raw.sidebarVisibility !== undefined) {
    if (!isEnumValue(raw.sidebarVisibility, REGION_VISIBILITIES)) {
      errors.push(`layout.sidebarVisibility must be one of: ${REGION_VISIBILITIES.join(', ')}`);
    } else {
      sidebarVisibility = raw.sidebarVisibility;
    }
  }

  let dockVisibility: RegionVisibility | undefined;
  if (raw.dockVisibility !== undefined) {
    if (!isEnumValue(raw.dockVisibility, REGION_VISIBILITIES)) {
      errors.push(`layout.dockVisibility must be one of: ${REGION_VISIBILITIES.join(', ')}`);
    } else {
      dockVisibility = raw.dockVisibility;
    }
  }

  let sideDockSplit: boolean | undefined;
  if (raw.sideDockSplit !== undefined) {
    if (typeof raw.sideDockSplit !== 'boolean') {
      errors.push('layout.sideDockSplit must be a boolean');
    } else {
      sideDockSplit = raw.sideDockSplit;
    }
  }

  const bottomDrawer = validateBottomDrawer(
    raw.bottomDrawer,
    'layout.bottomDrawer',
    allowedPanels,
    errors
  );

  const shellComposition = validateShellComposition(
    raw.shellComposition,
    'layout.shellComposition',
    errors
  );

  let statusBar: StatusBarMode | undefined;
  if (raw.statusBar !== undefined) {
    if (!isEnumValue(raw.statusBar, STATUS_BAR_MODES)) {
      errors.push(`layout.statusBar must be one of: ${STATUS_BAR_MODES.join(', ')}`);
    } else {
      statusBar = raw.statusBar;
    }
  }

  let proportions: TemplateLayoutProportions | undefined;
  if (raw.proportions !== undefined) {
    if (!isPlainObject(raw.proportions)) {
      errors.push('layout.proportions must be an object');
    } else {
      checkObjectKeys(raw.proportions, PROPORTIONS_KEYS, 'layout.proportions', errors);
      const parsed: TemplateLayoutProportions = {};
      for (const key of PROPORTIONS_KEYS) {
        const val = raw.proportions[key];
        if (val === undefined) continue;
        const bounds = LAYOUT_PROPORTIONS_BOUNDS[key];
        if (typeof val !== 'number' || !Number.isFinite(val)) {
          errors.push(`layout.proportions.${key} must be a finite number`);
        } else if (val < bounds.min || val > bounds.max) {
          errors.push(
            `layout.proportions.${key} must be between ${bounds.min} and ${bounds.max}`
          );
        } else {
          parsed[key] = Math.round(val);
        }
      }
      if (Object.keys(parsed).length > 0) {
        proportions = parsed;
      }
    }
  }

  let recommendedMods: string[] | undefined;
  if (raw.recommendedMods !== undefined) {
    if (!Array.isArray(raw.recommendedMods)) {
      errors.push('layout.recommendedMods must be an array of mod IDs');
    } else if (raw.recommendedMods.length > MAX_RECOMMENDED_MODS) {
      errors.push(`layout.recommendedMods cannot exceed ${MAX_RECOMMENDED_MODS} entries`);
    } else {
      const seenMods = new Set<string>();
      const validMods: string[] = [];
      raw.recommendedMods.forEach((modId, index) => {
        if (
          typeof modId !== 'string' ||
          !TEMPLATE_ID_RE.test(modId) ||
          modId === 'default' ||
          modId.includes('..')
        ) {
          errors.push(
            `layout.recommendedMods[${index}] must be a valid non-default mod slug`
          );
        } else if (!seenMods.has(modId)) {
          seenMods.add(modId);
          validMods.push(modId);
        }
      });
      recommendedMods = validMods;
    }
  }

  let regions: TemplateLayoutRegionsTree | undefined;
  if (raw.regions !== undefined) {
    if (!isPlainObject(raw.regions)) {
      errors.push('layout.regions must be an object');
    } else {
      checkObjectKeys(raw.regions, REGIONS_TREE_KEYS, 'layout.regions', errors);
      if (!isEnumValue(raw.regions.direction, LAYOUT_REGION_DIRECTIONS)) {
        errors.push(`layout.regions.direction must be one of: ${LAYOUT_REGION_DIRECTIONS.join(', ')}`);
      }
      if (
        !Array.isArray(raw.regions.regions) ||
        raw.regions.regions.length === 0 ||
        raw.regions.regions.length > MAX_LAYOUT_REGIONS
      ) {
        errors.push(`layout.regions.regions must contain 1 to ${MAX_LAYOUT_REGIONS} region items`);
      } else {
        const items: TemplateLayoutRegionItem[] = [];
        raw.regions.regions.forEach((item, index) => {
          if (!isPlainObject(item)) {
            errors.push(`layout.regions.regions[${index}] must be an object`);
            return;
          }
          checkObjectKeys(item, REGION_ITEM_KEYS, `layout.regions.regions[${index}]`, errors);
          if (!isEnumValue(item.role, LAYOUT_REGION_ROLES)) {
            errors.push(
              `layout.regions.regions[${index}].role must be one of: ${LAYOUT_REGION_ROLES.join(', ')}`
            );
          }
          let weight: number | undefined;
          if (item.weight !== undefined) {
            if (
              typeof item.weight !== 'number' ||
              !Number.isFinite(item.weight) ||
              item.weight < LAYOUT_REGION_WEIGHT_BOUNDS.min ||
              item.weight > LAYOUT_REGION_WEIGHT_BOUNDS.max
            ) {
              errors.push(
                `layout.regions.regions[${index}].weight must be between ${LAYOUT_REGION_WEIGHT_BOUNDS.min} and ${LAYOUT_REGION_WEIGHT_BOUNDS.max}`
              );
            } else {
              weight = Math.round(item.weight);
            }
          }
          let panelIds: string[] | undefined;
          if (item.panelIds !== undefined) {
            if (!Array.isArray(item.panelIds) || item.panelIds.length > 12) {
              errors.push(`layout.regions.regions[${index}].panelIds must be an array of at most 12 panel IDs`);
            } else {
              const seenRegionPanels = new Set<string>();
              const cleanPanels: string[] = [];
              item.panelIds.forEach((pid, pIdx) => {
                const resolvedPanelId = resolveAllowedDockPanelId(pid, allowedPanels);
                if (!resolvedPanelId) {
                  errors.push(
                    `layout.regions.regions[${index}].panelIds[${pIdx}] references unknown panel "${String(pid)}"`
                  );
                } else if (!seenRegionPanels.has(resolvedPanelId)) {
                  seenRegionPanels.add(resolvedPanelId);
                  cleanPanels.push(resolvedPanelId);
                }
              });
              panelIds = cleanPanels;
            }
          }
          if (isEnumValue(item.role, LAYOUT_REGION_ROLES)) {
            items.push({
              role: item.role,
              ...(weight !== undefined ? { weight } : {}),
              ...(panelIds !== undefined ? { panelIds } : {}),
            });
          }
        });
        if (isEnumValue(raw.regions.direction, LAYOUT_REGION_DIRECTIONS) && items.length > 0) {
          regions = {
            direction: raw.regions.direction,
            regions: items,
          };
        }
      }
    }
  }

  const panels: string[] = [];
  if (!Array.isArray(raw.defaultDockPanels) || raw.defaultDockPanels.length === 0) {
    errors.push('layout.defaultDockPanels must be a non-empty array of panel IDs');
  } else if (raw.defaultDockPanels.length > 12) {
    errors.push('layout.defaultDockPanels cannot exceed 12 panels');
  } else {
    const seen = new Set<string>();
    raw.defaultDockPanels.forEach((panelId, index) => {
      const resolvedPanelId = resolveAllowedDockPanelId(panelId, allowedPanels);
      if (!resolvedPanelId) {
        errors.push(`layout.defaultDockPanels[${index}] references unknown panel "${String(panelId)}"`);
      } else if (!seen.has(resolvedPanelId)) {
        seen.add(resolvedPanelId);
        panels.push(resolvedPanelId);
      }
    });
  }

  let surfaceTree: LayoutSurfaceTreeNode | undefined;
  if (raw.surfaceTree !== undefined) {
    const surfaceRes = validateSurfaceTree(raw.surfaceTree, 'layout.surfaceTree');
    if (!surfaceRes.ok) {
      errors.push(...surfaceRes.errors);
    } else {
      surfaceTree = surfaceRes.tree;
    }
  }

  return {
    sidebarPosition: isEnumValue(raw.sidebarPosition, TEMPLATE_SIDEBAR_POSITIONS)
      ? raw.sidebarPosition
      : 'left',
    dockPosition: isEnumValue(raw.dockPosition, TEMPLATE_DOCK_POSITIONS)
      ? raw.dockPosition
      : 'right',
    ...(sidebarVariant !== undefined ? { sidebarVariant } : {}),
    ...(sidebarMode !== undefined ? { sidebarMode } : {}),
    ...(stagePreset !== undefined ? { stagePreset } : {}),
    ...(stageArrangement !== undefined ? { stageArrangement } : {}),
    ...(readingMeasure !== undefined ? { readingMeasure } : {}),
    ...(sidebarVisibility !== undefined ? { sidebarVisibility } : {}),
    ...(dockVisibility !== undefined ? { dockVisibility } : {}),
    ...(sideDockSplit !== undefined ? { sideDockSplit } : {}),
    ...(bottomDrawer !== undefined ? { bottomDrawer } : {}),
    ...(statusBar !== undefined ? { statusBar } : {}),
    ...(proportions !== undefined ? { proportions } : {}),
    ...(recommendedMods !== undefined ? { recommendedMods } : {}),
    ...(shellComposition !== undefined && Object.keys(shellComposition).length > 0
      ? { shellComposition }
      : {}),
    ...(regions !== undefined ? { regions } : {}),
    ...(surfaceTree !== undefined ? { surfaceTree } : {}),
    defaultDockPanels: panels,
  };
}

function validateSlots(raw: unknown, errors: string[]): TemplateSlotsConfig | undefined {
  if (raw === undefined) return undefined;
  if (!isPlainObject(raw)) {
    errors.push('slots must be an object');
    return undefined;
  }
  checkObjectKeys(raw, SLOTS_KEYS, 'slots', errors);

  const result: TemplateSlotsConfig = {};
  if (raw.subagentVisualizer !== undefined) {
    if (!isEnumValue(raw.subagentVisualizer, SUBAGENT_VISUALIZER_VARIANTS)) {
      errors.push(
        `slots.subagentVisualizer must be one of: ${SUBAGENT_VISUALIZER_VARIANTS.join(', ')}`
      );
    } else {
      result.subagentVisualizer = raw.subagentVisualizer;
    }
  }
  if (raw.chatComposer !== undefined) {
    if (!isEnumValue(raw.chatComposer, CHAT_COMPOSER_VARIANTS)) {
      errors.push(`slots.chatComposer must be one of: ${CHAT_COMPOSER_VARIANTS.join(', ')}`);
    } else {
      result.chatComposer = raw.chatComposer;
    }
  }
  if (raw.quotasVisualizer !== undefined) {
    if (!isEnumValue(raw.quotasVisualizer, QUOTAS_VISUALIZER_VARIANTS)) {
      errors.push(
        `slots.quotasVisualizer must be one of: ${QUOTAS_VISUALIZER_VARIANTS.join(', ')}`
      );
    } else {
      result.quotasVisualizer = raw.quotasVisualizer;
    }
  }

  return result;
}

function validateThemeDefaults(raw: unknown, errors: string[]): TemplateThemeDefaults | undefined {
  if (raw === undefined) return undefined;
  if (!isPlainObject(raw)) {
    errors.push('themeDefaults must be an object');
    return undefined;
  }
  checkObjectKeys(raw, THEME_DEFAULT_KEYS, 'themeDefaults', errors);

  const result: TemplateThemeDefaults = {};
  if (raw.appearanceMode !== undefined) {
    if (!isEnumValue(raw.appearanceMode, ['dark', 'light', 'system'] as const)) {
      errors.push('themeDefaults.appearanceMode must be "dark", "light", or "system"');
    } else {
      result.appearanceMode = raw.appearanceMode;
    }
  }
  if (raw.darkThemeId !== undefined) {
    if (typeof raw.darkThemeId !== 'string' || !isDarkThemeId(raw.darkThemeId)) {
      errors.push('themeDefaults.darkThemeId must reference a registered dark theme');
    } else {
      result.darkThemeId = raw.darkThemeId;
    }
  }
  if (raw.lightThemeId !== undefined) {
    if (typeof raw.lightThemeId !== 'string' || !isLightThemeId(raw.lightThemeId)) {
      errors.push('themeDefaults.lightThemeId must reference a registered light theme');
    } else {
      result.lightThemeId = raw.lightThemeId;
    }
  }
  if (raw.surfaceTranslucent !== undefined) {
    if (typeof raw.surfaceTranslucent !== 'boolean') {
      errors.push('themeDefaults.surfaceTranslucent must be a boolean');
    } else {
      result.surfaceTranslucent = raw.surfaceTranslucent;
    }
  }

  const numericRanges: Array<{
    key: 'surfaceOpacity' | 'surfaceBlur' | 'surfaceContrast';
    min: number;
    max: number;
  }> = [
    { key: 'surfaceOpacity', min: 15, max: 95 },
    { key: 'surfaceBlur', min: 0, max: 32 },
    { key: 'surfaceContrast', min: 0, max: 100 },
  ];
  for (const { key, min, max } of numericRanges) {
    const val = raw[key];
    if (val === undefined) continue;
    if (typeof val !== 'number' || !Number.isFinite(val) || val < min || val > max) {
      errors.push(`themeDefaults.${key} must be a number between ${min} and ${max}`);
    } else {
      result[key] = Math.round(val);
    }
  }

  if (raw.accent !== undefined) {
    if (raw.accent === null) {
      result.accent = null;
    } else if (!isSafeColor(raw.accent)) {
      errors.push('themeDefaults.accent must be null or a valid color string');
    } else {
      result.accent = raw.accent.trim();
    }
  }

  for (const colorKey of ['surface', 'ink', 'diffAdded', 'diffRemoved'] as const) {
    const colorVal = raw[colorKey];
    if (colorVal === undefined) continue;
    if (!isSafeColor(colorVal)) {
      errors.push(`themeDefaults.${colorKey} must be a valid color string`);
    } else {
      result[colorKey] = colorVal.trim();
    }
  }
  if (raw.daltonizedDiffs !== undefined) {
    if (typeof raw.daltonizedDiffs !== 'boolean') {
      errors.push('themeDefaults.daltonizedDiffs must be a boolean');
    } else {
      result.daltonizedDiffs = raw.daltonizedDiffs;
    }
  }
  if (raw.backdropPreset !== undefined) {
    if (typeof raw.backdropPreset !== 'string' || !TEMPLATE_ID_RE.test(raw.backdropPreset)) {
      errors.push('themeDefaults.backdropPreset must be a valid slug');
    } else {
      result.backdropPreset = raw.backdropPreset;
    }
  }
  for (const fontKey of ['uiFont', 'codeFont'] as const) {
    const fontVal = raw[fontKey];
    if (fontVal === undefined) continue;
    if (!isSafeString(fontVal, 1, 128)) {
      errors.push(`themeDefaults.${fontKey} must be a safe 1..128 char string`);
    } else {
      result[fontKey] = fontVal.trim();
    }
  }

  return result;
}

function validateTags(raw: unknown, errors: string[]): string[] | undefined {
  if (raw === undefined) return undefined;
  if (!Array.isArray(raw) || raw.length > MAX_TEMPLATE_TAGS) {
    errors.push(`tags must be an array of at most ${MAX_TEMPLATE_TAGS} strings`);
    return undefined;
  }
  const clean: string[] = [];
  raw.forEach((tag, idx) => {
    if (!isSafeString(tag, 1, 32)) {
      errors.push(`tags[${idx}] must be a safe 1..32 char string`);
    } else {
      clean.push(tag.trim());
    }
  });
  return clean;
}

function validateSpacing(raw: unknown, errors: string[]): TemplateSpacingOverrides | undefined {
  if (raw === undefined) return undefined;
  if (!isPlainObject(raw)) {
    errors.push('spacing must be an object');
    return undefined;
  }
  checkObjectKeys(raw, SPACING_KEYS, 'spacing', errors);
  const parsed: TemplateSpacingOverrides = {};
  for (const key of SPACING_KEYS) {
    const val = raw[key];
    if (val === undefined) continue;
    const bounds = SPACING_OVERRIDES_BOUNDS[key];
    if (typeof val !== 'number' || !Number.isFinite(val) || val < bounds.min || val > bounds.max) {
      errors.push(`spacing.${key} must be between ${bounds.min} and ${bounds.max}`);
    } else {
      parsed[key] = Math.round(val);
    }
  }
  return Object.keys(parsed).length > 0 ? parsed : undefined;
}

function validateAssets(raw: unknown, errors: string[]): TemplateAssetsConfig | undefined {
  if (raw === undefined) return undefined;
  if (!isPlainObject(raw)) {
    errors.push('assets must be an object');
    return undefined;
  }
  checkObjectKeys(raw, ASSETS_KEYS, 'assets', errors);
  const parsed: TemplateAssetsConfig = {};
  for (const key of ASSETS_KEYS) {
    const val = raw[key];
    if (val === undefined) continue;
    if (!isSafeAssetPath(val)) {
      errors.push(`assets.${key} must be a safe relative path without traversal`);
    } else {
      parsed[key] = val.trim();
    }
  }
  return Object.keys(parsed).length > 0 ? parsed : undefined;
}

/**
 * Strictly validates a declarative data-only KiteTemplateManifest (v1 | v2).
 * Rejects unknown keys, executable/CSS injection, unsafe URIs, path traversal,
 * out-of-range numeric overrides, and payloads exceeding 128 KiB.
 */
export function validateTemplateManifest(
  input: unknown,
  rawByteLength?: number,
  options?: ValidateTemplateOptions
): TemplateValidationResult {
  const errors: string[] = [];

  if (rawByteLength !== undefined) {
    if (
      typeof rawByteLength !== 'number' ||
      !Number.isFinite(rawByteLength) ||
      rawByteLength < 0 ||
      rawByteLength > MAX_TEMPLATE_MANIFEST_BYTES
    ) {
      return {
        ok: false,
        errors: [`Manifest size exceeds 128 KiB cap (${MAX_TEMPLATE_MANIFEST_BYTES} bytes)`],
      };
    }
  }

  if (!isPlainObject(input)) {
    return { ok: false, errors: ['Template manifest must be a plain JSON object'] };
  }

  try {
    const serialized = JSON.stringify(input);
    if (!serialized || measureUtf8Bytes(serialized) > MAX_TEMPLATE_MANIFEST_BYTES) {
      return {
        ok: false,
        errors: [`Serialized manifest exceeds 128 KiB cap (${MAX_TEMPLATE_MANIFEST_BYTES} bytes)`],
      };
    }
  } catch {
    return { ok: false, errors: ['Template manifest is not JSON-serializable'] };
  }

  checkObjectKeys(input, TOP_LEVEL_KEYS, 'manifest', errors);

  const schemaVersionValid =
    typeof input.schemaVersion === 'number' &&
    (SUPPORTED_TEMPLATE_SCHEMA_VERSIONS as readonly number[]).includes(input.schemaVersion);
  if (!schemaVersionValid) {
    errors.push(`schemaVersion must be one of: ${SUPPORTED_TEMPLATE_SCHEMA_VERSIONS.join(', ')}`);
  }
  if (typeof input.id !== 'string' || !TEMPLATE_ID_RE.test(input.id) || input.id.includes('..')) {
    errors.push('id must match ^[a-z0-9][a-z0-9-]{0,62}$ without path traversal');
  }
  if (!isSafeString(input.name, 1, 64)) {
    errors.push('name must be a safe 1..64 char string');
  }
  if (typeof input.version !== 'string' || !SEMVER_RE.test(input.version) || input.version.length > 32) {
    errors.push('version must be a valid semver string');
  }
  if (!isSafeString(input.description, 1, 280)) {
    errors.push('description must be a safe 1..280 char string');
  }
  if (!isSafeString(input.author, 1, 64)) {
    errors.push('author must be a safe 1..64 char string');
  }
  if (
    typeof input.minKiteVersion !== 'string' ||
    !SEMVER_RE.test(input.minKiteVersion) ||
    input.minKiteVersion.length > 32
  ) {
    errors.push('minKiteVersion must be a valid semver string');
  }

  const allowedPanels = options?.allowedPanelIds ?? KNOWN_DOCK_PANEL_IDS;
  const tags = validateTags(input.tags, errors);
  const preview = validatePreview(input.preview, errors);
  const shapes = validateShapes(input.shapes, errors);
  const spacing = validateSpacing(input.spacing, errors);

  if (!isEnumValue(input.density, TEMPLATE_DENSITIES)) {
    errors.push(`density must be one of: ${TEMPLATE_DENSITIES.join(', ')}`);
  }
  if (!isEnumValue(input.surfaceStyle, TEMPLATE_SURFACE_STYLES)) {
    errors.push(`surfaceStyle must be one of: ${TEMPLATE_SURFACE_STYLES.join(', ')}`);
  }
  if (!isEnumValue(input.tabStyle, TEMPLATE_TAB_STYLES)) {
    errors.push(`tabStyle must be one of: ${TEMPLATE_TAB_STYLES.join(', ')}`);
  }
  if (!isEnumValue(input.iconProfile, TEMPLATE_ICON_PROFILES)) {
    errors.push(`iconProfile must be one of: ${TEMPLATE_ICON_PROFILES.join(', ')}`);
  }

  const layout = validateLayout(input.layout, allowedPanels, errors);
  const templateOptions = validateTemplateOptions(input.options, allowedPanels, errors);
  const slots = validateSlots(input.slots, errors);
  const themeDefaults = validateThemeDefaults(input.themeDefaults, errors);
  const assets = validateAssets(input.assets, errors);

  if (errors.length > 0 || !preview || !shapes || !layout) {
    return { ok: false, errors };
  }

  return {
    ok: true,
    manifest: {
      schemaVersion: (input.schemaVersion as TemplateSchemaVersion) ?? 1,
      id: input.id as string,
      name: (input.name as string).trim(),
      version: input.version as string,
      description: (input.description as string).trim(),
      author: (input.author as string).trim(),
      minKiteVersion: input.minKiteVersion as string,
      ...(tags !== undefined ? { tags } : {}),
      preview,
      shapes,
      density: input.density as TemplateDensity,
      ...(spacing !== undefined ? { spacing } : {}),
      surfaceStyle: input.surfaceStyle as TemplateSurfaceStyle,
      tabStyle: input.tabStyle as TemplateTabStyle,
      iconProfile: input.iconProfile as TemplateIconProfile,
      layout,
      ...(templateOptions !== undefined ? { options: templateOptions } : {}),
      ...(slots !== undefined ? { slots } : {}),
      ...(themeDefaults !== undefined ? { themeDefaults } : {}),
      ...(assets !== undefined ? { assets } : {}),
    },
  };
}
