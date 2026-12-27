import { useEffect } from 'react';
import {
  ensureDockScopeTab,
  setSideDockSecondaryTab,
  updateDockScopeTabs,
  type DockScopeKey,
} from '../dock/dockScopeStore';
import {
  endSnapDrag,
  evaluateSnapTarget,
  getSnapDragState,
  updateSnapDragPointer,
  type SnapDragPayload,
  type SnapTargetResolution,
} from '../../lib/workbench/tabSnapDragStore';
import { findGroup, type WorkbenchAction, type WorkbenchLayoutNode, type WorkbenchTab } from '../../lib/workbench';

export const KITE_SNAP_TRANSFER_EVENT = 'kite:workbench:snap-transfer';

export interface CrossSurfaceTransferDetail {
  direction: 'to-center' | 'to-right-dock';
  payload: SnapDragPayload;
  target: SnapTargetResolution;
  sourceScopeKey?: DockScopeKey;
}

export function emitCrossSurfaceTransfer(detail: CrossSurfaceTransferDetail): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent<CrossSurfaceTransferDetail>(KITE_SNAP_TRANSFER_EVENT, { detail }));
}

export function isTransferableDockKind(kind: string): kind is 'terminal' | 'diffs' | 'mobile' {
  return kind === 'terminal' || kind === 'diffs' || kind === 'mobile';
}

export function isTransferableWorkbenchKind(kind: string): kind is 'terminal' | 'diffs' | 'mobile' {
  return kind === 'terminal' || kind === 'diffs' || kind === 'mobile';
}

/**
 * Removes a tab from a RightDock scope WITHOUT calling `releaseTerminal(...)`,
 * preserving the live PTY across cross-surface moves to Center Workbench.
 */
export function detachDockTabWithoutKill(scopeKey: DockScopeKey, tabId: string): void {
  updateDockScopeTabs(scopeKey, (prev, prevActiveId) => {
    const tabIndex = prev.findIndex((t) => t.id === tabId);
    if (tabIndex === -1) return { tabs: prev, activeTabId: prevActiveId };
    const next = prev.filter((t) => t.id !== tabId);
    let nextActiveId = prevActiveId;
    if (prevActiveId === tabId) {
      const fallbackIdx = Math.max(0, tabIndex - 1);
      const fallbackTab = next[fallbackIdx] || next[0];
      if (fallbackTab) nextActiveId = fallbackTab.id;
    }
    return { tabs: next, activeTabId: nextActiveId };
  });
}

function buildWorkbenchTabFromSnapPayload(
  payload: SnapDragPayload,
  fallbackWorkspaceId: string | null,
): WorkbenchTab | null {
  const wsId = payload.workspaceId ?? fallbackWorkspaceId ?? undefined;
  if (payload.kind === 'terminal') {
    const sessionId = payload.terminalSessionId?.trim() || payload.tabId?.replace(/^terminal:/, '').trim() || '';
    if (!sessionId) return null;
    const title = payload.title?.trim() || 'Terminal';
    return {
      id: `tab-terminal-${sessionId}`,
      kind: 'terminal',
      title,
      resourceKey: `terminal:${sessionId}`,
      workspaceId: wsId,
      iconKey: 'terminal',
      metadata: {
        sessionId,
        ...(payload.terminalEngine ? { shell: payload.terminalEngine } : {}),
      },
    };
  }
  if (payload.kind === 'diffs') {
    const staged = Boolean(payload.diffStaged);
    const scope = staged ? 'staged' : 'unstaged';
    const path = payload.diffPath?.trim() || '';
    return {
      id: path ? `tab-diff-${path}-${scope}` : `tab-diff-workspace-${scope}`,
      kind: 'diff',
      title: path ? `Diff: ${path.replace(/\\/g, '/').split('/').pop() || path}` : 'Git Diffs',
      subtitle: staged ? 'Staged' : 'Working tree',
      resourceKey: path ? `diff:${path}:${scope}` : `diff:workspace:${scope}`,
      workspaceId: wsId,
      iconKey: 'diff',
      metadata: { path, staged },
    };
  }
  if (payload.kind === 'mobile') {
    return {
      id: 'tab-mobile-emulator',
      kind: 'mobile',
      title: payload.title?.trim() || 'Mobile',
      resourceKey: 'mobile:emulator',
      workspaceId: wsId,
      iconKey: 'mobile',
    };
  }
  return null;
}

