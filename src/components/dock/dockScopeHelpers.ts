import { builtInPanelRegistry } from '../../lib/panels/builtInPanels';
import {
  DEFAULT_TABS,
  computeResponsiveDockWidth,
  createTerminalDockTab,
  sanitizeDockTabs,
  type DockTabItem,
} from './dockConfig';

export type RightDockTab = DockTabItem;
export type DockScopeKey = 'code' | `thread:${string}` | 'thread:none' | `space:${string}`;
export type BottomDrawerVisibility = 'open' | 'peek-strip' | 'closed';

export interface SideDockSplitState {
  enabled: boolean;
  secondaryTabId: string | null;
  ratioPct: number;
}

export interface LayoutBottomDrawerSeed {
  visibility: BottomDrawerVisibility;
  heightPx?: number;
  defaultPanels?: readonly string[];
}

export interface SeedDockStateFromLayoutOptions {
  layoutId: string;
  scopeKey?: DockScopeKey;
  scopeKeys?: readonly DockScopeKey[];
  defaultDockPanels?: readonly string[];
  dockVisibility?: 'visible' | 'collapsed' | 'hidden';
  sideDockSplit?: boolean | Partial<SideDockSplitState>;
  bottomDrawer?: LayoutBottomDrawerSeed | null;
}

export interface SeedDockStateFromLayoutResult {
  layoutId: string;
  seededScopes: DockScopeKey[];
  restored: boolean;
}

export interface RestorePreLayoutDockResult {
  restored: boolean;
  restoredScopes: DockScopeKey[];
  layoutId: string | null;
}

export interface DockFilesScopeState {
  workspaceId?: string | null;
  mode: 'files' | 'changes';
  openPaths: string[];
  activePath: string | null;
  showTree: boolean;
  treeWidth: number;
}

export interface DockDiffsScopeState {
  workspaceId?: string | null;
  selectedDiffPath: string | null;
  filter: 'all' | 'staged' | 'unstaged';
  expandedFiles: string[];
}

export interface DockScopeState {
  visible: boolean;
  tabs: DockTabItem[];
  activeTabId: string;
  width: number;
  widthRatio: number | null;
  bottomDrawerVisibility: BottomDrawerVisibility;
  bottomDrawerHeightPx: number;
  bottomDrawerTabs: RightDockTab[];
  bottomDrawerActiveTabId: string | null;
  sideDockSplit: SideDockSplitState;
  files?: DockFilesScopeState;
  diffs?: DockDiffsScopeState;
  updatedAt: number;
}

export interface StoredPreLayoutSnapshot {
  activeLayoutId: string;
  scopes: Record<string, DockScopeState | null>;
}

export interface StoredScopesPayload {
  schemaVersion: number;
  scopes: Record<string, DockScopeState>;
  preLayoutSnapshot?: StoredPreLayoutSnapshot | null;
}

export const STORAGE_KEY_DOCK_SCOPES = 'kite-code.right-dock.scopes.v1';
export const STORAGE_KEY_VISIBLE = 'kite-code.side-panel.visible.v1';
export const MAX_PERSISTED_THREAD_SCOPES = 80;
export const DEFAULT_BOTTOM_DRAWER_HEIGHT_PX = 220;
export const MIN_BOTTOM_DRAWER_HEIGHT_PX = 140;
export const MAX_BOTTOM_DRAWER_HEIGHT_PX = 480;
export const DEFAULT_SIDE_DOCK_SPLIT_RATIO_PCT = 50;
export const MIN_SIDE_DOCK_SPLIT_RATIO_PCT = 25;
export const MAX_SIDE_DOCK_SPLIT_RATIO_PCT = 75;
export const DEFAULT_DOCK_WIDTH = 440;

export const DEFAULT_SIDE_DOCK_SPLIT: SideDockSplitState = Object.freeze({
  enabled: false,
  secondaryTabId: null,
  ratioPct: DEFAULT_SIDE_DOCK_SPLIT_RATIO_PCT,
});

