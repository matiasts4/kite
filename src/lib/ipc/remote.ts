import { listen } from '@tauri-apps/api/event';
import { invokeFlatCommand, isTauriEnvironment } from './core';
import type { ActionReceipt } from '../operator/contract';
import type { DraftTaskProposal } from '../operator/voice/voiceSessionStore';

export type RemoteBindMode = 'lan' | 'loopback';
export type RemoteTailscaleMode = 'off' | 'serve' | 'funnel';
export type RemoteRelayState = 'disabled' | 'disconnected' | 'connecting' | 'connected' | 'error';
export interface RemoteRelayStatus {
  state: RemoteRelayState; hubNodeId: string | null; hubNodeName: string | null; hubBaseUrl: string | null;
  peerNodeId: string | null; publicRelayUrl: string | null; activeStreams: number; lastError: string | null;
}
export type RemoteDevicePlatform = 'android' | 'ios' | 'web';
export interface RemoteTailscaleStatus {
  installed: boolean; cliPath?: string | null; backendState: string; running: boolean;
  ipv4?: string | null; dnsName?: string | null; magicDnsSuffix?: string | null;
  funnelCapable: boolean; configuredMode: RemoteTailscaleMode; activeMode: RemoteTailscaleMode;
  httpsUrl?: string | null; directIpUrl?: string | null; approvalUrl?: string | null; lastError?: string | null;
}

export interface RemotePairedDevice {
  id: string;
  name: string;
  platform: RemoteDevicePlatform | string;
  createdAtUnixMs: number;
  lastSeenUnixMs: number;
  connected?: boolean;
  scopes?: string[];
}

export interface MobileUpdateStatus {
  available: boolean;
  feedDir: string;
  versionName: string | null;
  versionCode: number | null;
  filename: string | null;
  sha256: string | null;
  sizeBytes: number | null;
  releaseNotes: string | null;
  publishedAtUnixMs: number | null;
  downloadPath: string;
}

export interface RemoteGatewayStatus {
  enabled: boolean;
  running?: boolean;
  port: number;
  bindMode: RemoteBindMode;
  autoStart: boolean;
  publicUrl?: string | null;
  tailscaleMode?: RemoteTailscaleMode;
  protocol?: string;
  hostName?: string;
  primaryHost?: string;
  candidateHosts?: string[];
  candidateUrls?: string[];
  connectedClients: number;
  deviceCount?: number;
  pairingActive?: boolean;
  lastError?: string | null;
  mobileUpdate?: MobileUpdateStatus;
  tailscale?: RemoteTailscaleStatus;
  relay?: RemoteRelayStatus | null;
}

export interface ConfigureRemoteGatewayOptions {
  enabled?: boolean;
  port?: number;
  bindMode?: RemoteBindMode;
  autoStart?: boolean;
  publicUrl?: string;
  tailscaleMode?: RemoteTailscaleMode;
}

export interface RemotePairingSession {
  uri: string;
  code: string;
  secret: string;
  hostName: string;
  primaryHost: string;
  hosts: string[];
  port: number;
  candidateUrls?: string[];
  expiresAtUnixMs: number;
  ttlSecs?: number;
}

export interface RemoteArgosTurnReplySuccess {
  ok: true;
  turnId: string;
  transcript: string;
  reply: string;
  receipts: ActionReceipt[];
  proposal: DraftTaskProposal | null;
  strategy: string;
  durationMs: number;
  overallSuccess?: boolean;
  providerId?: string;
  model?: string;
}

export interface RemoteArgosTurnReplyError {
  ok: false;
  error: string;
  turnId?: string;
  transcript?: string;
  reply?: string;
  receipts?: ActionReceipt[];
  proposal?: null;
  strategy?: string;
  durationMs?: number;
}

export type RemoteArgosTurnReplyPayload =
  | RemoteArgosTurnReplySuccess
  | RemoteArgosTurnReplyError;

export type RemoteNodeStatus =
  | 'disconnected'
  | 'connecting'
  | 'connected'
  | 'reconnecting'
  | 'error';

export interface HostProfile {
  os: string;
  arch: string;
  defaultShell: string;
  guiCapable: boolean;
  toolchains: string[];
  providers: string[];
  mcpServers: string[];
  hostName: string;
  appVersion: string;
  detectedAtUnixMs: number;
  automationsEnabled?: boolean;
}

export interface PortCompatibilityReport {
  sourceOs: string;
  targetOs: string;
  crossOs: boolean;
  compatible: boolean;
  sourceShell: string;
  targetShell: string;
  pathMapping?: string | null;
  shellTranslationHints: string[];
  missingToolchains: string[];
  deferredChecks: string[];
  warnings: string[];
  manifestXml: string;
}

export interface RemoteTransferProvenance {
  originNodeId?: string | null;
  originThreadId?: string | null;
  originHostName?: string | null;
  originOs?: string | null;
  targetOs?: string | null;
  portedAtUnixMs?: number | null;
  worktreeBranch?: string | null;
  dirtyPatchApplied?: boolean;
  portMode?: 'auto' | 'raw' | string;
  portReport?: PortCompatibilityReport | null;
}

export interface RemoteThreadTransferResult {
  ok: boolean;
  sourceThreadId: string;
  nodeId: string;
  nodeName?: string | null;
  remoteThreadId: string;
  address: string;
  workspaceId: string;
  worktreeBranch?: string | null;
  dirtyPatchApplied: boolean;
  portReport: PortCompatibilityReport;
}

export interface RemoteThreadPullBackResult {
  ok: boolean;
  localThreadId: string;
  workspaceId: string;
  worktreeBranch?: string | null;
  worktreePath?: string | null;
  dirtyPatchApplied: boolean;
  portReport: PortCompatibilityReport;
}

export interface RemotePreviewServer {
  url: string;
  host: string;
  port: number;
  source: string;
  frameworkHint?: string | null;
  titleHint?: string | null;
  reachable: boolean;
  nodeId?: string | null;
  nodeName?: string | null;
  proxyUrl?: string | null;
  branch?: string | null;
  routeName?: string | null;
}

export interface NodeReceiptSummary {
  nodeId: string;
  runCount: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  costUsd: number;
  totalWallMs: number;
}

export interface EventReplayPage {
  events: Array<
    | RemoteNodeEventEnvelope
    | {
        event?: string;
        seq?: number | null;
        ts?: number | null;
        nodeId?: string;
        threadId?: string | null;
        payload?: Record<string, unknown>;
        [key: string]: unknown;
      }
  >;
  latestSeq: number;
  oldestAvailableSeq?: number | null;
  resyncRequired: boolean;
  truncated: boolean;
}

export interface RemoteTerminalStartResult {
  terminalId: string;
  sessionId?: string;
  ok?: boolean;
  shell?: string;
  cwd?: string;
  cols: number;
  rows: number;
}

export interface RemoteNodeInfo {
  id: string;
  name: string;
  baseUrl: string;
  deviceId: string | null;
  hostName: string | null;
  protocol: string | null;
  appVersion: string | null;
  status: RemoteNodeStatus;
  latencyMs: number | null;
  lastConnectedAtUnixMs: number | null;
  lastError: string | null;
  hasToken: boolean;
  autoConnect?: boolean;
  workspaceCount?: number | null;
  agentCount?: number | null;
  liveRunCount?: number | null;
  pendingApprovalCount?: number | null;
  lastSyncedAtUnixMs?: number | null;
  estopActive?: boolean;
  estopPending?: boolean;
  hostProfile?: HostProfile | null;
  pendingOutboxCount?: number;
  allowAutomations?: boolean;
  supportsMemorySync?: boolean;
}

