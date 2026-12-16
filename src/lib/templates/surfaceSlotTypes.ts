import type { LayoutSurfaceTreeNode } from './surfaceTreeTypes';

export const SUBAGENT_VISUALIZER_VARIANTS = [
  'default',
  'tactical-cards',
  'compact-telemetry',
] as const;
export type SubagentVisualizerVariant = (typeof SUBAGENT_VISUALIZER_VARIANTS)[number];

export const CHAT_COMPOSER_VARIANTS = [
  'default',
  'floating-island',
  'command-strip',
] as const;
export type ChatComposerVariant = (typeof CHAT_COMPOSER_VARIANTS)[number];

export const QUOTAS_VISUALIZER_VARIANTS = [
  'bars',
  'radial-gauges',
  'compact-hud',
] as const;
export type QuotasVisualizerVariant = (typeof QUOTAS_VISUALIZER_VARIANTS)[number];

export const SIDEBAR_VARIANTS = ['full', 'compact-rail'] as const;
export type SidebarVariant = (typeof SIDEBAR_VARIANTS)[number];

export const SIDEBAR_MODES = [
  'workspace-tree',
  'triage-inbox',
  'files-first',
  'icon-rail',
  'hidden',
] as const;
export type SidebarMode = (typeof SIDEBAR_MODES)[number];

export const STAGE_PRESETS = [
  'default',
  'command-center',
  'plans-board',
  'agent-board',
  'review-studio',
] as const;
export type StagePreset = (typeof STAGE_PRESETS)[number];

export const STAGE_ARRANGEMENTS = ['single', 'split-pair', 'command-center', 'plans-board'] as const;
export type StageArrangement = (typeof STAGE_ARRANGEMENTS)[number];

export const READING_MEASURES = ['fluid', 'focused'] as const;
export type ReadingMeasure = (typeof READING_MEASURES)[number];

export const BOTTOM_DRAWER_VISIBILITIES = ['open', 'peek-strip', 'closed'] as const;
export type BottomDrawerVisibility = (typeof BOTTOM_DRAWER_VISIBILITIES)[number];

export const REGION_VISIBILITIES = ['visible', 'collapsed', 'hidden'] as const;
export type RegionVisibility = (typeof REGION_VISIBILITIES)[number];

export const STATUS_BAR_MODES = ['hidden', 'visible'] as const;
export type StatusBarMode = (typeof STATUS_BAR_MODES)[number];

export const LAYOUT_REGION_DIRECTIONS = ['row', 'col'] as const;
export type LayoutRegionDirection = (typeof LAYOUT_REGION_DIRECTIONS)[number];

export const LAYOUT_REGION_ROLES = [
  'sidebar',
  'main-stage',
  'right-dock',
  'bottom-drawer',
  'status-bar',
] as const;
export type LayoutRegionRole = (typeof LAYOUT_REGION_ROLES)[number];

export const CANONICAL_DOCK_PANEL_LIST = [
  'agents',
  'browser',
  'files',
  'diffs',
  'terminal',
  'tasks',
  'prompts',
  'voice-transcript',
  'quotas',
  'skills',
  'odd-tracker',
  'project-roadmap',
  'show',
  'sidecar',
  'mcp-app',
] as const;
export type DockPanelId = (typeof CANONICAL_DOCK_PANEL_LIST)[number];

export const TEMPLATE_OPTION_KINDS = ['switch', 'choice'] as const;
export type TemplateOptionKind = (typeof TEMPLATE_OPTION_KINDS)[number];
export type TemplateOptionValue = boolean | string;
export type LayoutOptionValues = Record<string, TemplateOptionValue>;

export const LAYOUT_TOP_BANDS = [
  'none',
  'agent-board',
  'mission-header',
  'zen-bar',
  'plans-strip',
  'threads-header',
] as const;
export type LayoutTopBand = (typeof LAYOUT_TOP_BANDS)[number];

export const LAYOUT_BOTTOM_BANDS = [
  'none',
  'mission-array',
  'zen-dots',
  'ide-status-strip',
] as const;
export type LayoutBottomBand = (typeof LAYOUT_BOTTOM_BANDS)[number];

export const LAYOUT_WORKSPACE_COMPANIONS = [
  'none',
  'code-editor-top',
  'code-editor-left',
  'review-diff-left',
  'spec-preview-right',
  'agent-board-left',
  'mission-array-right',
  'zen-rail-left',
  'plans-split',
] as const;
export type LayoutWorkspaceCompanion = (typeof LAYOUT_WORKSPACE_COMPANIONS)[number];

