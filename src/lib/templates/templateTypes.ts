import type { AppearanceMode } from '../themeCustomizations';
import {
  BOTTOM_DRAWER_VISIBILITIES,
  CANONICAL_DOCK_PANEL_LIST,
  CHAT_COMPOSER_VARIANTS,
  LAYOUT_BOTTOM_BANDS,
  LAYOUT_REGION_DIRECTIONS,
  LAYOUT_REGION_ROLES,
  LAYOUT_TOP_BANDS,
  LAYOUT_WORKSPACE_COMPANIONS,
  QUOTAS_VISUALIZER_VARIANTS,
  READING_MEASURES,
  REGION_VISIBILITIES,
  SHELL_COMPOSITION_BOUNDS,
  SIDEBAR_MODES,
  SIDEBAR_VARIANTS,
  STAGE_ARRANGEMENTS,
  STAGE_PRESETS,
  STATUS_BAR_MODES,
  SUBAGENT_VISUALIZER_VARIANTS,
  TEMPLATE_OPTION_KINDS,
  type DockPanelId,
  type KiteTemplateOption,
  type ReadingMeasure,
  type RegionVisibility,
  type SidebarMode,
  type SidebarVariant,
  type StageArrangement,
  type StagePreset,
  type StatusBarMode,
  type TemplateBottomDrawerConfig,
  type TemplateLayoutProportions,
  type TemplateLayoutRegionsTree,
  type TemplateShellComposition,
  type TemplateSlotsConfig,
} from './surfaceSlotTypes';
import type { LayoutSurfaceTreeNode } from './surfaceTreeTypes';

export * from './surfaceSlotTypes';
export * from './surfaceTreeTypes';

export const TEMPLATE_SCHEMA_VERSION = 1 as const;
export const TEMPLATE_SCHEMA_VERSION_V2 = 2 as const;
export const TEMPLATE_SCHEMA_VERSION_V3 = 3 as const;
export const SUPPORTED_TEMPLATE_SCHEMA_VERSIONS = [1, 2, 3] as const;
export type TemplateSchemaVersion = (typeof SUPPORTED_TEMPLATE_SCHEMA_VERSIONS)[number];
export const MAX_TEMPLATE_MANIFEST_BYTES = 128 * 1024;
export const MAX_TEMPLATE_OPTIONS = 3 as const;
export const MAX_TEMPLATE_OPTION_CHOICES = 6 as const;
export const MAX_TEMPLATE_TAGS = 16 as const;

export const TEMPLATE_SHAPE_PROFILES = ['default', 'sharp', 'soft', 'pill-accent'] as const;
export type TemplateShapeProfile = (typeof TEMPLATE_SHAPE_PROFILES)[number];

export const TEMPLATE_BORDER_STYLES = ['hairline', 'crisp', 'elevated', 'soft-glass'] as const;
export type TemplateBorderStyle = (typeof TEMPLATE_BORDER_STYLES)[number];

export const TEMPLATE_DENSITIES = ['compact', 'balanced', 'spacious'] as const;
export type TemplateDensity = (typeof TEMPLATE_DENSITIES)[number];

export const TEMPLATE_SURFACE_STYLES = ['islands', 'flush-ide', 'editorial-minimal'] as const;
export type TemplateSurfaceStyle = (typeof TEMPLATE_SURFACE_STYLES)[number];

export const TEMPLATE_TAB_STYLES = ['pills', 'underline', 'segmented'] as const;
export type TemplateTabStyle = (typeof TEMPLATE_TAB_STYLES)[number];

export const TEMPLATE_ICON_PROFILES = [
  'lucide-default',
  'thin-editorial',
  'bold-geometric',
  'rounded',
] as const;
export type TemplateIconProfile = (typeof TEMPLATE_ICON_PROFILES)[number];

export const TEMPLATE_SIDEBAR_POSITIONS = ['left', 'right'] as const;
export type TemplateSidebarPosition = (typeof TEMPLATE_SIDEBAR_POSITIONS)[number];

