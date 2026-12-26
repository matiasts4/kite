import { useMemo } from 'react';
import { createWorkspaceGitService, type WorkspaceGitService } from '../files/gitTypes';
import { createRemoteWorkspaceGitService } from '../../../lib/remote/remoteGitService';
import type { DockHostTarget } from '../../../lib/remote/dockHostTarget';
import { remoteNodeStore } from '../../../lib/remote/remoteNodeStore';

export interface DiffsWorkspaceOption {
  id: string;
  name?: string;
  displayName?: string;
}

export interface DiffsHostContext {
  isRemoteHost: boolean;
  remoteHostLabel: string | null;
  remoteWorkspaceId: string | null;
  effectiveWorkspaces: DiffsWorkspaceOption[];
  gitService: WorkspaceGitService;
}

export function useDiffsHostContext(
  hostTarget: DockHostTarget | null | undefined,
  localWorkspaces: DiffsWorkspaceOption[]
): DiffsHostContext {
  const isRemoteHost = hostTarget?.kind === 'remote';
  const remoteNodeId = isRemoteHost ? hostTarget.nodeId : null;
  const remoteWorkspaceId = isRemoteHost ? hostTarget.remoteWorkspaceId : null;
  const remoteWorkspaceName = isRemoteHost ? hostTarget.remoteWorkspaceName : null;

  const effectiveWorkspaces = useMemo<DiffsWorkspaceOption[]>(() => {
    if (!remoteNodeId) return localWorkspaces;
    const entry = remoteNodeStore.getNodeEntry(remoteNodeId);
    const list: DiffsWorkspaceOption[] = (entry?.workspaces ?? []).map((ws) => ({
      id: ws.id,
      name: ws.name,
      displayName: ws.displayName || ws.name || ws.id,
    }));
    if (remoteWorkspaceId && !list.some((w) => w.id === remoteWorkspaceId)) {
      list.unshift({
        id: remoteWorkspaceId,
        name: remoteWorkspaceName || remoteWorkspaceId,
        displayName: remoteWorkspaceName || remoteWorkspaceId,
      });
    }
    return list;
  }, [remoteNodeId, remoteWorkspaceId, remoteWorkspaceName, localWorkspaces]);

  const gitService = useMemo<WorkspaceGitService>(
    () =>
      remoteNodeId
        ? createRemoteWorkspaceGitService(remoteNodeId)
        : createWorkspaceGitService(),
    [remoteNodeId]
  );

  return {
    isRemoteHost,
    remoteHostLabel: isRemoteHost ? hostTarget.nodeName : null,
    remoteWorkspaceId: remoteWorkspaceId ?? effectiveWorkspaces[0]?.id ?? null,
    effectiveWorkspaces,
    gitService,
  };
}
