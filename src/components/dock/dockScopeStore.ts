import { useCallback, useRef, useSyncExternalStore } from 'react';
import { builtInPanelRegistry } from '../../lib/panels/builtInPanels';
import {
  STORAGE_KEY_BROWSER,
  STORAGE_KEY_TABS,
  createTerminalDockTab,
  sanitizeDockTabs,
  type DockTabItem,
} from './dockConfig';
import {
  DEFAULT_DOCK_WIDTH,
  DEFAULT_THREAD_SCOPE_STATE,
  MAX_PERSISTED_THREAD_SCOPES,
  STORAGE_KEY_DOCK_SCOPES,
  STORAGE_KEY_VISIBLE,
  applyCloseBottomDrawerTab,
  applyOpenBottomDrawerTab,
  clampBottomDrawerHeight,
  clampSideDockSplitRatio,
  cloneScopeState,
  computeSeededDockScopeState,
  diffsScopeEqual,
  filesScopeEqual,
  patchTerminalTabList,
  sanitizeBottomDrawerVisibility,
  sanitizeDiffsState,
  sanitizeFilesState,
  sanitizeSideDockSplit,
  threadIdFromDockScopeKey,
  type BottomDrawerVisibility,
  type DockDiffsScopeState,
  type DockFilesScopeState,
  type DockScopeKey,
  type DockScopeState,
  type RestorePreLayoutDockResult,
  type RightDockTab,
  type SeedDockStateFromLayoutOptions,
  type SeedDockStateFromLayoutResult,
  type SideDockSplitState,
} from './dockScopeHelpers';
import {
  captureStorageFingerprint,
  cleanupScopeFilesStorage,
  getStorageLength,
  hydrateLegacyCodeScope,
  parseStoredScopesPayload,
  sameStorageFingerprint,
  writeScopesPayload,
  type HydratedPreLayoutSnapshot,
  type StorageFingerprint,
} from './dockScopePersistence';

export {
  DEFAULT_BOTTOM_DRAWER_HEIGHT_PX, DEFAULT_SIDE_DOCK_SPLIT_RATIO_PCT,
  MAX_BOTTOM_DRAWER_HEIGHT_PX, MAX_PERSISTED_THREAD_SCOPES, MAX_SIDE_DOCK_SPLIT_RATIO_PCT,
  MIN_BOTTOM_DRAWER_HEIGHT_PX, MIN_SIDE_DOCK_SPLIT_RATIO_PCT,
  STORAGE_KEY_DOCK_SCOPES, STORAGE_KEY_VISIBLE,
  collectVisibleDockTerminalSessionIds,
  computeSeededDockScopeState, resolveDockScopeKey, resolveScopedDockWidth, threadIdFromDockScopeKey,
  type BottomDrawerVisibility, type DockDiffsScopeState, type DockFilesScopeState,
  type DockScopeKey, type DockScopeState, type LayoutBottomDrawerSeed,
  type RestorePreLayoutDockResult, type RightDockTab, type SeedDockStateFromLayoutOptions,
  type SeedDockStateFromLayoutResult, type SideDockSplitState,
} from './dockScopeHelpers';

const listeners = new Set<() => void>();
const scopeListeners = new Map<DockScopeKey, Set<() => void>>();
const removalListeners = new Set<
  (scopeKey: DockScopeKey, removedState: DockScopeState, reason: 'delete' | 'lru') => void
>();
const scopesMap = new Map<DockScopeKey, DockScopeState>();
const filesRuntimeSnapshots = new Map<DockScopeKey, unknown>();
let preLayoutSnapshot: HydratedPreLayoutSnapshot | null = null;
let lastFingerprint: StorageFingerprint | null = null;
let storageDirty = false;
let storageListenerAttached = false;
let hydrated = false;

function notifyGlobal(): void {
  for (const listener of listeners) listener();
}

function notifyScopeOnly(scopeKey: DockScopeKey): void {
  const scoped = scopeListeners.get(scopeKey);
  if (!scoped) return;
  for (const listener of scoped) listener();
}

function notifyScope(scopeKey: DockScopeKey): void {
  notifyScopeOnly(scopeKey);
  notifyGlobal();
}