export type RemoteConfigSyncDirection = 'push' | 'pull' | 'merge';

export interface ConfigSyncCounts {
  agentsAdded: number;
  agentsUpdated: number;
  playbooksAdded: number;
  playbooksUpdated: number;
  campaignsAdded: number;
  campaignsUpdated: number;
  preferencesUpdated: number;
}

export interface RemoteNodeConfigSyncResult {
  nodeId: string;
  direction: RemoteConfigSyncDirection;
  dryRun: boolean;
  syncedAtUnixMs: number;
  localApplied: ConfigSyncCounts | null;
  remoteApplied: ConfigSyncCounts | null;
  skippedSensitiveCount: number;
  warnings: string[];
}

export interface RemoteWorkspaceGitFetchResult {
  ok: boolean;
  workspaceId: string;
  fetched: boolean;
  branch: string;
  headSha: string;
  dirty: boolean;
  ahead: number;
  behind: number;
  output?: string;
}

export interface RemoteWorkspaceGitPullResult {
  ok: boolean;
  workspaceId: string;
  status: 'updated' | 'up_to_date' | string;
  updated: boolean;
  branch: string;
  beforeSha: string;
  afterSha: string;
  dirty: boolean;
  ahead: number;
  behind: number;
  output?: string;
}

export type RemoteNodeUpdateAction = 'status' | 'pull_and_check';

export interface RemoteNodeUpdateResult {
  ok: boolean;
  action: RemoteNodeUpdateAction | string;
  appVersion: string;
  branch: string;
  headSha: string;
  beforeSha?: string;
  updated?: boolean;
  dirty: boolean;
  ahead: number;
  behind: number;
  updateAvailable?: boolean;
  pullStatus: 'up_to_date' | 'behind_upstream' | 'dirty_working_tree' | 'pulled_ff_only' | string;
  rebuildRequired?: boolean;
  fetchError?: string | null;
}

export interface RemoteNodeBootstrapResult {
  node: RemoteNodeInfo;
  latencyMs: number;
  hostName: string | null;
  appVersion: string | null;
  protocol: string | null;
  workspaceCount: number;
  agentCount: number;
  liveRunCount: number;
  pendingApprovalCount: number;
  workspaces: Array<{ id?: string; name?: string; path?: string }>;
  agents: Array<{ id?: string; name?: string; role?: string }>;
  liveRuns: Array<{ threadId?: string; title?: string; status?: string }>;
  hostProfile?: HostProfile | null;
  pendingOutboxCount?: number;
  allowAutomations?: boolean;
  supportsMemorySync?: boolean;
}

export interface AddRemoteNodeInput {
  name: string;
  baseUrl: string;
  deviceToken: string;
}

export interface PairRemoteNodeInput {
  name?: string;
  pairingUri?: string;
  baseUrl?: string;
  code?: string;
  secret?: string;
}

/**
 * Fetches the current configuration and live runtime state of the remote gateway.
 */
export async function getRemoteGatewayStatus(): Promise<RemoteGatewayStatus> {
  return invokeFlatCommand<RemoteGatewayStatus>('remote_gateway_status');
}

/**
 * Updates and persists remote gateway settings (enabled state, port, bind mode, auto-start).
 */
export async function configureRemoteGateway(
  opts: ConfigureRemoteGatewayOptions
): Promise<RemoteGatewayStatus> {
  return invokeFlatCommand<RemoteGatewayStatus>('remote_gateway_configure', {
    enabled: opts.enabled,
    port: opts.port,
    bindMode: opts.bindMode,
    autoStart: opts.autoStart,
    publicUrl: opts.publicUrl,
    tailscaleMode: opts.tailscaleMode,
  });
}

/**
 * Probes Tailscale CLI availability, node IP/MagicDNS identity, and Serve/Funnel state.
 */
export async function getRemoteTailscaleStatus(
  refresh = false
): Promise<RemoteTailscaleStatus> {
  return invokeFlatCommand<RemoteTailscaleStatus>('remote_gateway_tailscale_status', {
    refresh,
  });
}

/**
 * Configures and applies the requested Tailscale access mode ('off' | 'serve' | 'funnel').
 */
export async function configureRemoteTailscale(
  mode: RemoteTailscaleMode
): Promise<RemoteGatewayStatus> {
  return invokeFlatCommand<RemoteGatewayStatus>('remote_gateway_configure_tailscale', {
    mode,
  });
}

/**
 * Creates a short-lived single-use pairing session with QR URI, 6-digit code, and candidate URLs.
 */
export async function createRemotePairing(): Promise<RemotePairingSession> {
  return invokeFlatCommand<RemotePairingSession>('remote_gateway_create_pairing');
}

/**
 * Lists all paired remote devices authorized to access this desktop gateway.
 */
export async function listRemoteDevices(): Promise<RemotePairedDevice[]> {
  return invokeFlatCommand<RemotePairedDevice[]>('remote_gateway_list_devices');
}

/**
 * Revokes a paired device and disconnects any active WebSocket sessions for that device.
 */
export async function revokeRemoteDevice(deviceId: string): Promise<RemotePairedDevice[]> {
  const trimmed = deviceId.trim();
  if (!trimmed) {
    throw new Error('[IPC] revokeRemoteDevice requires a non-empty deviceId.');
  }
  return invokeFlatCommand<RemotePairedDevice[]>('remote_gateway_revoke_device', {
    deviceId: trimmed,
  });
}

/**
 * Sends the Argos voice-mode turn outcome back to the pending remote RPC request.
 */
export async function replyRemoteArgosTurn(
  requestId: string,
  payload: RemoteArgosTurnReplyPayload
): Promise<void> {
  const trimmed = requestId.trim();
  if (!trimmed) {
    throw new Error('[IPC] replyRemoteArgosTurn requires a non-empty requestId.');
  }
  return invokeFlatCommand<void>('remote_argos_turn_reply', {
    requestId: trimmed,
    payload,
  });
}

/**
 * Mirrors the active Desktop UI locale ('es' | 'en') to the Rust remote gateway state.
 */
export async function setRemoteAppLocale(locale: 'es' | 'en'): Promise<string> {
  return invokeFlatCommand<string>('remote_set_app_locale', { locale });
}

/**
 * Publishes a proactive Argos voice event to connected remote clients (`voice.proactive_event`).
 */
export async function publishRemoteProactiveEvent(
  payload: Record<string, unknown>
): Promise<boolean> {
  return invokeFlatCommand<boolean>('remote_publish_proactive_event', { payload });
}

/**
 * Sends the Desktop proactive-resolve outcome back to the pending remote RPC request.
 */
export async function replyRemoteProactiveResolve(
  requestId: string,
  payload: Record<string, unknown>
): Promise<boolean> {
  const trimmed = requestId.trim();
  if (!trimmed) {
    throw new Error('[IPC] replyRemoteProactiveResolve requires a non-empty requestId.');
  }
  return invokeFlatCommand<boolean>('remote_proactive_resolve_reply', {
    requestId: trimmed,
    payload,
  });
}

function requireNonEmptyNodeId(nodeId: string, fnName: string): string {
  const trimmed = nodeId.trim();
  if (!trimmed) {
    throw new Error(`[IPC] ${fnName} requires a non-empty nodeId.`);
  }
  return trimmed;
}

/**
 * Lists all saved Bring-Your-Own (BYO) remote nodes configured on this desktop client.
 */
