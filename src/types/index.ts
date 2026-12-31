import type { KiteThemeCustomizations } from '../lib/themeCustomizations';
import type { CompactionItemMeta, ContextUsageFacts } from '../lib/session/types';

export type { CompactionItemMeta, ContextUsageFacts };

export interface Workspace {
  id: string;
  displayName: string;
  createdAtUnixMs: number;
  lastOpenedAtUnixMs: number;
  pinned: boolean;
  available: boolean;
}

export type ProactivePosture = 'on_demand' | 'proactive' | 'autonomous';

export interface AgentProfile {
  id: string;
  name: string;
  engine: string;
  purpose?: string;
  brief?: string;
  avatar: string | null;
  createdAtUnixMs: number;
  pinned: boolean;
  order: number;
  defaultMode?: string | null;
  defaultPlan?: boolean | string | null;
  defaultModel?: string | null;
  defaultEffort?: string | null;
  defaultProviderOptions?: Array<{ provider?: string; effort?: string | null; [key: string]: unknown }>;
  placeDisplayNames?: string[];
  memoryBudget?: number | null;
  reflectionMode?: string | null;
  allowAgentScheduling?: boolean | null;
  allowAgentMessaging?: boolean | null;
  continuousEvolutionEnabled?: boolean | null;
  disabledPluginIds?: string[];
  proactivePosture?: ProactivePosture | null;
  templateId?: string;
  templateVersion?: number;
  reconciledContractVersion?: number;
}

export interface BootstrapResponse {
  browserDocumentToken: string;
  schemaVersion: number;
  persistenceReadOnly: boolean;
  recoveryNotices: string[];
  preferences: {
    schemaVersion: number;
    workMode: string;
    route: { kind: string };
    selectedWorkspaceId: string;
    selectedAgentId: string;
    sidebarVisible: boolean;
    appearance: string;
    zoomPercent: number;
    terminalPreference: { kind: string };
    usageMeter: {
      showPlanUsage: boolean;
      showPaneContext: boolean;
    };
    darkTheme: string;
    lightTheme: string;
    themeCustomizations?: Partial<KiteThemeCustomizations> | null;
    quitBehavior: string;
  };
  workspaces: Workspace[];
  agents: AgentProfile[];
}

export interface FilesEntry {
  entryId: string;
  displayName: string;
  kind: 'directory' | 'file';
  byteSize?: number;
}

export interface FilesDirectoryResponse {
  schemaVersion: number;
  resourceId: string;
  parentEntryId: string;
  entries: FilesEntry[];
}

export interface FilesResourceResponse {
  schemaVersion: number;
  resourceId: string;
  root: FilesEntry;
}

export interface FilesTextResponse {
  schemaVersion: number;
  resourceId: string;
  entryId: string;
  revision?: string;
  encoding?: string;
  lineEnding?: string;
  editable?: boolean;
  text: string;
}

export interface FilesPreviewResponse {
  schemaVersion: number;
  resourceId: string;
  entryId: string;
  mime: string;
  byteSize?: number;
  base64: string;
}

export type FilesMediaKind = 'video' | 'audio' | 'image' | 'pdf';

export interface FilesMediaInfoResponse {
  schemaVersion: number;
  resourceId: string;
  entryId: string;
  kind: FilesMediaKind;
  mime: string;
  byteSize: number;
  displayName: string;
  protocolPath: string;
}

export interface FilesEntryMutationResponse {
  schemaVersion: number;
  resourceId: string;
  parentEntryId?: string;
  oldEntryId?: string;
  relativePath: string;
  entry: FilesEntry;
}

export interface FilesEntryDeleteResponse {
  schemaVersion: number;
  resourceId: string;
  entryId: string;
  relativePath: string;
  deleted: boolean;
}

export interface BrowserNavigationError {
  code: string;
  title: string;
  message: string;
  url: string;
  isLocalhost: boolean;
  occurredAtMs: number;
}