export const DEFAULT_THREAD_SCOPE_STATE: DockScopeState = Object.freeze({
  visible: false,
  tabs: DEFAULT_TABS,
  activeTabId: 'agents',
  width: DEFAULT_DOCK_WIDTH,
  widthRatio: null,
  bottomDrawerVisibility: 'closed',
  bottomDrawerHeightPx: DEFAULT_BOTTOM_DRAWER_HEIGHT_PX,
  bottomDrawerTabs: [],
  bottomDrawerActiveTabId: null,
  sideDockSplit: DEFAULT_SIDE_DOCK_SPLIT,
  updatedAt: 0,
});

export function resolveDockScopeKey(
  workMode: 'code' | 'chat' | 'agent',
  threadId?: string | null,
  spaceKey?: string | null
): DockScopeKey {
  if (workMode === 'code') return 'code';
  if (workMode === 'chat' && typeof spaceKey === 'string' && spaceKey.trim().length > 0) {
    const normalizedSpaceKey = spaceKey.trim().replace(/^(?:space:)+/, '').trim();
    if (normalizedSpaceKey.length > 0) {
      return `space:${normalizedSpaceKey}` as DockScopeKey;
    }
  }
  const trimmed = typeof threadId === 'string' ? threadId.trim() : '';
  return trimmed.length > 0 ? (`thread:${trimmed}` as DockScopeKey) : 'thread:none';
}

export function threadIdFromDockScopeKey(scopeKey: DockScopeKey): string | null {
  if (!scopeKey.startsWith('thread:') || scopeKey === 'thread:none') {
    return null;
  }
  const id = scopeKey.slice('thread:'.length).trim();
  return id.length > 0 ? id : null;
}

export function resolveScopedDockWidth(
  state: Pick<DockScopeState, 'width' | 'widthRatio'>,
  viewportWidth: number,
  sidebarWidthPx?: number
): number {
  const ratio = state.widthRatio;
  if (
    typeof ratio === 'number' &&
    Number.isFinite(ratio) &&
    ratio > 0 &&
    ratio < 1 &&
    Number.isFinite(viewportWidth) &&
    viewportWidth > 0
  ) {
    return computeResponsiveDockWidth(Math.round(ratio * viewportWidth), viewportWidth, sidebarWidthPx);
  }
  return computeResponsiveDockWidth(state.width, viewportWidth, sidebarWidthPx);
}

export function sanitizeFilesState(raw: unknown): DockFilesScopeState | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const candidate = raw as Partial<DockFilesScopeState>;
  const openPaths = Array.isArray(candidate.openPaths)
    ? Array.from(
        new Set(
          candidate.openPaths
            .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
            .slice(0, 12)
        )
      )
    : [];
  const activePath =
    typeof candidate.activePath === 'string' && openPaths.includes(candidate.activePath)
      ? candidate.activePath
      : openPaths[openPaths.length - 1] ?? null;
  return {
    workspaceId: typeof candidate.workspaceId === 'string' ? candidate.workspaceId : null,
    mode: candidate.mode === 'changes' ? 'changes' : 'files',
    openPaths,
    activePath,
    showTree: typeof candidate.showTree === 'boolean' ? candidate.showTree : true,
    treeWidth:
      typeof candidate.treeWidth === 'number' && Number.isFinite(candidate.treeWidth)
        ? Math.max(150, Math.min(460, Math.round(candidate.treeWidth)))
        : 210,
  };
}

export function sanitizeDiffsState(raw: unknown): DockDiffsScopeState | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const candidate = raw as Partial<DockDiffsScopeState>;
  const expandedFiles = Array.isArray(candidate.expandedFiles)
    ? Array.from(
        new Set(
          candidate.expandedFiles
            .filter((p): p is string => typeof p === 'string' && p.trim().length > 0)
            .slice(0, 64)
        )
      )
    : [];
  const filter =
    candidate.filter === 'staged' || candidate.filter === 'unstaged' ? candidate.filter : 'all';
  return {
    workspaceId: typeof candidate.workspaceId === 'string' ? candidate.workspaceId : null,
    selectedDiffPath:
      typeof candidate.selectedDiffPath === 'string' && candidate.selectedDiffPath.trim().length > 0
        ? candidate.selectedDiffPath
        : null,
    filter,
    expandedFiles,
  };
}