/**
 * Transfers a `terminal` or `diffs` tab from Center Workbench into RightDock,
 * honoring the locked policy matrix and optionally placing it into RightDock's
 * bottom vertical split pane without restarting any live PTY.
 */
export function transferWorkbenchTabToRightDock(params: {
  payload: SnapDragPayload;
  target: SnapTargetResolution;
  fallbackScopeKey: DockScopeKey;
  dispatch: (action: WorkbenchAction) => void;
}): boolean {
  const { payload, target, fallbackScopeKey, dispatch } = params;
  if (target.surface !== 'right-dock' || !isTransferableWorkbenchKind(payload.kind)) {
    return false;
  }
  if (!evaluateSnapTarget(payload, 'right-dock', target.zone).allowed) {
    return false;
  }

  const targetScope = (target.scopeKey || fallbackScopeKey) as DockScopeKey;
  const shouldSplitBottom = target.zone === 'dock-split-bottom';

  if (payload.kind === 'terminal') {
    const sessionId = payload.terminalSessionId?.trim();
    if (!sessionId) return false;
    const dockTabId = `terminal:${sessionId}`;
    ensureDockScopeTab(
      targetScope,
      {
        id: dockTabId,
        kind: 'terminal',
        title: payload.title?.trim() || 'Terminal',
        terminalSessionId: sessionId,
        terminalEngine: payload.terminalEngine || 'powershell',
      },
      { activate: !shouldSplitBottom, openDock: true },
    );
    if (shouldSplitBottom) {
      setSideDockSecondaryTab(targetScope, dockTabId, { enableSplit: true });
    }
  } else if (payload.kind === 'diffs') {
    ensureDockScopeTab(
      targetScope,
      { id: 'diffs', kind: 'diffs' },
      { activate: !shouldSplitBottom, openDock: true },
    );
    if (shouldSplitBottom) {
      setSideDockSecondaryTab(targetScope, 'diffs', { enableSplit: true });
    }
  } else if (payload.kind === 'mobile') {
    ensureDockScopeTab(
      targetScope,
      { id: 'mobile', kind: 'mobile' },
      { activate: !shouldSplitBottom, openDock: true },
    );
    if (shouldSplitBottom) {
      setSideDockSecondaryTab(targetScope, 'mobile', { enableSplit: true });
    }
  }

  if (payload.groupId && payload.tabId) {
    dispatch({ type: 'CLOSE_TAB', groupId: payload.groupId, tabId: payload.tabId });
  }
  return true;
}

/**
 * Transfers a `terminal` or `diffs` tab from RightDock into Center Workbench
 * (tab bar, center pane, or 50/50 split) while preserving live `terminalSessionId`
 * and detaching the dock tab without killing the PTY.
 */
export function transferDockTabToWorkbench(params: {
  payload: SnapDragPayload;
  target: SnapTargetResolution;
  sourceScopeKey: DockScopeKey;
  fallbackWorkspaceId: string | null;
  layout?: WorkbenchLayoutNode;
  dispatch: (action: WorkbenchAction) => void;
}): boolean {
  const { payload, target, sourceScopeKey, fallbackWorkspaceId, layout, dispatch } = params;
  if (target.surface !== 'center' || !isTransferableDockKind(payload.kind)) {
    return false;
  }
  if (!evaluateSnapTarget(payload, 'center', target.zone).allowed) {
    return false;
  }

  const nextTab = buildWorkbenchTabFromSnapPayload(payload, fallbackWorkspaceId);
  if (!nextTab) return false;

  const targetGroup = target.groupId && layout ? findGroup(layout, target.groupId) : undefined;
  const shouldSplit =
    (!targetGroup || targetGroup.tabs.length > 0) &&
    (target.zone === 'left' ||
      target.zone === 'right' ||
      target.zone === 'top' ||
      target.zone === 'bottom');

  if (shouldSplit) {
    const direction = target.zone === 'left' || target.zone === 'right' ? 'horizontal' : 'vertical';
    const position = target.zone === 'left' || target.zone === 'top' ? 'before' : 'after';
    dispatch({
      type: 'SPLIT_GROUP',
      groupId: target.groupId,
      direction,
      position,
      newTab: nextTab,
    });
  } else {
    dispatch({
      type: 'OPEN_TAB',
      groupId: target.groupId,
      tab: nextTab,
    });
  }

  if (payload.tabId) {
    detachDockTabWithoutKill(sourceScopeKey, payload.tabId);
  }
  return true;
}