export interface BrowserSurfaceView {
  schemaVersion: number;
  surfaceId: string;
  descriptorId: string;
  workspaceId?: string | null;
  revision: number;
  displayUrl: string;
  transportSecurity: 'secure' | 'local' | 'insecure';
  title: string;
  loading: boolean;
  canGoBack: boolean;
  canGoForward: boolean;
  visible: boolean;
  designMode: boolean;
  ownerKind?: 'user' | 'agent' | string;
  ownerThreadId?: string | null;
  agentActive?: boolean;
  statusPill?: string | null;
  pausedForAuth?: boolean;
  pauseReason?: string | null;
  takeoverRequested?: boolean;
  isolated?: boolean;
  emulatedViewport?: { width: number; height: number; mobile: boolean } | null;
  navigationError?: BrowserNavigationError | null;
  zoomFactor?: number;
  spawnedPopups?: string[];
  faviconUrl?: string | null;
  suspended?: boolean;
  discarded?: boolean;
  discardThumbnailDataUrl?: string | null;
  engine?: 'webview2' | 'local_chrome' | 'blood' | string;
}

export interface SubagentMeta {
  subagentId: string;
  action: 'spawn' | 'define' | 'message' | 'manage' | string;
  role: string;
  title?: string | null;
  typeName?: string | null;
  provider?: string | null;
  model?: string | null;
  workspaceMode?: 'inherit' | 'share' | 'branch' | string | null;
  prompt?: string | null;
  status: 'running' | 'completed' | 'failed' | 'cancelled' | string;
  transcriptUri?: string | null;
  childThreadId?: string | null;
  remoteHost?: string | null;
  swarmMemberName?: string | null;
  latestActivity?: string | null;
  stepCount: number;
}

export interface SwarmMeta {
  swarmId?: string | null;
  engine?: 'native' | 'kite' | null;
  action: 'title' | 'add' | 'post_message' | 'read_board' | 'wait' | 'status' | 'model' | 'kill' | 'channel' | string;
  swarmTitle?: string | null;
  channel?: string | null;
  memberName?: string | null;
  memberNames?: string[];
  model?: string | null;
  workspaceMode?: 'inherit' | 'share' | 'branch' | string | null;
  brief?: string | null;
  postText?: string | null;
  seq?: number | null;
  mentions?: string[];
}

export interface ActiveSubagentSummary {
  subagentId?: string | null;
  role?: string | null;
  title?: string | null;
  typeName?: string | null;
  provider?: string | null;
  model?: string | null;
  status: string;
  childThreadId?: string | null;
  swarmId?: string | null;
  swarmMemberName?: string | null;
  prompt?: string | null;
  latestActivity?: string | null;
  stepCount?: number | null;
  startedAtUnixMs?: number | null;
  updatedAtUnixMs?: number | null;
}

export interface SubagentStepPreview {
  id: string;
  kind: string;
  toolKind?: string | null;
  title: string;
  target?: string | null;
  status?: string | null;
  streaming?: boolean;
}

export interface SubagentChangedFile {
  path: string;
  additions: number;
  deletions: number;
}

export interface SubagentChangedFilesSummary {
  filesCount: number;
  addedLines: number;
  removedLines: number;
  paths?: string[];
  files?: SubagentChangedFile[];
}

export interface SubagentRunUsage {
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
}

export interface SubagentRun {
  subagentId: string;
  parentThreadId: string;
  parentToolCallId: string;
  role: string;
  title?: string | null;
  typeName?: string | null;
  provider?: string | null;
  model?: string | null;
  workspaceMode?: 'inherit' | 'share' | 'branch' | string | null;
  branchName?: string | null;
  prompt?: string | null;
  status: string;
  transcriptUri?: string | null;
  childThreadId?: string | null;
  remoteHost?: string | null;
  remoteHostName?: string | null;
  swarmMemberName?: string | null;
  latestActivity?: string | null;
  stepCount: number;
  recentSteps?: SubagentStepPreview[];
  changedFilesSummary?: SubagentChangedFilesSummary | null;
  usage?: SubagentRunUsage | null;
  items: ChatItem[];
  startedAtUnixMs: number;
  updatedAtUnixMs: number;
  completedAtUnixMs?: number | null;
  stalled?: boolean;
  stalledSinceUnixMs?: number | null;
  stallReason?: string | null;
}

