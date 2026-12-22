import {
  GALLERY_PREVIEW_VARIANTS,
  TRUSTED_GALLERY_PREVIEW_HOSTS,
  isGalleryPreviewVariant,
  type GalleryPreviewImagesMap,
  type GalleryPreviewVariant,
} from '../templates/templateTypes';

export {
  GALLERY_PREVIEW_VARIANTS,
  TRUSTED_GALLERY_PREVIEW_HOSTS,
  isGalleryPreviewVariant,
  type GalleryPreviewImagesMap,
  type GalleryPreviewVariant,
};

export const MOD_SCHEMA_VERSION = 1 as const;
export const MOD_SCHEMA_V2_VERSION = 2 as const;
export const MOD_SCHEMA_V3_VERSION = 3 as const;
export const MOD_SUPPORTED_SCHEMA_VERSIONS = [1, 2, 3] as const;
export type ModSchemaVersion = (typeof MOD_SUPPORTED_SCHEMA_VERSIONS)[number];

export const MAX_MOD_MANIFEST_BYTES = 64 * 1024;
export const MAX_MOD_WIDGETS = 12;
export const MAX_MOD_TAGS = 16;
export const MAX_MOD_DATA_SOURCES = 16;
export const MAX_MOD_ITEM_LIST_ITEMS = 8;
export const MAX_MOD_CONFIG_FIELDS = 16;
export const MAX_MOD_TONE_RULES = 8;
export const MAX_MOD_PALETTE_COMMANDS = 8;
export const MOD_OVERLAY_MIN_WIDTH_PX = 280;
export const MOD_OVERLAY_MAX_WIDTH_PX = 1200;
export const MOD_OVERLAY_MIN_HEIGHT_PX = 180;
export const MOD_OVERLAY_MAX_HEIGHT_PX = 900;

export const MOD_CATEGORIES = ['telemetry', 'workflow', 'navigation', 'extension'] as const;
export type ModCategory = (typeof MOD_CATEGORIES)[number];

export const MOD_RUNTIME_KINDS = ['declarative', 'sandboxed-sidecar', 'sandboxed-mcp'] as const;
export type ModRuntimeKind = (typeof MOD_RUNTIME_KINDS)[number];

export const MOD_ICON_NAMES = [
  'activity',
  'radar',
  'git-diff',
  'gauge',
  'sparkles',
  'timer',
  'layers',
  'puzzle',
  'folder-git',
  'list-todo',
  'notebook-pen',
  'flame',
  'presentation',
] as const;
export type ModIconName = (typeof MOD_ICON_NAMES)[number];

export const MOD_REGIONS = ['right-dock', 'sidebar', 'status-bar'] as const;
export type ModRegion = (typeof MOD_REGIONS)[number];

export const MOD_EXTENSION_SLOTS = [
  'right-dock',
  'bottom-drawer',
  'sidebar',
  'status-bar',
  'sidebar.top-bar',
  'sidebar.mod-dock',
  'sidebar.footer-slot',
  'thread-row.badge',
  'workspace-row.badge',
  'agent-row.badge',
  'composer.toolbar',
  'command-palette.commands',
  'titlebar.pill',
] as const;
export type ModExtensionSlot = (typeof MOD_EXTENSION_SLOTS)[number];

export const MOD_SCOPES = ['global', 'workspace'] as const;
export type ModScope = (typeof MOD_SCOPES)[number];

export function isModRegion(value: unknown): value is ModRegion {
  return typeof value === 'string' && (MOD_REGIONS as readonly string[]).includes(value);
}

export function isModExtensionSlot(value: unknown): value is ModExtensionSlot {
  return typeof value === 'string' && (MOD_EXTENSION_SLOTS as readonly string[]).includes(value);
}

/**
 * Normalizes any v1 region or v2 extension slot onto its primary coarse ModRegion
 * ('right-dock' | 'sidebar' | 'status-bar') for backward-compatible surfaces.
 */
