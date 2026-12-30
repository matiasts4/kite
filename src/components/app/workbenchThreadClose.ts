import { isEphemeralDraftId } from '../../lib/ephemeralDraft';
import {
  disassociateThreadFromView,
  listAllTabs,
  normalizeThreadViewId,
  selectActiveTab,
  workbenchReducer,
  type WorkbenchAction,
  type WorkbenchState,
  type WorkbenchTab,
} from '../../lib/workbench';

const CLOSE_WORKBENCH_ACTION_TYPES = new Set<WorkbenchAction['type']>([
  'CLOSE_TAB',
  'CLOSE_OTHER_TABS',
  'CLOSE_TABS_TO_SIDE',
  'CLOSE_ALL_TABS_IN_GROUP',
  'CLOSE_GROUP',
]);

export function resolveWorkbenchTabThreadId(tab: WorkbenchTab): string | null {
  if (typeof tab.metadata?.threadId === 'string' && tab.metadata.threadId.trim()) {
    return tab.metadata.threadId.trim();
  }
  return tab.resourceKey.startsWith('thread:')
    ? tab.resourceKey.slice('thread:'.length).trim() || null
    : null;
}

export function isWorkbenchCloseAction(action: WorkbenchAction): boolean {
  return CLOSE_WORKBENCH_ACTION_TYPES.has(action.type);
}

export interface ClosedWorkbenchBrowserResult {
  closedLastBrowserTab: boolean;
  workspaceId: string | null;
}

/**
 * Detects whether a workbench close action removed the last remaining `browser` tab
 * in the current layout so native WebView2/Blood surfaces can be torn down immediately.
 */
export function detectClosedWorkbenchBrowserTab(
  prevState: WorkbenchState,
  action: WorkbenchAction,
): ClosedWorkbenchBrowserResult {
  const prevBrowsers = listAllTabs(prevState.layout).filter((t) => t.kind === 'browser');
  if (prevBrowsers.length === 0) {
    return { closedLastBrowserTab: false, workspaceId: null };
  }
  const nextState = workbenchReducer(prevState, action);
  const nextBrowsers = listAllTabs(nextState.layout).filter((t) => t.kind === 'browser');
  return {
    closedLastBrowserTab: nextBrowsers.length === 0,
    workspaceId: prevBrowsers[0]?.workspaceId ?? null,
  };
}

export interface AppliedWorkbenchCloseTransition {
  removedThreadIds: string[];
  clearPendingNewThreadAnchor: boolean;
  reboundScope: { previousScopeId: string; nextScopeId: string } | null;
  nextSelectedThreadId: string | null;
}

/**
 * Applies symmetric thread disassociation after a close action and resolves the
 * surviving selected thread immediately so closing an active non-anchor tab
 * never leaves `selectedThreadId` pointing at a detached scope.
 */
export function applyWorkbenchCloseTransition(params: {
  prevState: WorkbenchState;
  action: WorkbenchAction;
  currentSelectedThreadId: string | null;
  onSelectThreadBeforeDisassociate?: (threadId: string) => void;
}): AppliedWorkbenchCloseTransition {
  const { prevState, action, currentSelectedThreadId, onSelectThreadBeforeDisassociate } = params;
  const prevThreadIds = Array.from(
    new Set(
      listAllTabs(prevState.layout)
        .filter((t) => t.kind === 'thread')
        .map((t) => normalizeThreadViewId(resolveWorkbenchTabThreadId(t))),
    ),
  );
  const nextState = workbenchReducer(prevState, action);
  const nextThreadIds = Array.from(
    new Set(
      listAllTabs(nextState.layout)
        .filter((t) => t.kind === 'thread')
        .map((t) => normalizeThreadViewId(resolveWorkbenchTabThreadId(t))),
    ),
  );
  const removedThreadIds = prevThreadIds.filter((id) => !nextThreadIds.includes(id));

  if (removedThreadIds.length === 0) {
    return {
      removedThreadIds,
      clearPendingNewThreadAnchor: false,
      reboundScope: null,
      nextSelectedThreadId: null,
    };
  }

  const clearPendingNewThreadAnchor = removedThreadIds.some(
    (id) => id === 'none' || isEphemeralDraftId(id),
  );
  const currentSelectedKey = normalizeThreadViewId(currentSelectedThreadId);
  const selectedWasRemoved = removedThreadIds.includes(currentSelectedKey);
  const nextActiveTab = selectActiveTab(nextState);
  const nextActiveThreadId =
    nextActiveTab?.kind === 'thread'
      ? normalizeThreadViewId(resolveWorkbenchTabThreadId(nextActiveTab))
      : null;
  const fallbackSurvivingThreadId =
    (nextActiveThreadId && nextActiveThreadId !== 'none' && nextThreadIds.includes(nextActiveThreadId)
      ? nextActiveThreadId
      : nextThreadIds.find((id) => id !== 'none')) ?? null;

  // Notify parent before mutating association storage so selectedThreadId
  // never sits on the detached thread and flips storageWorkspaceId.
  if (selectedWasRemoved && fallbackSurvivingThreadId) {
    onSelectThreadBeforeDisassociate?.(fallbackSurvivingThreadId);
  }

  let reboundScope: { previousScopeId: string; nextScopeId: string } | null = null;
  let reboundNextAnchor: string | null = null;
  for (const closedId of removedThreadIds) {
    const res = disassociateThreadFromView(closedId, nextThreadIds);
    if (res.anchorChanged && res.nextScopeId) {
      reboundScope = { previousScopeId: res.previousScopeId, nextScopeId: res.nextScopeId };
      reboundNextAnchor = res.nextAnchor;
    }
  }

  const nextSelectedThreadId =
    reboundNextAnchor && reboundNextAnchor !== 'none'
      ? reboundNextAnchor
      : selectedWasRemoved
        ? fallbackSurvivingThreadId
        : null;

  return {
    removedThreadIds,
    clearPendingNewThreadAnchor,
    reboundScope,
    nextSelectedThreadId,
  };
}
