import type React from 'react';

export type PanelRegion = 'right-dock' | 'bottom-drawer' | 'main-stage' | 'overlay';

export const VALID_PANEL_REGIONS: readonly PanelRegion[] = Object.freeze([
  'right-dock',
  'bottom-drawer',
  'main-stage',
  'overlay',
]);

export type PanelCategory = 'workspace' | 'tool' | 'app' | 'extension';

export type PanelIconName =
  | 'layout-grid'
  | 'globe'
  | 'folder'
  | 'git-diff'
  | 'list-todo'
  | 'message-square-quote'
  | 'waypoints'
  | 'mic'
  | 'timer'
  | 'notebook-pen'
  | 'flame'
  | 'sparkles'
  | 'gauge'
  | 'puzzle'
  | 'terminal'
  | 'presentation'
  | 'smartphone';

export type RightDockTabKind =
  | 'agents'
  | 'browser'
  | 'mobile'
  | 'files'
  | 'diffs'
  | 'terminal'
  | 'tasks'
  | 'prompts'
  | 'voice-transcript'
  | 'quotas'
  | 'skills'
  | 'odd-tracker'
  | 'project-roadmap'
  | 'show'
  | 'sidecar'
  | 'mcp-app'
  | 'mod';

export interface McpAppTabSpec {
  serverName: string;
  toolName: string;
  resourceUri: string;
  title?: string;
}

export interface DockTabItem {
  id: string;
  kind: RightDockTabKind;
  url?: string | null;
  sidecarId?: string | null;
  viewPath?: string | null;
  title?: string | null;
  mcpAppSpec?: McpAppTabSpec | null;
  modId?: string | null;
  terminalSessionId?: string | null;
  terminalEngine?: string | null;
  ephemeral?: boolean;
}

export interface TabResolvedDef {
  label: string;
  tooltip: string;
  closable: boolean;
  renderIcon: () => React.ReactElement;
}

export interface PanelDefinition<TId extends string = string> {
  readonly id: TId;
  readonly kind: RightDockTabKind;
  readonly title: string;
  readonly tooltip?: string;
  readonly menuLabel?: string;
  readonly iconName: PanelIconName;
  readonly category: PanelCategory;
  readonly allowMultiple: boolean;
  readonly allowedRegions: readonly PanelRegion[];
  readonly defaultRegion: PanelRegion;
  readonly pinned?: boolean;
  readonly closable?: boolean;
  readonly shortcut?: string;
  readonly showInNewTabMenu?: boolean;
  readonly legacyKinds?: readonly string[];
  readonly lazyComponent?: () => Promise<unknown>;
  readonly renderIcon?: () => React.ReactElement;
  readonly resolveIcon?: (tab: DockTabItem) => React.ReactElement;
  readonly validateStoredTab?: (raw: Record<string, unknown>) => DockTabItem | null;
  readonly resolveTitle?: (tab: DockTabItem) => string;
  readonly resolveTooltip?: (tab: DockTabItem) => string;
}

export interface PanelRegistry {
  list(): readonly PanelDefinition[];
  getById(id: string): PanelDefinition | undefined;
  has(id: string): boolean;
  hasKind(kind: string): boolean;
  getValidTabKinds(): ReadonlySet<string>;
  getPinnedPanels(): readonly PanelDefinition[];
  getStandardMenuPanels(): readonly PanelDefinition[];
  getPanelsForRegion(region: PanelRegion): readonly PanelDefinition[];
  resolveCommandTarget(panelIdOrTarget: string): PanelDefinition | undefined;
  resolveForTab(tab: Pick<DockTabItem, 'kind'>): PanelDefinition | undefined;
  resolveTabDef(tab: DockTabItem): TabResolvedDef;
  isAllowedInRegion(panelId: string, region: PanelRegion): boolean;
  sanitizeStoredTabs(
    rawTabs: unknown,
    selectedId?: unknown
  ): { tabs: DockTabItem[]; activeTabId: string };
  sanitizeTabsForRegion(
    region: PanelRegion,
    rawTabs: unknown,
    selectedId?: unknown
  ): { tabs: DockTabItem[]; activeTabId: string | null };
}

