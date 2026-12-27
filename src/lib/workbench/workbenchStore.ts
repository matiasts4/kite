import {
  closeAllTabsInGroup, closeGroup, closeOtherTabs, closeTab, closeTabsToSide,
  createInitialLayout, deserializeWorkbenchState, equalizeSplits,
  findGroup, findTabLocation, focusTab, listAllGroups, listAllTabs, moveTabToZone,
  openOrFocusTab, promotePreviewTab, reorderTabInGroup, serializeWorkbenchState,
  setSplitRatio, splitGroup, togglePinTab,
} from './layoutTree';
import {
  WORKBENCH_SCHEMA_VERSION,
  type OpenOrFocusTabOptions, type ThreadTerminalHandoffInput, type WorkbenchDropZone,
  type WorkbenchGroupNode, type WorkbenchLayoutNode, type WorkbenchSplitDirection,
  type WorkbenchSplitPosition, type WorkbenchState, type WorkbenchTab, type WorkbenchTabKind,
} from './types';

export const WORKBENCH_STORAGE_KEY_PREFIX = 'kite.workbench.layout.v1';
export const WORKBENCH_INDEX_STORAGE_KEY = 'kite.workbench.layout.index.v1';
export const MAX_MEMORY_WORKBENCH_SCOPES = 64;
export const MAX_PERSISTED_WORKBENCH_SCOPES = 90;
const WORKBENCH_IDLE_FLUSH_TIMEOUT_MS = 150;

export type WorkbenchStorageLike = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export type WorkbenchTabPatch = Partial<
  Pick<WorkbenchTab, 'title' | 'subtitle' | 'iconKey' | 'isDirty' | 'isPreview' | 'metadata'>
>;

export type WorkbenchAction =
  | { type: 'OPEN_TAB'; tab: WorkbenchTab; groupId?: string; opts?: OpenOrFocusTabOptions }
  | { type: 'CLOSE_TAB'; groupId: string; tabId: string }
  | { type: 'CLOSE_OTHER_TABS'; groupId: string; tabId: string }
  | { type: 'CLOSE_TABS_TO_SIDE'; groupId: string; tabId: string; side: 'left' | 'right' }
  | { type: 'CLOSE_ALL_TABS_IN_GROUP'; groupId: string }
  | { type: 'FOCUS_TAB'; groupId: string; tabId: string }
  | { type: 'FOCUS_GROUP'; groupId: string }
  | {
      type: 'SPLIT_GROUP';
      groupId?: string;
      direction: WorkbenchSplitDirection;
      newTab?: WorkbenchTab;
      position?: WorkbenchSplitPosition;
      newGroupId?: string;
    }
  | { type: 'CLOSE_GROUP'; groupId: string }
  | {
      type: 'MOVE_TAB';
      fromGroupId: string;
      tabId: string;
      toGroupId: string;
      zone: WorkbenchDropZone;
    }
  | { type: 'REORDER_TAB'; groupId: string; fromIndex: number; toIndex: number }
  | { type: 'TOGGLE_PIN_TAB'; groupId: string; tabId: string }
  | { type: 'PROMOTE_PREVIEW_TAB'; groupId: string; tabId: string }
  | { type: 'UPDATE_TAB'; tabId: string; patch: WorkbenchTabPatch }
  | { type: 'SET_SPLIT_RATIO'; splitId: string; ratio: number }
  | { type: 'EQUALIZE_SPLITS' }
  | { type: 'TOGGLE_MAXIMIZE_GROUP'; groupId?: string }
  | { type: 'REBIND_SCOPE'; workspaceId?: string }
  | { type: 'REPLACE_STATE'; state: WorkbenchState }
  | { type: 'RESET_WORKBENCH'; initialTab?: WorkbenchTab };

export function getWorkbenchStorageKey(workspaceId?: string): string {
  const scope = workspaceId?.trim();
  return scope
    ? `${WORKBENCH_STORAGE_KEY_PREFIX}:${scope}`
    : `${WORKBENCH_STORAGE_KEY_PREFIX}:default`;
}

export function createWorkbenchState(
  initialTab?: WorkbenchTab,
  options?: { workspaceId?: string; groupId?: string }
): WorkbenchState {
  const layout = createInitialLayout(initialTab, { groupId: options?.groupId });
  const state: WorkbenchState = {
    schemaVersion: WORKBENCH_SCHEMA_VERSION,
    layout,
    activeGroupId: layout.id,
    maximizedGroupId: null,
    revision: 0,
  };
  if (options?.workspaceId?.trim()) {
    state.workspaceId = options.workspaceId.trim();
  }
  return state;
}