export async function listRemoteNodes(): Promise<RemoteNodeInfo[]> {
  return invokeFlatCommand<RemoteNodeInfo[]>('remote_node_list');
}

/**
 * Adds a BYO remote node profile using a user-supplied base URL and device token.
 */
export async function addRemoteNode(input: AddRemoteNodeInput): Promise<RemoteNodeInfo> {
  return invokeFlatCommand<RemoteNodeInfo>('remote_node_add', {
    name: input.name,
    baseUrl: input.baseUrl,
    deviceToken: input.deviceToken,
  });
}

/**
 * Pairs this desktop client with a BYO remote node using a pairing URI or code + secret.
 */
export async function pairRemoteNode(input: PairRemoteNodeInput): Promise<RemoteNodeInfo> {
  return invokeFlatCommand<RemoteNodeInfo>('remote_node_pair', {
    name: input.name,
    pairingUri: input.pairingUri,
    baseUrl: input.baseUrl,
    code: input.code,
    secret: input.secret,
  });
}

/**
 * Connects to a saved BYO remote node, verifies session health, and fetches its bootstrap summary.
 */
export async function connectRemoteNode(nodeId: string): Promise<RemoteNodeBootstrapResult> {
  return invokeFlatCommand<RemoteNodeBootstrapResult>('remote_node_connect', {
    nodeId: requireNonEmptyNodeId(nodeId, 'connectRemoteNode'),
  });
}

/**
 * Marks a saved BYO remote node as disconnected.
 */
export async function disconnectRemoteNode(nodeId: string): Promise<RemoteNodeInfo> {
  return invokeFlatCommand<RemoteNodeInfo>('remote_node_disconnect', {
    nodeId: requireNonEmptyNodeId(nodeId, 'disconnectRemoteNode'),
  });
}

/**
 * Removes a saved BYO remote node profile and returns the updated node list.
 */
export async function removeRemoteNode(nodeId: string): Promise<RemoteNodeInfo[]> {
  return invokeFlatCommand<RemoteNodeInfo[]>('remote_node_remove', {
    nodeId: requireNonEmptyNodeId(nodeId, 'removeRemoteNode'),
  });
}

/**
 * Fetches live workspace, agent, run, and approval counts from a connected remote node.
 */
export async function bootstrapRemoteNode(nodeId: string): Promise<RemoteNodeBootstrapResult> {
  return invokeFlatCommand<RemoteNodeBootstrapResult>('remote_node_bootstrap', {
    nodeId: requireNonEmptyNodeId(nodeId, 'bootstrapRemoteNode'),
  });
}

export const REMOTE_NODES_CHANGED_EVENT = 'remote:nodes-changed';
export const REMOTE_NODE_EVENT = 'remote:node-event';
export const REMOTE_CONTEXT_MIRROR_UPDATED_EVENT = 'remote:context-mirror-updated';
export const REMOTE_MEMORY_SYNC_UPDATED_EVENT = 'remote:memory-sync-updated';

export interface RemoteMemorySyncCursorDto {
  peerId: string;
  direction: 'push' | 'pull' | string;
  lastSeq: number;
  lastSyncedAt: number;
  lastError: string | null;
}

export interface RemoteMemoryEndpointSnippetDto {
  endpointUrl: string;
  restBaseUrl: string;
  transport: string;
  authHeader: string;
  mcpConfigJson: string;
}

export interface RemoteMemorySyncNodeSummaryDto {
  nodeId: string;
  name: string;
  status: RemoteNodeStatus | string;
  supportsMemorySync: boolean;
  remoteEndpointSnippet?: RemoteMemoryEndpointSnippetDto | null;
}

export interface BidirectionalMemorySyncReportDto {
  nodeId: string;
  localNodeId: string;
  remoteNodeId: string | null;
  supported: boolean;
  pulledObservations: number;
  pulledUpdatedObservations: number;
  pulledConflicts: number;
  pulledRelations: number;
  pulledSessions: number;
  pulledPrompts: number;
  pushedObservations: number;
  pushedUpdatedObservations: number;
  pushedConflicts: number;
  pushedRelations: number;
  pushedSessions: number;
  pushedPrompts: number;
  pullPages: number;
  pushPages: number;
  lastPulledSeq: number;
  lastPushedSeq: number;
  syncedAtUnixSecs: number;
  status: string;
  error: string | null;
}

export interface RemoteMemorySyncStatusDto {
  nodeId: string;
  currentSeq: number;
  cursors: RemoteMemorySyncCursorDto[];
  pendingOutboundDeltas: number;
  unresolvedConflicts: number;
  lastSyncAt: number | null;
  lastStatus: string;
  lastError: string | null;
  supportsMemorySync: boolean;
  remoteEndpointSnippet?: RemoteMemoryEndpointSnippetDto | null;
  peerId?: string;
  connected?: boolean;
  remote?: Record<string, unknown> | null;
  nodes?: RemoteMemorySyncNodeSummaryDto[];
  lastReport?: BidirectionalMemorySyncReportDto | null;
}

export interface ContextMirrorSyncStatus {
  nodeId: string;
  synced: boolean;
  checksum: string | null;
  syncedAtUnixMs: number | null;
  sourceHostName: string | null;
  sourceOs: string | null;
  workstreamCount: number;
  repoCount: number;
  projectMemoryCount: number;
  pendingRemoteProposalsCount: number;
  syncedAgentCount?: number;
  skippedNoOp: boolean;
  drainedProposalsCount: number;
}

export type RemoteRepoFreshnessStatus =
  | 'up_to_date'
  | 'behind'
  | 'branch_mismatch'
  | 'dirty'
  | 'diverged'
  | 'unmatched';

export interface RemoteRepoFreshness {
  nodeId: string;
  workspaceId: string;
  workspaceName: string;
  matchedLocalWorkspaceName: string | null;
  gitRemote: string | null;
  remoteBranch: string;
  remoteHeadSha: string;
  remoteDirtyCount: number;
  remoteAhead: number;
  remoteBehind: number;
  primaryBranch: string | null;
  primaryHeadSha: string | null;
  primaryAhead: number | null;
  primaryBehind: number | null;
  primaryDirtyCount: number | null;
  status: RemoteRepoFreshnessStatus | string;
  canFastForward: boolean;
  reason: string | null;
}

export type RemoteWorkspaceFastForwardResult = Record<string, unknown>;

export interface RemoteNodeEventEnvelope {
  nodeId: string;
  event: string;
  seq?: number | null;
  ts?: number | null;
  payload: Record<string, unknown>;
}

export interface RemoteWorkspaceInfo {
  id: string;
  name: string;
  displayName?: string;
  path?: string;
  branch?: string;
  defaultBranch?: string;
  gitRemote?: string | null;
}

export interface RemoteAgentInfo {
  id: string;
  name: string;
  engine?: string;
  role?: string;
  purpose?: string;
  avatar?: string;
}

export interface RemoteLiveRunInfo {
  threadId: string;
  title?: string;
  status?: string;
  workspaceId?: string;
  agentId?: string;
  profileId?: string | null;
  provider?: string;
}

export interface RemotePendingApprovalInfo {
  threadId: string;
  title: string;
  profileId?: string | null;
  approval: Record<string, unknown>;
}

export interface RemoteNodeEstopSnapshot {
  active?: boolean;
  reason?: string | null;
  activatedAtUnixMs?: number | null;
  activatedBy?: string | null;
}

