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

export interface WorkspaceSpaceItem {
  txId: string;
  slotId?: string | null;
  slotState?: 'warm' | 'leased' | 'dirty' | 'broken' | null;
  agentId: string;
  role?: string | null;
  intent: string;
  state: 'active' | 'verifying' | 'landing' | 'landed' | 'aborted' | 'stale';
  strategy: KiteSpaceStrategy;
  baseSha: string;
  targetRef: string;
  workspacePath?: string | null;
  linkedThreadId?: string | null;
  linkedThreadTitle?: string | null;
  linkedThreadStatus?: string | null;
  dirtyCount: number;
  topPaths: string[];
  publicDeltas: string[];
  claims: string[];
  overlapSeverity: 'none' | 'advisory' | 'conflict_likely';
  pathOverlaps: PeerPathOverlap[];
  contractOverlaps: PeerContractOverlap[];
  symbolConflicts: string[];
  needsAction: boolean;
  createdAt: number;
  updatedAt: number;
  heartbeatAt: number;
}

export interface WorkspaceSpacesSnapshot {
  ok: boolean;
  configuredBackend: WorkspaceBackendKind;
  activeBackend: WorkspaceBackendKind;
  envOverride?: WorkspaceBackendKind | null;
  workspacePath?: string | null;
  initialized: boolean;
  probe?: WorkspaceBackendProbe | null;
  poolStatus?: WorkspacePoolStatus | null;
  spaces: WorkspaceSpaceItem[];
  overlaps: PeerOverlapAlert[];
  probeError?: string | null;
}

export interface BeginWorkspaceSpaceResult {
  ok: boolean;
  space: {
    txId: string;
    slotId?: string | null;
    agentId: string;
    intent: string;
    workspacePath: string;
    reusedWarmSlot: boolean;
    hydratedDeps: string[];
    env: Record<string, string>;
  };
  threadId?: string | null;
  thread?: Record<string, unknown> | null;
  poolStatus?: WorkspacePoolStatus | null;
}

export interface LandWorkspaceSpaceResult {
  ok: boolean;
  conflict: boolean;
  error?: string | null;
  details?: Record<string, unknown> | null;
  landed?: {
    txId: string;
    landed: boolean;
    mode: string;
    targetRef: string;
    landedSha?: string | null;
    filesChanged: string[];
    slotRecycled: boolean;
    slotRemoved: boolean;
    summary: string;
  } | null;
  status?: WorkspaceBackendStatus | null;
}

export interface AbortWorkspaceSpaceResult {
  ok: boolean;
  dirtyBlocked: boolean;
  error?: string | null;
  aborted?: {
    txId: string;
    state: string;
    slotRecycled: boolean;
    slotRemoved: boolean;
  } | null;
  poolStatus?: WorkspacePoolStatus | null;
}

export interface WarmWorkspaceSlotsResult {
  ok: boolean;
  warmedCount: number;
  slots: WorkspaceSlotRecord[];
  poolStatus?: WorkspacePoolStatus | null;
  status?: WorkspaceBackendStatus | null;
}

export interface InspectWorkspaceSpaceResult {
  ok: boolean;
  inspect: {
    txId: string;
    agentId: string;
    kind: string;
    path?: string | null;
    totalLines?: number | null;
    truncated: boolean;
    content: string;
  };
}

export async function listWorkspaceSpaces(
  workspacePath?: string | null,
): Promise<WorkspaceSpacesSnapshot | null> {
  if (!isTauriEnvironment()) return null;
  const payload = workspacePath?.trim() ? { workspacePath: workspacePath.trim() } : {};
  const res = await invokeCommand<WorkspaceSpacesSnapshot | undefined>(
    'list_workspace_spaces',
    payload,
  );
  return res ?? null;
}

