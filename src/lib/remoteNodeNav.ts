/**
 * Lightweight navigation event bus for Kite's full-stage Remote Node Workspace view.
 * Allows Sidebar pills, Settings cards, and notifications to open or close a remote
 * node execution session without prop-drilling through App.
 */
export const OPEN_REMOTE_WORKSPACE_EVENT = 'kite:open-remote-workspace';
export const CLOSE_REMOTE_WORKSPACE_EVENT = 'kite:close-remote-workspace';

export type RemoteWorkspaceTab = 'overview' | 'thread' | 'approvals' | 'changes' | 'terminal';

export type RemoteWorkspaceViewMode = 'inline-thread' | 'node-ops';

export interface OpenRemoteWorkspaceDetail {
  nodeId: string;
  workspaceId?: string;
  threadId?: string;
  tab?: RemoteWorkspaceTab;
  mode?: RemoteWorkspaceViewMode;
}

const REMOTE_WORKSPACE_HINT_KEY = 'kite.remoteWorkspaceNavHint.v1';

/**
 * Resolves the effective view mode for a remote workspace navigation payload.
 */
export function resolveRemoteWorkspaceMode(
  detail: OpenRemoteWorkspaceDetail
): RemoteWorkspaceViewMode {
  if (detail.mode) return detail.mode;
  if (detail.tab && detail.tab !== 'thread') return 'node-ops';
  return detail.threadId ? 'inline-thread' : 'node-ops';
}

/**
 * Opens the full-stage Remote Node Workspace view focused on the given node and optional target.
 */
export function openRemoteWorkspace(detail: OpenRemoteWorkspaceDetail): void {
  try {
    sessionStorage.setItem(REMOTE_WORKSPACE_HINT_KEY, JSON.stringify(detail));
  } catch (err) {
    console.warn('[remoteNodeNav] Could not persist navigation hint in sessionStorage:', err);
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent<OpenRemoteWorkspaceDetail>(OPEN_REMOTE_WORKSPACE_EVENT, { detail })
    );
  }
}

/**
 * Opens a remote thread directly inside the main inline thread stage.
 */
export function openRemoteThread(detail: {
  nodeId: string;
  workspaceId?: string;
  threadId: string;
  tab?: RemoteWorkspaceTab;
}): void {
  openRemoteWorkspace({
    ...detail,
    mode: 'inline-thread',
    tab: detail.tab ?? 'thread',
  });
}

/**
 * Closes the full-stage Remote Node Workspace view and returns to the local workspace.
 */
export function closeRemoteWorkspace(): void {
  try {
    sessionStorage.removeItem(REMOTE_WORKSPACE_HINT_KEY);
  } catch (err) {
    console.warn('[remoteNodeNav] Could not clear navigation hint from sessionStorage:', err);
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(CLOSE_REMOTE_WORKSPACE_EVENT));
  }
}

/**
 * Reads and clears any pending Remote Node Workspace navigation hint stored in sessionStorage.
 */
export function consumeRemoteWorkspaceHint(): OpenRemoteWorkspaceDetail | null {
  try {
    const raw = sessionStorage.getItem(REMOTE_WORKSPACE_HINT_KEY);
    if (!raw) return null;
    sessionStorage.removeItem(REMOTE_WORKSPACE_HINT_KEY);
    const parsed = JSON.parse(raw) as Partial<OpenRemoteWorkspaceDetail>;
    if (
      parsed &&
      typeof parsed === 'object' &&
      typeof parsed.nodeId === 'string' &&
      parsed.nodeId.trim().length > 0
    ) {
      return parsed as OpenRemoteWorkspaceDetail;
    }
    return null;
  } catch (err) {
    console.warn('[remoteNodeNav] Could not consume navigation hint from sessionStorage:', err);
    return null;
  }
}