export const TEMPLATE_DOCK_POSITIONS = ['right', 'bottom'] as const;
export type TemplateDockPosition = (typeof TEMPLATE_DOCK_POSITIONS)[number];

export const TEMPLATE_PREVIEW_WIREFRAMES = [
  'split-islands',
  'flush-columns',
  'editorial-canvas',
  'compact-grid',
] as const;
export type TemplatePreviewWireframe = (typeof TEMPLATE_PREVIEW_WIREFRAMES)[number];

export const GALLERY_PREVIEW_VARIANTS = [
  'default',
  'thread',
  'code',
  'right-dock',
  'sidebar',
  'status-bar',
  'composer',
  'titlebar',
  'context',
] as const;
export type GalleryPreviewVariant = (typeof GALLERY_PREVIEW_VARIANTS)[number];
export type GalleryPreviewImagesMap = Partial<Record<GalleryPreviewVariant, string>>;

export const TRUSTED_GALLERY_PREVIEW_HOSTS = [
  'templates.kitecode.dev',
  'cdn.kitecode.dev',
  'releases.kitecode.dev',
  'kitecode.dev',
] as const;

export function isGalleryPreviewVariant(value: unknown): value is GalleryPreviewVariant {
  return (
    typeof value === 'string' &&
    (GALLERY_PREVIEW_VARIANTS as readonly string[]).includes(value)
  );
}

export const CANONICAL_DOCK_PANEL_IDS: ReadonlySet<string> = new Set<string>(
  CANONICAL_DOCK_PANEL_LIST
);

export const LEGACY_DOCK_PANEL_ALIASES: Readonly<Record<string, DockPanelId>> = {
  dashboard: 'agents',
  subagents: 'agents',
};

export function normalizeDockPanelId(panelId: string): string {
  return LEGACY_DOCK_PANEL_ALIASES[panelId] ?? panelId;
}

export const KNOWN_DOCK_PANEL_IDS: ReadonlySet<string> = new Set([
  ...CANONICAL_DOCK_PANEL_IDS,
  ...Object.keys(LEGACY_DOCK_PANEL_ALIASES),
]);

export const TEMPLATE_RADIUS_BOUNDS = {
  xs: { min: 0, max: 8, default: 4 },
  sm: { min: 0, max: 12, default: 6 },
  md: { min: 0, max: 16, default: 8 },
  lg: { min: 0, max: 24, default: 12 },
  xl: { min: 0, max: 28, default: 14 },
} as const;

export type TemplateRadiusTier = keyof typeof TEMPLATE_RADIUS_BOUNDS;

export interface TemplateRadiusOverrides {
  xs?: number;
  sm?: number;
  md?: number;
  lg?: number;
  xl?: number;
}

export interface TemplateShapesConfig {
  profile: TemplateShapeProfile;
  borderStyle: TemplateBorderStyle;
  radiusOverrides?: TemplateRadiusOverrides;
}

export const LAYOUT_PROPORTIONS_BOUNDS = {
  sidebarWidthPx: { min: 180, max: 360 },
  dockRatioPct: { min: 22, max: 52 },
  bottomDockHeightPx: { min: 200, max: 420 },
} as const;

export const BOTTOM_DRAWER_HEIGHT_BOUNDS = { min: 160, max: 480 } as const;

export const SPACING_OVERRIDES_BOUNDS = {
  panelGapPx: { min: 4, max: 24 },
  controlHeightSmPx: { min: 22, max: 30 },
  controlHeightMdPx: { min: 28, max: 36 },
  controlHeightLgPx: { min: 34, max: 44 },
} as const;

export interface TemplateSpacingOverrides {
  panelGapPx?: number;
  controlHeightSmPx?: number;
  controlHeightMdPx?: number;
  controlHeightLgPx?: number;
}

export interface TemplateAssetsConfig {
  previewImage?: string;
  backdropImage?: string;
  thumbnail?: string;
}

