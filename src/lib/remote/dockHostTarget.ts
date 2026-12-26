import type { RemoteNodeInfo } from '../ipc/remote';
import type { OpenRemoteWorkspaceDetail } from '../remoteNodeNav';
import { remoteNodeStore } from './remoteNodeStore';

export type DockHostTarget =
  | { kind: 'local' }
  | {
      kind: 'remote';
      nodeId: string;
      nodeName: string;
      hostOs?: string | null;
      remoteWorkspaceId: string | null;
      remoteWorkspaceName?: string | null;
    };

export const LOCAL_DOCK_HOST_TARGET: DockHostTarget = { kind: 'local' };

/**
 * Resolves the active execution host target for RightDock and BottomDrawer
 * from the currently open remote thread target (when any).
 */
export function resolveDockHostTarget(
  remoteTarget: OpenRemoteWorkspaceDetail | null | undefined,
  nodes: readonly RemoteNodeInfo[]
): DockHostTarget {
  const nodeId = remoteTarget?.nodeId?.trim();
  if (!nodeId) return LOCAL_DOCK_HOST_TARGET;

  const node = nodes.find((n) => n.id === nodeId) ?? null;
  const cachedEntry = remoteNodeStore.getNodeEntry(nodeId);
  const threadId = remoteTarget?.threadId?.trim();
  const threadWorkspaceId =
    (threadId ? cachedEntry?.threadDetails[threadId]?.detail?.workspaceId : null) ??
    (threadId ? cachedEntry?.threads.find((t) => t.id === threadId)?.workspaceId : null) ??
    null;
  const remoteWorkspaceId =
    remoteTarget?.workspaceId?.trim() ||
    threadWorkspaceId?.trim() ||
    cachedEntry?.workspaces?.[0]?.id?.trim() ||
    null;

  const matchedRemoteWs = remoteWorkspaceId
    ? cachedEntry?.workspaces.find((w) => w.id === remoteWorkspaceId) ?? null
    : null;

  return {
    kind: 'remote',
    nodeId,
    nodeName: node?.name?.trim() || nodeId,
    hostOs: cachedEntry?.hostProfile?.os ?? node?.hostProfile?.os ?? null,
    remoteWorkspaceId,
    remoteWorkspaceName:
      matchedRemoteWs?.displayName?.trim() ||
      matchedRemoteWs?.name?.trim() ||
      remoteWorkspaceId,
  };
}