export interface SwarmMember {
  name: string;
  role: string;
  title?: string | null;
  systemRole?: 'worker' | 'narrator' | 'monitor' | string | null;
  provider?: string | null;
  model?: string | null;
  effort?: string | null;
  workspaceMode?: 'inherit' | 'share' | 'branch' | string | null;
  state: 'waiting' | 'working' | 'stopped' | 'killed' | string;
  currentActivity?: string | null;
  channels: string[];
  subagentId?: string | null;
  childThreadId?: string | null;
  brief?: string | null;
  lastReadSeq?: number;
  lastActiveUnixMs?: number | null;
  failureMessage?: string | null;
  failureKind?: 'error' | 'quota' | string | null;
}

export interface SwarmBoardPost {
  seq: number;
  author: string;
  channel: string;
  text: string;
  mentions: string[];
  createdAtUnixMs: number;
}

export interface SwarmChannel {
  name: string;
  topic?: string | null;
  archived?: boolean;
}

export interface SwarmOverviewRef {
  seq?: number;
  member?: string;
}

export interface SwarmOverviewAction {
  type: 'open_conv' | 'board_post' | 'file' | 'url';
  target: string;
  label?: string;
}

export interface SwarmOverviewAttentionItem {
  id: string;
  kind: 'decision' | 'failure' | 'review' | 'stuck' | 'quota' | 'error' | 'fyi';
  severity?: 'high' | 'med' | 'low';
  title: string;
  why?: string;
  refs?: SwarmOverviewRef[];
  actions?: SwarmOverviewAction[];
}

export interface SwarmOverviewWorkstream {
  id: string;
  title: string;
  owners?: string[];
  state: 'queued' | 'active' | 'blocked' | 'review' | 'done' | 'failed';
  note?: string;
  refs?: SwarmOverviewRef[];
  actions?: SwarmOverviewAction[];
}

export interface SwarmOverviewMilestone {
  id: string;
  text: string;
  refs?: SwarmOverviewRef[];
}

export interface SwarmOverviewThreadGroup {
  id?: string;
  title: string;
  goal?: string;
  now?: string;
  state?: string;
  workstreams: string[];
  attention?: string[];
}

export interface SwarmOverviewView {
  version?: number;
  as_of_seq?: number;
  updated_at?: string;
  headline?: string;
  goal?: { title?: string; line?: string };
  phase?: { label: string; index?: number; total?: number };
  attention?: SwarmOverviewAttentionItem[];
  workstreams?: SwarmOverviewWorkstream[];
  threads?: SwarmOverviewThreadGroup[];
  milestones?: SwarmOverviewMilestone[];
  risks?: SwarmOverviewMilestone[];
  feedback_ack?: { through_seq?: number; text?: string };
}

export interface SwarmSystemAttentionItem {
  id: string;
  kind: 'error' | 'quota' | 'stuck';
  member: string;
  childThreadId?: string | null;
  text: string;
  detail?: string | null;
  sinceUnixMs?: number | null;
}

export interface SwarmState {
  swarmId: string;
  engine?: 'native' | 'kite' | null;
  title: string;
  coordinatorModel?: string | null;
  members: SwarmMember[];
  posts: SwarmBoardPost[];
  channels: SwarmChannel[];
  lastCoordinatorWakeSeq?: number;
  humanLastReadSeq?: number;
  viewJson?: SwarmOverviewView | null;
  viewHtml?: string | null;
  viewUpdatedAtUnixMs?: number | null;
  viewError?: string | null;
  systemAttention?: SwarmSystemAttentionItem[];
}