export function normalizeModRegion(slot: string): ModRegion {
  switch (slot) {
    case 'right-dock':
    case 'bottom-drawer':
      return 'right-dock';
    case 'sidebar':
    case 'sidebar.top-bar':
    case 'sidebar.mod-dock':
    case 'sidebar.footer-slot':
    case 'thread-row.badge':
    case 'workspace-row.badge':
    case 'agent-row.badge':
      return 'sidebar';
    case 'status-bar':
    case 'composer.toolbar':
    case 'command-palette.commands':
    case 'titlebar.pill':
      return 'status-bar';
    default:
      return 'right-dock';
  }
}

/**
 * Matches a configured slot against a queried extension slot.
 * Preserves legacy `'sidebar'` <-> `'sidebar.mod-dock'` equivalence while keeping
 * specialized sub-slots (`sidebar.top-bar`, `sidebar.footer-slot`, row badges) isolated.
 */
export function matchesExtensionSlot(
  assignedSlot: ModExtensionSlot,
  targetSlot: ModExtensionSlot
): boolean {
  if (assignedSlot === targetSlot) return true;
  if (
    (assignedSlot === 'sidebar' && targetSlot === 'sidebar.mod-dock') ||
    (assignedSlot === 'sidebar.mod-dock' && targetSlot === 'sidebar')
  ) {
    return true;
  }
  return false;
}

export const MOD_DATA_SOURCES = [
  'agents',
  'subagents',
  'threads',
  'quotas',
  'tasks',
  'diffs',
  'workspace',
  'skills',
] as const;
export type ModDataSource = (typeof MOD_DATA_SOURCES)[number];

export const MOD_DATA_SLICE_KEYS = [
  'quotas',
  'oddSpecs',
  'tasks',
  'skills',
  'git',
  'agents',
  'asks',
  'threads',
  'ports',
  'session',
  'mcp',
  'context',
] as const;
export type ModDataSliceKey = (typeof MOD_DATA_SLICE_KEYS)[number];

export function isModDataSliceKey(value: unknown): value is ModDataSliceKey {
  return typeof value === 'string' && (MOD_DATA_SLICE_KEYS as readonly string[]).includes(value);
}

export function mapDataSourceToSliceKeys(source: string): ModDataSliceKey[] {
  switch (source) {
    case 'quotas':
      return ['quotas'];
    case 'oddSpecs':
      return ['oddSpecs'];
    case 'tasks':
      return ['tasks'];
    case 'skills':
      return ['skills'];
    case 'git':
    case 'diffs':
      return ['git'];
    case 'agents':
    case 'subagents':
      return ['agents'];
    case 'asks':
      return ['asks'];
    case 'threads':
      return ['threads'];
    case 'ports':
      return ['ports'];
    case 'session':
      return ['session'];
    case 'mcp':
      return ['mcp'];
    case 'context':
      return ['context'];
    case 'workspace':
      return ['git', 'session'];
    default:
      return [];
  }
}

export function mapSliceKeyToLegacyDataSource(source: ModDataSliceKey | ModDataSource): ModDataSource {
  switch (source) {
    case 'oddSpecs':
      return 'tasks';
    case 'git':
      return 'diffs';
    case 'asks':
      return 'agents';
    case 'ports':
    case 'session':
    case 'context':
      return 'workspace';
    case 'mcp':
      return 'skills';
    default:
      return source;
  }
}

export const MOD_WIDGET_KINDS = [
  'metric-row',
  'status-pill',
  'progress-meter',
  'item-list',
  'action-bar',
  'callout',
  'kv-grid',
  'sparkline',
] as const;
export type ModWidgetKind = (typeof MOD_WIDGET_KINDS)[number];

