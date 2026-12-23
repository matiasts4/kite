import { invokeCommand, isTauriEnvironment } from './core';

export type WorkspaceBackendKind = 'native_git' | 'kite_space';

export type KiteSpaceStrategy =
  | 'cow-reflink'
  | 'overlayfs'
  | 'warm-pool'
  | 'plain-worktree';

export interface WorkspaceBackendProbe {
  repoRoot: string;
  gitCommonDir: string;
  stateDir: string;
  os: string;
  filesystem: string;
  gitVersion: string;
  recommendedStrategy: KiteSpaceStrategy;
  availableStrategies: KiteSpaceStrategy[];
  packageManagers: string[];
  sharedCargoTargetDir?: string | null;
  warmSlots: number;
  activeTransactions: number;
}

export interface WorkspaceSlotRecord {
  slotId: string;
  path: string;
  strategy: KiteSpaceStrategy;
  state: 'warm' | 'leased' | 'dirty' | 'broken';
  baseSha?: string | null;
  depFingerprint?: string | null;
  sparseHash?: string | null;
  lastUsedAt: number;
}

export interface WorkspacePoolStatus {
  warm: number;
  leased: number;
  dirty: number;
  broken: number;
  slots: WorkspaceSlotRecord[];
}

export interface WorkspaceBackendStatus {
  ok: boolean;
  configuredBackend: WorkspaceBackendKind;
  activeBackend: WorkspaceBackendKind;
  envOverride?: WorkspaceBackendKind | null;
  workspacePath?: string | null;
  initialized: boolean;
  probe?: WorkspaceBackendProbe | null;
  poolStatus?: WorkspacePoolStatus | null;
  probeError?: string | null;
}

export interface WorkspacePoolPruneOutcome {
  ok: boolean;
  prune: {
    staleTransactionsMarked: number;
    slotsRemoved: number;
    slotsRecycled: number;
  };
  status: WorkspaceBackendStatus;
}

export interface PeerRadarEntry {
  txId: string;
  agentId: string;
  role?: string | null;
  intent: string;
  state: 'active' | 'verifying' | 'landing' | 'landed' | 'aborted' | 'stale';
  claims: string[];
  touchedCount: number;
  topPaths: string[];
  publicDeltas: string[];
  overlapWarning: boolean;
}

export interface PeerPathOverlap {
  path: string;
  peerTxId: string;
  peerAgentId: string;
  source: string;
}

export interface PeerContractOverlap {
  target: string;
  peerTxId: string;
  peerAgentId: string;
  reason: string;
}

export interface PeerOverlapAlert {
  txId: string;
  agentId: string;
  severity: 'none' | 'advisory' | 'conflict_likely';
  pathOverlaps: PeerPathOverlap[];
  contractOverlaps: PeerContractOverlap[];
  baseDrift: string[];
  symbolConflicts: string[];
}

export interface WorkspacePeerRadarSnapshot {
  ok: boolean;
  configuredBackend: WorkspaceBackendKind;
  activeBackend: WorkspaceBackendKind;
  repoRoot?: string | null;
  initialized: boolean;
  probe?: WorkspaceBackendProbe | null;
  latestSeq: number;
  estimatedTokens: number;
  truncated: boolean;
  compactText: string;
  peers: PeerRadarEntry[];
  overlaps: PeerOverlapAlert[];
  error?: string | null;
}

export async function getWorkspaceBackendStatus(
  workspacePath?: string | null,
): Promise<WorkspaceBackendStatus | null> {
  if (!isTauriEnvironment()) return null;
  const payload = workspacePath?.trim() ? { workspacePath: workspacePath.trim() } : {};
  const res = await invokeCommand<WorkspaceBackendStatus | undefined>(
    'get_workspace_backend_status',
    payload,
  );
  return res ?? null;
}

export async function setWorkspaceBackend(
  backend: WorkspaceBackendKind,
  workspacePath?: string | null,
): Promise<WorkspaceBackendStatus | null> {
  if (!isTauriEnvironment()) return null;
  const payload: Record<string, unknown> = { backend };
  if (workspacePath?.trim()) {
    payload.workspacePath = workspacePath.trim();
  }
  const res = await invokeCommand<WorkspaceBackendStatus | undefined>(
    'set_workspace_backend',
    payload,
  );
  return res ?? null;
}

export async function pruneWorkspaceSlots(
  workspacePath?: string | null,
  staleSecs?: number,
): Promise<WorkspacePoolPruneOutcome | null> {
  if (!isTauriEnvironment()) return null;
  const payload: Record<string, unknown> = {};
  if (workspacePath?.trim()) payload.workspacePath = workspacePath.trim();
  if (typeof staleSecs === 'number' && Number.isFinite(staleSecs)) {
    payload.staleSecs = Math.max(0, Math.floor(staleSecs));
  }
  const res = await invokeCommand<WorkspacePoolPruneOutcome | undefined>(
    'prune_workspace_slots',
    payload,
  );
  return res ?? null;
}

export async function getWorkspacePeerRadar(params: {
  workspacePath?: string | null;
  threadId?: string | null;
  excludeTx?: string | null;
  sinceSeq?: number;
  maxTokens?: number;
}): Promise<WorkspacePeerRadarSnapshot | null> {
  if (!isTauriEnvironment()) return null;
  const payload: Record<string, unknown> = {};
  if (params.workspacePath?.trim()) payload.workspacePath = params.workspacePath.trim();
  if (params.threadId?.trim()) payload.threadId = params.threadId.trim();
  if (params.excludeTx?.trim()) payload.excludeTx = params.excludeTx.trim();
  if (typeof params.sinceSeq === 'number') payload.sinceSeq = params.sinceSeq;
  if (typeof params.maxTokens === 'number') payload.maxTokens = params.maxTokens;
  const res = await invokeCommand<WorkspacePeerRadarSnapshot | undefined>(
    'get_workspace_peer_radar',
    payload,
  );
  return res ?? null;
}