export interface ProviderSlashCommand {
  name: string;
  description?: string;
  inputHint?: string;
}

export interface ChatThread {
  schemaVersion: number;
  revision: string;
  id: string;
  profileId: string | null;
  provider: 'claude' | 'codex' | 'cursor' | 'grok' | 'opencode' | 'antigravity' | 'gemini';
  providerSessionId?: string | null;
  title: string;
  titleOrigin?: string | null;
  items: ChatItem[];
  mode: 'acceptEdits' | 'fullAccess' | 'readOnly';
  plan: boolean;
  model: string | null;
  status: 'idle' | 'running' | 'waiting' | 'error';
  usage: {
    inputTokens: number;
    outputTokens: number;
    costUsd: number;
    cachedInputTokens?: number;
    contextUsedTokens?: number;
    contextWindowTokens?: number;
    durationSeconds?: number;
  };
  workspaceId: string | null;
  workingDirectory?: string | null;
  worktreePath?: string | null;
  pinned: boolean;
  parentThreadId?: string | null;
  parentToolCallId?: string | null;
  startedByAgent?: boolean;
  sideChat?: boolean;
  subagentRole?: string | null;
  workspaceMode?: 'inherit' | 'share' | 'branch' | string | null;
  swarmId?: string | null;
  swarmMemberName?: string | null;
  campaignId?: string | null;
  campaignStage?: string | null;
  subagentRuns?: SubagentRun[];
  activeSubagents?: ActiveSubagentSummary[];
  swarmState?: SwarmState | null;
  quotaHandoffOffer?: QuotaHandoffOffer | null;
  contextUsage?: ContextUsageFacts | null;
  compactionCheckpoint?: Record<string, unknown> | null;
  sessionState?: string;
  isWarm?: boolean;
  isSettled?: boolean;
  unread?: boolean;
  availableCommands?: ProviderSlashCommand[];
  createdAtUnixMs: number;
  updatedAtUnixMs: number;
}

export type TaskListStatus = 'pending' | 'in_progress' | 'completed' | 'skipped' | 'failed';

export interface TaskListEntry {
  content: string;
  status: TaskListStatus;
  activeForm?: string | null;
  taskId?: string | null;
}

export interface TaskListOp {
  kind: 'create' | 'update' | string;
  taskId?: string | null;
  content?: string | null;
  status?: TaskListStatus | 'deleted' | null;
  activeForm?: string | null;
}

export interface TaskListMeta {
  tasks: TaskListEntry[];
  explanation?: string | null;
  planId?: string | null;
  removed?: boolean;
  sourceTool?: string | null;
  op?: TaskListOp | null;
}

export interface WorkItemAnswerMeta {
  itemId: string;
  title: string;
  decisionLabel: string;
}

export interface ChatItem {
  id: string;
  kind: 'user' | 'assistant' | 'reasoning' | 'tool' | 'command' | 'error' | 'note' | 'quotaHandoff' | 'compaction';
  text: string;
  title: string | null;
  detail: string | null;
  status: 'inProgress' | 'running' | 'pending' | 'waiting' | 'completed' | 'failed' | 'ready' | null;
  streaming: boolean;
  exitCode: number | null;
  createdAtUnixMs: number;
  attachments: unknown[];
  handoffOffer?: QuotaHandoffOffer;
  toolName?: string | null;
  toolKind?: 'commandExecution' | 'fileChange' | 'mcpToolCall' | 'webSearch' | 'dynamicToolCall' | 'planUpdate' | 'taskList' | 'subagent' | 'swarm' | string | null;
  serverName?: string | null;
  command?: string | null;
  filePath?: string | null;
  addedLines?: number | null;
  removedLines?: number | null;
  durationSeconds?: number | null;
  subagentMeta?: SubagentMeta | null;
  swarmMeta?: SwarmMeta | null;
  taskList?: TaskListMeta | null;
  parentToolUseId?: string | null;
  internalDispatch?: boolean;
  internalCompaction?: boolean;
  inputSource?: 'voice' | 'text';
  delegatedThreadId?: string | null;
  delegatedMode?: 'chat' | 'agents';
  workItemAnswer?: WorkItemAnswerMeta | null;
  compaction?: CompactionItemMeta | null;
}