function resolveActiveGroupId(
  layout: WorkbenchLayoutNode,
  preferredId: string
): string {
  if (findGroup(layout, preferredId)) return preferredId;
  return listAllGroups(layout)[0].id;
}

function resolveMaximizedGroupId(
  layout: WorkbenchLayoutNode,
  candidateId: string | null
): string | null {
  if (!candidateId) return null;
  if (listAllGroups(layout).length <= 1) return null;
  return findGroup(layout, candidateId) ? candidateId : null;
}

function commitLayout(
  state: WorkbenchState,
  nextLayout: WorkbenchLayoutNode,
  nextActiveGroupId = state.activeGroupId,
  nextMaximizedGroupId = state.maximizedGroupId
): WorkbenchState {
  const resolvedActive = resolveActiveGroupId(nextLayout, nextActiveGroupId);
  const resolvedMaximized = resolveMaximizedGroupId(nextLayout, nextMaximizedGroupId);

  if (
    nextLayout === state.layout &&
    resolvedActive === state.activeGroupId &&
    resolvedMaximized === state.maximizedGroupId
  ) {
    return state;
  }

  return {
    ...state,
    layout: nextLayout,
    activeGroupId: resolvedActive,
    maximizedGroupId: resolvedMaximized,
    revision: state.revision + 1,
  };
}

function updateTabInTree(
  node: WorkbenchLayoutNode,
  tabId: string,
  patch: WorkbenchTabPatch
): WorkbenchLayoutNode {
  if (node.type === 'group') {
    const index = node.tabs.findIndex((item) => item.id === tabId);
    if (index === -1) return node;
    const current = node.tabs[index];
    const nextTab: WorkbenchTab = {
      ...current,
      ...patch,
      isPreview: current.isPinned ? false : patch.isPreview ?? current.isPreview,
    };
    return {
      ...node,
      tabs: node.tabs.map((item, idx) => (idx === index ? nextTab : item)),
    };
  }
  const nextFirst = updateTabInTree(node.first, tabId, patch);
  const nextSecond = updateTabInTree(node.second, tabId, patch);
  if (nextFirst === node.first && nextSecond === node.second) return node;
  return { ...node, first: nextFirst, second: nextSecond };
}

