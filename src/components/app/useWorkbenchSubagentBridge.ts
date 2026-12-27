import React, { Suspense, lazy, useCallback, type Dispatch, type MutableRefObject } from 'react';
import { ErrorBoundary } from '../ui/ErrorBoundary';
import {
  findTabLocation,
  type WorkbenchAction,
  type WorkbenchState,
} from '../../lib/workbench';
import type { WorkbenchSurfaceRenderer } from '../workbench/WorkbenchHost';

const SubagentWorkbenchSurface = lazy(() =>
  import('../views/chat/subagents/SubagentWorkbenchSurface').then((m) => ({
    default: m.SubagentWorkbenchSurface,
  })),
);

export interface UseWorkbenchSubagentBridgeOptions {
  dispatch: Dispatch<WorkbenchAction>;
  stateRef: MutableRefObject<WorkbenchState>;
  selectedWorkspaceId: string | null;
  fallback: React.ReactNode;
}

export interface UseWorkbenchSubagentBridgeResult {
  renderSubagent: WorkbenchSurfaceRenderer;
}

/**
 * Provides the lazy Center Workbench renderer for individual subagent companion tabs.
 */
export function useWorkbenchSubagentBridge({
  dispatch,
  stateRef,
  selectedWorkspaceId,
  fallback,
}: UseWorkbenchSubagentBridgeOptions): UseWorkbenchSubagentBridgeResult {
  const closeTab = useCallback(
    (tabId: string) => {
      const loc = findTabLocation(stateRef.current.layout, tabId);
      if (loc) dispatch({ type: 'CLOSE_TAB', groupId: loc.group.id, tabId });
    },
    [dispatch, stateRef],
  );

  const renderSubagent = useCallback<WorkbenchSurfaceRenderer>(
    (tab) => {
      const tid = typeof tab.metadata?.threadId === 'string' ? tab.metadata.threadId : '';
      const subId = typeof tab.metadata?.subagentId === 'string' ? tab.metadata.subagentId : '';
      const childTid =
        typeof tab.metadata?.childThreadId === 'string' ? tab.metadata.childThreadId : null;
      const role = typeof tab.metadata?.role === 'string' ? tab.metadata.role : tab.title;
      return React.createElement(ErrorBoundary, {
        name: 'WorkbenchSubagent',
        children: React.createElement(
          Suspense,
          { fallback },
          React.createElement(SubagentWorkbenchSurface, {
            workspaceId: tab.workspaceId ?? selectedWorkspaceId,
            threadId: tid,
            subagentId: subId,
            childThreadId: childTid,
            initialRole: role,
            onSelectSubagent: (
              nextId: string,
              nextRole?: string | null,
              nextChildTid?: string | null,
            ) => {
              dispatch({
                type: 'UPDATE_TAB',
                tabId: tab.id,
                patch: {
                  title: nextRole?.trim() || 'Subagent',
                  metadata: {
                    ...(tab.metadata ?? {}),
                    threadId: tid,
                    subagentId: nextId,
                    ...(nextChildTid ? { childThreadId: nextChildTid } : {}),
                    ...(nextRole ? { role: nextRole } : {}),
                  },
                },
              });
            },
            onClose: () => closeTab(tab.id),
          }),
        ),
      });
    },
    [closeTab, dispatch, fallback, selectedWorkspaceId],
  );

  return { renderSubagent };
}