export const MOD_DATA_KEYS = [
  'workspace.name',
  'workspace.changedCount',
  'agents.totalCount',
  'agents.runningCount',
  'agents.needsYouCount',
  'threads.totalCount',
  'threads.activeTitle',
  'quotas.summaryPct',
  'quotas.statusTone',
  'quotas.activeLabel',
  'tasks.pendingCount',
  'tasks.inProgressCount',
  'tasks.completedCount',
  'session.elapsedLabel',
  'skills.totalCount',
  'mcp.readyCount',
  'mcp.totalCount',
  'context.occupancyPct',
  'context.savedPct',
] as const;
export type ModDataKey = (typeof MOD_DATA_KEYS)[number];

export const MOD_WIDGET_TONES = ['neutral', 'accent', 'ok', 'warn', 'danger'] as const;
export type ModWidgetTone = (typeof MOD_WIDGET_TONES)[number];
export type ModTone = ModWidgetTone;

export const MOD_WIDGET_ACTIONS = [
  'panel.open:agents',
  'panel.open:diffs',
  'panel.open:files',
  'panel.open:tasks',
  'panel.open:prompts',
  'panel.open:quotas',
  'panel.open:skills',
  'panel.open:odd-tracker',
  'panel.open:project-roadmap',
  'panel.open:show',
  'panel.open:browser',
  'panel.open:terminal',
  'stage.open:command-center',
  'stage.open:plans-board',
  'stage.open:default',
  'settings.open:customizations',
  'settings.open:layouts-mods',
] as const;
export type ModWidgetAction = (typeof MOD_WIDGET_ACTIONS)[number];

export const MOD_SHOW_WHEN_OPS = ['gt', 'gte', 'eq', 'neq', 'truthy', 'nonEmpty'] as const;
export type ModShowWhenOp = (typeof MOD_SHOW_WHEN_OPS)[number];

export interface ModShowWhenRule {
  key: string;
  op: ModShowWhenOp;
  value?: string | number | boolean;
}

export interface ModToneRule {
  when: ModShowWhenRule;
  tone: ModTone;
}

export const MOD_PARAM_INTENT_TYPES = [
  'panel.open',
  'stage.open',
  'settings.open',
  'prompt.insert',
  'file.open',
  'thread.focus',
  'agent.focus',
  'approval.resolve',
  'mod.openDock',
  'url.openBrowser',
  'command.run',
  'overlay.open',
  'overlay.close',
  'shared.set',
] as const;
export type ModParamIntentType = (typeof MOD_PARAM_INTENT_TYPES)[number];

export const MOD_OVERLAY_KINDS = ['popup', 'dialog'] as const;
export type ModOverlayKind = (typeof MOD_OVERLAY_KINDS)[number];

export const MOD_OVERLAY_ANCHORS = ['center', 'top', 'right'] as const;
export type ModOverlayAnchor = (typeof MOD_OVERLAY_ANCHORS)[number];

export interface ModOverlaySpec {
  kind: ModOverlayKind;
  widthPx?: number;
  heightPx?: number;
  anchor?: ModOverlayAnchor;
  closeOnBackdrop?: boolean;
}

export type ModParameterizedIntent =
  | { type: 'panel.open'; panelId: string; region?: 'right-dock' | 'bottom-drawer' }
  | { type: 'stage.open'; stageId: 'command-center' | 'plans-board' | 'default' }
  | { type: 'settings.open'; tab: string }
  | { type: 'prompt.insert'; text: string; submit?: boolean; threadId?: string }
  | {
      type: 'file.open';
      path: string;
      line?: number;
      region?: 'right-dock' | 'bottom-drawer';
    }
  | { type: 'thread.focus'; threadId: string }
  | { type: 'agent.focus'; agentId: string; threadId?: string }
  | {
      type: 'approval.resolve';
      approvalId: string;
      decision: 'approve' | 'deny';
      threadId?: string;
    }
  | { type: 'mod.openDock'; modId: string; region?: 'right-dock' | 'bottom-drawer' }
  | { type: 'url.openBrowser'; url: string }
  | { type: 'command.run'; commandId: string; args?: Record<string, string | number | boolean> }
  | {
      type: 'overlay.open';
      modId?: string;
      pluginSidecarId?: string;
      viewPath?: string;
      mcpServerName?: string;
      mcpResourceUri?: string;
      mcpToolName?: string;
      title?: string;
      kind?: ModOverlayKind;
      overlayKind?: ModOverlayKind;
      widthPx?: number;
      heightPx?: number;
      anchor?: ModOverlayAnchor;
      closeOnBackdrop?: boolean;
    }
  | { type: 'overlay.close'; overlayId?: string }
  | { type: 'shared.set'; key: string; value: string | number | boolean | null };