export function clampBottomDrawerHeight(heightPx: unknown): number {
  if (typeof heightPx !== 'number' || !Number.isFinite(heightPx)) {
    return DEFAULT_BOTTOM_DRAWER_HEIGHT_PX;
  }
  return Math.max(
    MIN_BOTTOM_DRAWER_HEIGHT_PX,
    Math.min(MAX_BOTTOM_DRAWER_HEIGHT_PX, Math.round(heightPx))
  );
}

export function sanitizeBottomDrawerVisibility(raw: unknown): BottomDrawerVisibility {
  return raw === 'open' || raw === 'peek-strip' || raw === 'closed' ? raw : 'closed';
}

export function clampSideDockSplitRatio(ratioPct: unknown): number {
  if (typeof ratioPct !== 'number' || !Number.isFinite(ratioPct)) {
    return DEFAULT_SIDE_DOCK_SPLIT_RATIO_PCT;
  }
  return Math.max(
    MIN_SIDE_DOCK_SPLIT_RATIO_PCT,
    Math.min(MAX_SIDE_DOCK_SPLIT_RATIO_PCT, Math.round(ratioPct))
  );
}

export function sanitizeSideDockSplit(
  raw: unknown,
  tabs: readonly DockTabItem[],
  activeTabId: string,
  prevActiveTabId?: string
): SideDockSplitState {
  const candidate = raw && typeof raw === 'object' ? (raw as Partial<SideDockSplitState>) : null;
  const enabled = Boolean(candidate?.enabled);
  const ratioPct = clampSideDockSplitRatio(candidate?.ratioPct);
  const rawSecondary = typeof candidate?.secondaryTabId === 'string' ? candidate.secondaryTabId : null;
  const firstFallback = tabs.find((t) => t.id !== activeTabId)?.id ?? null;

  let secondaryTabId: string | null = null;
  if (rawSecondary && rawSecondary === activeTabId) {
    secondaryTabId =
      prevActiveTabId && prevActiveTabId !== activeTabId && tabs.some((t) => t.id === prevActiveTabId)
        ? prevActiveTabId
        : firstFallback;
  } else if (rawSecondary && tabs.some((t) => t.id === rawSecondary)) {
    secondaryTabId = rawSecondary;
  } else if (enabled) {
    secondaryTabId = firstFallback;
  }
  return { enabled, secondaryTabId, ratioPct };
}

export function cloneScopeState(state: DockScopeState): DockScopeState {
  return {
    ...state,
    tabs: state.tabs.map((t) => ({
      ...t,
      ...(t.mcpAppSpec ? { mcpAppSpec: { ...t.mcpAppSpec } } : {}),
    })),
    bottomDrawerTabs: state.bottomDrawerTabs.map((t) => ({
      ...t,
      ...(t.mcpAppSpec ? { mcpAppSpec: { ...t.mcpAppSpec } } : {}),
    })),
    sideDockSplit: { ...state.sideDockSplit },
    ...(state.files ? { files: { ...state.files, openPaths: [...state.files.openPaths] } } : {}),
    ...(state.diffs ? { diffs: { ...state.diffs, expandedFiles: [...state.diffs.expandedFiles] } } : {}),
  };
}

export function sanitizeScopeState(raw: unknown): DockScopeState | null {
  if (!raw || typeof raw !== 'object') return null;
  const candidate = raw as Partial<DockScopeState>;
  const { tabs, activeTabId } = sanitizeDockTabs(candidate.tabs, candidate.activeTabId);
  const bottomSanitized = builtInPanelRegistry.sanitizeTabsForRegion(
    'bottom-drawer',
    candidate.bottomDrawerTabs,
    candidate.bottomDrawerActiveTabId
  );
  const width =
    typeof candidate.width === 'number' && Number.isFinite(candidate.width)
      ? Math.round(candidate.width)
      : DEFAULT_DOCK_WIDTH;
  const widthRatio =
    typeof candidate.widthRatio === 'number' &&
    Number.isFinite(candidate.widthRatio) &&
    candidate.widthRatio > 0 &&
    candidate.widthRatio < 1
      ? candidate.widthRatio
      : null;
  const files = sanitizeFilesState(candidate.files);
  const diffs = sanitizeDiffsState(candidate.diffs);
  return {
    visible: Boolean(candidate.visible),
    tabs,
    activeTabId,
    width,
    widthRatio,
    bottomDrawerVisibility: sanitizeBottomDrawerVisibility(candidate.bottomDrawerVisibility),
    bottomDrawerHeightPx: clampBottomDrawerHeight(candidate.bottomDrawerHeightPx),
    bottomDrawerTabs: bottomSanitized.tabs,
    bottomDrawerActiveTabId: bottomSanitized.activeTabId,
    sideDockSplit: sanitizeSideDockSplit(candidate.sideDockSplit, tabs, activeTabId),
    ...(files ? { files } : {}),
    ...(diffs ? { diffs } : {}),
    updatedAt:
      typeof candidate.updatedAt === 'number' && Number.isFinite(candidate.updatedAt)
        ? candidate.updatedAt
        : 0,
  };
}