export interface RemoteContextLedgerSnapshot {
  totalRequests: number;
  totalTokensSaved: number;
  rawTokens: number;
  compressedTokens: number;
  savingsPercent: number;
  cacheHits: number;
  cacheHitRate: number;
  estimatedUsdSaved: number;
  activeCcrCount?: number;
  activeToolCacheCount?: number;
  sharedEntries?: number;
  readRecords?: number;
  savedTokens30d?: number;
  proEquivalentPct?: number;
  tier5xPct?: number;
  tier20xPct?: number;
}

export interface RemoteContextSummaryResult {
  workspaceId?: string | null;
  pulse?: Record<string, unknown> | null;
  ledger?: RemoteContextLedgerSnapshot | null;
}

export interface RemoteSubagentRunInfo {
  subagentId?: string;
  id?: string;
  threadId?: string;
  parentThreadId?: string;
  threadTitle?: string;
  workspaceId?: string;
  role?: string;
  typeName?: string;
  status?: string;
  provider?: string;
  model?: string;
  latestActivity?: string;
  prompt?: string;
  startedAtUnixMs?: number;
  finishedAtUnixMs?: number;
}

export interface RemoteSubagentListResult {
  runs: RemoteSubagentRunInfo[];
  totalCount?: number;
  activeCount?: number;
  waitingCount?: number;
  historyCount?: number;
}

export interface RemotePlaybookInfo {
  id: string;
  name: string;
  description?: string;
  stages?: Array<{ id?: string; title?: string; agentProfileId?: string }>;
}

export interface RemotePlaybookRunInfo {
  runId: string;
  playbookId: string;
  playbookName?: string;
  status: string;
  startedAtUnixMs?: number;
  finishedAtUnixMs?: number | null;
  workspaceId?: string | null;
}

export interface RemotePlaybooksListResult {
  playbooks: RemotePlaybookInfo[];
  runs: RemotePlaybookRunInfo[];
}

export interface RemoteCampaignInfo {
  id: string;
  name: string;
  goal?: string | null;
  agentId?: string;
  workspaceId?: string | null;
  status: string;
  currentStage?: string;
  pauseReason?: string | null;
  dryRun?: boolean;
  updatedAtUnixMs?: number;
}

export interface RemoteCampaignListResult {
  campaigns: RemoteCampaignInfo[];
}

export interface RemoteBootstrapPayload {
  protocol: string;
  locale?: string;
  hostName: string;
  appVersion: string;
  candidateUrls?: string[];
  workspaces: RemoteWorkspaceInfo[];
  agents: RemoteAgentInfo[];
  providerModels?: Record<string, unknown[]>;
  liveRuns: RemoteLiveRunInfo[];
  pendingApprovals: RemotePendingApprovalInfo[];
  estop?: RemoteNodeEstopSnapshot | null;
  hostProfile?: HostProfile | null;
  latestEventSeq?: number;
}

export interface RemoteThreadSummary {
  id: string;
  title: string;
  workspaceId?: string;
  profileId?: string | null;
  provider?: string;
  model?: string;
  status?: string;
  updatedAtUnixMs?: number;
  unread?: boolean;
  revision?: string | number | null;
  itemCount?: number;
  pendingApproval?: Record<string, unknown> | null;
  changedFilesSummary?: Record<string, unknown> | null;
  remoteTransfer?: RemoteTransferProvenance | null;
}

export interface RemoteThreadItem {
  id: string;
  role?: string;
  type?: string;
  kind?: string;
  text?: string;
  content?: string;
  summary?: string;
  status?: string;
  toolName?: string;
  createdAtUnixMs?: number;
  [key: string]: unknown;
}

export interface RemoteThreadDetail {
  id: string;
  title?: string;
  workspaceId?: string;
  profileId?: string | null;
  provider?: string;
  model?: string;
  status?: string;
  running?: boolean;
  revision?: string | number | null;
  items: RemoteThreadItem[];
  pendingApproval?: Record<string, unknown> | null;
  truncated?: boolean; totalItems?: number; changedFilesSummary?: Record<string, unknown> | Array<{ path: string; additions: number; deletions: number }> | null; earlierChangedFilesSummary?: Array<{ path: string; additions: number; deletions: number }> | null;
  earlierTurnIndex?: Array<{ userItemId: string; promptText: string; assistantPreview?: string | null; hasAttachments?: boolean; hasWorkItems?: boolean; workPreview?: string | null; createdAtUnixMs?: number }>;
  remoteTransfer?: RemoteTransferProvenance | null;
}

export type RemoteApprovalDecision =
  | 'allowOnce'
  | 'allowForSession'
  | 'alwaysAllow'
  | 'deny'
  | 'denyAndStop';

export interface RemoteWorkspaceBranchesResult {
  current: string | null;
  branches: string[];
}

export interface RemoteWorkspaceChangeEntry {
  path: string;
  status: string;
  oldPath?: string | null;
  staged?: boolean;
  unstaged?: boolean;
  untracked?: boolean;
  additions?: number;
  deletions?: number;
}

export interface RemoteWorkspaceChangesResult {
  isRepo?: boolean;
  branch?: string | null;
  workspacePrefix?: string;
  upstream?: { ahead: number; behind: number } | null;
  entries?: RemoteWorkspaceChangeEntry[];
  files?: RemoteWorkspaceChangeEntry[];
  staged?: RemoteWorkspaceChangeEntry[];
  unstaged?: RemoteWorkspaceChangeEntry[];
  untracked?: RemoteWorkspaceChangeEntry[];
}

export interface RemoteWorkspaceFileDiffLine {
  kind: string;
  oldNumber?: number | null;
  newNumber?: number | null;
  text: string;
}

export interface RemoteWorkspaceFileDiffResult {
  path?: string;
  diff?: string;
  patch?: string;
  rawPatch?: string | null;
  lines?: RemoteWorkspaceFileDiffLine[];
  hunks?: unknown[];
  binary?: boolean;
  truncated?: boolean;
}

export interface RemoteThreadListResult {
  summaries: RemoteThreadSummary[];
  liveRuns: RemoteLiveRunInfo[];
}

export interface RemoteThreadSendResult {
  schemaVersion?: number;
  runId?: string;
  thread?: RemoteThreadDetail;
  clientMessageId?: string;
}

export interface RemoteThreadCancelResult {
  ok: boolean;
  threadId: string;
}

function requireNonEmptyParam(value: string, paramName: string, fnName: string): string {
  const trimmed = value.trim();
  if (!trimmed) {
    throw new Error(`[IPC] ${fnName} requires a non-empty ${paramName}.`);
  }
  return trimmed;
}

/**
 * Invokes an operational `kite-remote/v1` RPC method multiplexed over a connected remote node session.
 */
export async function callRemoteNodeRpc<T = unknown>(
  nodeId: string,
  method: string,
  params?: Record<string, unknown>
): Promise<T> {
  const trimmedNodeId = requireNonEmptyNodeId(nodeId, 'callRemoteNodeRpc');
  const trimmedMethod = requireNonEmptyParam(method, 'method', 'callRemoteNodeRpc');
  return invokeFlatCommand<T>('remote_node_rpc', {
    nodeId: trimmedNodeId,
    method: trimmedMethod,
    params: params ?? {},
  });
}

/**
 * Fetches live bootstrap metadata (workspaces, agents, models, live runs, approvals) from a remote node.
 */
export async function remoteNodeBootstrap(nodeId: string): Promise<RemoteBootstrapPayload> {
  return callRemoteNodeRpc<RemoteBootstrapPayload>(nodeId, 'system.bootstrap');
}