export type ModIntent = ModWidgetAction | ModParameterizedIntent;

export interface ModPaletteCommand {
  id: string;
  title: string;
  subtitle?: string;
  keywords?: string[];
  intent: ModIntent;
}

export interface ModIntentTemplate {
  type: ModParamIntentType;
  params?: Record<string, string | number | boolean>;
  label?: string;
}

export const MOD_CONFIG_FIELD_KINDS = ['boolean', 'enum', 'number', 'string'] as const;
export type ModConfigFieldKind = (typeof MOD_CONFIG_FIELD_KINDS)[number];

export interface ModConfigEnumOption {
  value: string;
  label: string;
}

export interface ModConfigField {
  key: string;
  label: string;
  description?: string;
  kind: ModConfigFieldKind;
  defaultValue: boolean | number | string;
  options?: ModConfigEnumOption[];
  min?: number;
  max?: number;
  step?: number;
  maxLength?: number;
  scope?: ModScope;
}

export interface ModQuotasProviderItem {
  provider: string;
  label: string;
  remainingPct: number | null;
  usedPct?: number | null;
  resetAtMs?: number | null;
  resetLabel?: string;
  tone: ModTone;
}

export interface ModQuotasSlice {
  lowestRemainingPct: number | null;
  summaryPct: number | null;
  statusTone: ModTone;
  activeLabel: string;
  resetLabel?: string | null;
  resetAtMs?: number | null;
  providers: ModQuotasProviderItem[];
  updatedAtMs: number;
}

export interface ModOddSpecItem {
  id: string;
  slug: string;
  title: string;
  relativePath: string;
  totalTasks: number;
  completedTasks: number;
  pendingTasks: number;
  progressPct: number;
  activeTaskId?: string | null;
  updatedAtMs?: number;
}

export interface ModTaskItem {
  id: string;
  title: string;
  status: 'pending' | 'in-progress' | 'completed' | 'blocked';
  threadId?: string | null;
  oddPath?: string | null;
  priority?: 'low' | 'medium' | 'high';
}

export interface ModTasksSlice {
  pendingCount: number;
  inProgressCount: number;
  completedCount: number;
  totalCount: number;
  activeTaskTitle?: string | null;
  items: ModTaskItem[];
}

export interface ModSkillItem {
  id: string;
  name: string;
  description?: string;
  trigger?: string;
  path?: string;
  pinned?: boolean;
  scope?: ModScope;
}

export interface ModGitModifiedFile {
  path: string;
  status: string;
  insertions?: number;
  deletions?: number;
}

export interface ModGitWorktreeItem {
  path: string;
  branch: string;
  isMain?: boolean;
  dirtyCount?: number;
}

export interface ModGitSlice {
  workspaceId: string | null;
  workspaceName: string;
  branch: string;
  ahead: number;
  behind: number;
  changedCount: number;
  stagedCount?: number;
  untrackedCount?: number;
  modifiedFiles: ModGitModifiedFile[];
  worktrees: ModGitWorktreeItem[];
  updatedAtMs?: number;
}

export interface ModAgentItem {
  id: string;
  name: string;
  model?: string;
  provider?: string;
  status: 'running' | 'idle' | 'needs-you' | 'error' | 'completed';
  tool?: string | null;
  threadId?: string | null;
  parentId?: string | null;
  elapsedMs?: number;
  workspaceId?: string | null;
}

