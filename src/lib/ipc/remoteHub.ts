import { callRemoteNodeRpc } from './remote';

export interface SharedNodeEntry {
  id: string;
  name: string;
  baseUrl: string;
  hostOs?: string | null;
  roleHint?: string | null;
  updatedAtMs: number;
  removed?: boolean;
}

export interface HubStatusResult {
  isHub: boolean;
  revision: number;
  hostOs: string;
  canHostHub: boolean;
  promotedAtMs?: number | null;
  hostMovedTo?: string | null;
  sharedNodeCount: number;
  checkedInPeerCount?: number;
}

export interface HubRoleState {
  isHub: boolean;
  revision: number;
  promotedAtMs?: number | null;
  hostMovedTo?: string | null;
  nodes: SharedNodeEntry[];
}

export interface HubNodeDigest {
  nodeId: string;
  name: string;
  baseUrl: string;
  candidateUrls?: string[];
  hostOs?: string | null;
  reachable: boolean;
  lastSeenUnixMs?: number | null;
  liveRunCount: number;
  pendingApprovalCount: number;
  errorCount: number;
  workspaceCount: number;
  threads: Array<Record<string, unknown>>;
  approvals: Array<Record<string, unknown>>;
}

export interface HubSnapshotResult {
  generatedAtUnixMs: number;
  totalNodes: number;
  reachableNodes: number;
  totalLiveRuns: number;
  totalPendingApprovals: number;
  totalErrors: number;
  totalWorkspaces: number;
  nodes: HubNodeDigest[];
}

/** Fetches the current Hub role status and capability for a remote node (`hub.status`). */
export async function remoteHubStatus(nodeId: string): Promise<HubStatusResult> {
  return callRemoteNodeRpc<HubStatusResult>(nodeId, 'hub.status');
}

/** Promotes a Linux or macOS remote node to act as the always-on Hub (`hub.promote`). */
export async function remoteHubPromote(
  nodeId: string,
  nodes?: SharedNodeEntry[]
): Promise<HubRoleState> {
  return callRemoteNodeRpc<HubRoleState>(nodeId, 'hub.promote', {
    ...(nodes ? { nodes } : {}),
  });
}

/** Steps a Hub node down to standard node mode (`hub.step_down`). */
export async function remoteHubStepDown(
  nodeId: string,
  movedTo?: string
): Promise<HubRoleState> {
  const trimmed = movedTo?.trim();
  return callRemoteNodeRpc<HubRoleState>(nodeId, 'hub.step_down', {
    ...(trimmed ? { hostMovedTo: trimmed } : {}),
  });
}

/** Fetches the aggregated multi-node Hub snapshot (`hub.snapshot`). */
export async function remoteHubSnapshot(nodeId: string): Promise<HubSnapshotResult> {
  return callRemoteNodeRpc<HubSnapshotResult>(nodeId, 'hub.snapshot');
}
