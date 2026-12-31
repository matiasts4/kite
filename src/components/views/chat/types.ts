import type {
  ActiveSubagentSummary,
  ChatThread,
  SubagentChangedFilesSummary,
  SubagentMeta,
  SwarmMeta,
  SubagentRun,
  SwarmMember,
  SwarmBoardPost,
  SwarmChannel,
  SwarmState,
} from '../../../types';
import type {
  ChatProviderDescriptor,
  ChatProviderModelOption,
  ChatProviderStatus,
  ChatProviderTransportKind,
} from '../../../lib/ipc/chat';
import type { ProposedPlan } from './ChatPlanPanel';

export type {
  ActiveSubagentSummary,
  SubagentMeta,
  SwarmMeta,
  SubagentRun,
  SwarmMember,
  SwarmBoardPost,
  SwarmChannel,
  SwarmState,
};

export const CHAT_PROVIDER_IDS = [
  'antigravity',
  'grok',
  'codex',
  'claude',
  'cursor',
  'opencode',
  'opencode2',
  'gemini',
  'copilot',
  'kimi',
  'droid',
  'kiro',
  'cline',
  'goose',
  'qwen-code',
  'hermes',
  'aug',
  'devin',
  'omp',
  'kilo',
  'mimo-code',
  'codebuddy',
  'pi',
] as const;

export type ChatProvider = (typeof CHAT_PROVIDER_IDS)[number];

const CHAT_PROVIDER_SET: ReadonlySet<string> = new Set(CHAT_PROVIDER_IDS);

export function isChatProvider(value: unknown): value is ChatProvider {
  return typeof value === 'string' && CHAT_PROVIDER_SET.has(value);
}

export type ChatMode = 'acceptEdits' | 'fullAccess' | 'readOnly';

export interface ApprovalSensitiveGate {
  matchedModules: string[];
  matchedPaths?: string[];
  reason?: string;
  severity?: string;
  allowRiskyCommandsForSession?: boolean;
}

export interface ApprovalRequest {
  id: string;
  toolName: string;
  title: string;
  detail: string | null;
  risk: string;
  impact: string;
  sensitiveGate?: ApprovalSensitiveGate | null;
  decidingLayer?: string;
  decidingLabel?: string;
  decisionReason?: string;
  providerClampNotice?: string;
}

export interface DiffLine {
  kind: 'context' | 'added' | 'removed' | 'hunk' | 'meta';
  oldNumber?: number | null;
  newNumber?: number | null;
  text: string;
}

export interface DiffData {
  lines: DiffLine[];
  truncated?: boolean;
  rawPatch?: string | null;
}

export interface EffortChoice {
  id: string;
  label: string;
  detail?: string;
}

export const EFFORT_LABELS: Record<string, string> = {
  none: 'Off',
  off: 'Off',
  minimal: 'Minimal',
  low: 'Low',
  medium: 'Medium',
  high: 'High',
  xhigh: 'Very High',
  'x-high': 'Very High',
  'extra-high': 'Very High',
  extra_high: 'Very High',
  'extra high': 'Very High',
  'very-high': 'Very High',
  'very high': 'Very High',
  overthinking: 'Overthinking',
  overthink: 'Overthinking',
  max: 'Max',
  ultra: 'Ultra',
};

export const EFFORT_DETAILS: Record<string, string> = {
  none: 'No extra reasoning budget',
  off: 'No extra reasoning budget',
  minimal: 'Fastest minimal reasoning for direct answers',
  low: 'Quick responses with focused reasoning',
  medium: 'Balanced reasoning for everyday tasks',
  high: 'Deep reasoning and thorough analysis',
  xhigh: 'Intensive multi-step reasoning and verification',
  'x-high': 'Intensive multi-step reasoning and verification',
  'extra-high': 'Intensive multi-step reasoning and verification',
  extra_high: 'Intensive multi-step reasoning and verification',
  'extra high': 'Intensive multi-step reasoning and verification',
  'very-high': 'Intensive multi-step reasoning and verification',
  'very high': 'Intensive multi-step reasoning and verification',
  overthinking: 'Exhaustive deliberation with deep self-critique',
  overthink: 'Exhaustive deliberation with deep self-critique',
  max: 'Maximum compute budget and formal verification',
  ultra: 'Ultra reasoning pushed to the model ceiling',
};

export const DEFAULT_EFFORT_CHOICES: EffortChoice[] = [
  { id: 'low', label: 'Low', detail: 'Quick responses with focused reasoning' },
  { id: 'medium', label: 'Medium', detail: 'Balanced reasoning for everyday tasks' },
  { id: 'high', label: 'High', detail: 'Deep reasoning and thorough analysis' },
];