export interface ModAskItem {
  id: string;
  kind: 'approval' | 'show-question' | 'error';
  title: string;
  summary?: string;
  threadId: string;
  threadTitle?: string;
  agentId?: string | null;
  workspaceId?: string | null;
  createdAtMs: number;
  urgent?: boolean;
}

export interface ModThreadItem {
  id: string;
  title: string;
  workspaceId?: string | null;
  status: 'running' | 'needs-you' | 'idle' | 'error' | 'completed';
  isActive?: boolean;
  unreadCount?: number;
  needsYou?: boolean;
  contextPct?: number | null;
  updatedAtMs?: number;
}

export interface ModPortItem {
  port: number;
  host?: string;
  url: string;
  processName?: string;
  pid?: number;
  workspaceId?: string | null;
  label?: string;
  source?: 'terminal' | 'sidecar' | 'probe';
}

export interface ModSessionSlice {
  workspaceId: string | null;
  workspaceName: string;
  activeThreadId: string | null;
  activeThreadTitle: string;
  effectiveMode: 'code' | 'chat';
  elapsedMinutes: number;
  elapsedLabel: string;
  startedAtMs: number;
}

export interface ModMcpServerItem {
  id: string;
  name: string;
  transport: 'http' | 'stdio';
  status: 'connected' | 'configured' | 'needs_config' | 'error';
  toolCount: number;
  pluginId?: string | null;
  providers?: string[];
  lastError?: string | null;
  latencyMs?: number | null;
}

export interface ModMcpSlice {
  servers: ModMcpServerItem[];
  totalCount: number;
  readyCount: number;
  needsConfigCount: number;
  errorCount: number;
  updatedAtMs: number;
}

export interface ModContextSlice {
  usedTokens: number;
  maxTokens: number;
  occupancyPct: number;
  savedTokens: number;
  savedPct: number;
  activeThreadId: string | null;
  updatedAtMs: number;
}

export interface ModHostSliceMap {
  quotas: ModQuotasSlice;
  oddSpecs: ModOddSpecItem[];
  tasks: ModTasksSlice;
  skills: ModSkillItem[];
  git: ModGitSlice;
  agents: ModAgentItem[];
  asks: ModAskItem[];
  threads: ModThreadItem[];
  ports: ModPortItem[];
  session: ModSessionSlice;
  mcp: ModMcpSlice;
  context: ModContextSlice;
}

export type ModHostSnapshot = Readonly<ModHostSliceMap>;

export interface ModRuntimeDataContext {
  workspaceName: string;
  workspaceChangedCount: number;
  agentsTotalCount: number;
  agentsRunningCount: number;
  agentsNeedsYouCount: number;
  threadsTotalCount: number;
  threadsActiveTitle: string;
  quotasSummaryPct: number | null;
  quotasStatusTone: 'ok' | 'warn' | 'danger' | 'neutral';
  quotasActiveLabel: string;
  tasksPendingCount: number;
  tasksInProgressCount: number;
  tasksCompletedCount: number;
  sessionElapsedLabel: string;
  skillsTotalCount: number;
  mcpReadyCount?: number;
  mcpTotalCount?: number;
  contextOccupancyPct?: number;
  contextSavedPct?: number;
}

export interface ModWidgetConfig {
  id: string;
  kind: ModWidgetKind;
  label: string;
  dataKey?: ModDataKey;
  secondaryDataKey?: ModDataKey;
  tone?: ModWidgetTone;
  action?: ModWidgetAction;
  actionLabel?: string;
  compactInStatusBar?: boolean;
  itemsSource?: ModDataSliceKey;
  maxItems?: number;
  itemAction?: ModIntentTemplate;
  intent?: ModIntent;
  showWhen?: ModShowWhenRule;
  toneRules?: ModToneRule[];
  slots?: ModExtensionSlot[];
  seriesKey?: string;
}