export const LAYOUT_REGION_WEIGHT_BOUNDS = { min: 10, max: 90 } as const;
export const MAX_RECOMMENDED_MODS = 8 as const;
export const MAX_LAYOUT_REGIONS = 6 as const;

export interface TemplateLayoutConfig {
  sidebarPosition: TemplateSidebarPosition;
  dockPosition: TemplateDockPosition;
  sidebarVariant?: SidebarVariant;
  sidebarMode?: SidebarMode;
  stagePreset?: StagePreset;
  stageArrangement?: StageArrangement;
  readingMeasure?: ReadingMeasure;
  sidebarVisibility?: RegionVisibility;
  dockVisibility?: RegionVisibility;
  sideDockSplit?: boolean;
  bottomDrawer?: TemplateBottomDrawerConfig;
  statusBar?: StatusBarMode;
  proportions?: TemplateLayoutProportions;
  recommendedMods?: string[];
  shellComposition?: TemplateShellComposition;
  regions?: TemplateLayoutRegionsTree;
  surfaceTree?: LayoutSurfaceTreeNode;
  defaultDockPanels: string[];
}

export type KiteTemplateLayout = TemplateLayoutConfig;

export interface TemplatePreviewDescriptor {
  wireframe: TemplatePreviewWireframe;
  swatches: string[];
  previewImageUrl?: string;
  previewImages?: GalleryPreviewImagesMap;
  previewImageSha256?: string;
  previewAssetPath?: string;
}

export interface TemplateThemeDefaults {
  appearanceMode?: AppearanceMode;
  darkThemeId?: string;
  lightThemeId?: string;
  surfaceTranslucent?: boolean;
  surfaceOpacity?: number;
  surfaceBlur?: number;
  surfaceContrast?: number;
  accent?: string | null;
  surface?: string;
  ink?: string;
  diffAdded?: string;
  diffRemoved?: string;
  daltonizedDiffs?: boolean;
  backdropPreset?: string;
  uiFont?: string;
  codeFont?: string;
}

export interface KiteTemplateManifest {
  schemaVersion: TemplateSchemaVersion;
  id: string;
  name: string;
  version: string;
  description: string;
  author: string;
  minKiteVersion: string;
  tags?: string[];
  preview: TemplatePreviewDescriptor;
  shapes: TemplateShapesConfig;
  density: TemplateDensity;
  spacing?: TemplateSpacingOverrides;
  surfaceStyle: TemplateSurfaceStyle;
  tabStyle: TemplateTabStyle;
  iconProfile: TemplateIconProfile;
  layout: TemplateLayoutConfig;
  options?: KiteTemplateOption[];
  slots?: TemplateSlotsConfig;
  themeDefaults?: TemplateThemeDefaults;
  assets?: TemplateAssetsConfig;
}

export interface ValidateTemplateOptions {
  allowedPanelIds?: ReadonlySet<string>;
}

export type TemplateValidationResult =
  | { ok: true; manifest: KiteTemplateManifest }
  | { ok: false; errors: string[] };

/**
 * Built-in baseline template shipped in Kite Code builds.
 * Reproduces Kite's exact current visual presentation with zero overrides.
 */