/**
 * Lists thread summaries and live runs on a remote node, optionally filtered by workspace or agent.
 */
export async function remoteNodeListThreads(
  nodeId: string,
  params?: {
    workspaceId?: string;
    agentId?: string;
    allAgents?: boolean;
    includeArchived?: boolean;
  }
): Promise<RemoteThreadListResult> {
  return callRemoteNodeRpc<RemoteThreadListResult>(nodeId, 'thread.list', params ?? {});
}

/**
 * Loads a remote thread transcript and optionally subscribes to live push updates.
 */
export async function remoteNodeLoadThread(
  nodeId: string,
  threadId: string,
  opts?: {
    agentId?: string;
    subscribe?: boolean;
    tailItems?: number;
    includeSubagentFiles?: boolean;
  }
): Promise<RemoteThreadDetail> {
  const trimmedThreadId = requireNonEmptyParam(threadId, 'threadId', 'remoteNodeLoadThread');
  return callRemoteNodeRpc<RemoteThreadDetail>(nodeId, 'thread.load', {
    threadId: trimmedThreadId,
    ...(opts ?? {}),
  });
}

/**
 * Creates a new general or agent thread on a remote node.
 */
export async function remoteNodeCreateThread(
  nodeId: string,
  params: {
    kind: 'general' | 'agent';
    workspaceId?: string;
    provider?: string;
    agentId?: string;
    model?: string;
    mode?: string;
  }
): Promise<RemoteThreadDetail> {
  return callRemoteNodeRpc<RemoteThreadDetail>(nodeId, 'thread.create', params);
}

/**
 * Sends a user prompt to a remote thread and starts or resumes execution.
 */
export async function remoteNodeSendMessage(
  nodeId: string,
  params: {
    threadId: string;
    prompt: string;
    agentId?: string;
    provider?: string;
    model?: string;
    mode?: string;
    clientMessageId?: string;
  }
): Promise<RemoteThreadSendResult> {
  const trimmedThreadId = requireNonEmptyParam(
    params.threadId,
    'threadId',
    'remoteNodeSendMessage'
  );
  return callRemoteNodeRpc<RemoteThreadSendResult>(nodeId, 'thread.send', {
    ...params,
    threadId: trimmedThreadId,
  });
}

/**
 * Cancels an active turn on a remote thread.
 */
export async function remoteNodeCancelThread(
  nodeId: string,
  threadId: string,
  agentId?: string
): Promise<RemoteThreadCancelResult> {
  const trimmedThreadId = requireNonEmptyParam(
    threadId,
    'threadId',
    'remoteNodeCancelThread'
  );
  return callRemoteNodeRpc<RemoteThreadCancelResult>(nodeId, 'thread.cancel', {
    threadId: trimmedThreadId,
    ...(agentId ? { agentId } : {}),
  });
}

/**
 * Updates provider, model, or mode configuration on an existing remote thread.
 */
export async function remoteNodeConfigureThread(
  nodeId: string,
  params: {
    threadId: string;
    agentId?: string;
    provider?: string;
    model?: string;
    mode?: string;
  }
): Promise<RemoteThreadDetail> {
  const trimmedThreadId = requireNonEmptyParam(
    params.threadId,
    'threadId',
    'remoteNodeConfigureThread'
  );
  return callRemoteNodeRpc<RemoteThreadDetail>(nodeId, 'thread.configure', {
    ...params,
    threadId: trimmedThreadId,
  });
}

/**
 * Resolves a pending HITL approval request on a remote thread.
 */
export async function remoteNodeApprove(
  nodeId: string,
  params: {
    threadId: string;
    decision: RemoteApprovalDecision;
    approvalId?: string;
    requestId?: string;
  }
): Promise<RemoteThreadDetail> {
  const trimmedThreadId = requireNonEmptyParam(params.threadId, 'threadId', 'remoteNodeApprove');
  return callRemoteNodeRpc<RemoteThreadDetail>(nodeId, 'thread.approve', {
    ...params,
    threadId: trimmedThreadId,
  });
}

/**
 * Lists Git branches and active branch for a remote workspace.
 */
export async function remoteNodeWorkspaceBranches(
  nodeId: string,
  workspaceId: string
): Promise<RemoteWorkspaceBranchesResult> {
  const trimmedWorkspaceId = requireNonEmptyParam(
    workspaceId,
    'workspaceId',
    'remoteNodeWorkspaceBranches'
  );
  return callRemoteNodeRpc<RemoteWorkspaceBranchesResult>(nodeId, 'workspace.branches', {
    workspaceId: trimmedWorkspaceId,
  });
}

/**
 * Reads Git working-tree changes for a remote workspace.
 */
export async function remoteNodeWorkspaceChanges(
  nodeId: string,
  workspaceId: string
): Promise<RemoteWorkspaceChangesResult> {
  const trimmedWorkspaceId = requireNonEmptyParam(
    workspaceId,
    'workspaceId',
    'remoteNodeWorkspaceChanges'
  );
  return callRemoteNodeRpc<RemoteWorkspaceChangesResult>(nodeId, 'workspace.changes', {
    workspaceId: trimmedWorkspaceId,
  });
}

/**
 * Fetches unified diff details for a single changed or untracked file in a remote workspace.
 */
export async function remoteNodeFileDiff(
  nodeId: string,
  workspaceId: string,
  path: string,
  untracked?: boolean
): Promise<RemoteWorkspaceFileDiffResult> {
  const trimmedWorkspaceId = requireNonEmptyParam(
    workspaceId,
    'workspaceId',
    'remoteNodeFileDiff'
  );
  const trimmedPath = requireNonEmptyParam(path, 'path', 'remoteNodeFileDiff');
  return callRemoteNodeRpc<RemoteWorkspaceFileDiffResult>(nodeId, 'workspace.file_diff', {
    workspaceId: trimmedWorkspaceId,
    path: trimmedPath,
    ...(untracked !== undefined ? { untracked } : {}),
  });
}

/**
 * Reads lightweight context-optimization ledger & workspace pulse from a remote node (`context.summary`).
 */
export async function remoteNodeContextSummary(
  nodeId: string,
  workspaceId?: string
): Promise<RemoteContextSummaryResult> {
  const trimmedWs = workspaceId?.trim();
  return callRemoteNodeRpc<RemoteContextSummaryResult>(
    nodeId,
    'context.summary',
    trimmedWs ? { workspaceId: trimmedWs } : {}
  );
}

/**
 * Lists live and recent subagent runs executing on a remote node (`subagent.list`).
 */
export async function remoteNodeListSubagents(
  nodeId: string,
  params?: { workspaceId?: string; threadId?: string; limit?: number }
): Promise<RemoteSubagentListResult> {
  return callRemoteNodeRpc<RemoteSubagentListResult>(nodeId, 'subagent.list', {
    ...(params?.workspaceId ? { workspaceId: params.workspaceId } : {}),
    ...(params?.threadId ? { threadId: params.threadId } : {}),
    ...(typeof params?.limit === 'number' ? { limit: params.limit } : {}),
  });
}

/**
 * Stops a running subagent on a remote node (`subagent.stop`).
 */
export async function remoteNodeStopSubagent(
  nodeId: string,
  threadId: string,
  subagentId: string
): Promise<{ ok: boolean; error?: string }> {
  const trimmedThreadId = requireNonEmptyParam(threadId, 'threadId', 'remoteNodeStopSubagent');
  const trimmedSubagentId = requireNonEmptyParam(
    subagentId,
    'subagentId',
    'remoteNodeStopSubagent'
  );
  return callRemoteNodeRpc<{ ok: boolean; error?: string }>(nodeId, 'subagent.stop', {
    threadId: trimmedThreadId,
    subagentId: trimmedSubagentId,
  });
}