export interface ModSandboxRef {
  sidecarId?: string;
  viewPath?: string;
  mcpServerName?: string;
  mcpToolName?: string;
}

export interface KiteModManifest {
  schemaVersion: ModSchemaVersion;
  id: string;
  name: string;
  version: string;
  description: string;
  author: string;
  minKiteVersion: string;
  category: ModCategory;
  runtimeKind: ModRuntimeKind;
  tags: string[];
  iconName: ModIconName;
  allowedRegions: ModRegion[];
  defaultRegion: ModRegion;
  allowedSlots?: ModExtensionSlot[];
  defaultSlots?: ModExtensionSlot[];
  dataSources: ModDataSource[];
  dataSlices?: ModDataSliceKey[];
  widgets: ModWidgetConfig[];
  sandboxRef?: ModSandboxRef;
  configSchema?: ModConfigField[];
  defaultScope?: ModScope;
  overlay?: ModOverlaySpec;
  paletteCommands?: ModPaletteCommand[];
  previewImageUrl?: string;
  previewImages?: GalleryPreviewImagesMap;
  previewImageSha256?: string;
  hasBuiltInPanel?: boolean;
}

export type ModValidationResult =
  | { ok: true; manifest: KiteModManifest }
  | { ok: false; errors: string[] };

export type ModOrigin = 'built-in' | 'installed';

export interface RegisteredModEntry {
  manifest: KiteModManifest;
  origin: ModOrigin;
  builtInPanelId?: 'prompts' | 'quotas' | 'skills' | 'odd-tracker' | 'project-roadmap' | 'show';
  installedAtMs?: number;
  sha256?: string;
}

export interface RegionModPreference {
  enabled: boolean;
  region: ModRegion;
  regions: ModExtensionSlot[];
  order: number;
  collapsed?: boolean;
  scope?: ModScope;
  config?: Record<string, unknown>;
  workspaceConfig?: Record<string, Record<string, unknown>>;
}

export interface RegionModsState {
  enabledById: Record<string, RegionModPreference>;
}

export interface ModSlotQueryContext {
  workspaceId?: string | null;
  mode?: 'code' | 'chat';
  scope?: ModScope;
}

export interface ActiveRegionMod {
  entry: RegisteredModEntry;
  manifest: KiteModManifest;
  region: ModRegion;
  slot: ModExtensionSlot;
  regions: ModExtensionSlot[];
  order: number;
  collapsed?: boolean;
  scope: ModScope;
  enabled: boolean;
}