export async function beginWorkspaceSpace(params: {
  workspacePath?: string | null;
  workspaceId?: string | null;
  intent?: string;
  role?: string;
  mode?: 'chat' | 'terminal' | 'space';
  provider?: string;
  model?: string;
}): Promise<BeginWorkspaceSpaceResult | null> {
  if (!isTauriEnvironment()) return null;
  const payload: Record<string, unknown> = {};
  if (params.workspacePath?.trim()) payload.workspacePath = params.workspacePath.trim();
  if (params.workspaceId?.trim()) payload.workspaceId = params.workspaceId.trim();
  if (params.intent?.trim()) payload.intent = params.intent.trim();
  if (params.role?.trim()) payload.role = params.role.trim();
  if (params.mode) payload.mode = params.mode;
  if (params.provider?.trim()) payload.provider = params.provider.trim();
  if (params.model?.trim()) payload.model = params.model.trim();
  const res = await invokeCommand<BeginWorkspaceSpaceResult | undefined>(
    'begin_workspace_space',
    payload,
  );
  return res ?? null;
}

export async function landWorkspaceSpace(params: {
  txId: string;
  workspacePath?: string | null;
  mode?: 'apply-working-tree' | 'ref-commit';
  targetRef?: string;
  message?: string;
  keepSlot?: boolean;
}): Promise<LandWorkspaceSpaceResult | null> {
  if (!isTauriEnvironment()) return null;
  const payload: Record<string, unknown> = { txId: params.txId };
  if (params.workspacePath?.trim()) payload.workspacePath = params.workspacePath.trim();
  if (params.mode) payload.mode = params.mode;
  if (params.targetRef?.trim()) payload.targetRef = params.targetRef.trim();
  if (params.message?.trim()) payload.message = params.message.trim();
  if (typeof params.keepSlot === 'boolean') payload.keepSlot = params.keepSlot;
  const res = await invokeCommand<LandWorkspaceSpaceResult | undefined>(
    'land_workspace_space',
    payload,
  );
  return res ?? null;
}

export async function abortWorkspaceSpace(params: {
  txId: string;
  workspacePath?: string | null;
  discardDirty?: boolean;
}): Promise<AbortWorkspaceSpaceResult | null> {
  if (!isTauriEnvironment()) return null;
  const payload: Record<string, unknown> = {
    txId: params.txId,
    discardDirty: Boolean(params.discardDirty),
  };
  if (params.workspacePath?.trim()) payload.workspacePath = params.workspacePath.trim();
  const res = await invokeCommand<AbortWorkspaceSpaceResult | undefined>(
    'abort_workspace_space',
    payload,
  );
  return res ?? null;
}

export async function warmWorkspaceSlots(
  workspacePath?: string | null,
  count = 2,
): Promise<WarmWorkspaceSlotsResult | null> {
  if (!isTauriEnvironment()) return null;
  const payload: Record<string, unknown> = {
    count: Math.max(1, Math.min(4, Math.floor(count))),
  };
  if (workspacePath?.trim()) payload.workspacePath = workspacePath.trim();
  const res = await invokeCommand<WarmWorkspaceSlotsResult | undefined>(
    'warm_workspace_slots',
    payload,
  );
  return res ?? null;
}

export async function inspectWorkspaceSpaceDiff(params: {
  txId: string;
  workspacePath?: string | null;
  mode?: 'diff' | 'summary';
  maxBytes?: number;
}): Promise<InspectWorkspaceSpaceResult | null> {
  if (!isTauriEnvironment()) return null;
  const payload: Record<string, unknown> = {
    txId: params.txId,
    mode: params.mode ?? 'diff',
  };
  if (params.workspacePath?.trim()) payload.workspacePath = params.workspacePath.trim();
  if (typeof params.maxBytes === 'number' && Number.isFinite(params.maxBytes)) {
    payload.maxBytes = Math.max(1024, Math.min(65536, Math.floor(params.maxBytes)));
  }
  const res = await invokeCommand<InspectWorkspaceSpaceResult | undefined>(
    'inspect_workspace_space_diff',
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