/**
 * Lists playbooks and recent playbook runs registered on a remote node (`agent.playbooks.list`).
 */
export async function remoteNodeListPlaybooks(
  nodeId: string,
  agentId?: string
): Promise<RemotePlaybooksListResult> {
  const trimmedAgent = agentId?.trim();
  return callRemoteNodeRpc<RemotePlaybooksListResult>(
    nodeId,
    'agent.playbooks.list',
    trimmedAgent ? { agentId: trimmedAgent } : {}
  );
}

/**
 * Launches a registered playbook on a remote node (`agent.playbooks.run`).
 */
export async function remoteNodeRunPlaybook(
  nodeId: string,
  params: { playbookId: string; workspaceId?: string; prompt?: string }
): Promise<{ ok: boolean; run?: RemotePlaybookRunInfo | null }> {
  const trimmedPlaybookId = requireNonEmptyParam(
    params.playbookId,
    'playbookId',
    'remoteNodeRunPlaybook'
  );
  return callRemoteNodeRpc<{ ok: boolean; run?: RemotePlaybookRunInfo | null }>(
    nodeId,
    'agent.playbooks.run',
    {
      playbookId: trimmedPlaybookId,
      ...(params.workspaceId ? { workspaceId: params.workspaceId } : {}),
      ...(params.prompt ? { prompt: params.prompt } : {}),
    }
  );
}

/**
 * Lists evolution campaigns stored on a remote node (`campaign.list`).
 */
export async function remoteNodeListCampaigns(
  nodeId: string,
  agentId?: string
): Promise<RemoteCampaignListResult> {
  const trimmedAgent = agentId?.trim();
  return callRemoteNodeRpc<RemoteCampaignListResult>(
    nodeId,
    'campaign.list',
    trimmedAgent ? { agentId: trimmedAgent } : {}
  );
}

/**
 * Starts, pauses, or resumes an evolution campaign on a remote node (`campaign.{start,pause,resume}`).
 */
export async function remoteNodeCampaignAction(
  nodeId: string,
  action: 'start' | 'pause' | 'resume',
  campaignId: string
): Promise<{ campaign?: RemoteCampaignInfo }> {
  const trimmedCampaignId = requireNonEmptyParam(
    campaignId,
    'campaignId',
    'remoteNodeCampaignAction'
  );
  return callRemoteNodeRpc<{ campaign?: RemoteCampaignInfo }>(
    nodeId,
    `campaign.${action}`,
    { campaignId: trimmedCampaignId }
  );
}

/**
 * Updates whether a remote node automatically connects and stays persistent on startup.
 */
export async function setRemoteNodeAutoConnect(
  nodeId: string,
  autoConnect: boolean
): Promise<RemoteNodeInfo> {
  return invokeFlatCommand<RemoteNodeInfo>('remote_node_set_auto_connect', {
    nodeId: requireNonEmptyNodeId(nodeId, 'setRemoteNodeAutoConnect'),
    autoConnect,
  });
}

/**
 * Updates whether a remote node is permitted to run unattended background automations.
 */
export async function setRemoteNodePolicy(
  nodeId: string,
  allowAutomations: boolean
): Promise<RemoteNodeInfo> {
  return invokeFlatCommand<RemoteNodeInfo>('remote_node_set_policy', {
    nodeId: requireNonEmptyNodeId(nodeId, 'setRemoteNodePolicy'),
    allowAutomations,
  });
}

/**
 * Synchronizes portable configuration (agents, playbooks, campaigns, preferences) with a remote node.
 */
export async function syncRemoteNodeConfig(
  nodeId: string,
  direction: RemoteConfigSyncDirection,
  dryRun?: boolean
): Promise<RemoteNodeConfigSyncResult> {
  return invokeFlatCommand<RemoteNodeConfigSyncResult>('remote_node_sync_config', {
    nodeId: requireNonEmptyNodeId(nodeId, 'syncRemoteNodeConfig'),
    direction,
    dryRun,
  });
}

/**
 * Runs an allowlisted `workspace.git_fetch` on a registered remote workspace.
 */
export async function remoteNodeGitFetch(
  nodeId: string,
  workspaceId: string,
  opts?: { remote?: string; prune?: boolean }
): Promise<RemoteWorkspaceGitFetchResult> {
  const trimmedNodeId = requireNonEmptyNodeId(nodeId, 'remoteNodeGitFetch');
  const trimmedWorkspaceId = requireNonEmptyParam(
    workspaceId,
    'workspaceId',
    'remoteNodeGitFetch'
  );
  return invokeFlatCommand<RemoteWorkspaceGitFetchResult>('remote_node_git_fetch', {
    nodeId: trimmedNodeId,
    workspaceId: trimmedWorkspaceId,
    ...(opts?.remote ? { remote: opts.remote.trim() } : {}),
    ...(opts?.prune !== undefined ? { prune: opts.prune } : {}),
  });
}

/**
 * Runs an allowlisted `workspace.git_pull` (`--ff-only`) on a registered remote workspace.
 */
export async function remoteNodeGitPull(
  nodeId: string,
  workspaceId: string,
  opts?: { remote?: string; branch?: string }
): Promise<RemoteWorkspaceGitPullResult> {
  const trimmedNodeId = requireNonEmptyNodeId(nodeId, 'remoteNodeGitPull');
  const trimmedWorkspaceId = requireNonEmptyParam(
    workspaceId,
    'workspaceId',
    'remoteNodeGitPull'
  );
  return invokeFlatCommand<RemoteWorkspaceGitPullResult>('remote_node_git_pull', {
    nodeId: trimmedNodeId,
    workspaceId: trimmedWorkspaceId,
    ...(opts?.remote ? { remote: opts.remote.trim() } : {}),
    ...(opts?.branch ? { branch: opts.branch.trim() } : {}),
  });
}

/**
 * Invokes `admin`-scoped `system.node_update` (`status` or `pull_and_check`) on a paired remote node.
 */
export async function remoteNodeUpdate(
  nodeId: string,
  action: RemoteNodeUpdateAction,
  workspaceId?: string
): Promise<RemoteNodeUpdateResult> {
  const trimmedNodeId = requireNonEmptyNodeId(nodeId, 'remoteNodeUpdate');
  const trimmedWs = workspaceId?.trim();
  return invokeFlatCommand<RemoteNodeUpdateResult>('remote_node_update', {
    nodeId: trimmedNodeId,
    action,
    ...(trimmedWs ? { workspaceId: trimmedWs } : {}),
  });
}

/**
 * Transfers a local thread (and optional dirty patch / isolated worktree) to a paired remote node.
 */