export const KITE_MOD_JSON_SCHEMA = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  $id: 'https://kitecode.dev/schemas/mod-manifest-v1.json',
  title: 'KiteModManifest',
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
    'category',
    'runtimeKind',
    'tags',
    'iconName',
    'allowedRegions',
    'defaultRegion',
    'dataSources',
    'widgets',
  ],
  properties: {
    schemaVersion: { type: 'integer', const: 1 },
    id: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,62}$', not: { const: 'default' } },
    name: { type: 'string', minLength: 1, maxLength: 64 },
    version: { type: 'string', pattern: '^\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.-]+)?$' },
    description: { type: 'string', minLength: 1, maxLength: 280 },
    author: { type: 'string', minLength: 1, maxLength: 64 },
    minKiteVersion: { type: 'string', pattern: '^\\d+\\.\\d+\\.\\d+(?:-[0-9A-Za-z.-]+)?$' },
    category: { type: 'string', enum: [...MOD_CATEGORIES] },
    runtimeKind: { type: 'string', enum: [...MOD_RUNTIME_KINDS] },
    tags: {
      type: 'array',
      maxItems: MAX_MOD_TAGS,
      items: { type: 'string', minLength: 1, maxLength: 32 },
    },
    iconName: { type: 'string', enum: [...MOD_ICON_NAMES] },
    allowedRegions: {
      type: 'array',
      minItems: 1,
      maxItems: 3,
      uniqueItems: true,
      items: { type: 'string', enum: [...MOD_REGIONS] },
    },
    defaultRegion: { type: 'string', enum: [...MOD_REGIONS] },
    dataSources: {
      type: 'array',
      maxItems: MAX_MOD_DATA_SOURCES,
      uniqueItems: true,
      items: { type: 'string', enum: [...MOD_DATA_SOURCES] },
    },
    widgets: {
      type: 'array',
      maxItems: MAX_MOD_WIDGETS,
      items: {
        type: 'object',
        additionalProperties: false,
        required: ['id', 'kind', 'label'],
        properties: {
          id: { type: 'string', pattern: '^[a-z0-9][a-z0-9-]{0,62}$' },
          kind: { type: 'string', enum: [...MOD_WIDGET_KINDS] },
          label: { type: 'string', minLength: 1, maxLength: 80 },
          dataKey: { type: 'string', enum: [...MOD_DATA_KEYS] },
          secondaryDataKey: { type: 'string', enum: [...MOD_DATA_KEYS] },
          tone: { type: 'string', enum: [...MOD_WIDGET_TONES] },
          action: { type: 'string', enum: [...MOD_WIDGET_ACTIONS] },
          actionLabel: { type: 'string', minLength: 1, maxLength: 40 },
          compactInStatusBar: { type: 'boolean' },
        },
      },
    },
    sandboxRef: {
      type: 'object',
      additionalProperties: false,
      properties: {
        sidecarId: { type: 'string', minLength: 1, maxLength: 64 },
        viewPath: { type: 'string', minLength: 1, maxLength: 200 },
        mcpServerName: { type: 'string', minLength: 1, maxLength: 64 },
        mcpToolName: { type: 'string', minLength: 1, maxLength: 64 },
      },
    },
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
  },
} as const;

export const KITE_MOD_JSON_SCHEMA_V2 = {
  ...KITE_MOD_JSON_SCHEMA,
  $id: 'https://kitecode.dev/schemas/mod-manifest-v2.json',
  properties: {
    ...KITE_MOD_JSON_SCHEMA.properties,
    schemaVersion: { type: 'integer', enum: [...MOD_SUPPORTED_SCHEMA_VERSIONS] },
    allowedRegions: {
      type: 'array',
      minItems: 1,
      maxItems: MOD_EXTENSION_SLOTS.length,
      uniqueItems: true,
      items: { type: 'string', enum: [...MOD_EXTENSION_SLOTS] },
    },
    defaultRegion: { type: 'string', enum: [...MOD_EXTENSION_SLOTS] },
    allowedSlots: {
      type: 'array',
      minItems: 1,
      maxItems: MOD_EXTENSION_SLOTS.length,
      uniqueItems: true,
      items: { type: 'string', enum: [...MOD_EXTENSION_SLOTS] },
    },
    defaultSlots: {
      type: 'array',
      minItems: 1,
      maxItems: MOD_EXTENSION_SLOTS.length,
      uniqueItems: true,
      items: { type: 'string', enum: [...MOD_EXTENSION_SLOTS] },
    },
    dataSources: {
      type: 'array',
      maxItems: MAX_MOD_DATA_SOURCES,
      uniqueItems: true,
      items: { type: 'string', enum: [...MOD_DATA_SOURCES, ...MOD_DATA_SLICE_KEYS] },
    },
    dataSlices: {
      type: 'array',
      maxItems: MOD_DATA_SLICE_KEYS.length,
      uniqueItems: true,
      items: { type: 'string', enum: [...MOD_DATA_SLICE_KEYS] },
    },
    defaultScope: { type: 'string', enum: [...MOD_SCOPES] },
    configSchema: {
      type: 'array',
      maxItems: MAX_MOD_CONFIG_FIELDS,
      items: { type: 'object' },
    },
  },
} as const;