export function workbenchReducer(
  state: WorkbenchState,
  action: WorkbenchAction
): WorkbenchState {
  switch (action.type) {
    case 'OPEN_TAB': {
      const targetGroupId = action.groupId ?? state.activeGroupId;
      const result = openOrFocusTab(state.layout, targetGroupId, action.tab, action.opts);
      const shouldFocus = action.opts?.activate ?? true;
      return commitLayout(
        state,
        result.layout,
        shouldFocus ? result.groupId : state.activeGroupId
      );
    }

    case 'CLOSE_TAB': {
      const nextLayout = closeTab(state.layout, action.groupId, action.tabId);
      return commitLayout(state, nextLayout);
    }

    case 'CLOSE_OTHER_TABS': {
      const nextLayout = closeOtherTabs(state.layout, action.groupId, action.tabId);
      return commitLayout(state, nextLayout);
    }

    case 'CLOSE_TABS_TO_SIDE': {
      const nextLayout = closeTabsToSide(state.layout, action.groupId, action.tabId, action.side);
      return commitLayout(state, nextLayout);
    }

    case 'CLOSE_ALL_TABS_IN_GROUP': {
      const nextLayout = closeAllTabsInGroup(state.layout, action.groupId);
      return commitLayout(state, nextLayout);
    }

    case 'FOCUS_TAB': {
      const location = findTabLocation(state.layout, action.tabId);
      if (!location || location.group.id !== action.groupId) return state;
      const nextLayout = focusTab(state.layout, action.groupId, action.tabId);
      return commitLayout(state, nextLayout, action.groupId);
    }

    case 'FOCUS_GROUP': {
      if (!findGroup(state.layout, action.groupId)) return state;
      return commitLayout(state, state.layout, action.groupId);
    }

    case 'SPLIT_GROUP': {
      const targetGroupId = action.groupId ?? state.activeGroupId;
      const split = splitGroup(
        state.layout,
        targetGroupId,
        action.direction,
        action.newTab,
        action.position,
        action.newGroupId
      );
      if (!split) return state;
      return commitLayout(state, split.layout, split.newGroupId, null);
    }

    case 'CLOSE_GROUP': {
      const nextLayout = closeGroup(state.layout, action.groupId);
      return commitLayout(state, nextLayout);
    }

    case 'MOVE_TAB': {
      const moved = moveTabToZone(
        state.layout,
        action.fromGroupId,
        action.tabId,
        action.toGroupId,
        action.zone
      );
      if (!moved) return state;
      return commitLayout(state, moved.layout, moved.activeGroupId);
    }

    case 'REORDER_TAB': {
      const nextLayout = reorderTabInGroup(
        state.layout,
        action.groupId,
        action.fromIndex,
        action.toIndex
      );
      return commitLayout(state, nextLayout);
    }

    case 'TOGGLE_PIN_TAB': {
      const nextLayout = togglePinTab(state.layout, action.groupId, action.tabId);
      return commitLayout(state, nextLayout);
    }

    case 'PROMOTE_PREVIEW_TAB': {
      const nextLayout = promotePreviewTab(state.layout, action.groupId, action.tabId);
      return commitLayout(state, nextLayout);
    }

    case 'UPDATE_TAB': {
      const nextLayout = updateTabInTree(state.layout, action.tabId, action.patch);
      return commitLayout(state, nextLayout);
    }

    case 'SET_SPLIT_RATIO': {
      const nextLayout = setSplitRatio(state.layout, action.splitId, action.ratio);
      return commitLayout(state, nextLayout);
    }

    case 'EQUALIZE_SPLITS': {
      const nextLayout = equalizeSplits(state.layout);
      return commitLayout(state, nextLayout);
    }

    case 'TOGGLE_MAXIMIZE_GROUP': {
      const targetGroupId = action.groupId ?? state.activeGroupId;
      if (!findGroup(state.layout, targetGroupId)) return state;
      const nextMaximized =
        state.maximizedGroupId === targetGroupId ? null : targetGroupId;
      return commitLayout(state, state.layout, targetGroupId, nextMaximized);
    }

    case 'REBIND_SCOPE': {
      const nextWs = action.workspaceId?.trim() || undefined;
      if (state.workspaceId === nextWs) return state;
      const next: WorkbenchState = { ...state, revision: state.revision + 1 };
      if (nextWs) {
        next.workspaceId = nextWs;
      } else {
        delete next.workspaceId;
      }
      return next;
    }

    case 'REPLACE_STATE': {
      return {
        ...action.state,
        activeGroupId: resolveActiveGroupId(
          action.state.layout,
          action.state.activeGroupId
        ),
        maximizedGroupId: resolveMaximizedGroupId(
          action.state.layout,
          action.state.maximizedGroupId
        ),
      };
    }

    case 'RESET_WORKBENCH': {
      const fresh = createWorkbenchState(action.initialTab, {
        workspaceId: state.workspaceId,
      });
      return { ...fresh, revision: state.revision + 1 };
    }
  }
}

function getDefaultStorage(): WorkbenchStorageLike | null {
  try {
    return typeof globalThis.localStorage !== 'undefined'
      ? globalThis.localStorage
      : null;
  } catch {
    return null;
  }
}

function normalizeScopeId(workspaceId?: string): string {
  const scope = workspaceId?.trim();
  return scope || 'default';
}

function isThreadScopeId(scopeId: string): boolean {
  return scopeId.startsWith('thread:');
}

/**
 * Returns true when the workbench state is a trivial unsplit single-tab
 * thread view (default layout). For `thread:*` scopes we omit persisting this
 * state and remove any stale persisted key if collapsed back to default.
 */
export function isDefaultSingleThreadLayout(state: WorkbenchState): boolean {
  if (state.maximizedGroupId !== null) return false;
  if (state.layout.type !== 'group') return false;
  if (state.layout.tabs.length > 1) return false;
  if (state.layout.tabs.length === 0) return true;
  const tab = state.layout.tabs[0];
  return tab.kind === 'thread' && !tab.isPinned && !tab.isDirty;
}

const memoryCache = new Map<string, WorkbenchState>();
const dirtyScopes = new Set<string>();
let persistedIndexCache: string[] | null = null;
let lastFlushedStoragePresent = false;
let pendingIdleFlushId: number | null = null;
let pendingIdleFlushKind: 'idle' | 'timeout' | null = null;
let lifecycleListenersRegistered = false;