export function resolveTabForRegion(
  tabOrPanelId: RightDockTab | string,
  region: 'right-dock' | 'bottom-drawer',
  existingTabs: readonly RightDockTab[],
  layoutId?: string
): RightDockTab | null {
  if (typeof tabOrPanelId === 'string') {
    const trimmed = tabOrPanelId.trim();
    const def = builtInPanelRegistry.resolveCommandTarget(trimmed);
    if (!def || !def.allowedRegions.includes(region)) return null;
    if (def.kind === 'terminal') {
      const existingTerm = existingTabs.find((t) => t.kind === 'terminal');
      if (existingTerm) return existingTerm;
      if (layoutId) {
        const slug = layoutId.replace(/[^a-z0-9-]/gi, '-').toLowerCase() || 'layout';
        const sessionId = `layout-${slug}-${region}`;
        return {
          id: `terminal:${sessionId}`,
          kind: 'terminal',
          url: null,
          title: 'Terminal',
          terminalSessionId: sessionId,
          terminalEngine: 'powershell',
        };
      }
      return createTerminalDockTab(existingTabs);
    }
    if (def.kind === 'mod') {
      const modId = trimmed.startsWith('mod:') ? trimmed.slice(4).trim() : '';
      if (!modId) return null;
      return { id: `mod:${modId}`, kind: 'mod', url: null, modId, title: null };
    }
    const existing = existingTabs.find((t) => t.id === def.id);
    return existing ?? { id: def.id, kind: def.kind, url: null };
  }
  if (!builtInPanelRegistry.isAllowedInRegion(tabOrPanelId.kind, region)) return null;
  if (tabOrPanelId.kind === 'terminal' && !tabOrPanelId.terminalSessionId?.trim()) {
    return createTerminalDockTab(existingTabs, {
      title: tabOrPanelId.title ?? undefined,
      engine: tabOrPanelId.terminalEngine ?? undefined,
    });
  }
  return tabOrPanelId;
}