export const DEFAULT_KITE_TEMPLATE: KiteTemplateManifest = {
  schemaVersion: 1,
  id: 'default',
  name: 'Kite Default',
  version: '1.0.0',
  description:
    "Kite Code's default workspace layout, 4-tier glass surfaces, and Lucide icon rhythm.",
  author: 'Kite Code',
  minKiteVersion: '0.1.0',
  preview: {
    wireframe: 'split-islands',
    swatches: ['#090a0c', '#0d0f12', '#5c8fff', '#f3f4f6'],
    previewImageUrl: 'https://templates.kitecode.dev/v1/previews/layouts/default.webp',
    previewImages: {
      default: 'https://templates.kitecode.dev/v1/previews/layouts/default.webp',
      code: 'https://templates.kitecode.dev/v1/previews/layouts/default--code.webp',
    },
    previewImageSha256: 'b8bae74b9b2120b995c8bd4e24c76d0c43884be219062787c9f13360bc9668da',
  },
  shapes: {
    profile: 'default',
    borderStyle: 'hairline',
  },
  density: 'balanced',
  surfaceStyle: 'islands',
  tabStyle: 'pills',
  iconProfile: 'lucide-default',
  layout: {
    sidebarPosition: 'left',
    dockPosition: 'right',
    defaultDockPanels: ['agents'],
  },
  themeDefaults: {
    appearanceMode: 'dark',
    darkThemeId: 'kite-dark',
    lightThemeId: 'kite-light',
    surfaceTranslucent: false,
    surfaceOpacity: 56,
    surfaceBlur: 20,
    surfaceContrast: 50,
    accent: null,
  },
};

/**
 * Deterministic JSON Schema v2-compatible contract for first-party KiteTemplateManifest authoring.
 */