function notifyScopes(scopeKeys: Iterable<DockScopeKey>): void {
  for (const key of scopeKeys) notifyScopeOnly(key);
  notifyGlobal();
}

function notifyAll(): void {
  for (const scoped of scopeListeners.values()) {
    for (const listener of scoped) listener();
  }
  notifyGlobal();
}

function attachStorageListenerOnce(): void {
  if (storageListenerAttached || typeof window === 'undefined') return;
  storageListenerAttached = true;
  window.addEventListener('storage', (event: StorageEvent) => {
    if (
      event.key === null ||
      event.key === STORAGE_KEY_DOCK_SCOPES ||
      event.key === STORAGE_KEY_VISIBLE ||
      event.key === STORAGE_KEY_TABS ||
      event.key === STORAGE_KEY_BROWSER
    ) {
      storageDirty = true;
      notifyAll();
    }
  });
}

function ensureHydrated(): void {
  attachStorageListenerOnce();
  const storageCleared = scopesMap.size > 0 && getStorageLength() === 0;
  if (hydrated && !storageDirty && !storageCleared) return;

  const currentFp = captureStorageFingerprint();
  if (hydrated && sameStorageFingerprint(lastFingerprint, currentFp)) {
    storageDirty = false;
    return;
  }

  scopesMap.clear();
  const parsed = parseStoredScopesPayload(currentFp.scopes);
  for (const [key, value] of parsed.scopes.entries()) scopesMap.set(key, value);
  preLayoutSnapshot = parsed.preLayoutSnapshot;
  if (!scopesMap.has('code')) scopesMap.set('code', hydrateLegacyCodeScope());

  lastFingerprint = currentFp;
  storageDirty = false;
  hydrated = true;
}

function notifyScopeRemoved(
  scopeKey: DockScopeKey,
  removedState: DockScopeState,
  reason: 'delete' | 'lru'
): void {
  for (const listener of removalListeners) {
    try {
      listener(scopeKey, removedState, reason);
    } catch (err) {
      console.warn('[dockScopeStore] scope removal listener failed:', err);
    }
  }
}

function evictOldestScopeEntries(
  entries: Array<[DockScopeKey, DockScopeState]>,
  maxCount: number,
  evictedKeys: DockScopeKey[]
): void {
  if (entries.length <= maxCount) return;
  entries.sort((a, b) => (a[1].updatedAt || 0) - (b[1].updatedAt || 0));
  const excess = entries.length - maxCount;
  for (let i = 0; i < excess; i += 1) {
    const [evictedKey, evictedState] = entries[i];
    scopesMap.delete(evictedKey);
    filesRuntimeSnapshots.delete(evictedKey);
    evictedKeys.push(evictedKey);
    notifyScopeRemoved(evictedKey, evictedState, 'lru');
  }
}

function pruneScopesLru(): DockScopeKey[] {
  const threadEntries: Array<[DockScopeKey, DockScopeState]> = [];
  const spaceEntries: Array<[DockScopeKey, DockScopeState]> = [];
  for (const [key, value] of scopesMap.entries()) {
    if (key.startsWith('thread:') && key !== 'thread:none') threadEntries.push([key, value]);
    else if (key.startsWith('space:')) spaceEntries.push([key, value]);
  }
  const evictedKeys: DockScopeKey[] = [];
  evictOldestScopeEntries(threadEntries, MAX_PERSISTED_THREAD_SCOPES, evictedKeys);
  evictOldestScopeEntries(spaceEntries, MAX_PERSISTED_THREAD_SCOPES, evictedKeys);
  return evictedKeys;
}

function persistScopes(mirroredCodeScope?: DockScopeState): DockScopeKey[] {
  const evictedKeys = pruneScopesLru();
  writeScopesPayload(scopesMap, preLayoutSnapshot, mirroredCodeScope);
  lastFingerprint = captureStorageFingerprint();
  storageDirty = false;
  return evictedKeys;
}

export interface DockShellFlags {
  visible: boolean;
  bottomOpen: boolean;
  bottomTabCount: number;
}