const VALID_REGIONS = new Set<PanelRegion>(VALID_PANEL_REGIONS);
const VALID_CATEGORIES = new Set<PanelCategory>(['workspace', 'tool', 'app', 'extension']);

export const DEFAULT_PANEL_TABS: DockTabItem[] = [{ id: 'agents', kind: 'agents' }];

function defaultValidateStoredTab(
  raw: Record<string, unknown>,
  def: PanelDefinition
): DockTabItem | null {
  if (typeof raw.id !== 'string' || !raw.id.trim()) return null;
  if (raw.kind !== def.kind) return null;
  return {
    id: raw.id,
    kind: def.kind,
    url: typeof raw.url === 'string' ? raw.url : null,
  };
}

/**
 * Builds an immutable, compile-time panel registry for first-party Kite surfaces.
 * Rejects duplicate IDs and invalid region declarations at module initialization.
 */
export function createPanelRegistry(
  definitions: readonly PanelDefinition[],
  fallbackIcon?: () => React.ReactElement
): PanelRegistry {
  const frozenDefs: PanelDefinition[] = [];
  const byId = new Map<string, PanelDefinition>();
  const byKind = new Map<RightDockTabKind, PanelDefinition[]>();
  const legacyKindMap = new Map<string, PanelDefinition>();
  const validKinds = new Set<string>();

  for (const rawDef of definitions) {
    if (!rawDef.id || typeof rawDef.id !== 'string') {
      throw new Error('Panel definition must provide a non-empty id.');
    }
    if (byId.has(rawDef.id)) {
      throw new Error(`Duplicate panel definition id: "${rawDef.id}".`);
    }
    if (!VALID_CATEGORIES.has(rawDef.category)) {
      throw new Error(`Invalid panel category "${rawDef.category}" for "${rawDef.id}".`);
    }
    if (!Array.isArray(rawDef.allowedRegions) || rawDef.allowedRegions.length === 0) {
      throw new Error(`Panel "${rawDef.id}" must declare at least one allowedRegion.`);
    }
    for (const region of rawDef.allowedRegions) {
      if (!VALID_REGIONS.has(region)) {
        throw new Error(`Invalid region "${region}" for panel "${rawDef.id}".`);
      }
    }
    if (!rawDef.allowedRegions.includes(rawDef.defaultRegion)) {
      throw new Error(
        `Panel "${rawDef.id}" defaultRegion "${rawDef.defaultRegion}" must be included in allowedRegions.`
      );
    }

    const frozenDef: PanelDefinition = Object.freeze({
      ...rawDef,
      allowedRegions: Object.freeze([...rawDef.allowedRegions]),
      legacyKinds: rawDef.legacyKinds ? Object.freeze([...rawDef.legacyKinds]) : undefined,
      closable: rawDef.pinned ? false : (rawDef.closable ?? true),
    });

    frozenDefs.push(frozenDef);
    byId.set(frozenDef.id, frozenDef);
    validKinds.add(frozenDef.kind);

    const kindList = byKind.get(frozenDef.kind) ?? [];
    kindList.push(frozenDef);
    byKind.set(frozenDef.kind, kindList);

    if (frozenDef.legacyKinds) {
      for (const legacyKind of frozenDef.legacyKinds) {
        legacyKindMap.set(legacyKind, frozenDef);
      }
    }
  }

  Object.freeze(frozenDefs);

  const pinnedPanels = Object.freeze(frozenDefs.filter((def) => def.pinned === true));
  const standardMenuPanels = Object.freeze(
    frozenDefs.filter(
      (def) =>
        (def.category === 'workspace' || def.category === 'tool') &&
        def.showInNewTabMenu !== false
    )
  );

  const resolveCommandTarget = (panelIdOrTarget: string): PanelDefinition | undefined => {
    const trimmed = panelIdOrTarget.trim();
    if (!trimmed) return undefined;

    const direct = byId.get(trimmed);
    if (direct) return direct;

    const legacy = legacyKindMap.get(trimmed);
    if (legacy) return legacy;

    if (trimmed.startsWith('sidecar:')) {
      return byId.get('sidecar');
    }

    if (trimmed.startsWith('mcp-app:')) {
      return byId.get('mcp-app');
    }

    if (trimmed.startsWith('terminal:')) {
      return byId.get('terminal');
    }

    if (trimmed.startsWith('mod:')) {
      return byId.get('mod');
    }

    return undefined;
  };

  const resolveForTab = (tab: Pick<DockTabItem, 'kind'>): PanelDefinition | undefined => {
    return byId.get(tab.kind) ?? byKind.get(tab.kind)?.[0];
  };

  const resolveForRawTab = (raw: Record<string, unknown>): PanelDefinition | undefined => {
    const kind = raw.kind;
    if (typeof kind !== 'string') return undefined;
    if (validKinds.has(kind)) {
      return byId.get(kind) ?? byKind.get(kind as RightDockTabKind)?.[0];
    }
    return legacyKindMap.get(kind);
  };

  const defaultAnchorId = pinnedPanels[0]?.id ?? DEFAULT_PANEL_TABS[0].id;
  const panelsByRegion = new Map<PanelRegion, readonly PanelDefinition[]>();
  for (const region of VALID_PANEL_REGIONS) {
    panelsByRegion.set(
      region,
      Object.freeze(frozenDefs.filter((def) => def.allowedRegions.includes(region)))
    );
  }

  const sanitizeTabEntries = (
    rawTabs: unknown,
    selectedId: unknown,
    regionFilter?: PanelRegion
  ): { tabs: DockTabItem[]; activeTabId: string | null } => {
    if (!Array.isArray(rawTabs) || rawTabs.length === 0) {
      return { tabs: [], activeTabId: null };
    }

    const validTabs: DockTabItem[] = [];
    const seenIds = new Set<string>();
    const migratedSelectionMap = new Map<string, string>();

    for (const candidate of rawTabs) {
      if (!candidate || typeof candidate !== 'object') continue;
      const raw = candidate as Record<string, unknown>;
      if (typeof raw.id !== 'string' || !raw.id.trim()) continue;

      const rawKind = typeof raw.kind === 'string' ? raw.kind : '';
      const legacyTarget = !validKinds.has(rawKind) ? legacyKindMap.get(rawKind) : undefined;
      if (legacyTarget) {
        if (regionFilter && !legacyTarget.allowedRegions.includes(regionFilter)) continue;
        migratedSelectionMap.set(raw.id, legacyTarget.id);
        if (!seenIds.has(legacyTarget.id)) {
          seenIds.add(legacyTarget.id);
          validTabs.push({ id: legacyTarget.id, kind: legacyTarget.kind });
        }
        continue;
      }

      if (seenIds.has(raw.id)) continue;

      const def = resolveForRawTab(raw);
      if (!def) continue;
      if (regionFilter && !def.allowedRegions.includes(regionFilter)) continue;

      const sanitized = def.validateStoredTab
        ? def.validateStoredTab(raw)
        : defaultValidateStoredTab(raw, def);
      if (!sanitized) continue;

      seenIds.add(sanitized.id);
      validTabs.push(sanitized);
    }

    if (validTabs.length === 0) {
      return { tabs: [], activeTabId: null };
    }

    const rawSelected = typeof selectedId === 'string' ? selectedId : '';
    const mappedSelected = migratedSelectionMap.get(rawSelected) ?? rawSelected;
    const selected =
      mappedSelected && validTabs.some((t) => t.id === mappedSelected)
        ? mappedSelected
        : validTabs[0].id;
    return { tabs: validTabs, activeTabId: selected };
  };

  const registry: PanelRegistry = {
    list: () => frozenDefs,
    getById: (id: string) => byId.get(id),
    has: (id: string) => byId.has(id),
    hasKind: (kind: string) => validKinds.has(kind),
    getValidTabKinds: () => validKinds,
    getPinnedPanels: () => pinnedPanels,
    getStandardMenuPanels: () => standardMenuPanels,
    getPanelsForRegion: (region: PanelRegion) => panelsByRegion.get(region) ?? Object.freeze([]),
    resolveCommandTarget,
    resolveForTab,
    resolveTabDef: (tab: DockTabItem): TabResolvedDef => {
      const def = resolveForTab(tab);
      if (!def) {
        return {
          label: 'Panel',
          tooltip: 'Panel',
          closable: true,
          renderIcon:
            fallbackIcon ??
            (() => {
              throw new Error(`No icon renderer available for panel "${tab.kind}".`);
            }),
        };
      }
      const label = def.resolveTitle ? def.resolveTitle(tab) : def.title;
      const tooltip = def.resolveTooltip ? def.resolveTooltip(tab) : def.tooltip ?? label;
      const resolveIcon = def.resolveIcon;
      return {
        label,
        tooltip,
        closable: def.pinned ? false : (def.closable ?? true),
        renderIcon: resolveIcon
          ? () => resolveIcon(tab)
          : def.renderIcon ??
            fallbackIcon ??
            (() => {
              throw new Error(`Panel "${def.id}" has no renderIcon handler.`);
            }),
      };
    },
    isAllowedInRegion: (panelId: string, region: PanelRegion) => {
      const def = resolveCommandTarget(panelId);
      return Boolean(def && def.allowedRegions.includes(region));
    },
    sanitizeStoredTabs: (rawTabs: unknown, selectedId?: unknown) => {
      if (!Array.isArray(rawTabs) || rawTabs.length === 0) {
        return { tabs: DEFAULT_PANEL_TABS, activeTabId: defaultAnchorId };
      }

      const { tabs: validTabs, activeTabId } = sanitizeTabEntries(rawTabs, selectedId);

      // Pinned anchor panels (e.g. agents) must always be present at the front.
      for (const pinnedDef of pinnedPanels) {
        if (!validTabs.some((t) => t.kind === pinnedDef.kind)) {
          validTabs.unshift({ id: pinnedDef.id, kind: pinnedDef.kind });
        }
      }

      if (validTabs.length > 0) {
        const selected =
          activeTabId && validTabs.some((t) => t.id === activeTabId)
            ? activeTabId
            : validTabs[0].id;
        return { tabs: validTabs, activeTabId: selected };
      }

      return { tabs: DEFAULT_PANEL_TABS, activeTabId: defaultAnchorId };
    },
    sanitizeTabsForRegion: (region: PanelRegion, rawTabs: unknown, selectedId?: unknown) => {
      if (!VALID_REGIONS.has(region)) {
        return { tabs: [], activeTabId: null };
      }
      if (region === 'right-dock') {
        const { tabs: validTabs, activeTabId } = sanitizeTabEntries(rawTabs, selectedId, region);
        for (const pinnedDef of pinnedPanels) {
          if (pinnedDef.defaultRegion === 'right-dock' && !validTabs.some((t) => t.kind === pinnedDef.kind)) {
            validTabs.unshift({ id: pinnedDef.id, kind: pinnedDef.kind });
          }
        }
        if (validTabs.length === 0) {
          return { tabs: DEFAULT_PANEL_TABS, activeTabId: defaultAnchorId };
        }
        const selected =
          activeTabId && validTabs.some((t) => t.id === activeTabId)
            ? activeTabId
            : validTabs[0].id;
        return { tabs: validTabs, activeTabId: selected };
      }
      return sanitizeTabEntries(rawTabs, selectedId, region);
    },
  };

  return Object.freeze(registry);
}