export interface NotificationRecord {
  id: string;
  runId?: string;
  target?: {
    source: 'agentChat' | 'codeThread' | 'codeTerminal' | 'terminal' | 'task' | 'accountVault' | 'campaigns' | string;
    id: string;
  };
  profileId?: string | null;
  routineId?: string | null;
  actorName?: string | null;
  threadTitle?: string | null;
  workspaceId?: string | null;
  module?: 'agent' | 'code' | 'chat' | null;
  kind?: {
    kind: 'settled' | 'needsInput' | 'autoSwitchConfirm' | 'modelQuotaExhausted' | 'campaignQuotaWarning' | 'campaignQuotaPaused' | string;
    outcome?: 'completed' | 'failed' | 'cancelled' | string;
    requestKind?:
      | 'toolApproval'
      | 'question'
      | 'unknown'
      | 'model_mismatch'
      | 'unverified_catalog'
      | 'busy_terminals_ask'
      | string;
  };
  title?: string | null;
  body?: string | null;
  confirmationId?: string | null;
  autoSwitchConfirm?: PendingAutoSwitchConfirmation | null;
  resolution?: 'answered' | 'attended' | 'runSettled' | 'abandoned' | string | null;
  createdAtUnixMs: number;
  isRead: boolean;
  isWaitingForInput?: boolean;
}

export interface NotificationsSnapshot {
  schemaVersion: number;
  revision: number;
  records: NotificationRecord[];
  unreadCount: number;
  openInputRequestCount: number;
  authorization: string;
  preferences: {
    schemaVersion: number;
    osNotificationsEnabled: boolean;
    finishSoundEnabled: boolean;
    inputRequestsEnabled: boolean;
  };
  archiveReadOnly: boolean;
  openRecordId: string | null;
}

export type RoutineCadence =
  | { kind: 'interval'; seconds: number }
  | { kind: 'clock'; hour: number; minute: number; weekdays: number[] | null };

export interface RoutineItem {
  id: string;
  agentId: string;
  name: string;
  prompt: string;
  cadence: RoutineCadence;
  enabled: boolean;
  author: 'builder' | 'agent';
  workspaceId: string | null;
  createdAtUnixMs: number;
  nextRunAtUnixMs: number;
  lastRunAtUnixMs: number | null;
  lastRunThreadId: string | null;
  lastError: string | null;
}

export interface RoutineCollection {
  schemaVersion: number;
  routines: RoutineItem[];
  agentRevisions: Array<{ agentId: string; revision: string }>;
  runNowAvailability: {
    available: boolean;
    reason: string;
  };
}

export interface CachedQuotaWindow {
  name: string;
  remainingPercent: number;
  isExhausted: boolean;
  resetsAt?: string | null;
  timeUntilResetMs?: number | null;
  updatedAtUnixMs: number;
}

export interface AutoSwitchPolicy {
  enabled: boolean;
  triggerThresholdPercent: number;
  selectionStrategy: 'highest_quota' | 'priority_order' | string;
  priorityOrder: string[];
  excludedAccountIds: string[];
  modelMismatchPolicy: 'confirm_notification' | 'auto_fallback' | string;
  busyTerminalsPolicy: 'wait_idle' | 'ask' | 'interrupt' | string;
  autoContinueChatTurn: boolean;
  cooldownSeconds: number;
  maxConsecutiveSwitches: number;
}

export interface AutoSwitchRuntimeStatus {
  paused: boolean;
  pauseReason?: string | null;
  cooldownUntilMs?: number | null;
  recentSwitchCount: number;
  nextResetAt?: string | null;
  nextResetMs?: number | null;
  lastErrorCode?: string | null;
  residualProcessCount?: number | null;
  baseAppTitles?: string[];
}