export function computeSeededDockScopeState(
  prev: DockScopeState,
  input: Omit<SeedDockStateFromLayoutOptions, 'scopeKey' | 'scopeKeys'>
): DockScopeState {
  const seededSideTabs: RightDockTab[] = [];
  const seenSide = new Set<string>();
  for (const panelId of input.defaultDockPanels ?? []) {
    const tab = resolveTabForRegion(panelId, 'right-dock', prev.tabs, input.layoutId);
    if (tab && !seenSide.has(tab.id)) {
      seenSide.add(tab.id);
      seededSideTabs.push(tab);
    }
  }

  // Keep pinned anchor panels (e.g. agents) at the front while honoring the first requested panel as active.
  const pinnedIds = new Set(builtInPanelRegistry.getPinnedPanels().map((p) => p.id));
  const orderedSeededSideTabs = [
    ...seededSideTabs.filter((t) => pinnedIds.has(t.id)),
    ...seededSideTabs.filter((t) => !pinnedIds.has(t.id)),
  ];
  const primaryCandidate = seededSideTabs[0]?.id ?? prev.activeTabId;
  const sideSanitized =
    orderedSeededSideTabs.length > 0
      ? sanitizeDockTabs(orderedSeededSideTabs, primaryCandidate)
      : sanitizeDockTabs(prev.tabs, prev.activeTabId);

  const visible =
    input.dockVisibility === 'visible'
      ? true
      : input.dockVisibility === 'collapsed' || input.dockVisibility === 'hidden'
        ? false
        : prev.visible;

  const secondSeeded =
    seededSideTabs.find((t) => t.id !== sideSanitized.activeTabId)?.id ??
    sideSanitized.tabs.find((t) => t.id !== sideSanitized.activeTabId)?.id ??
    null;

  let splitInput: Partial<SideDockSplitState>;
  if (input.sideDockSplit === true) {
    splitInput = {
      enabled: true,
      secondaryTabId: secondSeeded,
      ratioPct: DEFAULT_SIDE_DOCK_SPLIT_RATIO_PCT,
    };
  } else if (input.sideDockSplit && typeof input.sideDockSplit === 'object') {
    splitInput = {
      enabled: input.sideDockSplit.enabled ?? true,
      secondaryTabId: input.sideDockSplit.secondaryTabId ?? secondSeeded,
      ratioPct: input.sideDockSplit.ratioPct ?? DEFAULT_SIDE_DOCK_SPLIT_RATIO_PCT,
    };
  } else {
    splitInput = {
      enabled: false,
      secondaryTabId: null,
      ratioPct: DEFAULT_SIDE_DOCK_SPLIT_RATIO_PCT,
    };
  }

  let bottomVisibility: BottomDrawerVisibility = 'closed';
  let bottomHeight = prev.bottomDrawerHeightPx;
  let bottomTabs: RightDockTab[] = [];
  let bottomActive: string | null = null;
  if (input.bottomDrawer) {
    bottomVisibility = sanitizeBottomDrawerVisibility(input.bottomDrawer.visibility);
    if (input.bottomDrawer.heightPx !== undefined) {
      bottomHeight = clampBottomDrawerHeight(input.bottomDrawer.heightPx);
    }
    if (input.bottomDrawer.defaultPanels !== undefined) {
      const built: RightDockTab[] = [];
      const seenBottom = new Set<string>();
      for (const panelId of input.bottomDrawer.defaultPanels) {
        const tab = resolveTabForRegion(panelId, 'bottom-drawer', prev.bottomDrawerTabs, input.layoutId);
        if (tab && !seenBottom.has(tab.id)) {
          seenBottom.add(tab.id);
          built.push(tab);
        }
      }
      const sanitizedBottom = builtInPanelRegistry.sanitizeTabsForRegion(
        'bottom-drawer',
        built,
        built[0]?.id ?? null
      );
      bottomTabs = sanitizedBottom.tabs;
      bottomActive = sanitizedBottom.activeTabId;
    } else {
      bottomTabs = [...prev.bottomDrawerTabs];
      bottomActive = prev.bottomDrawerActiveTabId;
    }
  }

  return {
    ...prev,
    visible,
    tabs: sideSanitized.tabs,
    activeTabId: sideSanitized.activeTabId,
    bottomDrawerVisibility: bottomVisibility,
    bottomDrawerHeightPx: bottomHeight,
    bottomDrawerTabs: bottomTabs,
    bottomDrawerActiveTabId: bottomActive,
    sideDockSplit: sanitizeSideDockSplit(splitInput, sideSanitized.tabs, sideSanitized.activeTabId),
  };
}

export function filesScopeEqual(a?: DockFilesScopeState, b?: DockFilesScopeState): boolean {
  return Boolean(
    a &&
      b &&
      a.workspaceId === b.workspaceId &&
      a.mode === b.mode &&
      a.activePath === b.activePath &&
      a.showTree === b.showTree &&
      a.treeWidth === b.treeWidth &&
      a.openPaths.length === b.openPaths.length &&
      a.openPaths.every((p, idx) => p === b.openPaths[idx])
  );
}

export function diffsScopeEqual(a?: DockDiffsScopeState, b?: DockDiffsScopeState): boolean {
  return Boolean(
    a &&
      b &&
      a.workspaceId === b.workspaceId &&
      a.selectedDiffPath === b.selectedDiffPath &&
      a.filter === b.filter &&
      a.expandedFiles.length === b.expandedFiles.length &&
      a.expandedFiles.every((p, idx) => p === b.expandedFiles[idx])
  );
}