export const SHELL_COMPOSITION_BOUNDS = {
  topBandHeightPx: { min: 36, max: 420 },
  bottomBandHeightPx: { min: 26, max: 320 },
  companionRatioPct: { min: 22, max: 68 },
} as const;

export interface TemplateShellComposition {
  topBand?: LayoutTopBand;
  topBandHeightPx?: number;
  bottomBand?: LayoutBottomBand;
  bottomBandHeightPx?: number;
  workspaceCompanion?: LayoutWorkspaceCompanion;
  companionRatioPct?: number;
  frameWorkspace?: boolean;
}

export interface TemplateBottomDrawerConfig {
  visibility: BottomDrawerVisibility;
  heightPx?: number;
  defaultPanels?: DockPanelId[];
}

export interface TemplateLayoutPatch {
  sidebarMode?: SidebarMode;
  sidebarVisibility?: RegionVisibility;
  stageArrangement?: StageArrangement;
  readingMeasure?: ReadingMeasure;
  sideDockSplit?: boolean;
  bottomDrawer?: TemplateBottomDrawerConfig;
  dockVisibility?: RegionVisibility;
  statusBar?: StatusBarMode;
  shellComposition?: TemplateShellComposition;
  surfaceTree?: LayoutSurfaceTreeNode;
}

export interface KiteTemplateOptionChoice {
  value: string;
  label: string;
  patch: TemplateLayoutPatch;
}

export interface KiteTemplateOption {
  id: string;
  label: string;
  kind: TemplateOptionKind;
  defaultValue: TemplateOptionValue;
  choices?: KiteTemplateOptionChoice[];
  truePatch?: TemplateLayoutPatch;
  falsePatch?: TemplateLayoutPatch;
}

export interface LayoutResizeOverrides {
  sidebarWidthPx?: number;
  sideDockWidthPx?: number;
  bottomDrawerHeightPx?: number;
  topBandHeightPx?: number;
  bottomBandHeightPx?: number;
  companionRatioPct?: number;
  surfaceNodeSizes?: Record<string, number>;
}

export type LayoutResizeOverridePatch = Partial<
  Record<Exclude<keyof LayoutResizeOverrides, 'surfaceNodeSizes'>, number | null | undefined>
> & {
  surfaceNodeSizes?: Record<string, number | null> | null;
};

export type LayoutScopeKind = 'global' | 'mode' | 'workspace';
export type LayoutScopeMode = 'code' | 'chat';

export interface LayoutScopeBindings {
  globalId: string;
  byMode?: {
    code?: string;
    chat?: string;
  };
  byWorkspace?: Record<string, string>;
}

export interface ResolveScopedLayoutInput {
  mode?: LayoutScopeMode | null;
  workspaceId?: string | null;
}

export interface TemplateLayoutProportions {
  sidebarWidthPx?: number;
  dockRatioPct?: number;
  bottomDockHeightPx?: number;
}

export interface TemplateLayoutRegionItem {
  role: LayoutRegionRole;
  weight?: number;
  panelIds?: string[];
}

export interface TemplateLayoutRegionsTree {
  direction: LayoutRegionDirection;
  regions: TemplateLayoutRegionItem[];
}

export interface TemplateSlotsConfig {
  subagentVisualizer?: SubagentVisualizerVariant;
  chatComposer?: ChatComposerVariant;
  quotasVisualizer?: QuotasVisualizerVariant;
}

export interface EffectiveShellLayout {
  sidebarPosition: 'left' | 'right';
  sidebarVariant: SidebarVariant;
  dockPosition: 'right' | 'bottom';
}

export interface EffectiveLayoutStructure extends EffectiveShellLayout {
  sidebarMode: SidebarMode;
  stagePreset: StagePreset;
  stageArrangement: StageArrangement;
  readingMeasure: ReadingMeasure;
  sidebarVisibility: RegionVisibility;
  dockVisibility: RegionVisibility;
  sideDockSplit: boolean;
  bottomDrawer: TemplateBottomDrawerConfig;
  statusBar: StatusBarMode;
  proportions: TemplateLayoutProportions;
  defaultDockPanels: DockPanelId[];
  recommendedMods: string[];
  activeOptions: LayoutOptionValues;
  resizeOverrides: LayoutResizeOverrides;
  shellComposition?: TemplateShellComposition;
  regions?: TemplateLayoutRegionsTree;
  surfaceTree?: LayoutSurfaceTreeNode;
}