export interface AutoSwitchBusySessionSummary {
  sessionId: string;
  engine: string;
  workspaceId?: string | null;
  paneId?: string | null;
  cwd: string;
  busy: boolean;
  reasons: string[];
  lastOutputAgeMs?: number | null;
  presentationLive: boolean;
}

export interface PendingAutoSwitchConfirmation {
  confirmationId: string;
  provider: string;
  fromAccountId?: string | null;
  fromAccountLabel: string;
  fromEmail?: string | null;
  toAccountId: string;
  toAccountLabel: string;
  toEmail?: string | null;
  toPlanName?: string | null;
  sourcePlanName?: string | null;
  requestedModel?: string | null;
  suggestedFallbackModel?: string | null;
  availableTargetModels: string[];
  threadId?: string | null;
  handoffPrompt?: string | null;
  busySessions: AutoSwitchBusySessionSummary[];
  reason: 'model_mismatch' | 'unverified_catalog' | 'busy_terminals_ask' | string;
  createdAtUnixMs: number;
  expiresAtUnixMs: number;
}

export interface AutoSwitchExecutedEvent {
  provider: string;
  confirmationId?: string | null;
  fromAccountId?: string | null;
  fromAccountLabel: string;
  toAccountId: string;
  toAccountLabel: string;
  appliedModel?: string | null;
  modelAdjusted?: boolean;
  autoContinueChatTurn?: boolean;
  compatibility?: string;
  triggerSource?: string;
  threadId?: string | null;
  resumedThreadId?: string | null;
}

export interface AutoSwitchStatusEvent {
  provider: string;
  status: AutoSwitchRuntimeStatus;
}

export interface SavedAccountProfile {
  id: string;
  provider: string;
  label: string;
  email: string | null;
  planName: string | null;
  isActive: boolean;
  lastUsedUnixMs: number;
  primaryRemainingPercent: number | null;
  primaryResetAt: string | null;
  timeUntilResetMs: number | null;
  credentialStatus?: 'valid' | 'expired_no_refresh' | 'missing_tokens' | 'corrupt' | 'missing_file' | string | null;
  hasRefreshToken?: boolean;
  quotaWindows?: CachedQuotaWindow[];
  availableModelIds?: string[];
  modelsUpdatedAtUnixMs?: number | null;
}

export interface AntigravityAuthTelemetry {
  authMode: 'oauth' | 'api_key_override' | 'none' | string;
  authModeLabel?: string | null;
  cliEmail?: string | null;
  credEmail?: string | null;
  ideEmail?: string | null;
  splitBrainWarning?: boolean | string | null;
  splitBrainMessage?: string | null;
  hasRefreshToken?: boolean;
  expiresAtMs?: number | null;
  hasExplicitApiKeyOverride?: boolean;
  ambientGeminiApiKeyDetected?: boolean;
}

export interface ContinuationSuggestion {
  kind: 'account' | 'provider';
  id: string;
  provider: string;
  title: string;
  subtitle: string;
  remainingPercent: number;
  resetAt: string | null;
  isRecommended: boolean;
}

export interface QuotaHandoffOffer {
  failedProvider: string;
  reason: string;
  partialOutput: string;
  handoffPrompt: string;
  suggestions: ContinuationSuggestion[];
  offeredAtUnixMs: number;
}

export type BrowserApprovalKind = 'navigation' | 'js_eval' | 'download' | string;
export type BrowserApprovalDecision = 'allow_once' | 'allow_domain' | 'deny';

export interface PendingBrowserApproval {
  id: string;
  kind: BrowserApprovalKind;
  url: string;
  ruleHint: string;
  reason: string;
  surfaceId?: string | null;
  threadId?: string | null;
  createdAtMs: number;
}

export interface BrowserDomainRule {
  pattern: string;
  decision: unknown;
}

export type BrowserEngineMode = 'webview2' | 'disabled';