export interface ReflectionCandidate {
  agentId: string;
  note: string;
  summary: string;
  learningId?: string;
  category?: string;
  sourceKind?: string;
  sourceRef?: string;
}

export interface AutonomousActionWhy {
  decidingLayer: string;
  decidingLabel: string;
  reason: string;
}

export interface AutonomousActionLedgerEntry {
  id: string;
  threadId: string;
  runId: string;
  itemId?: string | null;
  toolName: string;
  actionSummary: string;
  targetPath?: string | null;
  command?: string | null;
  why: AutonomousActionWhy;
  checkpointRef?: string | null;
  undoKind?: 'checkpoint' | 'branch_revert' | 'commit_revert' | string | null;
  undoTarget?: string | null;
  undoable: boolean;
  undone?: boolean;
  undoneAtUnixMs?: number | null;
  createdAtUnixMs: number;
}

import type { DriverOrchestratorConfig, OrchestratorRoleSelection, OrchestratorSelection } from '../../../lib/session/types';

export type { DriverOrchestratorConfig, OrchestratorRoleSelection, OrchestratorSelection };

export interface OrchestratorCatalogConfig {
  planners: ModelOption[];
  executors: ModelOption[];
  current: OrchestratorSelection;
  defaults: OrchestratorSelection;
}

export interface RemoteThreadHostMeta {
  nodeId: string;
  nodeName: string;
  hostOs?: string | null;
  remoteWorkspaceId?: string | null;
  remoteWorkspaceName?: string | null;
  branch?: string | null;
  syncState: 'synced' | 'syncing' | 'offline';
  pendingOutboxCount?: number;
  estopActive?: boolean;
  estopReason?: string | null;
}

export interface TurnFailure {
  kind: 'usageLimit' | 'authRequired' | 'networkError' | 'cliUsageError' | 'processError';
  message: string;
  resetAtUnixMs?: number | null;
  provider?: string;
}

export interface ExtendedChatThread extends Omit<ChatThread, 'provider'> {
  provider: ChatProvider;
  remoteHost?: RemoteThreadHostMeta | null;
  titleOrigin?: string | null;
  hasContent?: boolean;
  pendingApproval?: ApprovalRequest | null;
  pendingApprovals?: ApprovalRequest[] | null;
  reflectionCandidate?: ReflectionCandidate | null;
  effort?: string | null;
  orchestrator?: OrchestratorSelection | null;
  agent?: string | null;
  workMode?: string | null;
  diff?: DiffData | null;
  plans?: ProposedPlan[];
  activePlanId?: string | null;
  activePlan?: ProposedPlan | null;
  /** Connection the next send binds to, when that connection verified the
   * provider's local spawn endpoint. Both fields are set together or not at all. */
  connectionId?: string | null;
  supportedEndpoint?: string | null;
  /** Set when the user stopped the turn. Cleared when the next turn starts. */
  stoppedByBuilder?: boolean;
  turnFailure?: TurnFailure | null;
  snoozedUntil?: number | null;
  isolatedCheckout?: boolean;
  providerCanRewind?: boolean;
  checkpointRef?: string | null;
  runCheckpoints?: Record<string, string>;
  actionLedger?: AutonomousActionLedgerEntry[];
  parentThreadId?: string | null;
  startedByAgent?: boolean;
  sideChat?: boolean;
  subagentRole?: string | null;
  campaignId?: string | null;
  campaignStage?: string | null;
  usageReported?: boolean;
  contextWindowTokens?: number;
  queuedRuns?: QueuedRunItem[];
  totalItemsCount?: number;
  loadedFromIndex?: number;
  hasEarlierItems?: boolean;
  earlierTurnIndex?: EarlierTurnIndexEntry[];
  lastTurnAtUnixMs?: number | null;
  changedFilesSummary?: SubagentChangedFilesSummary | Array<{ path: string; additions: number; deletions: number }> | null;
  earlierChangedFilesSummary?: SubagentChangedFilesSummary | Array<{ path: string; additions: number; deletions: number }> | null;
  isHydratingTail?: boolean;
  pendingUserInput?: {
    requestId?: string;
    questions?: Array<{
      id: string;
      header: string;
      options: string[];
      allowCustomAnswer?: boolean;
      allowAttachments?: boolean;
      multiSelect?: boolean;
    }>;
  } | null;
}

export function getActivePlan(thread: ExtendedChatThread): ProposedPlan | null {
  if (thread.activePlan) return thread.activePlan;
  if (thread.plans && thread.activePlanId) {
    return thread.plans.find((p) => p.id === thread.activePlanId) ?? null;
  }
  return null;
}