export function patchTerminalTabList(
  tabs: readonly DockTabItem[],
  tabId: string,
  patch: { title?: string; terminalEngine?: string; terminalSessionId?: string }
): DockTabItem[] | null {
  let changed = false;
  const nextTabs = tabs.map((tab) => {
    if (tab.id !== tabId || tab.kind !== 'terminal') return tab;
    const nextTitle =
      patch.title !== undefined ? patch.title.trim() || tab.title || 'Terminal' : tab.title;
    const nextEngine =
      patch.terminalEngine !== undefined
        ? patch.terminalEngine.trim() || tab.terminalEngine || 'powershell'
        : tab.terminalEngine;
    const nextSessionId =
      patch.terminalSessionId !== undefined
        ? patch.terminalSessionId.trim() || tab.terminalSessionId
        : tab.terminalSessionId;
    if (
      nextTitle === tab.title &&
      nextEngine === tab.terminalEngine &&
      nextSessionId === tab.terminalSessionId
    ) {
      return tab;
    }
    changed = true;
    return { ...tab, title: nextTitle, terminalEngine: nextEngine, terminalSessionId: nextSessionId };
  });
  return changed ? nextTabs : null;
}

export function applyOpenBottomDrawerTab(
  prev: DockScopeState,
  tabOrPanelId: RightDockTab | string,
  activate: boolean,
  openDrawer: boolean
): DockScopeState | null {
  const resolved = resolveTabForRegion(tabOrPanelId, 'bottom-drawer', prev.bottomDrawerTabs);
  if (!resolved) return null;
  const exists = prev.bottomDrawerTabs.some((t) => t.id === resolved.id);
  return {
    ...prev,
    bottomDrawerVisibility: openDrawer ? 'open' : prev.bottomDrawerVisibility,
    bottomDrawerTabs: exists ? prev.bottomDrawerTabs : [...prev.bottomDrawerTabs, resolved],
    bottomDrawerActiveTabId:
      activate || !prev.bottomDrawerActiveTabId ? resolved.id : prev.bottomDrawerActiveTabId,
  };
}

export function applyCloseBottomDrawerTab(prev: DockScopeState, tabId: string): DockScopeState | null {
  const idx = prev.bottomDrawerTabs.findIndex((t) => t.id === tabId);
  if (idx === -1) return null;
  const nextTabs = prev.bottomDrawerTabs.filter((t) => t.id !== tabId);
  const nextActive =
    prev.bottomDrawerActiveTabId === tabId
      ? nextTabs[Math.max(0, idx - 1)]?.id ?? null
      : prev.bottomDrawerActiveTabId;
  const nextVisibility =
    nextTabs.length === 0 && prev.bottomDrawerVisibility === 'open'
      ? 'closed'
      : prev.bottomDrawerVisibility;
  return {
    ...prev,
    bottomDrawerVisibility: nextVisibility,
    bottomDrawerTabs: nextTabs,
    bottomDrawerActiveTabId: nextActive,
  };
}

/** Returns terminal sessionIds currently visible inside a dock scope (RightDock primary/split + BottomDrawer). */
export function collectVisibleDockTerminalSessionIds(state: DockScopeState): string[] {
  const ids: string[] = [];
  if (state.visible) {
    const activeTab = state.tabs.find((t) => t.id === state.activeTabId) ?? state.tabs[0];
    if (activeTab?.kind === 'terminal' && activeTab.terminalSessionId) {
      ids.push(activeTab.terminalSessionId);
    }
    if (state.sideDockSplit.enabled) {
      const secondaryCandidates = state.tabs.filter((t) => t.id !== activeTab?.id);
      const secondaryTab =
        secondaryCandidates.find((t) => t.id === state.sideDockSplit.secondaryTabId) ??
        secondaryCandidates[0] ??
        null;
      if (
        secondaryTab?.kind === 'terminal' &&
        secondaryTab.terminalSessionId &&
        !ids.includes(secondaryTab.terminalSessionId)
      ) {
        ids.push(secondaryTab.terminalSessionId);
      }
    }
  }
  if (state.bottomDrawerVisibility === 'open') {
    const bottomActive =
      state.bottomDrawerTabs.find((t) => t.id === state.bottomDrawerActiveTabId) ??
      state.bottomDrawerTabs[0];
    if (
      bottomActive?.kind === 'terminal' &&
      bottomActive.terminalSessionId &&
      !ids.includes(bottomActive.terminalSessionId)
    ) {
      ids.push(bottomActive.terminalSessionId);
    }
  }
  return ids;
}
