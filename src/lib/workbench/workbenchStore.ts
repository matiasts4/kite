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

export function loadWorkbenchState(
  storage?: WorkbenchStorageLike | null,
  workspaceId?: string,
  fallbackTab?: WorkbenchTab
): WorkbenchState {
  const targetStorage = storage === undefined ? getDefaultStorage() : storage;
  if (targetStorage) {
    try {
      const raw = targetStorage.getItem(getWorkbenchStorageKey(workspaceId));
      if (raw) {
        const parsed = deserializeWorkbenchState(raw);
        if (parsed) {
          return workspaceId && !parsed.workspaceId
            ? { ...parsed, workspaceId }
            : parsed;
        }
      }
    } catch {
      // Fall through to a fresh default state if storage is unavailable or corrupted.
    }
  }
  return createWorkbenchState(fallbackTab, { workspaceId });
}

export function saveWorkbenchState(
  state: WorkbenchState,
  storage?: WorkbenchStorageLike | null
): boolean {
  const targetStorage = storage === undefined ? getDefaultStorage() : storage;
  if (!targetStorage) return false;
  try {
    targetStorage.setItem(
      getWorkbenchStorageKey(state.workspaceId),
      serializeWorkbenchState(state)
    );
    return true;
  } catch {
    return false;
  }
}

export function clearWorkbenchState(
  workspaceId?: string,
  storage?: WorkbenchStorageLike | null
): boolean {
  const targetStorage = storage === undefined ? getDefaultStorage() : storage;
  if (!targetStorage) return false;
  try {
    targetStorage.removeItem(getWorkbenchStorageKey(workspaceId));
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