export interface EarlierTurnIndexEntry {
  userItemId: string;
  promptText: string;
  assistantPreview?: string | null;
  hasAttachments?: boolean;
  hasWorkItems?: boolean;
  workPreview?: string | null;
  createdAtUnixMs?: number;
}

export interface ChatAttachment {
  resourceId: string;
  displayName: string;
  isDirectory: boolean;
  byteSize: number | null;
  mimeType?: string | null;
  path?: string | null;
  previewDataUrl?: string | null;
}

export interface QueuedRunItem {
  id: string;
  text: string;
  attachments?: ChatAttachment[];
  createdAtUnixMs?: number;
}

export interface ModelOption {
  id: string;
  name: string;
  description?: string;
  supportsEffort?: boolean;
  effortLevels?: (EffortChoice | string)[];
  defaultEffort?: string | null;
}

export interface LiveChatRun {
  runId?: string;
  threadId: string;
  profileId: string | null;
  workspaceId: string | null;
  provider: string;
  title: string;
  needsYou: boolean;
  parentThreadId?: string | null;
  startedByAgent?: boolean;
  sideChat?: boolean;
  startedAtUnixMs: number;
  nextSequence?: number;
  line: string | null;
}

/** Sentinel row for "let the connected program choose". Never a CLI model id. */
export const AUTOMATIC_MODEL_ID = 'automatic';

export interface ProviderCatalogEntry {
  label: string;
  vendor: string;
  engineId?: string;
  defaultModel: string;
  modes: ChatMode[];
  models: ModelOption[];
  isDynamic?: boolean;
  supportsEffort?: boolean;
  transportKind?: ChatProviderTransportKind;
  status?: ChatProviderStatus;
  minVersion?: string | null;
  detectedVersion?: string | null;
  accountHomeVariable?: string | null;
  supportsMultiplex?: boolean;
}

const DEFAULT_MODES: ChatMode[] = ['readOnly', 'acceptEdits', 'fullAccess'];

