import type { groupTranscriptRows } from '../../chat/ChatItemRow';
import type { ApprovalDecision } from '../../chat/ChatApprovalCard';
import type { QueuedRunRow } from '../../chat/QueuedRunsControl';
import type { DriverDeclaration, SessionProjection } from '../../../../lib/session/types';
import type { AgentChatTab } from '../AgentChatSwitcher';
import type {
  ChatAttachment,
  ChatMode,
  ChatProvider,
  ExtendedChatThread,
  ModelOption,
  OrchestratorCatalogConfig,
  OrchestratorSelection,
} from '../../chat/types';

export const INITIAL_VISIBLE_AGENT_ROWS = 48;
export const INITIAL_VISIBLE_AGENT_UNDERLYING_ITEMS = 150;

export function sliceAgentTranscriptRows(
  transcriptRows: ReturnType<typeof groupTranscriptRows>,
  visibleLimit: number,
): ReturnType<typeof groupTranscriptRows> {
  const totalRows = transcriptRows.length;
  if (totalRows === 0 || visibleLimit > totalRows) {
    return transcriptRows;
  }
  const scaledItemBudget = Math.max(
    INITIAL_VISIBLE_AGENT_UNDERLYING_ITEMS,
    Math.round((visibleLimit / INITIAL_VISIBLE_AGENT_ROWS) * INITIAL_VISIBLE_AGENT_UNDERLYING_ITEMS),
  );
  let rowCount = 0;
  let itemCount = 0;
  let startIdx = totalRows;
  for (let i = totalRows - 1; i >= 0; i -= 1) {
    const row = transcriptRows[i]!;
    const weight = row.kind === 'work' || row.kind === 'subagentGroup' ? row.items.length : 1;
    if (rowCount >= visibleLimit) break;
    if (rowCount > 0 && itemCount + weight > scaledItemBudget) break;
    rowCount += 1;
    itemCount += weight;
    startIdx = i;
  }
  return startIdx <= 0 ? transcriptRows : transcriptRows.slice(startIdx);
}

export type { AgentChatTab } from '../AgentChatSwitcher';

export interface AgentUnifiedHeaderConfig {
  inspectorVisible: boolean;
  needsYouCount: number;
  sensitiveApprovalCount: number;
  sensitiveModules: string[];
  pendingSuggestionsCount: number;
  currentRunningCount: number;
  onToggleInspector: () => void;
  onToggleEdit: () => void;
  onOpenRooms?: () => void;
}

export interface AgentChatSurfaceProps {
  agentId: string;
  agentName: string;
  agentAvatar?: string | null;
  engineLabel: string;
  workspaceId?: string | null;
  workspaces?: any[];
  agents?: Array<{ id: string; name?: string; engine?: string }>;
  workspaceName?: string;
  defaultProvider?: ChatProvider;
  /** Draft config used by the composer only while no thread exists yet. */
  draftProvider?: ChatProvider;
  draftMode?: ChatMode;
  draftModel?: string | null;
  draftEffort?: string | null;
  draftOrchestrator?: OrchestratorSelection | null;
  draftAgent?: string | null;
  draftWorkspaceId?: string | null;
  activeThread: ExtendedChatThread | null;
  tabs: AgentChatTab[];
  selectedId: string | null;
  isDraft: boolean;
  inspectorVisible?: boolean;
  unifiedHeader?: AgentUnifiedHeaderConfig;
  running: boolean;
  prompt: string;
  attachments: ChatAttachment[];
  totalTokens: number;
  dynamicModels: ModelOption[];
  orchestratorConfig?: OrchestratorCatalogConfig | null;
  dynamicAgents?: any[];
  ensureDynamicAgents?: (provider: ChatProvider) => void;
  ensureDynamicModels?: (provider: ChatProvider) => void;
  /** Declaration supplied by the session layer for the active thread. */
  driverDeclaration?: DriverDeclaration | null;
  /** Projection supplied by the session layer for the active thread. */
  session?: SessionProjection | null;
  isRefreshingModels?: boolean;
  onRefreshModels?: (provider: ChatProvider) => void;
  onNew: () => void | Promise<string | null | void>;
  onSelect: (id: string) => void;
  onRename: (id: string, title: string) => void;
  onArchive: (id: string) => void;
  onTogglePin?: (id: string, pinned: boolean) => void;
  onOpenArchived?: () => void;
  onReorder?: (draggedId: string, targetId: string, insertAfter: boolean) => void;
  onChangePrompt: (val: string) => void;
  onSend: (overridePrompt?: string) => void;
  onEnsurePersistedThread?: (threadId: string) => Promise<string | null>;
  onSendInitial?: (text: string) => void;
  onQueuePrompt?: (text: string, attachments?: ChatAttachment[]) => void;
  onUpdateQueuedRuns?: (nextQueue: QueuedRunRow[], removedAttachments?: ChatAttachment[]) => void;
  onSendNowQueuedRun?: (rowId: string) => void;
  onSteerPrompt?: (text: string, attachments?: ChatAttachment[]) => void | Promise<boolean | void>;
  onSetAttachments?: (items: ChatAttachment[]) => void;
  onStop: () => void;
  onPickAttachments: (kind?: 'files' | 'folder') => void;
  onStageFiles: (files: File[]) => void;
  onStagePaths: (paths: string[]) => void;
  onRemoveAttachment: (resId: string) => void;
  onUpdateConfig: (patch: {
    provider?: ChatProvider;
    mode?: ChatMode;
    model?: string | null;
    effort?: string | null;
    orchestrator?: OrchestratorSelection | null;
    plan?: boolean;
    agent?: string | null;
    connectionId?: string | null;
    workspaceId?: string | null;
  }) => void;
  onApprovalDecision?(decision: ApprovalDecision, reqId: string): void;
  onRewindThread?: (messageId: string) => Promise<void>;
  onEnsureFullHydrated?: () => void | Promise<void>;
}