function isUsingDefaultStorage(targetStorage: WorkbenchStorageLike | null): boolean {
  if (!targetStorage) return false;
  const def = getDefaultStorage();
  return def !== null && targetStorage === def;
}

function getDefaultStorageLength(): number | null {
  try {
    if (typeof globalThis.localStorage === 'undefined') return null;
    return globalThis.localStorage.length;
  } catch {
    return null;
  }
}

function syncExternalStorageClear(): void {
  if (!lastFlushedStoragePresent) return;
  const len = getDefaultStorageLength();
  if (len === 0) {
    memoryCache.clear();
    dirtyScopes.clear();
    persistedIndexCache = null;
    lastFlushedStoragePresent = false;
    cancelScheduledFlush();
  }
}

function cancelScheduledFlush(): void {
  if (pendingIdleFlushId === null || pendingIdleFlushKind === null) return;
  if (typeof window !== 'undefined') {
    if (pendingIdleFlushKind === 'idle' && typeof window.cancelIdleCallback === 'function') {
      window.cancelIdleCallback(pendingIdleFlushId);
    } else {
      window.clearTimeout(pendingIdleFlushId);
    }
  }
  pendingIdleFlushId = null;
  pendingIdleFlushKind = null;
}

function readPersistedIndex(storage: WorkbenchStorageLike): string[] {
  if (isUsingDefaultStorage(storage) && persistedIndexCache !== null) {
    return persistedIndexCache;
  }
  let parsed: string[] = [];
  try {
    const raw = storage.getItem(WORKBENCH_INDEX_STORAGE_KEY);
    if (raw) {
      const value = JSON.parse(raw);
      if (Array.isArray(value)) {
        parsed = value.filter((item): item is string => typeof item === 'string' && item.trim().length > 0);
      }
    }
  } catch {
    parsed = [];
  }
  if (isUsingDefaultStorage(storage)) {
    persistedIndexCache = parsed;
  }
  return parsed;
}

function writePersistedIndex(storage: WorkbenchStorageLike, index: string[]): void {
  if (isUsingDefaultStorage(storage)) {
    persistedIndexCache = index;
  }
  try {
    if (index.length === 0) {
      storage.removeItem(WORKBENCH_INDEX_STORAGE_KEY);
    } else {
      storage.setItem(WORKBENCH_INDEX_STORAGE_KEY, JSON.stringify(index));
    }
  } catch {
    // Ignore storage quota or blocked storage errors.
  }
}

function removeScopeFromPersistedIndex(storage: WorkbenchStorageLike, scopeId: string): boolean {
  if (!isThreadScopeId(scopeId)) return false;
  const index = readPersistedIndex(storage);
  const pos = index.indexOf(scopeId);
  if (pos === -1) return false;
  const next = [...index.slice(0, pos), ...index.slice(pos + 1)];
  writePersistedIndex(storage, next);
  return true;
}

function recordAndEvictPersistedScope(storage: WorkbenchStorageLike, scopeId: string): void {
  if (!isThreadScopeId(scopeId)) return;
  const current = readPersistedIndex(storage);
  const next = current.filter((item) => item !== scopeId);
  next.push(scopeId);
  while (next.length > MAX_PERSISTED_WORKBENCH_SCOPES) {
    const evicted = next.shift();
    if (!evicted) break;
    try {
      storage.removeItem(getWorkbenchStorageKey(evicted));
    } catch {
      // Ignore storage errors during eviction.
    }
    if (isUsingDefaultStorage(storage) && !dirtyScopes.has(evicted)) {
      memoryCache.delete(evicted);
    }
  }
  writePersistedIndex(storage, next);
}

function persistSingleScopeToStorage(
  scopeId: string,
  state: WorkbenchState,
  storage: WorkbenchStorageLike,
): boolean {
  try {
    if (isThreadScopeId(scopeId) && isDefaultSingleThreadLayout(state)) {
      storage.removeItem(getWorkbenchStorageKey(scopeId));
      removeScopeFromPersistedIndex(storage, scopeId);
      return true;
    }
    storage.setItem(
      getWorkbenchStorageKey(scopeId),
      serializeWorkbenchState(state),
    );
    recordAndEvictPersistedScope(storage, scopeId);
    if (isUsingDefaultStorage(storage)) {
      lastFlushedStoragePresent = true;
    }
    return true;
  } catch {
    return false;
  }
}