export const PROVIDER_CATALOG: Record<ChatProvider, ProviderCatalogEntry> = {
  antigravity: {
    label: 'Antigravity',
    vendor: 'Google DeepMind',
    engineId: 'antigravity',
    defaultModel: '',
    modes: [...DEFAULT_MODES],
    isDynamic: true,
    models: [],
    transportKind: 'acp',
    supportsMultiplex: true,
  },
  grok: {
    label: 'Grok Build',
    vendor: 'xAI',
    engineId: 'grok',
    defaultModel: '',
    modes: [...DEFAULT_MODES],
    isDynamic: true,
    models: [],
    transportKind: 'acp',
    supportsMultiplex: true,
  },
  codex: {
    label: 'Codex',
    vendor: 'OpenAI',
    engineId: 'codex',
    defaultModel: '',
    modes: [...DEFAULT_MODES],
    isDynamic: true,
    models: [],
    transportKind: 'codex-app-server',
  },
  claude: {
    label: 'Claude Code',
    vendor: 'Anthropic',
    engineId: 'claude-code',
    defaultModel: '',
    modes: [...DEFAULT_MODES],
    isDynamic: true,
    models: [],
    transportKind: 'claude-stream-json',
  },
  cursor: {
    label: 'Cursor Agent',
    vendor: 'Cursor',
    engineId: 'cursor',
    defaultModel: '',
    modes: [...DEFAULT_MODES],
    isDynamic: true,
    models: [],
    transportKind: 'acp',
  },
  opencode: {
    label: 'OpenCode',
    vendor: 'OpenCode',
    engineId: 'open-code',
    defaultModel: '',
    modes: [...DEFAULT_MODES],
    isDynamic: true,
    models: [],
    transportKind: 'opencode-http',
    supportsMultiplex: true,
  },
  opencode2: {
    label: 'OpenCode ACP',
    vendor: 'OpenCode',
    engineId: 'opencode2',
    defaultModel: '',
    modes: [...DEFAULT_MODES],
    isDynamic: true,
    models: [],
    transportKind: 'acp',
  },
  gemini: {
    label: 'Gemini CLI',
    vendor: 'Google',
    engineId: 'gemini',
    defaultModel: '',
    modes: [...DEFAULT_MODES],
    isDynamic: true,
    models: [],
    transportKind: 'gemini-cli',
  },
  copilot: {
    label: 'GitHub Copilot',
    vendor: 'GitHub',
    engineId: 'github-copilot',
    defaultModel: '',
    modes: [...DEFAULT_MODES],
    isDynamic: true,
    models: [],
    transportKind: 'acp',
  },
  kimi: {
    label: 'Kimi Code',
    vendor: 'Moonshot AI',
    engineId: 'kimi',
    defaultModel: '',
    modes: [...DEFAULT_MODES],
    isDynamic: true,
    models: [],
    transportKind: 'acp',
  },
  droid: {
    label: 'Droid',
    vendor: 'Factory',
    engineId: 'droid',
    defaultModel: '',
    modes: [...DEFAULT_MODES],
    isDynamic: true,
    models: [],
    transportKind: 'acp',
  },
  kiro: {
    label: 'Kiro',
    vendor: 'Amazon',
    engineId: 'kiro',
    defaultModel: '',
    modes: [...DEFAULT_MODES],
    isDynamic: true,
    models: [],
    transportKind: 'acp',
  },
  cline: {
    label: 'Cline',
    vendor: 'Cline',
    engineId: 'cline',
    defaultModel: '',
    modes: [...DEFAULT_MODES],
    isDynamic: true,
    models: [],
    transportKind: 'acp',
  },
  goose: {
    label: 'Goose',
    vendor: 'Block',
    engineId: 'goose',
    defaultModel: '',
    modes: [...DEFAULT_MODES],
    isDynamic: true,
    models: [],
    transportKind: 'acp',
  },
  'qwen-code': {
    label: 'Qwen Code',
    vendor: 'Alibaba',
    engineId: 'qwen-code',
    defaultModel: '',
    modes: [...DEFAULT_MODES],
    isDynamic: true,
    models: [],
    transportKind: 'acp',
  },
  hermes: {
    label: 'Hermes',
    vendor: 'Nous Research',
    engineId: 'hermes',
    defaultModel: '',
    modes: [...DEFAULT_MODES],
    isDynamic: true,
    models: [],
    transportKind: 'acp',
  },
  aug: {
    label: 'Augment',
    vendor: 'Augment Code',
    engineId: 'aug',
    defaultModel: '',
    modes: [...DEFAULT_MODES],
    isDynamic: true,
    models: [],
    transportKind: 'acp',
  },
  devin: {
    label: 'Devin',
    vendor: 'Cognition',
    engineId: 'devin',
    defaultModel: '',
    modes: [...DEFAULT_MODES],
    isDynamic: true,
    models: [],
    transportKind: 'acp',
  },
  omp: {
    label: 'Oh My Pi',
    vendor: 'Oh My Pi',
    engineId: 'omp',
    defaultModel: '',
    modes: [...DEFAULT_MODES],
    isDynamic: true,
    models: [],
    transportKind: 'acp',
  },
  kilo: {
    label: 'Kilo Code',
    vendor: 'Kilo',
    engineId: 'kilo',
    defaultModel: '',
    modes: [...DEFAULT_MODES],
    isDynamic: true,
    models: [],
    transportKind: 'acp',
  },
  'mimo-code': {
    label: 'MiMo Code',
    vendor: 'Xiaomi',
    engineId: 'mimo-code',
    defaultModel: '',
    modes: [...DEFAULT_MODES],
    isDynamic: true,
    models: [],
    transportKind: 'acp',
  },
  codebuddy: {
    label: 'CodeBuddy',
    vendor: 'Tencent',
    engineId: 'codebuddy',
    defaultModel: '',
    modes: [...DEFAULT_MODES],
    isDynamic: true,
    models: [],
    transportKind: 'acp',
  },
  pi: {
    label: 'Pi',
    vendor: 'Pi',
    engineId: 'pi',
    defaultModel: '',
    modes: [...DEFAULT_MODES],
    isDynamic: true,
    models: [],
    transportKind: 'pi-rpc',
  },
};

function mapDescriptorModels(models?: readonly ChatProviderModelOption[]): ModelOption[] {
  if (!Array.isArray(models) || models.length === 0) return [];
  return models
    .filter((m) => Boolean(m && typeof m.id === 'string' && m.id.trim().length > 0))
    .map((m) => ({
      id: m.id,
      name: m.name || m.label || m.id,
      ...(typeof m.supportsEffort === 'boolean' ? { supportsEffort: m.supportsEffort } : {}),
      ...(Array.isArray(m.effortLevels) ? { effortLevels: m.effortLevels } : {}),
      ...(m.defaultEffort !== undefined ? { defaultEffort: m.defaultEffort } : {}),
    }));
}

/**
 * Merges live backend `list_chat_providers` descriptors onto the seeded 23-provider
 * catalog without dropping providers whose CLI binary is missing, too old, or signed out.
 */