export function buildThreadDropAction(params: {
  threadId: string;
  title: string;
  groupId: string;
  zone: 'left' | 'right' | 'top' | 'bottom' | 'center';
  workspaceId?: string;
}): WorkbenchAction {
  const { threadId, title, groupId, zone, workspaceId } = params;
  const tab: WorkbenchTab = {
    id: `tab-thread-${threadId}`,
    kind: 'thread',
    title,
    resourceKey: `thread:${threadId}`,
    workspaceId,
    iconKey: 'thread',
    metadata: { threadId },
  };
  if (zone === 'center') {
    return { type: 'OPEN_TAB', groupId, tab };
  }
  return {
    type: 'SPLIT_GROUP',
    groupId,
    direction: zone === 'left' || zone === 'right' ? 'horizontal' : 'vertical',
    position: zone === 'left' || zone === 'top' ? 'before' : 'after',
    newTab: tab,
  };
}

/**
 * Coordinates global HTML5 dragover/dragend preview tracking across Center Workbench
 * and RightDock and routes cross-surface transfer events without bloating AppWorkbenchAdapter.
 */
export function useCrossSurfaceSnapBridge(params: {
  enabled: boolean;
  fallbackScopeKey: DockScopeKey;
  fallbackWorkspaceId: string | null;
  layout?: WorkbenchLayoutNode;
  dispatch: (action: WorkbenchAction) => void;
  onDropThreadInGroup?: (
    threadId: string,
    groupId: string,
    zone: 'left' | 'right' | 'top' | 'bottom' | 'center',
  ) => void;
}): void {
  const { enabled, fallbackScopeKey, fallbackWorkspaceId, layout, dispatch, onDropThreadInGroup } = params;

  useEffect(() => {
    if (!enabled || typeof window === 'undefined' || typeof document === 'undefined') {
      return undefined;
    }

    const onDocumentDragOver = (event: DragEvent) => {
      if (!getSnapDragState().active) return;
      const target = updateSnapDragPointer(event.clientX, event.clientY);
      if (target?.allowed) {
        event.preventDefault();
        if (event.dataTransfer) {
          event.dataTransfer.dropEffect =
            getSnapDragState().payload?.sourceSurface === 'sidebar' ? 'copy' : 'move';
        }
      } else if (event.dataTransfer) {
        event.dataTransfer.dropEffect = 'none';
      }
    };

    const onDocumentDragEnd = () => {
      if (getSnapDragState().active) {
        endSnapDrag();
      }
    };

    const onTransfer = (event: Event) => {
      const detail = (event as CustomEvent<CrossSurfaceTransferDetail>).detail;
      if (!detail) return;
      if (detail.direction === 'to-right-dock') {
        transferWorkbenchTabToRightDock({
          payload: detail.payload,
          target: detail.target,
          fallbackScopeKey,
          dispatch,
        });
      } else if (detail.direction === 'to-center') {
        if (
          detail.payload.kind === 'thread' &&
          detail.payload.threadId &&
          detail.target.groupId &&
          onDropThreadInGroup
        ) {
          const zone =
            detail.target.zone === 'left' ||
            detail.target.zone === 'right' ||
            detail.target.zone === 'top' ||
            detail.target.zone === 'bottom'
              ? detail.target.zone
              : 'center';
          onDropThreadInGroup(detail.payload.threadId, detail.target.groupId, zone);
          return;
        }
        transferDockTabToWorkbench({
          payload: detail.payload,
          target: detail.target,
          sourceScopeKey: detail.sourceScopeKey ?? fallbackScopeKey,
          fallbackWorkspaceId,
          layout,
          dispatch,
        });
      }
    };

    document.addEventListener('dragover', onDocumentDragOver);
    document.addEventListener('dragend', onDocumentDragEnd);
    window.addEventListener(KITE_SNAP_TRANSFER_EVENT, onTransfer);
    return () => {
      document.removeEventListener('dragover', onDocumentDragOver);
      document.removeEventListener('dragend', onDocumentDragEnd);
      window.removeEventListener(KITE_SNAP_TRANSFER_EVENT, onTransfer);
    };
  }, [dispatch, enabled, fallbackScopeKey, fallbackWorkspaceId, layout, onDropThreadInGroup]);
}