export type AgentBrowserEngine = 'built_in_isolated' | 'local_chrome' | 'webview2' | 'blood';

export type BloodTransportMode = 'auto' | 'native' | 'wsl' | 'docker' | 'external';

export interface BloodRuntimeConfig {
  transport: BloodTransportMode;
  binaryPath?: string | null;
  externalCdpUrl?: string | null;
  wslDistro?: string | null;
}

export interface LocalChromeConfig {
  browserKind?: string | null;
  executablePath?: string | null;
  profileDirectory?: string | null;
  userDataDir?: string | null;
  cdpPort?: number | null;
}

export interface TabDiscardPolicy {
  maxLiveUserTabs: number;
  maxLiveAgentTabs: number;
  agentDiscardIdleSecs: number;
  userDiscardIdleSecs: number;
  blockMediaInAgentTabs: boolean;
  blockTrackersInHumanTabs: boolean;
}

export interface BrowserEngineStatus {
  engineMode: BrowserEngineMode;
  agentEngine: AgentBrowserEngine;
  bloodRuntime: BloodRuntimeConfig;
  effectiveTransport: BloodTransportMode | null;
  bloodInstalled: boolean;
  bloodBinaryPath: string | null;
  bloodVersion: string | null;
  bloodRunning: boolean;
  bloodCdpUrl: string | null;
  dockerAvailable: boolean;
  wslDistros: string[];
  nativeCdpSupported: boolean;
  activeWebview2Surfaces: number;
  activeBloodSurfaces: number;
  lastError: string | null;
  discardedSurfacesCount?: number;
  chromeAttachConnected?: boolean;
  chromeAttachEndpoint?: string | null;
  chromeAttachProfile?: string | null;
  chromeAttachBrowserName?: string | null;
  localChrome?: LocalChromeConfig;
}

export interface BrowserActuationPolicy {
  rules: BrowserDomainRule[];
  autoAllowDiscoveredLoopback: boolean;
  jsEvalPolicy: 'ask' | 'allow' | 'deny' | string;
  jsEvalAllowedDomains: string[];
  allowCrossOriginIframes: boolean;
  downloadRules?: BrowserDomainRule[];
  downloadDir?: string | null;
  engineMode?: BrowserEngineMode;
  agentEngine?: AgentBrowserEngine;
  bloodRuntime?: BloodRuntimeConfig;
  localChrome?: LocalChromeConfig;
  discardPolicy?: TabDiscardPolicy;
}

export interface ModelPricingRowView {
  modelPattern: string;
  inputUsdPer1m: number;
  cachedInputUsdPer1m: number;
  outputUsdPer1m: number;
  imageTokensPerShot: number;
  updatedAt: number;
}

export interface BrowserCostRunView {
  sessionId: string;
  threadId?: string | null;
  agent: string;
  provider: string;
  model: string;
  lastOrigin: string;
  actionCount: number;
  rawTokens: number;
  deliveredTokens: number;
  tokensSaved: number;
  screenshotCount: number;
  screenshotDedupHits: number;
  recipeReplays: number;
  axStubs: number;
  axDiffs: number;
  chromeStrips: number;
  baselineUsd: number;
  actualUsd: number;
  savedUsd: number;
  costReductionPct: number;
  startedAt: number;
  updatedAt: number;
}

export interface BrowserCostTotalsView {
  runs: number;
  actionCount: number;
  rawTokens: number;
  deliveredTokens: number;
  tokensSaved: number;
  savingsPercent: number;
  screenshotCount: number;
  screenshotDedupHits: number;
  recipeReplays: number;
  axStubs: number;
  axDiffs: number;
  chromeStrips: number;
  baselineUsd: number;
  actualUsd: number;
  savedUsd: number;
  costReductionPct: number;
}

export interface BrowserCostSummaryView {
  lifetime: BrowserCostTotalsView;
  session: BrowserCostTotalsView;
  recentRuns: BrowserCostRunView[];
  pricing: ModelPricingRowView[];
}