export const KITE_TEMPLATE_JSON_SCHEMA = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://kitecode.dev/schemas/template-manifest-v2.json',
  title: 'KiteTemplateManifest',
  type: 'object',
  additionalProperties: false,
  required: [
    'schemaVersion',
    'id',
    'name',
    'version',
    'description',
    'author',
    'minKiteVersion',
    'preview',
    'shapes',
    'density',
    'surfaceStyle',
    'tabStyle',
    'iconProfile',
    'layout',
  ],
  properties: {
    schemaVersion: { type: 'integer', enum: [1, 2, 3] },
    id: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,62}$' },
    name: { type: 'string', minLength: 1, maxLength: 64 },
    version: { type: 'string', pattern: '^\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.-]+)?$' },
    description: { type: 'string', minLength: 1, maxLength: 280 },
    author: { type: 'string', minLength: 1, maxLength: 64 },
    minKiteVersion: { type: 'string', pattern: '^\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.-]+)?$' },
    tags: { type: 'array', maxItems: 16, items: { type: 'string', minLength: 1, maxLength: 32 } },
    preview: {
      type: 'object',
      additionalProperties: false,
      required: ['wireframe', 'swatches'],
      properties: {
        wireframe: { type: 'string', enum: [...TEMPLATE_PREVIEW_WIREFRAMES] },
        swatches: { type: 'array', minItems: 1, maxItems: 8, items: { type: 'string' } },
        previewImageUrl: { type: 'string', minLength: 1, maxLength: 512 },
        previewImages: {
          type: 'object',
          additionalProperties: false,
          properties: {
            default: { type: 'string', minLength: 1, maxLength: 512 },
            thread: { type: 'string', minLength: 1, maxLength: 512 },
            code: { type: 'string', minLength: 1, maxLength: 512 },
            'right-dock': { type: 'string', minLength: 1, maxLength: 512 },
            sidebar: { type: 'string', minLength: 1, maxLength: 512 },
            'status-bar': { type: 'string', minLength: 1, maxLength: 512 },
            composer: { type: 'string', minLength: 1, maxLength: 512 },
            titlebar: { type: 'string', minLength: 1, maxLength: 512 },
            context: { type: 'string', minLength: 1, maxLength: 512 },
          },
        },
        previewImageSha256: { type: 'string', pattern: '^[0-9a-fA-F]{64}$' },
        previewAssetPath: { type: 'string', maxLength: 200 },
      },
    },
    shapes: {
      type: 'object',
      additionalProperties: false,
      required: ['profile', 'borderStyle'],
      properties: {
        profile: { type: 'string', enum: [...TEMPLATE_SHAPE_PROFILES] },
        borderStyle: { type: 'string', enum: [...TEMPLATE_BORDER_STYLES] },
        radiusOverrides: {
          type: 'object',
          additionalProperties: false,
          properties: {
            xs: { type: 'integer', minimum: 0, maximum: 8 },
            sm: { type: 'integer', minimum: 0, maximum: 12 },
            md: { type: 'integer', minimum: 0, maximum: 16 },
            lg: { type: 'integer', minimum: 0, maximum: 24 },
            xl: { type: 'integer', minimum: 0, maximum: 28 },
          },
        },
      },
    },
    density: { type: 'string', enum: [...TEMPLATE_DENSITIES] },
    spacing: {
      type: 'object',
      additionalProperties: false,
      properties: {
        panelGapPx: { type: 'integer', minimum: 4, maximum: 24 },
        controlHeightSmPx: { type: 'integer', minimum: 22, maximum: 30 },
        controlHeightMdPx: { type: 'integer', minimum: 28, maximum: 36 },
        controlHeightLgPx: { type: 'integer', minimum: 34, maximum: 44 },
      },
    },
    surfaceStyle: { type: 'string', enum: [...TEMPLATE_SURFACE_STYLES] },
    tabStyle: { type: 'string', enum: [...TEMPLATE_TAB_STYLES] },
    iconProfile: { type: 'string', enum: [...TEMPLATE_ICON_PROFILES] },
    layout: {
      type: 'object',
      additionalProperties: false,
      required: ['sidebarPosition', 'dockPosition', 'defaultDockPanels'],
      properties: {
        sidebarPosition: { type: 'string', enum: [...TEMPLATE_SIDEBAR_POSITIONS] },
        dockPosition: { type: 'string', enum: [...TEMPLATE_DOCK_POSITIONS] },
        sidebarVariant: { type: 'string', enum: [...SIDEBAR_VARIANTS] },
        sidebarMode: { type: 'string', enum: [...SIDEBAR_MODES] },
        stagePreset: { type: 'string', enum: [...STAGE_PRESETS] },
        stageArrangement: { type: 'string', enum: [...STAGE_ARRANGEMENTS] },
        readingMeasure: { type: 'string', enum: [...READING_MEASURES] },
        sidebarVisibility: { type: 'string', enum: [...REGION_VISIBILITIES] },
        dockVisibility: { type: 'string', enum: [...REGION_VISIBILITIES] },
        sideDockSplit: { type: 'boolean' },
        bottomDrawer: {
          type: 'object',
          additionalProperties: false,
          required: ['visibility'],
          properties: {
            visibility: { type: 'string', enum: [...BOTTOM_DRAWER_VISIBILITIES] },
            heightPx: { type: 'integer', minimum: 160, maximum: 480 },
            defaultPanels: {
              type: 'array',
              maxItems: 12,
              uniqueItems: true,
              items: { type: 'string' },
            },
          },
        },
        statusBar: { type: 'string', enum: [...STATUS_BAR_MODES] },
        proportions: {
          type: 'object',
          additionalProperties: false,
          properties: {
            sidebarWidthPx: { type: 'integer', minimum: 180, maximum: 360 },
            dockRatioPct: { type: 'integer', minimum: 22, maximum: 52 },
            bottomDockHeightPx: { type: 'integer', minimum: 200, maximum: 420 },
          },
        },
        recommendedMods: {
          type: 'array',
          maxItems: 8,
          uniqueItems: true,
          items: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,62}$' },
        },
        shellComposition: {
          type: 'object',
          additionalProperties: false,
          properties: {
            topBand: { type: 'string', enum: [...LAYOUT_TOP_BANDS] },
            topBandHeightPx: {
              type: 'integer',
              minimum: SHELL_COMPOSITION_BOUNDS.topBandHeightPx.min,
              maximum: SHELL_COMPOSITION_BOUNDS.topBandHeightPx.max,
            },
            bottomBand: { type: 'string', enum: [...LAYOUT_BOTTOM_BANDS] },
            bottomBandHeightPx: {
              type: 'integer',
              minimum: SHELL_COMPOSITION_BOUNDS.bottomBandHeightPx.min,
              maximum: SHELL_COMPOSITION_BOUNDS.bottomBandHeightPx.max,
            },
            workspaceCompanion: { type: 'string', enum: [...LAYOUT_WORKSPACE_COMPANIONS] },
            companionRatioPct: {
              type: 'integer',
              minimum: SHELL_COMPOSITION_BOUNDS.companionRatioPct.min,
              maximum: SHELL_COMPOSITION_BOUNDS.companionRatioPct.max,
            },
            frameWorkspace: { type: 'boolean' },
          },
        },
        regions: {
          type: 'object',
          additionalProperties: false,
          required: ['direction', 'regions'],
          properties: {
            direction: { type: 'string', enum: [...LAYOUT_REGION_DIRECTIONS] },
            regions: {
              type: 'array',
              minItems: 1,
              maxItems: 6,
              items: {
                type: 'object',
                additionalProperties: false,
                required: ['role'],
                properties: {
                  role: { type: 'string', enum: [...LAYOUT_REGION_ROLES] },
                  weight: { type: 'integer', minimum: 10, maximum: 90 },
                  panelIds: {
                    type: 'array',
                    maxItems: 12,
                    uniqueItems: true,
                    items: { type: 'string' },
                  },
                },
              },
            },
          },
        },
        defaultDockPanels: {
          type: 'array',
          minItems: 1,
          maxItems: 12,
          uniqueItems: true,
          items: { type: 'string' },
        },
        surfaceTree: { type: 'object' },
      },
    },
    options: {
      type: 'array',
      maxItems: 3,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'label', 'kind', 'defaultValue'],
        properties: {
          id: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,62}$' },
          label: { type: 'string', minLength: 1, maxLength: 64 },
          kind: { type: 'string', enum: [...TEMPLATE_OPTION_KINDS] },
          defaultValue: { type: ['boolean', 'string'] },
          choices: {
            type: 'array',
            minItems: 2,
            maxItems: 6,
            items: {
              type: 'object',
              additionalProperties: false,
              required: ['value', 'label', 'patch'],
              properties: {
                value: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,62}$' },
                label: { type: 'string', minLength: 1, maxLength: 48 },
                patch: { type: 'object' },
              },
            },
          },
          truePatch: { type: 'object' },
          falsePatch: { type: 'object' },
        },
      },
    },
    slots: {
      type: 'object',
      additionalProperties: false,
      properties: {
        subagentVisualizer: { type: 'string', enum: [...SUBAGENT_VISUALIZER_VARIANTS] },
        chatComposer: { type: 'string', enum: [...CHAT_COMPOSER_VARIANTS] },
        quotasVisualizer: { type: 'string', enum: [...QUOTAS_VISUALIZER_VARIANTS] },
      },
    },
    themeDefaults: {
      type: 'object',
      additionalProperties: false,
      properties: {
        appearanceMode: { type: 'string', enum: ['dark', 'light', 'system'] },
        darkThemeId: { type: 'string' },
        lightThemeId: { type: 'string' },
        surfaceTranslucent: { type: 'boolean' },
        surfaceOpacity: { type: 'integer', minimum: 15, maximum: 95 },
        surfaceBlur: { type: 'integer', minimum: 0, maximum: 32 },
        surfaceContrast: { type: 'integer', minimum: 0, maximum: 100 },
        accent: { type: ['string', 'null'] },
        surface: { type: 'string' },
        ink: { type: 'string' },
        diffAdded: { type: 'string' },
        diffRemoved: { type: 'string' },
        daltonizedDiffs: { type: 'boolean' },
        backdropPreset: { type: 'string' },
        uiFont: { type: 'string', minLength: 1, maxLength: 128 },
        codeFont: { type: 'string', minLength: 1, maxLength: 128 },
      },
    },
    assets: {
      type: 'object',
      additionalProperties: false,
      properties: {
        previewImage: { type: 'string', maxLength: 200 },
        backdropImage: { type: 'string', maxLength: 200 },
        thumbnail: { type: 'string', maxLength: 200 },
      },
    },
  },
} as const;