export async function transferThreadToRemoteNode(params: {
  nodeId: string;
  threadId: string;
  targetWorkspaceId?: string;
  includeDirty?: boolean;
  worktree?: boolean;
  portMode?: 'auto' | 'raw';
  kickoffPrompt?: string;
  titleOverride?: string;
}): Promise<RemoteThreadTransferResult> {
  const trimmedNodeId = requireNonEmptyNodeId(params.nodeId, 'transferThreadToRemoteNode');
  const trimmedThreadId = requireNonEmptyParam(
    params.threadId,
    'threadId',
    'transferThreadToRemoteNode'
  );
  const trimmedTargetWs = params.targetWorkspaceId?.trim();
  const trimmedPrompt = params.kickoffPrompt?.trim();
  const trimmedTitle = params.titleOverride?.trim();
  return invokeFlatCommand<RemoteThreadTransferResult>('remote_node_transfer_thread', {
    nodeId: trimmedNodeId,
    threadId: trimmedThreadId,
    ...(trimmedTargetWs ? { targetWorkspaceId: trimmedTargetWs } : {}),
    ...(params.includeDirty !== undefined ? { includeDirty: params.includeDirty } : {}),
    ...(params.worktree !== undefined ? { worktree: params.worktree } : {}),
    ...(params.portMode !== undefined ? { portMode: params.portMode } : {}),
    ...(trimmedPrompt ? { kickoffPrompt: trimmedPrompt } : {}),
    ...(trimmedTitle ? { titleOverride: trimmedTitle } : {}),
  });
}

/**
 * Pulls a remote thread (and optional dirty patch / isolated worktree) back to the local host.
 */
export async function pullBackRemoteThread(params: {
  nodeId: string;
  remoteThreadId: string;
  localWorkspaceId?: string;
  includeDirty?: boolean;
  createWorktree?: boolean;
}): Promise<RemoteThreadPullBackResult> {
  const trimmedNodeId = requireNonEmptyNodeId(params.nodeId, 'pullBackRemoteThread');
  const trimmedRemoteThreadId = requireNonEmptyParam(
    params.remoteThreadId,
    'remoteThreadId',
    'pullBackRemoteThread'
  );
  const trimmedLocalWs = params.localWorkspaceId?.trim();
  return invokeFlatCommand<RemoteThreadPullBackResult>('remote_node_pull_back_thread', {
    nodeId: trimmedNodeId,
    remoteThreadId: trimmedRemoteThreadId,
    ...(trimmedLocalWs ? { localWorkspaceId: trimmedLocalWs } : {}),
    ...(params.includeDirty !== undefined ? { includeDirty: params.includeDirty } : {}),
    ...(params.createWorktree !== undefined ? { createWorktree: params.createWorktree } : {}),
  });
}

/**
 * Clones a Git repository onto a remote node using the node's own credentials and registers it as a workspace.
 */
export async function cloneWorkspaceOnRemoteNode(params: {
  nodeId: string;
  gitUrl: string;
  directoryName?: string;
  branch?: string;
}): Promise<Record<string, unknown>> {
  const trimmedNodeId = requireNonEmptyNodeId(params.nodeId, 'cloneWorkspaceOnRemoteNode');
  const trimmedGitUrl = requireNonEmptyParam(
    params.gitUrl,
    'gitUrl',
    'cloneWorkspaceOnRemoteNode'
  );
  const trimmedDir = params.directoryName?.trim();
  const trimmedBranch = params.branch?.trim();
  return invokeFlatCommand<Record<string, unknown>>('remote_node_clone_workspace', {
    nodeId: trimmedNodeId,
    gitUrl: trimmedGitUrl,
    ...(trimmedDir ? { directoryName: trimmedDir } : {}),
    ...(trimmedBranch ? { branch: trimmedBranch } : {}),
  });
}

/**
 * Renames a thread on a connected remote node.
 */
export async function renameRemoteThread(
  nodeId: string,
  threadId: string,
  title: string
): Promise<{ ok: boolean; threadId: string; title: string }> {
  const trimmedNodeId = requireNonEmptyNodeId(nodeId, 'renameRemoteThread');
  const trimmedThreadId = requireNonEmptyParam(threadId, 'threadId', 'renameRemoteThread');
  const trimmedTitle = requireNonEmptyParam(title, 'title', 'renameRemoteThread');
  return invokeFlatCommand<{ ok: boolean; threadId: string; title: string }>(
    'remote_node_rename_thread',
    {
      nodeId: trimmedNodeId,
      threadId: trimmedThreadId,
      title: trimmedTitle,
    }
  );
}

/**
 * Queries aggregated cross-host execution receipts and recent receipt records.
 */
export async function getRemoteNodeReceiptsSummary(params?: {
  nodeId?: string;
  sinceUnixMs?: number;
}): Promise<{ summaries: NodeReceiptSummary[]; recent: Array<Record<string, unknown>> }> {
  const trimmedNodeId = params?.nodeId?.trim();
  return invokeFlatCommand<{
    summaries: NodeReceiptSummary[];
    recent: Array<Record<string, unknown>>;
  }>('remote_node_receipts_summary', {
    ...(trimmedNodeId ? { nodeId: trimmedNodeId } : {}),
    ...(typeof params?.sinceUnixMs === 'number' ? { sinceUnixMs: params.sinceUnixMs } : {}),
  });
}

/**
 * Lists dev-server preview endpoints discovered across connected remote nodes.
 */
export async function listRemoteNodePreviews(): Promise<{ servers: RemotePreviewServer[] }> {
  return invokeFlatCommand<{ servers: RemotePreviewServer[] }>('remote_node_list_previews');
}

/**
 * Replays missed events after a sequence cursor from a remote node (`events.replay`).
 */
export async function remoteNodeReplayEvents(
  nodeId: string,
  afterSeq: number,
  threadId?: string,
  limit?: number
): Promise<EventReplayPage> {
  const trimmedThreadId = threadId?.trim();
  return callRemoteNodeRpc<EventReplayPage>(nodeId, 'events.replay', {
    afterSeq,
    ...(trimmedThreadId ? { threadId: trimmedThreadId } : {}),
    ...(typeof limit === 'number' ? { limit } : {}),
  });
}

/**
 * Starts an interactive PTY session on a connected remote node (`terminal.start`).
 */
export async function remoteTerminalStart(
  nodeId: string,
  params: { workspaceId?: string; cols?: number; rows?: number; shell?: string } = {}
): Promise<RemoteTerminalStartResult> {
  const trimmedWorkspaceId = params.workspaceId?.trim();
  const trimmedShell = params.shell?.trim();
  const result = await callRemoteNodeRpc<RemoteTerminalStartResult>(nodeId, 'terminal.start', {
    ...(trimmedWorkspaceId ? { workspaceId: trimmedWorkspaceId } : {}),
    ...(typeof params.cols === 'number' ? { cols: params.cols } : {}),
    ...(typeof params.rows === 'number' ? { rows: params.rows } : {}),
    ...(trimmedShell ? { shell: trimmedShell } : {}),
  });
  if (
    result &&
    typeof result === 'object' &&
    !result.terminalId &&
    typeof result.sessionId === 'string'
  ) {
    return { ...result, terminalId: result.sessionId };
  }
  return result;
}

/**
 * Writes raw input bytes/text to a remote PTY session (`terminal.write`).
 */
export async function remoteTerminalWrite(
  nodeId: string,
  terminalId: string,
  data: string
): Promise<{ ok: boolean }> {
  const trimmedTerminalId = requireNonEmptyParam(
    terminalId,
    'terminalId',
    'remoteTerminalWrite'
  );
  return callRemoteNodeRpc<{ ok: boolean }>(nodeId, 'terminal.write', {
    terminalId: trimmedTerminalId,
    data,
  });
}

/**
 * Resizes a remote PTY session (`terminal.resize`).
 */
export async function remoteTerminalResize(
  nodeId: string,
  terminalId: string,
  cols: number,
  rows: number
): Promise<{ ok: boolean }> {
  const trimmedTerminalId = requireNonEmptyParam(
    terminalId,
    'terminalId',
    'remoteTerminalResize'
  );
  return callRemoteNodeRpc<{ ok: boolean }>(nodeId, 'terminal.resize', {
    terminalId: trimmedTerminalId,
    cols,
    rows,
  });
}