function touchMemoryLru(scopeId: string, state: WorkbenchState): void {
  if (memoryCache.has(scopeId)) {
    memoryCache.delete(scopeId);
  }
  memoryCache.set(scopeId, state);
  while (memoryCache.size > MAX_MEMORY_WORKBENCH_SCOPES) {
    const oldestKey = memoryCache.keys().next().value;
    if (oldestKey === undefined) break;
    const oldestState = memoryCache.get(oldestKey);
    memoryCache.delete(oldestKey);
    if (dirtyScopes.has(oldestKey)) {
      dirtyScopes.delete(oldestKey);
      const def = getDefaultStorage();
      if (def && oldestState) {
        persistSingleScopeToStorage(oldestKey, oldestState, def);
      }
    }
  }
}

function ensureLifecycleListeners(): void {
  if (lifecycleListenersRegistered || typeof window === 'undefined') return;
  lifecycleListenersRegistered = true;
  const onFlush = () => {
    flushWorkbenchPersistenceNow();
  };
  window.addEventListener('pagehide', onFlush);
  window.addEventListener('beforeunload', onFlush);
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') {
        flushWorkbenchPersistenceNow();
      }
    });
  }
}

function scheduleIdleFlush(): void {
  if (pendingIdleFlushId !== null || typeof window === 'undefined') return;
  ensureLifecycleListeners();
  const run = () => {
    pendingIdleFlushId = null;
    pendingIdleFlushKind = null;
    flushWorkbenchPersistenceNow();
  };
  if (typeof window.requestIdleCallback === 'function') {
    pendingIdleFlushKind = 'idle';
    pendingIdleFlushId = window.requestIdleCallback(run, {
      timeout: WORKBENCH_IDLE_FLUSH_TIMEOUT_MS,
    });
  } else {
    pendingIdleFlushKind = 'timeout';
    pendingIdleFlushId = window.setTimeout(run, WORKBENCH_IDLE_FLUSH_TIMEOUT_MS);
  }
}

/** Synchronously flushes all dirty in-memory workbench scopes to localStorage. */
export function flushWorkbenchPersistenceNow(
  storage?: WorkbenchStorageLike | null,
): number {
  cancelScheduledFlush();
  const targetStorage = storage === undefined ? getDefaultStorage() : storage;
  if (!targetStorage || dirtyScopes.size === 0) return 0;
  let flushed = 0;
  const toFlush = Array.from(dirtyScopes);
  dirtyScopes.clear();
  for (const scopeId of toFlush) {
    const cached = memoryCache.get(scopeId);
    if (!cached) continue;
    if (persistSingleScopeToStorage(scopeId, cached, targetStorage)) {
      flushed += 1;
    }
  }
  return flushed;
}

/** Clears module-level workbench caches and cancels pending idle flushes (for tests). */
export function resetWorkbenchMemoryCacheForTest(): void {
  cancelScheduledFlush();
  memoryCache.clear();
  dirtyScopes.clear();
  persistedIndexCache = null;
  lastFlushedStoragePresent = false;
}

export function loadWorkbenchState(
  storage?: WorkbenchStorageLike | null,
  workspaceId?: string,
  fallbackTab?: WorkbenchTab
): WorkbenchState {
  const scopeId = normalizeScopeId(workspaceId);
  const targetStorage = storage === undefined ? getDefaultStorage() : storage;
  const useCache = isUsingDefaultStorage(targetStorage);

  if (useCache) {
    syncExternalStorageClear();
    const cached = memoryCache.get(scopeId);
    if (cached) {
      touchMemoryLru(scopeId, cached);
      return cached;
    }
  }

  if (targetStorage) {
    try {
      const raw = targetStorage.getItem(getWorkbenchStorageKey(workspaceId));
      if (raw) {
        const parsed = deserializeWorkbenchState(raw);
        if (parsed) {
          const resolved =
            workspaceId && !parsed.workspaceId
              ? { ...parsed, workspaceId }
              : parsed;
          if (useCache) {
            touchMemoryLru(scopeId, resolved);
            lastFlushedStoragePresent = true;
          }
          return resolved;
        }
      }
    } catch {
      // Fall through to a fresh default state if storage is unavailable or corrupted.
    }
  }

  const fresh = createWorkbenchState(fallbackTab, { workspaceId });
  if (useCache) {
    touchMemoryLru(scopeId, fresh);
  }
  return fresh;
}