export function mergeProviderCatalog(
  descriptors: readonly ChatProviderDescriptor[],
  baseCatalog: Record<ChatProvider, ProviderCatalogEntry> = PROVIDER_CATALOG
): Record<ChatProvider, ProviderCatalogEntry> & Record<string, ProviderCatalogEntry> {
  const merged: Record<string, ProviderCatalogEntry> = {};
  for (const key of Object.keys(baseCatalog) as ChatProvider[]) {
    const entry = baseCatalog[key];
    merged[key] = { ...entry, modes: [...entry.modes], models: [...entry.models] };
  }

  for (const desc of descriptors) {
    const rawId = (desc.id || '').trim().toLowerCase();
    if (!rawId) continue;
    const key = isChatProvider(rawId) ? rawId : rawId;
    const existing = merged[key];
    const mappedModels = mapDescriptorModels(desc.models);
    merged[key] = {
      label: desc.label?.trim() || existing?.label || rawId,
      vendor: desc.vendor?.trim() || existing?.vendor || '',
      engineId: desc.engineId?.trim() || existing?.engineId || rawId,
      defaultModel: existing?.defaultModel ?? '',
      modes: existing?.modes ? [...existing.modes] : [...DEFAULT_MODES],
      models: mappedModels.length > 0 ? mappedModels : existing?.models ?? [],
      isDynamic: existing?.isDynamic ?? true,
      supportsEffort: desc.supportsEffort ?? existing?.supportsEffort,
      transportKind: desc.transportKind || existing?.transportKind,
      status: desc.status,
      minVersion: desc.minVersion ?? existing?.minVersion ?? null,
      detectedVersion: desc.detectedVersion ?? existing?.detectedVersion ?? null,
      accountHomeVariable: desc.accountHomeVariable ?? existing?.accountHomeVariable ?? null,
      supportsMultiplex: desc.supportsMultiplex ?? existing?.supportsMultiplex,
    };
  }

  return merged as Record<ChatProvider, ProviderCatalogEntry> & Record<string, ProviderCatalogEntry>;
}

const ENGINE_TO_PROVIDER_MAP: Record<string, ChatProvider> = {
  claude: 'claude',
  'claude-code': 'claude',
  codex: 'codex',
  grok: 'grok',
  'open-code': 'opencode',
  opencode: 'opencode',
  opencode2: 'opencode2',
  'open-code-2': 'opencode2',
  'opencode-2': 'opencode2',
  'opencode-acp': 'opencode2',
  cursor: 'cursor',
  'cursor-agent': 'cursor',
  gemini: 'gemini',
  'gemini-cli': 'gemini',
  copilot: 'copilot',
  'github-copilot': 'copilot',
  kimi: 'kimi',
  'kimi-code': 'kimi',
  droid: 'droid',
  kiro: 'kiro',
  'kiro-cli': 'kiro',
  cline: 'cline',
  goose: 'goose',
  'qwen-code': 'qwen-code',
  qwen: 'qwen-code',
  hermes: 'hermes',
  'hermes-agent': 'hermes',
  aug: 'aug',
  auggie: 'aug',
  augment: 'aug',
  devin: 'devin',
  omp: 'omp',
  'oh-my-pi': 'omp',
  kilo: 'kilo',
  kilocode: 'kilo',
  'kilo-code': 'kilo',
  'mimo-code': 'mimo-code',
  mimo: 'mimo-code',
  mimocode: 'mimo-code',
  codebuddy: 'codebuddy',
  'code-buddy': 'codebuddy',
  pi: 'pi',
  'pi-cli': 'pi',
  antigravity: 'antigravity',
  agy: 'antigravity',
};

export function engineToChatProvider(engine?: string | null): ChatProvider {
  const raw = (engine || '').toLowerCase().trim();
  return ENGINE_TO_PROVIDER_MAP[raw] ?? 'antigravity';
}

export const MODE_LABELS: Record<ChatMode, { title: string; detail: string; execution: string }> = {
  readOnly: { title: 'Plan (Read only)', detail: 'Reads and plans, changes nothing', execution: 'plan' },
  acceptEdits: { title: 'Auto-accept edits', detail: 'Edits apply; everything else asks', execution: 'acceptEdits' },
  fullAccess: { title: 'Full access', detail: 'A turn runs to the end without asking', execution: 'fullAccess' },
};

export function formatTokens(num: number): string {
  if (!num) return '0 tokens';
  if (num < 1000) return `${num} tokens`;
  return `${(num / 1000).toFixed(1)}k tokens`;
}

export function formatBytes(bytes: number | null): string {
  if (!bytes) return '';
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
}