/**
 * Terminates a remote PTY session (`terminal.kill`).
 */
export async function remoteTerminalKill(
  nodeId: string,
  terminalId: string
): Promise<{ ok: boolean }> {
  const trimmedTerminalId = requireNonEmptyParam(
    terminalId,
    'terminalId',
    'remoteTerminalKill'
  );
  return callRemoteNodeRpc<{ ok: boolean }>(nodeId, 'terminal.kill', {
    terminalId: trimmedTerminalId,
  });
}

/**
 * Subscribes to backend `remote:nodes-changed` push events inside Tauri.
 * Returns a clean no-op unsubscriber outside Tauri (browser / Vitest).
 */
export async function onRemoteNodesChanged(
  listener: (nodes: RemoteNodeInfo[]) => void
): Promise<() => void> {
  if (!isTauriEnvironment()) {
    return () => {};
  }
  try {
    return await listen<RemoteNodeInfo[]>(REMOTE_NODES_CHANGED_EVENT, (event) => {
      if (Array.isArray(event.payload)) {
        listener(event.payload);
      }
    });
  } catch (err) {
    console.warn('[IPC] Failed to subscribe to remote:nodes-changed:', err);
    return () => {};
  }
}

/**
 * Pushes the primary host's Argos context mirror snapshot to a paired remote node.
 */
export async function remoteNodePushContextMirror(
  nodeId: string,
  force?: boolean
): Promise<ContextMirrorSyncStatus> {
  return invokeFlatCommand<ContextMirrorSyncStatus>('remote_node_push_context_mirror', {
    nodeId: requireNonEmptyNodeId(nodeId, 'remoteNodePushContextMirror'),
    ...(force !== undefined ? { force } : {}),
  });
}

/**
 * Fetches the current Argos context mirror sync status from a paired remote node.
 */
export async function remoteNodeContextMirrorStatus(
  nodeId: string
): Promise<ContextMirrorSyncStatus> {
  return invokeFlatCommand<ContextMirrorSyncStatus>('remote_node_context_mirror_status', {
    nodeId: requireNonEmptyNodeId(nodeId, 'remoteNodeContextMirrorStatus'),
  });
}

/**
 * Compares a remote workspace's git state against the matched primary host workspace.
 */
export async function remoteNodeRepoFreshness(
  nodeId: string,
  workspaceId: string
): Promise<RemoteRepoFreshness> {
  const trimmedNodeId = requireNonEmptyNodeId(nodeId, 'remoteNodeRepoFreshness');
  const trimmedWorkspaceId = requireNonEmptyParam(
    workspaceId,
    'workspaceId',
    'remoteNodeRepoFreshness'
  );
  return invokeFlatCommand<RemoteRepoFreshness>('remote_node_repo_freshness', {
    nodeId: trimmedNodeId,
    workspaceId: trimmedWorkspaceId,
  });
}

/**
 * Runs a non-destructive fast-forward update on a clean remote workspace.
 */
export async function remoteNodeFastForwardWorkspace(
  nodeId: string,
  workspaceId: string
): Promise<RemoteWorkspaceFastForwardResult> {
  const trimmedNodeId = requireNonEmptyNodeId(nodeId, 'remoteNodeFastForwardWorkspace');
  const trimmedWorkspaceId = requireNonEmptyParam(
    workspaceId,
    'workspaceId',
    'remoteNodeFastForwardWorkspace'
  );
  return invokeFlatCommand<RemoteWorkspaceFastForwardResult>(
    'remote_node_fast_forward_workspace',
    {
      nodeId: trimmedNodeId,
      workspaceId: trimmedWorkspaceId,
    }
  );
}

/**
 * Subscribes to backend `remote:context-mirror-updated` push events inside Tauri.
 * Returns a clean no-op unsubscriber outside Tauri (browser / Vitest).
 */
export async function onRemoteContextMirrorUpdated(
  listener: (status: ContextMirrorSyncStatus) => void
): Promise<() => void> {
  if (!isTauriEnvironment()) {
    return () => {};
  }
  try {
    return await listen<ContextMirrorSyncStatus>(REMOTE_CONTEXT_MIRROR_UPDATED_EVENT, (event) => {
      const raw = event.payload;
      if (raw && typeof raw === 'object' && typeof raw.nodeId === 'string') {
        listener(raw);
      }
    });
  } catch (err) {
    console.warn('[IPC] Failed to subscribe to remote:context-mirror-updated:', err);
    return () => {};
  }
}

/**
 * Runs an immediate bidirectional memory delta sync (pull + push) with a connected paired remote node.
 */
export async function syncRemoteNodeMemory(
  nodeId: string
): Promise<BidirectionalMemorySyncReportDto> {
  return invokeFlatCommand<BidirectionalMemorySyncReportDto>('remote_node_sync_memory', {
    nodeId: requireNonEmptyNodeId(nodeId, 'syncRemoteNodeMemory'),
  });
}

/**
 * Fetches bidirectional memory sync status, cursors, pending outbound deltas, unresolved conflicts,
 * and credential-safe Streamable-HTTP MCP snippet for a specific remote node (or all paired nodes).
 */
export async function getRemoteNodeMemorySyncStatus(
  nodeId?: string
): Promise<RemoteMemorySyncStatusDto> {
  const trimmed = nodeId?.trim();
  return invokeFlatCommand<RemoteMemorySyncStatusDto>(
    'remote_node_memory_sync_status',
    trimmed ? { nodeId: trimmed } : {}
  );
}

/**
 * Subscribes to backend `remote:memory-sync-updated` push events inside Tauri.
 * Returns a clean no-op unsubscriber outside Tauri (browser / Vitest).
 */
export async function onRemoteMemorySyncUpdated(
  listener: (report: BidirectionalMemorySyncReportDto) => void
): Promise<() => void> {
  if (!isTauriEnvironment()) {
    return () => {};
  }
  try {
    return await listen<BidirectionalMemorySyncReportDto>(
      REMOTE_MEMORY_SYNC_UPDATED_EVENT,
      (event) => {
        const raw = event.payload;
        if (raw && typeof raw === 'object' && typeof raw.nodeId === 'string') {
          listener(raw);
        }
      }
    );
  } catch (err) {
    console.warn('[IPC] Failed to subscribe to remote:memory-sync-updated:', err);
    return () => {};
  }
}

/**
 * Subscribes to backend `remote:node-event` push frames forwarded from persistent remote WebSocket sessions.
 * Returns a clean no-op unsubscriber outside Tauri (browser / Vitest).
 */
export async function onRemoteNodeEvent(
  listener: (event: RemoteNodeEventEnvelope) => void
): Promise<() => void> {
  if (!isTauriEnvironment()) {
    return () => {};
  }
  try {
    return await listen<RemoteNodeEventEnvelope>(REMOTE_NODE_EVENT, (event) => {
      const raw = event.payload;
      if (
        raw &&
        typeof raw === 'object' &&
        typeof raw.nodeId === 'string' &&
        typeof raw.event === 'string'
      ) {
        listener({
          nodeId: raw.nodeId,
          event: raw.event,
          seq: raw.seq ?? null,
          ts: raw.ts ?? null,
          payload:
            raw.payload && typeof raw.payload === 'object' && !Array.isArray(raw.payload)
              ? raw.payload
              : {},
        });
      }
    });
  } catch (err) {
    console.warn('[IPC] Failed to subscribe to remote:node-event:', err);
    return () => {};
  }
}