export function saveWorkbenchState(
  state: WorkbenchState,
  storage?: WorkbenchStorageLike | null
): boolean {
  const targetStorage = storage === undefined ? getDefaultStorage() : storage;
  if (!targetStorage) return false;
  const scopeId = normalizeScopeId(state.workspaceId);

  if (isUsingDefaultStorage(targetStorage)) {
    syncExternalStorageClear();
    touchMemoryLru(scopeId, state);
    dirtyScopes.add(scopeId);
    scheduleIdleFlush();
    return true;
  }

  return persistSingleScopeToStorage(scopeId, state, targetStorage);
}

export function clearWorkbenchState(
  workspaceId?: string,
  storage?: WorkbenchStorageLike | null
): boolean {
  const targetStorage = storage === undefined ? getDefaultStorage() : storage;
  if (!targetStorage) return false;
  const scopeId = normalizeScopeId(workspaceId);
  if (isUsingDefaultStorage(targetStorage)) {
    memoryCache.delete(scopeId);
    dirtyScopes.delete(scopeId);
  }
  try {
    targetStorage.removeItem(getWorkbenchStorageKey(workspaceId));
    removeScopeFromPersistedIndex(targetStorage, scopeId);
    if (isUsingDefaultStorage(targetStorage) && getDefaultStorageLength() === 0) {
      lastFlushedStoragePresent = false;
    }
    return true;
  } catch {
    return false;
  }
}

export function selectActiveGroup(state: WorkbenchState): WorkbenchGroupNode | null {
  return findGroup(state.layout, state.activeGroupId) ?? listAllGroups(state.layout)[0] ?? null;
}

export function selectActiveTab(state: WorkbenchState): WorkbenchTab | null {
  const group = selectActiveGroup(state);
  if (!group || !group.activeTabId) return null;
  return group.tabs.find((item) => item.id === group.activeTabId) ?? null;
}

/**
 * Returns every unique mounted `resourceKey` across the entire workbench tree
 * so the retained portal host can park ConPTY terminals, threads, and browser
 * views off-screen instead of unmounting them on tab switch or split changes.
 */
export function selectAllMountedResourceKeys(state: WorkbenchState): string[] {
  const seen = new Set<string>();
  const keys: string[] = [];
  for (const tab of listAllTabs(state.layout)) {
    if (tab.resourceKey && !seen.has(tab.resourceKey)) {
      seen.add(tab.resourceKey);
      keys.push(tab.resourceKey);
    }
  }
  return keys;
}

export function selectMountedResourceKeysByKind(
  state: WorkbenchState,
  kind: WorkbenchTabKind
): string[] {
  const seen = new Set<string>();
  const keys: string[] = [];
  for (const tab of listAllTabs(state.layout)) {
    if (tab.kind === kind && tab.resourceKey && !seen.has(tab.resourceKey)) {
      seen.add(tab.resourceKey);
      keys.push(tab.resourceKey);
    }
  }
  return keys;
}

export function selectGroupCount(state: WorkbenchState): number {
  return listAllGroups(state.layout).length;
}

export function selectIsGroupEmpty(state: WorkbenchState, groupId: string): boolean {
  const group = findGroup(state.layout, groupId);
  return group ? group.tabs.length === 0 : true;
}

export function createThreadTerminalHandoffTab(
  input: ThreadTerminalHandoffInput
): WorkbenchTab {
  const sourceKind: 'thread' | 'terminal' =
    input.targetKind === 'terminal' ? 'thread' : 'terminal';
  const targetId = input.targetResourceId?.trim() || input.sourceId;
  const resourceKey = `${input.targetKind}:${targetId}`;
  const tabId = input.tabId?.trim() || `tab-${input.targetKind}-${targetId}`;
  const baseTitle = input.sourceTitle.trim() || (sourceKind === 'thread' ? 'Thread' : 'Terminal');
  const title =
    input.targetKind === 'terminal'
      ? `${baseTitle} Terminal`
      : `${baseTitle} Thread`;

  const metadata: Record<string, unknown> = {
    ...(input.metadata ?? {}),
    handoffFromKind: sourceKind,
    handoffFromId: input.sourceId,
  };
  if (input.cwd) metadata.cwd = input.cwd;
  if (input.engine) metadata.engine = input.engine;

  const tab: WorkbenchTab = {
    id: tabId,
    kind: input.targetKind,
    title,
    resourceKey,
    iconKey: input.targetKind,
    metadata,
  };
  if (input.workspaceId) tab.workspaceId = input.workspaceId;
  if (input.subtitle) tab.subtitle = input.subtitle;
  return tab;
}