export function subscribeDockScopes(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function subscribeDockScope(scopeKey: DockScopeKey, listener: () => void): () => void {
  let set = scopeListeners.get(scopeKey);
  if (!set) {
    set = new Set<() => void>();
    scopeListeners.set(scopeKey, set);
  }
  set.add(listener);
  return () => {
    const current = scopeListeners.get(scopeKey);
    if (!current) return;
    current.delete(listener);
    if (current.size === 0) scopeListeners.delete(scopeKey);
  };
}

export function subscribeDockScopeRemovals(
  listener: (scopeKey: DockScopeKey, removedState: DockScopeState, reason: 'delete' | 'lru') => void
): () => void {
  removalListeners.add(listener);
  return () => { removalListeners.delete(listener); };
}

export function getDockScopeState(scopeKey: DockScopeKey): DockScopeState {
  ensureHydrated();
  const existing = scopesMap.get(scopeKey);
  if (existing) return existing;
  if (scopeKey === 'code') {
    const legacy = hydrateLegacyCodeScope();
    scopesMap.set('code', legacy);
    return legacy;
  }
  return DEFAULT_THREAD_SCOPE_STATE;
}

export function useDockScopeState(scopeKey: DockScopeKey): DockScopeState {
  const subscribe = useCallback(
    (listener: () => void) => subscribeDockScope(scopeKey, listener),
    [scopeKey]
  );
  return useSyncExternalStore(
    subscribe,
    () => getDockScopeState(scopeKey),
    () => getDockScopeState(scopeKey)
  );
}

export function useDockScopeSelector<T>(
  scopeKey: DockScopeKey,
  selector: (state: DockScopeState) => T,
  equals: (a: T, b: T) => boolean = Object.is
): T {
  const cacheRef = useRef<{ scopeKey: DockScopeKey; hasValue: boolean; value: T } | null>(null);
  const subscribe = useCallback(
    (listener: () => void) => subscribeDockScope(scopeKey, listener),
    [scopeKey]
  );
  const getSnapshot = () => {
    const next = selector(getDockScopeState(scopeKey));
    const cache = cacheRef.current;
    if (cache && cache.scopeKey === scopeKey && cache.hasValue && equals(cache.value, next)) {
      return cache.value;
    }
    cacheRef.current = { scopeKey, hasValue: true, value: next };
    return next;
  };
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

const selectDockShellFlags = (state: DockScopeState): DockShellFlags => ({
  visible: state.visible,
  bottomOpen: state.bottomDrawerVisibility === 'open',
  bottomTabCount: state.bottomDrawerTabs.length,
});

const dockShellFlagsEqual = (a: DockShellFlags, b: DockShellFlags): boolean =>
  a.visible === b.visible &&
  a.bottomOpen === b.bottomOpen &&
  a.bottomTabCount === b.bottomTabCount;

export function useDockShellFlags(scopeKey: DockScopeKey): DockShellFlags {
  return useDockScopeSelector(scopeKey, selectDockShellFlags, dockShellFlagsEqual);
}

export function scopeHasBrowserTab(scopeKey: DockScopeKey): boolean {
  const state = getDockScopeState(scopeKey);
  return (
    state.tabs.some((tab) => tab.kind === 'browser') ||
    state.bottomDrawerTabs.some((tab) => tab.kind === 'browser')
  );
}

const LIVE_ON_DEMAND_DOCK_KINDS = new Set<DockTabItem['kind']>(['browser', 'voice-transcript']);

function commitScopeUpdate(
  scopeKey: DockScopeKey,
  updater: (prev: DockScopeState) => DockScopeState | null
): DockScopeState {
  ensureHydrated();
  const prev = getDockScopeState(scopeKey);
  const nextRaw = updater(prev);
  if (!nextRaw) return prev;

  const sanitized = sanitizeDockTabs(nextRaw.tabs, nextRaw.activeTabId);
  const liveOnDemandTabs = nextRaw.tabs.filter(
    (tab) =>
      tab.ephemeral === true &&
      LIVE_ON_DEMAND_DOCK_KINDS.has(tab.kind) &&
      !sanitized.tabs.some((t) => t.id === tab.id)
  );
  const tabs =
    liveOnDemandTabs.length > 0 ? [...sanitized.tabs, ...liveOnDemandTabs] : sanitized.tabs;
  const activeTabId =
    nextRaw.activeTabId && tabs.some((t) => t.id === nextRaw.activeTabId)
      ? nextRaw.activeTabId
      : sanitized.activeTabId;
  const bottomSanitized = builtInPanelRegistry.sanitizeTabsForRegion(
    'bottom-drawer',
    nextRaw.bottomDrawerTabs,
    nextRaw.bottomDrawerActiveTabId
  );
  const next: DockScopeState = {
    ...nextRaw,
    tabs,
    activeTabId,
    bottomDrawerVisibility: sanitizeBottomDrawerVisibility(nextRaw.bottomDrawerVisibility),
    bottomDrawerHeightPx: clampBottomDrawerHeight(nextRaw.bottomDrawerHeightPx),
    bottomDrawerTabs: bottomSanitized.tabs,
    bottomDrawerActiveTabId: bottomSanitized.activeTabId,
    sideDockSplit: sanitizeSideDockSplit(nextRaw.sideDockSplit, tabs, activeTabId, prev.activeTabId),
    updatedAt: Date.now(),
  };

  scopesMap.set(scopeKey, next);
  const evictedKeys = persistScopes(scopeKey === 'code' ? next : undefined);
  if (evictedKeys.length > 0) {
    notifyScopes([scopeKey, ...evictedKeys]);
  } else {
    notifyScope(scopeKey);
  }
  return next;
}

export function setDockScopeVisible(
  scopeKey: DockScopeKey,
  next: boolean | ((prev: boolean) => boolean)
): boolean {
  const current = getDockScopeState(scopeKey);
  const resolved = typeof next === 'function' ? next(current.visible) : next;
  if (current.visible === resolved && scopesMap.has(scopeKey)) return resolved;
  commitScopeUpdate(scopeKey, (prev) => ({ ...prev, visible: resolved }));
  return resolved;
}

export function updateDockScopeTabs(
  scopeKey: DockScopeKey,
  updater: (tabs: DockTabItem[], activeTabId: string) => { tabs: DockTabItem[]; activeTabId: string }
): DockScopeState {
  return commitScopeUpdate(scopeKey, (prev) => {
    const result = updater(prev.tabs, prev.activeTabId);
    return { ...prev, tabs: result.tabs, activeTabId: result.activeTabId };
  });
}

export function ensureDockScopeTab(
  scopeKey: DockScopeKey,
  tab: DockTabItem,
  options?: { activate?: boolean; openDock?: boolean }
): DockScopeState {
  const activate = options?.activate ?? true;
  const openDock = options?.openDock ?? false;
  return commitScopeUpdate(scopeKey, (prev) => ({
    ...prev,
    visible: openDock ? true : prev.visible,
    tabs: prev.tabs.some((item) => item.id === tab.id) ? prev.tabs : [...prev.tabs, tab],
    activeTabId: activate ? tab.id : prev.activeTabId,
  }));
}

export function openOrCreateDockTerminalTab(
  scopeKey: DockScopeKey,
  options?: { alwaysCreate?: boolean; openDock?: boolean; engine?: string; title?: string; sessionId?: string }
): DockTabItem {
  const alwaysCreate = options?.alwaysCreate ?? true;
  const openDock = options?.openDock ?? false;
  let resolvedTab: DockTabItem | null = null;
  commitScopeUpdate(scopeKey, (prev) => {
    if (!alwaysCreate) {
      const existingTerminals = prev.tabs.filter((t) => t.kind === 'terminal');
      const existing = existingTerminals[existingTerminals.length - 1];
      if (existing) {
        resolvedTab = existing;
        return { ...prev, visible: openDock ? true : prev.visible, activeTabId: existing.id };
      }
    }
    const nextTab = createTerminalDockTab(prev.tabs, {
      sessionId: options?.sessionId,
      engine: options?.engine,
      title: options?.title,
    });
    resolvedTab = nextTab;
    return {
      ...prev,
      visible: openDock ? true : prev.visible,
      tabs: [...prev.tabs, nextTab],
      activeTabId: nextTab.id,
    };
  });
  return resolvedTab!;
}

export function updateDockTerminalTab(
  scopeKey: DockScopeKey,
  tabId: string,
  patch: { title?: string; terminalEngine?: string; terminalSessionId?: string }
): DockScopeState {
  return commitScopeUpdate(scopeKey, (prev) => {
    const nextTabs = patchTerminalTabList(prev.tabs, tabId, patch);
    return nextTabs ? { ...prev, tabs: nextTabs } : null;
  });
}

export function setDockScopeWidth(
  scopeKey: DockScopeKey,
  width: number,
  viewportWidth?: number
): DockScopeState {
  const safeWidth = Number.isFinite(width) ? Math.round(width) : DEFAULT_DOCK_WIDTH;
  const vw =
    typeof viewportWidth === 'number' && Number.isFinite(viewportWidth) && viewportWidth > 0
      ? viewportWidth
      : typeof window !== 'undefined' && Number.isFinite(window.innerWidth) && window.innerWidth > 0
        ? window.innerWidth
        : 0;
  const widthRatio =
    vw > 0 ? Math.max(0.15, Math.min(0.85, Math.round((safeWidth / vw) * 10000) / 10000)) : null;
  return commitScopeUpdate(scopeKey, (prev) => ({ ...prev, width: safeWidth, widthRatio }));
}

export function updateDockScopeFiles(scopeKey: DockScopeKey, files: DockFilesScopeState): DockScopeState {
  const sanitized = sanitizeFilesState(files);
  return commitScopeUpdate(scopeKey, (prev) =>
    filesScopeEqual(prev.files, sanitized) ? null : { ...prev, files: sanitized }
  );
}

export function updateDockScopeDiffs(scopeKey: DockScopeKey, diffs: DockDiffsScopeState): DockScopeState {
  const sanitized = sanitizeDiffsState(diffs);
  return commitScopeUpdate(scopeKey, (prev) =>
    diffsScopeEqual(prev.diffs, sanitized) ? null : { ...prev, diffs: sanitized }
  );
}

export function deleteDockScopeState(scopeKey: DockScopeKey): DockScopeState | null {
  if (scopeKey === 'code') return null;
  ensureHydrated();
  const removedState = scopesMap.get(scopeKey) ?? null;
  const existed = scopesMap.delete(scopeKey);
  filesRuntimeSnapshots.delete(scopeKey);
  preLayoutSnapshot?.scopes.delete(scopeKey);
  if (preLayoutSnapshot && preLayoutSnapshot.scopes.size === 0) preLayoutSnapshot = null;
  cleanupScopeFilesStorage(scopeKey);
  if (existed && removedState) notifyScopeRemoved(scopeKey, removedState, 'delete');
  if (existed) {
    const evictedKeys = persistScopes();
    if (evictedKeys.length > 0) {
      notifyScopes([scopeKey, ...evictedKeys]);
    } else {
      notifyScope(scopeKey);
    }
  }
  return removedState;
}

export function rebindDockScopeState(
  fromScopeKey: DockScopeKey,
  toScopeKey: DockScopeKey,
  options?: { overwrite?: boolean },
): boolean {
  if (
    !fromScopeKey ||
    !toScopeKey ||
    fromScopeKey === toScopeKey ||
    fromScopeKey === 'code' ||
    toScopeKey === 'code'
  ) {
    return false;
  }
  ensureHydrated();
  const overwrite = Boolean(options?.overwrite);

  const runtimeSnapshot = filesRuntimeSnapshots.get(fromScopeKey);
  if (runtimeSnapshot !== undefined) {
    if (overwrite || !filesRuntimeSnapshots.has(toScopeKey)) {
      filesRuntimeSnapshots.set(toScopeKey, runtimeSnapshot);
    }
    filesRuntimeSnapshots.delete(fromScopeKey);
  } else if (overwrite) {
    filesRuntimeSnapshots.delete(toScopeKey);
  }

  const fromState = scopesMap.get(fromScopeKey);
  if (!fromState) {
    if (overwrite && scopesMap.has(toScopeKey)) {
      scopesMap.delete(toScopeKey);
      preLayoutSnapshot?.scopes.delete(toScopeKey);
      cleanupScopeFilesStorage(toScopeKey);
      const evictedKeys = persistScopes();
      notifyScopes([toScopeKey, ...evictedKeys]);
      return true;
    }
    return false;
  }

  if (overwrite || !scopesMap.has(toScopeKey)) {
    scopesMap.set(toScopeKey, {
      ...cloneScopeState(fromState),
      updatedAt: Date.now(),
    });
  }
  scopesMap.delete(fromScopeKey);
  preLayoutSnapshot?.scopes.delete(fromScopeKey);
  cleanupScopeFilesStorage(fromScopeKey);
  const evictedKeys = persistScopes();
  notifyScopes([fromScopeKey, toScopeKey, ...evictedKeys]);
  return true;
}

export function getFilesRuntimeSnapshot<T>(scopeKey: DockScopeKey): T | null {
  return (filesRuntimeSnapshots.get(scopeKey) as T | undefined) ?? null;
}

export function setFilesRuntimeSnapshot<T>(scopeKey: DockScopeKey, snapshot: T): void {
  filesRuntimeSnapshots.set(scopeKey, snapshot);
}

export function deleteFilesRuntimeSnapshot(scopeKey: DockScopeKey): void {
  filesRuntimeSnapshots.delete(scopeKey);
}

export function setBottomDrawerVisibility(
  scopeKey: DockScopeKey,
  next: BottomDrawerVisibility | ((prev: BottomDrawerVisibility) => BottomDrawerVisibility)
): BottomDrawerVisibility {
  const current = getDockScopeState(scopeKey);
  const resolved = typeof next === 'function' ? next(current.bottomDrawerVisibility) : next;
  if (resolved !== 'open' && resolved !== 'peek-strip' && resolved !== 'closed') {
    return current.bottomDrawerVisibility;
  }
  if (current.bottomDrawerVisibility === resolved && scopesMap.has(scopeKey)) return resolved;
  commitScopeUpdate(scopeKey, (prev) => ({ ...prev, bottomDrawerVisibility: resolved }));
  return resolved;
}

export function setBottomDrawerHeight(scopeKey: DockScopeKey, heightPx: number): DockScopeState {
  const clamped = clampBottomDrawerHeight(heightPx);
  return commitScopeUpdate(scopeKey, (prev) =>
    prev.bottomDrawerHeightPx === clamped && scopesMap.has(scopeKey)
      ? null
      : { ...prev, bottomDrawerHeightPx: clamped }
  );
}

export function openBottomDrawerTab(
  scopeKey: DockScopeKey,
  tabOrPanelId: RightDockTab | string,
  options?: { activate?: boolean; openDrawer?: boolean }
): DockScopeState {
  return commitScopeUpdate(scopeKey, (prev) =>
    applyOpenBottomDrawerTab(prev, tabOrPanelId, options?.activate ?? true, options?.openDrawer ?? true)
  );
}

export function closeBottomDrawerTab(scopeKey: DockScopeKey, tabId: string): DockScopeState {
  return commitScopeUpdate(scopeKey, (prev) => applyCloseBottomDrawerTab(prev, tabId));
}

export function setBottomDrawerActiveTab(
  scopeKey: DockScopeKey,
  tabId: string | null,
  options?: { openDrawer?: boolean }
): DockScopeState {
  return commitScopeUpdate(scopeKey, (prev) => {
    if (tabId === null) {
      return prev.bottomDrawerTabs.length === 0 && prev.bottomDrawerActiveTabId !== null
        ? { ...prev, bottomDrawerActiveTabId: null }
        : null;
    }
    if (!prev.bottomDrawerTabs.some((t) => t.id === tabId)) return null;
    const nextVisibility = options?.openDrawer ? 'open' : prev.bottomDrawerVisibility;
    if (prev.bottomDrawerActiveTabId === tabId && prev.bottomDrawerVisibility === nextVisibility) return null;
    return { ...prev, bottomDrawerActiveTabId: tabId, bottomDrawerVisibility: nextVisibility };
  });
}

export function toggleBottomDrawerPeek(scopeKey: DockScopeKey): BottomDrawerVisibility {
  const current = getDockScopeState(scopeKey).bottomDrawerVisibility;
  return setBottomDrawerVisibility(scopeKey, current === 'peek-strip' ? 'open' : 'peek-strip');
}

export function setSideDockSplit(scopeKey: DockScopeKey, patch: Partial<SideDockSplitState>): DockScopeState {
  return commitScopeUpdate(scopeKey, (prev) => ({
    ...prev,
    sideDockSplit: sanitizeSideDockSplit({ ...prev.sideDockSplit, ...patch }, prev.tabs, prev.activeTabId),
  }));
}

export function toggleSideDockSplit(scopeKey: DockScopeKey): SideDockSplitState {
  return commitScopeUpdate(scopeKey, (prev) => ({
    ...prev,
    sideDockSplit: sanitizeSideDockSplit(
      { ...prev.sideDockSplit, enabled: !prev.sideDockSplit.enabled },
      prev.tabs,
      prev.activeTabId
    ),
  })).sideDockSplit;
}

export function setSideDockSplitRatio(scopeKey: DockScopeKey, ratioPct: number): DockScopeState {
  const clamped = clampSideDockSplitRatio(ratioPct);
  return commitScopeUpdate(scopeKey, (prev) =>
    prev.sideDockSplit.ratioPct === clamped && scopesMap.has(scopeKey)
      ? null
      : { ...prev, sideDockSplit: { ...prev.sideDockSplit, ratioPct: clamped } }
  );
}

export function setSideDockSecondaryTab(
  scopeKey: DockScopeKey,
  tabId: string | null,
  options?: { enableSplit?: boolean }
): DockScopeState {
  return commitScopeUpdate(scopeKey, (prev) => {
    if (tabId !== null && (tabId === prev.activeTabId || !prev.tabs.some((t) => t.id === tabId))) return null;
    const nextEnabled = options?.enableSplit ?? prev.sideDockSplit.enabled;
    if (prev.sideDockSplit.secondaryTabId === tabId && prev.sideDockSplit.enabled === nextEnabled) return null;
    return { ...prev, sideDockSplit: { ...prev.sideDockSplit, enabled: nextEnabled, secondaryTabId: tabId } };
  });
}

export function seedDockStateFromLayout(
  options: SeedDockStateFromLayoutOptions
): SeedDockStateFromLayoutResult {
  ensureHydrated();
  const layoutId = options.layoutId.trim();
  if (!layoutId || layoutId === 'default') {
    const restored = restorePreLayoutDockSnapshot(options.scopeKey);
    return { layoutId: 'default', seededScopes: [], restored: restored.restored };
  }
  const targets: DockScopeKey[] = options.scopeKey
    ? [options.scopeKey]
    : options.scopeKeys && options.scopeKeys.length > 0
      ? Array.from(new Set(options.scopeKeys))
      : Array.from(scopesMap.keys());
  if (!preLayoutSnapshot) preLayoutSnapshot = { activeLayoutId: layoutId, scopes: new Map() };
  else preLayoutSnapshot.activeLayoutId = layoutId;
  const now = Date.now();
  for (const key of targets) {
    if (!preLayoutSnapshot.scopes.has(key)) {
      const existing = scopesMap.get(key);
      preLayoutSnapshot.scopes.set(key, existing ? cloneScopeState(existing) : null);
    }
    const baseline = preLayoutSnapshot.scopes.get(key) ?? getDockScopeState(key);
    scopesMap.set(key, { ...computeSeededDockScopeState(baseline, options), updatedAt: now });
  }
  const evictedKeys = persistScopes(targets.includes('code') ? scopesMap.get('code') : undefined);
  notifyScopes(evictedKeys.length > 0 ? [...targets, ...evictedKeys] : targets);
  return { layoutId, seededScopes: targets, restored: false };
}

export function restorePreLayoutDockSnapshot(scopeKey?: DockScopeKey): RestorePreLayoutDockResult {
  ensureHydrated();
  if (!preLayoutSnapshot) return { restored: false, restoredScopes: [], layoutId: null };
  const layoutId = preLayoutSnapshot.activeLayoutId;
  const targets = scopeKey
    ? preLayoutSnapshot.scopes.has(scopeKey) ? [scopeKey] : []
    : Array.from(preLayoutSnapshot.scopes.keys());
  if (targets.length === 0) return { restored: false, restoredScopes: [], layoutId: null };
  for (const key of targets) {
    const saved = preLayoutSnapshot.scopes.get(key);
    if (saved === null) {
      if (key !== 'code') scopesMap.delete(key);
    } else if (saved) {
      scopesMap.set(key, cloneScopeState(saved));
    }
    preLayoutSnapshot.scopes.delete(key);
  }
  if (preLayoutSnapshot.scopes.size === 0) preLayoutSnapshot = null;
  const evictedKeys = persistScopes(targets.includes('code') ? scopesMap.get('code') : undefined);
  notifyScopes(evictedKeys.length > 0 ? [...targets, ...evictedKeys] : targets);
  return { restored: true, restoredScopes: targets, layoutId };
}

export function getPreLayoutDockSnapshotLayoutId(): string | null {
  ensureHydrated();
  return preLayoutSnapshot?.activeLayoutId ?? null;
}

export interface DockTerminalSessionMatch {
  scopeKey: DockScopeKey;
  threadId: string | null;
  region: 'right-dock' | 'bottom-drawer';
  tabId: string;
}

export function findDockTerminalScopeBySessionId(
  sessionId: string
): DockTerminalSessionMatch | null {
  const sid = typeof sessionId === 'string' ? sessionId.trim() : '';
  if (!sid) return null;
  ensureHydrated();
  for (const [scopeKey, state] of scopesMap.entries()) {
    const rightMatch = state.tabs.find(
      (t) => t.kind === 'terminal' && t.terminalSessionId === sid
    );
    if (rightMatch) {
      return {
        scopeKey,
        threadId: threadIdFromDockScopeKey(scopeKey),
        region: 'right-dock',
        tabId: rightMatch.id,
      };
    }
    const bottomMatch = state.bottomDrawerTabs.find(
      (t) => t.kind === 'terminal' && t.terminalSessionId === sid
    );
    if (bottomMatch) {
      return {
        scopeKey,
        threadId: threadIdFromDockScopeKey(scopeKey),
        region: 'bottom-drawer',
        tabId: bottomMatch.id,
      };
    }
  }
  return null;
}

export function focusDockTerminalSession(sessionId: string): DockTerminalSessionMatch | null {
  const match = findDockTerminalScopeBySessionId(sessionId);
  if (!match) return null;
  if (match.region === 'right-dock') {
    commitScopeUpdate(match.scopeKey, (prev) => ({
      ...prev,
      visible: true,
      activeTabId: match.tabId,
    }));
  } else {
    setBottomDrawerActiveTab(match.scopeKey, match.tabId, { openDrawer: true });
  }
  return match;
}

export function navigateToTerminalTarget(
  sessionId: string,
  workspaceId: string | null | undefined,
  handlers: {
    setSelectedWorkspaceId?: (id: string | null) => void;
    setThreadSurface?: (surface: 'thread' | 'agent') => void;
    setSelectedThreadId?: (id: string | null) => void;
    setWorkMode: (mode: 'chat' | 'agent' | 'code') => void;
  }
): void {
  if (workspaceId) {
    handlers.setSelectedWorkspaceId?.(workspaceId);
  }
  const match = focusDockTerminalSession(sessionId);
  if (match?.threadId) {
    handlers.setThreadSurface?.('thread');
    handlers.setSelectedThreadId?.(match.threadId);
    handlers.setWorkMode('chat');
    return;
  }
  handlers.setWorkMode('code');
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('kite:focus-terminal-session', {
        detail: { sessionId, workspaceId },
      })
    );
  }
}

export function resetDockScopeStoreForTest(): void {
  scopesMap.clear();
  filesRuntimeSnapshots.clear();
  preLayoutSnapshot = null;
  lastFingerprint = null;
  storageDirty = false;
  hydrated = false;
  notifyAll();
}
