import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import {
  ArrowDown,
  ArrowUpRight,
  Inbox,
  MessagesSquare,
  MoreHorizontal,
  Settings,
  Sparkles,
} from 'lucide-react';
import { AnimatePresence, motion, useIsPresent } from 'motion/react';
import { useReduceMotion } from '../../../motion/standard/context';
import { prefersReducedMotion } from '../../../motion/contract';
import { shift, tweens } from '../../../motion/standard/tokens';
import {
  PlusIcon,
  ArchiveIcon,
} from '../chat/ChatIcons';
import { AgentAutoPilot } from './AgentAutoPilot';
import { AgentChatSwitcher, type AgentChatTab } from './AgentChatSwitcher';
import { AgentProactiveBriefing } from './AgentProactiveBriefing';
import { ChatItemRow, ChatWorkGroup, groupTranscriptRows, liveActivityRowIndex } from '../chat/ChatItemRow';
import { isWorkItemAnswerItem } from '../chat/chatItemHelpers';
import { dedupeSubagentRuns, SubagentGroupRow } from '../chat/SubagentActivityCard';
import { TurnActivityStatus } from '../chat/TurnActivityStatus';
import { BackgroundTasksPill } from '../chat/BackgroundTasksPill';
import { QueuedRunsControl, type QueuedRunRow } from '../chat/QueuedRunsControl';
import { ChatComposer } from '../chat/ChatComposer';
import { DraftHeroMotion, useDraftAndTurnTransition } from '../chat/DraftTransitionMotion';
import { ConsultativeDraftCard } from '../chat/ConsultativeDraftCard';
import { AgentReflectionCard } from '../chat/AgentReflectionCard';
import { AgentOfferCard, parseAgentOfferBlocks } from './AgentOfferCard';
import { ChatApprovalCard, type ApprovalDecision } from '../chat/ChatApprovalCard';
import { useApprovalPlacement, type ApprovalPlacement } from '../chat/approvalPlacement';
import {
  AGENT_LIVE_APPROVAL_DECISION_EVENT,
  publishAgentLiveApproval,
  type AgentLiveApprovalDecisionDetail,
} from './agentLiveApprovalBridge';
import { buildComposerChangedFilesProps, composeRewoundPrompt } from '../chat/pane/threadTurnHelpers';
import { SessionLifecycleBar } from '../chat/SessionLifecycleBar';
import { declarationFromCatalog } from '../chat/driverDeclaration';
import {
  getSavedSelectedModel,
  getSavedSelectedProvider,
  getSavedSelectedAgent,
} from '../chat/modelPersistence';
import type { DriverDeclaration, SessionProjection } from '../../../lib/session/types';
import { ArchivedChatsModal } from '../modals/ArchivedChatsModal';
import { QuotaHandoffBanner } from '../../chat/QuotaHandoffBanner';
import { useThreadFailureBanner } from '../chat/ThreadErrorBanner';
import { useTranscriptFullHistory } from '../chat/hooks/useTranscriptFullHistory';
import { AgentAvatar } from '../../AgentAvatar';
import { translate, useMessages } from '../../../lib/i18n';
import { agentShellHubMessages } from '../../../lib/i18n/messages/agentShellHub';
import { chatComposerToolsMessages } from '../../../lib/i18n/messages/chatComposerTools';
import {
  invokeCommand,
  listWorkspaceBranches,
  switchWorkspaceBranch,
  createWorkspaceBranch,
  renameChatThread,
  rewindThreadTranscript,
  restoreThreadCheckpoint,
} from '../../../lib/ipc';
import { useVoiceSession, voiceSessionStore, type VoiceTurnRecord } from '../../../lib/operator/voice/voiceSessionStore';
import { isDefaultDraftTitle, isEphemeralDraftId } from '../chat/ephemeralDraft';
import { compactSendText, fileRestoreAllowed } from '../chat/threadInteraction';
import {
  buildVoiceSessionBoundaryItem,
  extractSeededThreadMessages,
  flushPendingVoiceTranscriptTail,
  liveVoiceStageItem,
  mergeTimeline,
  projectUnmatchedVoiceSubagentRuns,
  syncCompletedVoiceTurnsToThread,
  voiceTurnsToChatItems,
} from '../chat/voiceTranscript';
import { VoiceTeleprompterDock } from '../chat/composer/VoiceTeleprompterDock';
import { VoiceTranscriptCard } from '../chat/VoiceTranscriptCard';
import { ensureVoiceCallReceiptsHook, listVoiceCallReceipts, type VoiceCallReceipt } from '../../../lib/operator/voice/voiceCallReceipts';
import { getThreadPrefetchHandlers } from '../chat/session/threadPrefetch';
import { ensureVoiceSessionPrewarmHook } from '../../../lib/operator/voice/sessionPrewarm';
import { getActiveVoiceAudioTime } from '../../../lib/operator/voice/pcm24kPlayer';
import { clampVoicePlaybackSpeed } from '../../../lib/operator/voice/callResilience';
import { loadOperatorConfig, saveOperatorConfig } from '../../../lib/operator/operatorConfig';
import { subscribeTrace } from '../../../lib/operator/trace/trace';
import { runOperatorTurn } from '../../../lib/operator';
import {
  buildTranscriptScrollKeys,
  useTranscriptLiveEdge,
  useTranscriptMotion,
} from '../../../motion/useTranscriptMotion';
import type {
  ExtendedChatThread,
  ChatAttachment,
  ModelOption,
  OrchestratorCatalogConfig,
  OrchestratorSelection,
  ChatProvider,
  ChatMode,
} from '../chat/types';

export const INITIAL_VISIBLE_AGENT_ROWS = 48;
export const INITIAL_VISIBLE_AGENT_UNDERLYING_ITEMS = 150;

export function sliceAgentTranscriptRows(
  transcriptRows: ReturnType<typeof groupTranscriptRows>,
  visibleLimit: number
): ReturnType<typeof groupTranscriptRows> {
  const totalRows = transcriptRows.length;
  if (totalRows === 0 || visibleLimit > totalRows) {
    return transcriptRows;
  }
  const scaledItemBudget = Math.max(
    INITIAL_VISIBLE_AGENT_UNDERLYING_ITEMS,
    Math.round((visibleLimit / INITIAL_VISIBLE_AGENT_ROWS) * INITIAL_VISIBLE_AGENT_UNDERLYING_ITEMS)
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

export type { AgentChatTab } from './AgentChatSwitcher';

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

interface AgentTranscriptMotionProps {
  reducedMotion: boolean;
  skipInitialFade?: boolean;
  transcriptRef: React.RefObject<HTMLDivElement>;
  onScroll: React.UIEventHandler<HTMLDivElement>;
  children: React.ReactNode;
}

const AgentTranscriptMotion: React.FC<AgentTranscriptMotionProps> = ({
  reducedMotion,
  skipInitialFade = false,
  transcriptRef,
  onScroll,
  children,
}) => {
  const isPresent = useIsPresent();
  const nodeRef = useRef<HTMLDivElement | null>(null);

  const attachRef = useCallback(
    (node: HTMLDivElement | null) => {
      nodeRef.current = node;
      if (isPresent) {
        (transcriptRef as React.MutableRefObject<HTMLDivElement | null>).current = node;
      }
    },
    [isPresent, transcriptRef]
  );

  useEffect(() => {
    const node = nodeRef.current as (HTMLDivElement & { inert?: boolean }) | null;
    if (node) {
      node.inert = !isPresent;
    }
    if (!isPresent && transcriptRef.current === nodeRef.current) {
      (transcriptRef as React.MutableRefObject<HTMLDivElement | null>).current = null;
    }
  }, [isPresent, transcriptRef]);

  return (
    <motion.div
      ref={attachRef}
      className="chat-transcript"
      aria-hidden={!isPresent || undefined}
      data-motion-present={isPresent ? 'true' : 'false'}
      style={
        isPresent
          ? undefined
          : {
              position: 'absolute',
              inset: 0,
              zIndex: 0,
              pointerEvents: 'none',
            }
      }
      initial={
        skipInitialFade
          ? false
          : reducedMotion
            ? { opacity: 0 }
            : { opacity: 0, y: shift.handoff }
      }
      animate={{
        opacity: 1,
        y: 0,
        transition: reducedMotion ? tweens.instant : tweens.fade,
      }}
      exit={{
        opacity: 0,
        transition: reducedMotion ? tweens.instant : tweens.swap,
      }}
      onScroll={onScroll}
    >
      {children}
    </motion.div>
  );
};

interface AgentChatTranscriptContentProps {
  threadId: string;
  threadMode?: ExtendedChatThread['mode'];
  effectiveWsId: string | null;
  activeItems: ExtendedChatThread['items'];
  transcriptRows: ReturnType<typeof groupTranscriptRows>;
  totalRows: number;
  hasEarlierItems?: boolean;
  totalItemsCount?: number;
  loadingEarlier?: boolean;
  onShowEarlier: () => void;
  liveAt: number;
  running: boolean;
  pendingApproval: ExtendedChatThread['pendingApproval'];
  inlineApproval?: ExtendedChatThread['pendingApproval'];
  approvalPlacement?: ApprovalPlacement;
  onChangeApprovalPlacement?: (next: ApprovalPlacement) => void;
  onApprovalDecision?: (decision: ApprovalDecision, reqId: string) => void;
  swarmState: ExtendedChatThread['swarmState'];
  stoppedByBuilder: boolean;
  durationSeconds?: number | null;
  subagentRuns: ExtendedChatThread['subagentRuns'];
  quotaHandoffOffer: ExtendedChatThread['quotaHandoffOffer'];
  reflectionCandidate?: ExtendedChatThread['reflectionCandidate'];
  dismissedReflectionNote: string | null;
  onDismissReflection: (note: string | null) => void;
  enterFor: (id: string) => boolean;
  isFileRestoreAllowed: boolean;
  onRewindTranscript: (messageId: string) => Promise<void>;
  onRestoreFiles: (messageId: string) => Promise<void>;
  onEditUserMessage: (text: string) => void;
  dismissedOfferKeys: Set<string>;
  onDismissOffer: (offerKey: string) => void;
  onOfferCustomize: () => void;
  voiceTranscriptCard?: React.ReactNode;
}

const AgentChatTranscriptContent = React.memo(function AgentChatTranscriptContent({
  threadId,
  threadMode,
  effectiveWsId,
  activeItems,
  transcriptRows,
  totalRows,
  hasEarlierItems = false,
  totalItemsCount,
  loadingEarlier = false,
  onShowEarlier,
  liveAt,
  running,
  pendingApproval,
  inlineApproval,
  approvalPlacement,
  onChangeApprovalPlacement,
  onApprovalDecision,
  swarmState,
  stoppedByBuilder,
  durationSeconds,
  subagentRuns,
  quotaHandoffOffer,
  reflectionCandidate,
  dismissedReflectionNote,
  onDismissReflection,
  enterFor,
  isFileRestoreAllowed,
  onRewindTranscript,
  onRestoreFiles,
  onEditUserMessage,
  dismissedOfferKeys,
  onDismissOffer,
  onOfferCustomize,
  voiceTranscriptCard,
}: AgentChatTranscriptContentProps) {
  const { t } = useMessages(agentShellHubMessages);
  return (
    <div className="chat-transcript__column">
      {(transcriptRows.length < totalRows || hasEarlierItems) && (
        <div
          className="chat-transcript__earlier"
          style={{
            display: 'flex',
            justifyContent: 'center',
            paddingBlock: 'var(--space-3)',
          }}
        >
          <button
            type="button"
            className="secondary-button chat-transcript__earlier-btn rounded-control"
            disabled={loadingEarlier}
            onClick={onShowEarlier}
            style={{
              height: 'var(--control-row)',
              minHeight: 'var(--control-row)',
              borderRadius: 'var(--control-radius)',
              paddingInline: 'var(--space-3)',
              fontSize: 'var(--text-row)',
            }}
          >
            {t('showEarlierMessages', { shown: transcriptRows.length, total: hasEarlierItems ? (totalItemsCount ?? totalRows) : totalRows })}
          </button>
        </div>
      )}
      {transcriptRows.map((row, index, rows) => {
        const rowKey =
          row.kind === 'work' || row.kind === 'subagentGroup' ? row.id : row.item.id;
        return (
          <React.Fragment key={rowKey}>
            {index === liveAt ? (
              <TurnActivityStatus
                running={running}
                pendingApproval={pendingApproval}
                items={activeItems}
                swarmState={swarmState}
                interrupted={false}
                durationSeconds={durationSeconds}
              />
            ) : null}
            {row.kind === 'work' ? (
              <ChatWorkGroup
                items={row.items}
                running={running && index === liveAt}
                enterFor={enterFor}
                interrupted={stoppedByBuilder && index === rows.length - 1}
              />
            ) : row.kind === 'subagentGroup' ? (
              <SubagentGroupRow
                items={row.items}
                threadId={threadId}
                workspaceId={effectiveWsId}
                subagentRuns={subagentRuns}
                enterFor={enterFor}
              />
            ) : (
              <>
                <ChatItemRow
                  item={row.item}
                  threadId={threadId}
                  workspaceId={effectiveWsId}
                  subagentRuns={subagentRuns}
                  swarmState={swarmState}
                  enter={enterFor(row.item.id)}
                  fileRestoreEnabled={isFileRestoreAllowed}
                  onRewindTranscript={
                    isWorkItemAnswerItem(row.item) ? undefined : onRewindTranscript
                  }
                  onRestoreFiles={isWorkItemAnswerItem(row.item) ? undefined : onRestoreFiles}
                  onEditUserMessage={isWorkItemAnswerItem(row.item) ? undefined : onEditUserMessage}
                />
                {row.item.kind === 'assistant' && !row.item.streaming && row.item.text
                  ? parseAgentOfferBlocks(row.item.text).map((block, offerIdx) => {
                      const offerKey = `${row.item.id}:${offerIdx}:${block.offer.templateId ?? block.offer.name}`;
                      if (dismissedOfferKeys.has(offerKey)) return null;
                      return (
                        <AgentOfferCard
                          key={offerKey}
                          offer={block.offer}
                          workspacePath={effectiveWsId}
                          onCreated={(createdAgent) => {
                            window.dispatchEvent(
                              new CustomEvent('studio-agent-created', { detail: createdAgent })
                            );
                            window.dispatchEvent(new CustomEvent('kite:agents-changed'));
                          }}
                          onCustomize={() => onOfferCustomize()}
                          onDismiss={() => onDismissOffer(offerKey)}
                        />
                      );
                    })
                  : null}
              </>
            )}
          </React.Fragment>
        );
      })}

      {voiceTranscriptCard}

      {liveAt < 0 || !running ? (
        <TurnActivityStatus
          running={running}
          pendingApproval={pendingApproval}
          items={activeItems}
          swarmState={swarmState}
          interrupted={stoppedByBuilder && !running}
          durationSeconds={durationSeconds}
        />
      ) : null}

      {/* Inline Approval Card in Agent Transcript (Option B — zero thread obstruction) */}
      {inlineApproval && onApprovalDecision ? (
        <div className="chat-inline-approval-slot" data-testid="agent-inline-approval-slot">
          <ChatApprovalCard
            approval={inlineApproval}
            threadMode={threadMode}
            variant="inline"
            placement={approvalPlacement}
            onChangePlacement={onChangeApprovalPlacement}
            onDecision={onApprovalDecision}
          />
        </div>
      ) : null}

      {/* Quota Handoff Banner */}
      {quotaHandoffOffer && (
        <QuotaHandoffBanner
          offer={quotaHandoffOffer}
          threadId={threadId}
        />
      )}

      {/* Memory Reflection Confirmation Card */}
      {reflectionCandidate && dismissedReflectionNote !== reflectionCandidate.note && (
        <AgentReflectionCard
          candidate={reflectionCandidate}
          onDismiss={() => onDismissReflection(reflectionCandidate?.note ?? null)}
        />
      )}
    </div>
  );
});

export const AgentChatSurface: React.FC<AgentChatSurfaceProps> = ({
  agentId,
  agentName,
  agentAvatar = null,
  engineLabel,
  workspaceId,
  workspaces,
  agents = [],
  workspaceName,
  defaultProvider,
  draftProvider,
  draftMode,
  draftModel,
  draftEffort,
  draftOrchestrator = null,
  draftAgent,
  draftWorkspaceId,
  activeThread,
  tabs,
  selectedId,
  isDraft,
  inspectorVisible: inspectorVisibleProp,
  unifiedHeader,
  running,
  prompt,
  attachments,
  totalTokens,
  dynamicModels,
  orchestratorConfig = null,
  dynamicAgents = [],
  ensureDynamicAgents,
  driverDeclaration,
  session,
  isRefreshingModels,
  onRefreshModels,
  onNew,
  onSelect,
  onRename,
  onArchive,
  onTogglePin,
  onOpenArchived,
  onChangePrompt,
  onSend,
  onSendInitial,
  onQueuePrompt,
  onUpdateQueuedRuns,
  onSendNowQueuedRun,
  onSteerPrompt,
  onSetAttachments,
  onStop,
  onEnsurePersistedThread,
  onPickAttachments,
  onStageFiles,
  onStagePaths,
  onRemoveAttachment,
  onUpdateConfig,
  onApprovalDecision,
  onRewindThread,
  onEnsureFullHydrated,
}) => {
  const { t } = useMessages(agentShellHubMessages);
  const effectiveWsId = activeThread
    ? (activeThread.workspaceId !== undefined ? activeThread.workspaceId : workspaceId)
    : (draftWorkspaceId !== undefined ? draftWorkspaceId : workspaceId);
  const { failureBanner } = useThreadFailureBanner(activeThread, onSend);
  const currentWorkspace = workspaces?.find((w) => w.id === effectiveWsId);
  const effectiveWorkspaceName =
    currentWorkspace?.displayName ||
    currentWorkspace?.name ||
    workspaceName ||
    (effectiveWsId ? t('workspaceFallback') : null);

  const [gitBranch, setGitBranch] = useState<string | null>(null);
  const [branches, setBranches] = useState<string[]>([]);

  useEffect(() => {
    if (!effectiveWsId) {
      setGitBranch(null);
      setBranches([]);
      return;
    }
    let active = true;
    void invokeCommand<{ isRepo: boolean; branch?: string }>(
      'read_workspace_changes',
      { workspaceId: effectiveWsId }
    )
      .then((res) => {
        if (!active || !res) return;
        if (res.branch) setGitBranch(res.branch);
      })
      .catch(() => {});

    void listWorkspaceBranches(effectiveWsId)
      .then((res) => {
        if (!active || !res) return;
        if (res.branches) setBranches(res.branches);
        if (res.current) setGitBranch(res.current);
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, [effectiveWsId]);

  const handleSwitchBranch = async (b: string) => {
    if (!effectiveWsId) return;
    try {
      const res = await switchWorkspaceBranch(effectiveWsId, b);
      if (res?.current) setGitBranch(res.current);
      if (res?.branches) setBranches(res.branches);
    } catch (err) {
      console.error('[AgentChatShell] failed to switch branch:', err);
    }
  };

  const handleCreateBranch = async (name: string) => {
    if (!effectiveWsId || !name.trim()) return;
    try {
      const res = await createWorkspaceBranch(effectiveWsId, name.trim());
      if (res?.current) setGitBranch(res.current);
      if (res?.branches) setBranches(res.branches);
    } catch (err) {
      console.error('[AgentChatShell] failed to create branch:', err);
    }
  };

  const handleSelectWorkspace = (wsId: string | null) => {
    onUpdateConfig({ workspaceId: wsId });
  };
  const savedProvider = getSavedSelectedProvider();
  const effectiveProvider: ChatProvider =
    activeThread?.provider ??
    draftProvider ??
    defaultProvider ??
    (savedProvider && ['claude', 'codex', 'cursor', 'grok', 'opencode', 'antigravity'].includes(savedProvider)
      ? (savedProvider as ChatProvider)
      : 'antigravity');
  const effectiveModel =
    (activeThread ? activeThread.model ?? null : draftModel ?? null) || getSavedSelectedModel(effectiveProvider);
  const effectiveAgent =
    (activeThread ? (activeThread as any).agent || (activeThread as any).workMode || null : draftAgent ?? null) ||
    getSavedSelectedAgent(effectiveProvider);

  const declaration = React.useMemo(
    () =>
      driverDeclaration ??
      declarationFromCatalog({
        provider: effectiveProvider,
        selectedModel: effectiveModel,
        dynamicModels,
        dynamicAgents,
        orchestratorConfig: effectiveProvider === 'antigravity' ? orchestratorConfig : null,
      }),
    [driverDeclaration, effectiveProvider, effectiveModel, dynamicModels, dynamicAgents, orchestratorConfig]
  );

  const transcriptRef = useRef<HTMLDivElement>(null);
  const contextReduceMotion = useReduceMotion();
  const reducedMotion = contextReduceMotion || prefersReducedMotion();
  const [archivedModalOpen, setArchivedModalOpen] = useState(false);
  const [dismissedReflectionNote, setDismissedReflectionNote] = useState<string | null>(null);
  const [dismissedOfferKeys, setDismissedOfferKeys] = useState<Set<string>>(() => new Set());
  const handleDismissOffer = useCallback((offerKey: string) => {
    setDismissedOfferKeys((prev) => {
      const next = new Set(prev);
      next.add(offerKey);
      return next;
    });
  }, []);
  const handleOfferCustomize = useCallback(() => {
    window.dispatchEvent(new CustomEvent('studio-new-agent'));
  }, []);
  const [visibleLimit, setVisibleLimit] = useState<number>(INITIAL_VISIBLE_AGENT_ROWS);

  const [queuedRuns, setQueuedRuns] = useState<QueuedRunRow[]>(activeThread?.queuedRuns ?? []);
  const [queueExpanded, setQueueExpanded] = useState(false);
  const [editingQueuedId, setEditingQueuedId] = useState<string | null>(null);
  const savedDraftBeforeEditRef = useRef<{ prompt: string; attachments: ChatAttachment[] } | null>(null);

  useEffect(() => {
    setEditingQueuedId(null);
    setDismissedReflectionNote(null);
    setVisibleLimit(INITIAL_VISIBLE_AGENT_ROWS);
    savedDraftBeforeEditRef.current = null;
  }, [activeThread?.id]);

  useEffect(() => {
    setQueuedRuns(activeThread?.queuedRuns ?? []);
  }, [activeThread?.queuedRuns]);

  const commitQueuedRuns = useCallback(
    (next: QueuedRunRow[], removedAttachments?: ChatAttachment[]) => {
      setQueuedRuns(next);
      if (onUpdateQueuedRuns) {
        onUpdateQueuedRuns(next, removedAttachments);
      } else if (activeThread?.id) {
        void invokeCommand('update_chat_configuration', {
          threadId: activeThread.id,
          queuedRuns: next,
        });
      }
    },
    [activeThread?.id, onUpdateQueuedRuns]
  );

  const handleCancelQueueEdit = useCallback(() => {
    setEditingQueuedId(null);
    const saved = savedDraftBeforeEditRef.current;
    savedDraftBeforeEditRef.current = null;
    onChangePrompt(saved?.prompt ?? '');
    onSetAttachments?.(saved?.attachments ?? []);
  }, [onChangePrompt, onSetAttachments]);

  const handleStartQueueEdit = useCallback(
    (id: string) => {
      const row = queuedRuns.find((entry) => entry.id === id);
      if (!row) return;
      if (!editingQueuedId) {
        savedDraftBeforeEditRef.current = { prompt, attachments };
      }
      setEditingQueuedId(id);
      onChangePrompt(row.text);
      onSetAttachments?.(row.attachments ?? []);
    },
    [attachments, editingQueuedId, onChangePrompt, onSetAttachments, prompt, queuedRuns]
  );

  const handleRemoveQueuedRun = useCallback(
    (id: string) => {
      const row = queuedRuns.find((entry) => entry.id === id);
      if (editingQueuedId === id) {
        handleCancelQueueEdit();
      }
      const rest = queuedRuns.filter((entry) => entry.id !== id);
      const remainingIds = new Set(
        rest.flatMap((entry) => (entry.attachments ?? []).map((att) => att.resourceId))
      );
      const orphanAttachments = row?.attachments?.filter(
        (att) => !remainingIds.has(att.resourceId)
      );
      commitQueuedRuns(rest, orphanAttachments);
    },
    [commitQueuedRuns, editingQueuedId, handleCancelQueueEdit, queuedRuns]
  );

  const handleSendNowQueued = useCallback(
    (id: string) => {
      if (editingQueuedId === id) {
        handleCancelQueueEdit();
      }
      if (onSendNowQueuedRun) {
        onSendNowQueuedRun(id);
        return;
      }
      const row = queuedRuns.find((entry) => entry.id === id);
      const rest = queuedRuns.filter((entry) => entry.id !== id);
      commitQueuedRuns(rest);
      if (row?.text) {
        onChangePrompt(row.text);
      }
    },
    [commitQueuedRuns, editingQueuedId, handleCancelQueueEdit, onChangePrompt, onSendNowQueuedRun, queuedRuns]
  );

  const handleQueueFromComposer = useCallback(
    (text: string, queuedAttachments?: ChatAttachment[]) => {
      const atts = queuedAttachments ?? attachments;
      if (editingQueuedId) {
        const next = queuedRuns.map((entry) =>
          entry.id === editingQueuedId
            ? {
                ...entry,
                text,
                ...(atts.length > 0 ? { attachments: atts } : { attachments: undefined }),
              }
            : entry
        );
        setEditingQueuedId(null);
        const saved = savedDraftBeforeEditRef.current;
        savedDraftBeforeEditRef.current = null;
        commitQueuedRuns(next);
        onChangePrompt(saved?.prompt ?? '');
        onSetAttachments?.(saved?.attachments ?? []);
        return;
      }
      if (onQueuePrompt) {
        onQueuePrompt(text, atts);
        return;
      }
      const next: QueuedRunRow[] = [
        ...queuedRuns,
        {
          id: `q-${Date.now()}`,
          text,
          ...(atts.length > 0 ? { attachments: atts } : {}),
          createdAtUnixMs: Date.now(),
        },
      ];
      commitQueuedRuns(next);
      onChangePrompt('');
      onSetAttachments?.([]);
    },
    [attachments, commitQueuedRuns, editingQueuedId, onChangePrompt, onQueuePrompt, onSetAttachments, queuedRuns]
  );

  const [moreOpen, setMoreOpen] = useState(false);
  const moreBtnRef = useRef<HTMLButtonElement>(null);
  const moreMenuRef = useRef<HTMLDivElement>(null);
  const autoSlotRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!moreOpen) return;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setMoreOpen(false);
      }
    };
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (moreMenuRef.current?.contains(target) || moreBtnRef.current?.contains(target)) {
        return;
      }
      setMoreOpen(false);
    };
    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('pointerdown', handlePointerDown, true);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('pointerdown', handlePointerDown, true);
    };
  }, [moreOpen]);

  const surfaceRef = useRef<HTMLDivElement>(null);
  const atLiveEdgeRef = useRef(true);
  const [autoScrollPaused, setAutoScrollPaused] = useState(false);
  const [hiddenFromId, setHiddenFromId] = useState<string | null>(null);
  const threadId = activeThread?.id ?? null;

  useEffect(() => {
    setAutoScrollPaused(false);
    setHiddenFromId(null);
  }, [threadId]);
  const effectiveThreadId = activeThread?.id || 'draft';
  const rawActiveItems = Array.isArray(activeThread?.items) ? activeThread.items : [];
  useEffect(() => {
    if (!hiddenFromId) return;
    const stillPresent = rawActiveItems.some(
      (item) => item.id === hiddenFromId && item.kind === 'user'
    );
    if (!stillPresent) {
      setHiddenFromId(null);
    }
  }, [rawActiveItems, hiddenFromId]);
  const activeItems = React.useMemo(() => {
    if (!hiddenFromId) return rawActiveItems;
    const index = rawActiveItems.findIndex(
      (item) => item.id === hiddenFromId && item.kind === 'user'
    );
    return index < 0 ? rawActiveItems : rawActiveItems.slice(0, index);
  }, [rawActiveItems, hiddenFromId]);
  const voice = useVoiceSession();
  const [voiceTurns, setVoiceTurns] = useState<VoiceTurnRecord[]>(() =>
    voice.getThreadVoiceTurns(effectiveThreadId)
  );
  const [voiceSessionEndedAt, setVoiceSessionEndedAt] = useState<number | undefined>(undefined);
  const [latestThreadReceipt, setLatestThreadReceipt] = useState<VoiceCallReceipt | null>(null);
  const [liveVoiceTurn, setLiveVoiceTurn] = useState<{
    turnId: string;
    stage: string;
    detail?: string;
  } | null>(null);
  const syncedVoiceTurnIdsRef = useRef<Map<string, string>>(new Map());
  const activeItemsRef = useRef(activeItems);
  activeItemsRef.current = activeItems;

  const seededTextMessages = React.useMemo(
    () => extractSeededThreadMessages(activeItems),
    [activeItems]
  );
  const seededTextSignature = React.useMemo(
    () => seededTextMessages.map((m) => `${m.role}:${m.content}`).join('\u0000'),
    [seededTextMessages]
  );

  useEffect(() => {
    if (!activeThread?.id || activeThread.id === 'draft') return;
    voiceSessionStore.seedThreadTextHistory(activeThread.id, seededTextMessages);
  }, [activeThread?.id, seededTextSignature, seededTextMessages]);

  const syncCompletedVoiceTurns = useCallback(
    (
      targetThreadId: string,
      turns: VoiceTurnRecord[],
      existingItems: ExtendedChatThread['items']
    ) => {
      syncCompletedVoiceTurnsToThread(
        targetThreadId,
        turns,
        existingItems,
        syncedVoiceTurnIdsRef.current
      );
    },
    []
  );

  useEffect(() => {
    syncCompletedVoiceTurns(effectiveThreadId, voiceTurns, activeItems);
  }, [effectiveThreadId, voiceTurns, activeItems, syncCompletedVoiceTurns]);

  useEffect(() => {
    setVoiceSessionEndedAt(undefined);
  }, [effectiveThreadId]);

  useEffect(() => {
    return voiceSessionStore.onSessionEnded(({ threadId: endedThreadId, turns, interimTranscript }) => {
      if (endedThreadId !== effectiveThreadId) return;
      setVoiceSessionEndedAt(Date.now());
      const flushed = flushPendingVoiceTranscriptTail(
        interimTranscript ?? voiceSessionStore.getSnapshot().interimTranscript ?? '',
        effectiveThreadId,
        turns
      );
      if (flushed) {
        voiceSessionStore.addThreadVoiceTurn(effectiveThreadId, flushed);
      }
      const allTurns = flushed ? [...turns, flushed] : turns;
      syncCompletedVoiceTurns(effectiveThreadId, allTurns, activeItemsRef.current);
    });
  }, [effectiveThreadId, syncCompletedVoiceTurns]);

  const [voicePlaybackSpeed, setVoicePlaybackSpeed] = useState<number>(() =>
    clampVoicePlaybackSpeed(loadOperatorConfig().ttsRate || 1)
  );

  useEffect(() => {
    ensureVoiceCallReceiptsHook();
    ensureVoiceSessionPrewarmHook();
  }, []);

  useEffect(() => {
    const syncRate = () => {
      setVoicePlaybackSpeed(clampVoicePlaybackSpeed(loadOperatorConfig().ttsRate || 1));
    };
    window.addEventListener('kite:operator-config-updated', syncRate);
    return () => window.removeEventListener('kite:operator-config-updated', syncRate);
  }, []);

  const handleVoiceSpeedChange = useCallback((speed: number) => {
    const next = clampVoicePlaybackSpeed(speed);
    setVoicePlaybackSpeed(next);
    saveOperatorConfig({ ttsRate: next });
  }, []);

  useEffect(() => {
    let active = true;
    void listVoiceCallReceipts(15)
      .then((list) => {
        if (active) setLatestThreadReceipt(list.find((item) => item.boundThreadId === effectiveThreadId) ?? null);
      })
      .catch((err) => console.warn('[AgentChatShell] Failed to load thread voice receipt:', err));
    const handleUpdated = (ev: Event) => {
      const custom = ev as CustomEvent<VoiceCallReceipt>;
      if (custom.detail?.boundThreadId === effectiveThreadId) setLatestThreadReceipt(custom.detail);
    };
    window.addEventListener('kite:voice-receipt-updated', handleUpdated);
    return () => { active = false; window.removeEventListener('kite:voice-receipt-updated', handleUpdated); };
  }, [effectiveThreadId, voiceSessionEndedAt]);

  useEffect(() => {
    const vs = voiceSessionStore.getSnapshot();
    const canClaimThreadSurface =
      vs.boundThreadId === effectiveThreadId ||
      (!vs.boundThreadId && !vs.directorMode);
    if (
      (vs.phase === 'active' || vs.phase === 'starting') &&
      canClaimThreadSurface
    ) {
      voiceSessionStore.setActiveSurface('thread');
    }
    return () => {
      const latest = voiceSessionStore.getSnapshot();
      if (
        (latest.phase === 'active' || latest.phase === 'starting') &&
        latest.boundThreadId === effectiveThreadId
      ) {
        voiceSessionStore.setActiveSurface('orb');
      }
    };
  }, [effectiveThreadId, voice.phase, voice.boundThreadId, voice.directorMode]);

  useEffect(() => {
    setVoiceTurns(voice.getThreadVoiceTurns(effectiveThreadId));
  }, [effectiveThreadId, voice.phase, voice.turnsVersion]);

  useEffect(() => {
    return subscribeTrace((event) => {
      const isBound = voice.boundThreadId
        ? voice.boundThreadId === effectiveThreadId
        : voice.activeSurface === 'thread';
      if (!isBound) return;

      if (event.ev === 'turn.start') {
        if (isEphemeralDraftId(effectiveThreadId) && onEnsurePersistedThread) {
          const draftId = effectiveThreadId;
          const shouldApplyDefaultVoiceTitle = isDefaultDraftTitle(activeThread?.title);
          void onEnsurePersistedThread(draftId).then((persistedId) => {
            if (persistedId && persistedId !== draftId) {
              voiceSessionStore.rebindThread(draftId, persistedId);
              if (shouldApplyDefaultVoiceTitle) {
                void renameChatThread(
                  persistedId,
                  translate(agentShellHubMessages, 'voiceSessionTitle'),
                  'provisional'
                )
                  .then(() => window.dispatchEvent(new CustomEvent('kite:threads-changed')))
                  .catch((err) => console.warn('[AgentChatShell] Voice rename failed:', err));
              }
            }
          });
        }
        setLiveVoiceTurn({
          turnId: event.turnId,
          stage: 'planning',
          detail: translate(agentShellHubMessages, 'voicePlanningActions'),
        });
      } else if (event.ev === 'plan.created') {
        const detail = (event as any).chatReachKind === 'read'
          ? translate(agentShellHubMessages, 'voiceReadingPrevious')
          : (event as any).chatReachKind === 'index'
          ? translate(agentShellHubMessages, 'voiceCheckingIndex')
          : translate(agentShellHubMessages, 'voicePlanningWith', {
              provider:
                (event as any).provider ||
                translate(agentShellHubMessages, 'voiceAssistantFallback'),
            });
        setLiveVoiceTurn((prev) => (prev ? { ...prev, stage: 'planning', detail } : null));
      } else if (event.ev === 'action.start') {
        setLiveVoiceTurn((prev) =>
          prev
            ? {
                ...prev,
                stage: 'executing',
                detail: translate(agentShellHubMessages, 'voiceExecutingAction', {
                  action: (event as any).type,
                }),
              }
            : null
        );
      } else if (event.ev === 'action.verify') {
        setLiveVoiceTurn((prev) =>
          prev
            ? {
                ...prev,
                stage: 'verifying',
                detail: translate(agentShellHubMessages, 'voiceVerifyingReceipt'),
              }
            : null
        );
      } else if (event.ev === 'tts.speak') {
        setLiveVoiceTurn((prev) =>
          prev
            ? {
                ...prev,
                stage: 'speaking',
                detail: translate(agentShellHubMessages, 'voiceSynthesizing'),
              }
            : null
        );
      } else if (event.ev === 'turn.end') {
        setLiveVoiceTurn(null);
        setVoiceTurns(voice.getThreadVoiceTurns(effectiveThreadId));
      }
    });
  }, [effectiveThreadId, voice.boundThreadId, voice.activeSurface, onEnsurePersistedThread]);

  const handleSendVoiceTurn = useCallback(
    async (text: string) => {
      const clean = text.trim();
      if (!clean) return;
      let targetThreadId = effectiveThreadId;
      if (isEphemeralDraftId(targetThreadId) && onEnsurePersistedThread) {
        const persistedId = await onEnsurePersistedThread(targetThreadId);
        if (!persistedId) return;
        voiceSessionStore.rebindThread(targetThreadId, persistedId);
        targetThreadId = persistedId;
      }
      try {
        setLiveVoiceTurn({
          turnId: `turn-${Date.now()}`,
          stage: 'planning',
          detail: translate(agentShellHubMessages, 'voiceThinking'),
        });
        if (voiceSessionStore.hasTextTurnExecutor()) {
          await voiceSessionStore.submitTextTurn(clean, targetThreadId, effectiveWsId ?? undefined);
          return;
        }
        const turnId = `turn-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`;
        const startedAt = Date.now();
        voiceSessionStore.addThreadVoiceTurn(targetThreadId, {
          turnId,
          userPrompt: clean,
          source: 'texto',
          createdAt: startedAt,
        });
        const res = await runOperatorTurn(clean, {
          turnId,
          workspaceId: effectiveWsId ?? undefined,
          mode: 'thread',
          source: 'texto',
          ttsEnabled: !voice.speakerMuted,
          muted: voice.speakerMuted,
          history: voiceSessionStore.getConversationHistory(targetThreadId),
        });
        if (res) {
          voiceSessionStore.addThreadVoiceTurn(targetThreadId, {
            turnId: res.turnId,
            userPrompt: clean,
            source: 'texto',
            strategy: res.strategy,
            providerId: res.providerId,
            durationMs: res.durationMs,
            overallSuccess: res.overallSuccess,
            receipts: res.receipts,
            reply: res.reply,
            createdAt: startedAt,
            completedAt: Math.max(startedAt + 1, Date.now()),
          });
        }
      } catch (err) {
        console.warn('[AgentChatShell] Failed to execute voice turn:', err);
      } finally {
        setLiveVoiceTurn(null);
      }
    },
    [effectiveThreadId, effectiveWsId, voice.speakerMuted, onEnsurePersistedThread]
  );

  const isVoiceActiveOnAgent =
    (voice.phase === 'active' || voice.phase === 'starting') &&
    (voice.boundThreadId === effectiveThreadId ||
      (voice.activeSurface === 'thread' && !voice.boundThreadId && !voice.directorMode));

  const voiceHeroState: 'listening' | 'transcribing' | 'thinking' | 'speaking' | 'muted' = voice.micMuted
    ? 'muted'
    : voice.isSpeaking || voice.activeTurnStage === 'speaking'
    ? 'speaking'
    : voice.activeTurnStage === 'planning' ||
      voice.activeTurnStage === 'executing' ||
      voice.activeTurnStage === 'verifying'
    ? 'thinking'
    : voice.isTranscribing
    ? 'transcribing'
    : 'listening';

  const voiceEyebrowLabel =
    voiceHeroState === 'muted'
      ? t('voiceEyebrowMuted')
      : voiceHeroState === 'speaking'
      ? t('voiceEyebrowSpeaking')
      : voiceHeroState === 'thinking'
      ? t('voiceEyebrowThinking', { name: agentName.toUpperCase() })
      : voiceHeroState === 'transcribing'
      ? t('voiceEyebrowTranscribing')
      : t('voiceEyebrowListening', { name: agentName.toUpperCase() });

  const timelineItems = React.useMemo(() => {
    const projected = voiceTurnsToChatItems(voiceTurns, {
      includeSessionSummary: !isVoiceActiveOnAgent && voiceTurns.length > 0 && !latestThreadReceipt,
      sessionEndedAt: voiceSessionEndedAt,
    });
    if (voiceTurns.length > 0) {
      const firstAt = voiceTurns.reduce(
        (min, t) => (t.createdAt > 0 ? Math.min(min, t.createdAt) : min),
        Number.POSITIVE_INFINITY
      );
      const startTs = Number.isFinite(firstAt) ? Math.max(1, firstAt - 1) : 1;
      projected.unshift(buildVoiceSessionBoundaryItem(effectiveThreadId, 'started', startTs));
      if (!isVoiceActiveOnAgent) {
        const lastTurn = voiceTurns[voiceTurns.length - 1];
        const endTs = voiceSessionEndedAt ?? lastTurn?.completedAt ?? lastTurn?.createdAt ?? Date.now();
        const durationMs = Number.isFinite(firstAt) && endTs > firstAt ? endTs - firstAt : undefined;
        const summaryIdx = projected.findIndex((item) => item.id === 'voice-session-summary');
        const endItem = buildVoiceSessionBoundaryItem(effectiveThreadId, 'ended', endTs + 1, durationMs);
        if (summaryIdx >= 0) {
          projected.splice(summaryIdx, 0, endItem);
        } else {
          projected.push(endItem);
        }
      }
    }
    const merged = mergeTimeline(activeItems, projected);
    const withVoiceRuns =
      isVoiceActiveOnAgent || voiceTurns.length > 0
        ? projectUnmatchedVoiceSubagentRuns(
            merged,
            dedupeSubagentRuns(activeThread?.subagentRuns),
            activeItems
          )
        : merged;
    return liveVoiceTurn ? [...withVoiceRuns, liveVoiceStageItem(liveVoiceTurn)] : withVoiceRuns;
  }, [
    activeItems,
    activeThread?.subagentRuns,
    isVoiceActiveOnAgent,
    voiceTurns,
    liveVoiceTurn,
    voiceSessionEndedAt,
    effectiveThreadId,
    latestThreadReceipt,
  ]);
  const effectiveIsDraft =
    isDraft &&
    timelineItems.length === 0 &&
    voiceTurns.length === 0 &&
    !liveVoiceTurn &&
    !activeThread?.isHydratingTail;
  const [detectedInspectorVisible, setDetectedInspectorVisible] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    const widthOk = window.innerWidth >= 1120;
    let savedOpen = false;
    try {
      const saved = window.localStorage.getItem('kite:agent-inspector-open');
      if (saved === 'true') savedOpen = true;
      if (saved === 'false') savedOpen = false;
    } catch {
      // ignore storage errors
    }
    return widthOk && savedOpen;
  });

  useEffect(() => {
    if (inspectorVisibleProp !== undefined || unifiedHeader !== undefined || typeof window === 'undefined') {
      return;
    }
    const recompute = (overrideOpen?: boolean) => {
      const widthOk = window.innerWidth >= 1120;
      let savedOpen = false;
      if (typeof overrideOpen === 'boolean') {
        savedOpen = overrideOpen;
      } else {
        try {
          const saved = window.localStorage.getItem('kite:agent-inspector-open');
          if (saved === 'true') savedOpen = true;
          if (saved === 'false') savedOpen = false;
        } catch {
          // ignore
        }
      }
      setDetectedInspectorVisible(widthOk && savedOpen);
    };
    const onResize = () => recompute();
    const onStorage = (ev: StorageEvent) => {
      if (ev.key === 'kite:agent-inspector-open') recompute();
    };
    const onToggled = (ev: Event) => {
      const detail = (ev as CustomEvent<{ open?: boolean }>).detail;
      recompute(detail?.open);
    };
    window.addEventListener('resize', onResize);
    window.addEventListener('storage', onStorage);
    window.addEventListener('kite:agent-inspector-toggled', onToggled);
    return () => {
      window.removeEventListener('resize', onResize);
      window.removeEventListener('storage', onStorage);
      window.removeEventListener('kite:agent-inspector-toggled', onToggled);
    };
  }, [inspectorVisibleProp, unifiedHeader]);

  const effectiveInspectorVisible =
    inspectorVisibleProp ?? unifiedHeader?.inspectorVisible ?? detectedInspectorVisible;
  const materializedTranscriptKeysRef = useRef<Map<string, string>>(new Map());
  useEffect(() => {
    const onMaterialized = (e: Event) => {
      const { draftId, realId } = (e as CustomEvent<{ draftId?: string; realId?: string }>).detail ?? {};
      if (!draftId || !realId) return;
      const stableKey = materializedTranscriptKeysRef.current.get(draftId) ?? draftId;
      materializedTranscriptKeysRef.current.set(realId, stableKey);
    };
    window.addEventListener('kite:thread-materialized', onMaterialized);
    return () => window.removeEventListener('kite:thread-materialized', onMaterialized);
  }, []);
  const transcriptMotionKey = materializedTranscriptKeysRef.current.get(effectiveThreadId) ?? effectiveThreadId;

  const startVoiceMode = useCallback(async () => {
    const isBlank = Boolean(activeThread?.id) && activeItems.length === 0 && voiceTurns.length === 0 && !running;
    if (isBlank && activeThread?.id) {
      let targetId = activeThread.id;
      if ((targetId === 'draft' || isEphemeralDraftId(targetId)) && onEnsurePersistedThread) {
        try {
          const persistedId = await onEnsurePersistedThread(targetId);
          if (persistedId) targetId = persistedId;
        } catch (err) {
          console.warn('[AgentChatShell] Could not persist draft voice thread:', err);
        }
      }
      voiceSessionStore.startSession(targetId, 'thread', { agentId, agentName });
      return;
    }
    let targetId: string | null = activeThread?.id || 'draft';
    try {
      const created = await onNew();
      if (typeof created === 'string' && created) targetId = created;
    } catch (err) {
      console.warn('[AgentChatShell] Could not open a new voice thread:', err);
    }
    if (targetId && (targetId === 'draft' || isEphemeralDraftId(targetId)) && onEnsurePersistedThread) {
      try {
        const persistedId = await onEnsurePersistedThread(targetId);
        if (persistedId) targetId = persistedId;
      } catch (err) {
        console.warn('[AgentChatShell] Could not persist new voice thread:', err);
      }
    }
    voiceSessionStore.startSession(targetId, 'thread', { agentId, agentName });
    if (targetId && targetId !== 'draft' && targetId !== activeThread?.id && !isEphemeralDraftId(targetId)) {
      void renameChatThread(targetId, translate(agentShellHubMessages, 'voiceSessionTitle'), 'provisional')
        .then(() => window.dispatchEvent(new CustomEvent('kite:threads-changed')))
        .catch((err) => console.warn('[AgentChatShell] Voice rename failed:', err));
    }
  }, [activeThread?.id, activeItems.length, voiceTurns.length, running, onNew, onEnsurePersistedThread, agentId, agentName]);
  const enterFor = useTranscriptMotion(
    threadId,
    React.useMemo(() => timelineItems.map((item) => item.id), [timelineItems]),
  );
  const activeTranscriptRows = React.useMemo(
    () => groupTranscriptRows(timelineItems),
    [timelineItems],
  );
  const displayedTranscriptRows = React.useMemo(
    () => sliceAgentTranscriptRows(activeTranscriptRows, visibleLimit),
    [activeTranscriptRows, visibleLimit],
  );
  const activeLiveAt = React.useMemo(
    () => (running || Boolean(liveVoiceTurn) ? liveActivityRowIndex(displayedTranscriptRows) : -1),
    [running, liveVoiceTurn, displayedTranscriptRows],
  );
  const composerChangedFilesProps = React.useMemo(
    () =>
      buildComposerChangedFilesProps(
        timelineItems,
        effectiveWsId,
        effectiveWorkspaceName,
        activeThread?.subagentRuns,
      ),
    [timelineItems, effectiveWsId, effectiveWorkspaceName, activeThread?.subagentRuns],
  );
  const composerWorkspaces = React.useMemo(
    () =>
      workspaces?.map((w) => ({
        id: w.id,
        name: w.displayName || w.name || t('workspaceFallback'),
      })),
    [t, workspaces],
  );
  const [approvalPlacement, setApprovalPlacement] = useApprovalPlacement();
  const effectivePendingApproval = session?.pendingApprovals[0] ?? activeThread?.pendingApproval ?? null;

  useEffect(() => {
    publishAgentLiveApproval({
      agentId,
      threadId: activeThread?.id ?? null,
      approval: effectivePendingApproval,
    });
    return () => {
      publishAgentLiveApproval({
        agentId,
        threadId: null,
        approval: null,
      });
    };
  }, [agentId, activeThread?.id, effectivePendingApproval]);

  useEffect(() => {
    if (!onApprovalDecision) return;
    const onPanelDecision = (ev: Event) => {
      const detail = (ev as CustomEvent<AgentLiveApprovalDecisionDetail>).detail;
      if (!detail || detail.agentId !== agentId) return;
      if (detail.threadId && activeThread?.id && detail.threadId !== activeThread.id) return;
      onApprovalDecision(detail.decision, detail.requestId);
    };
    window.addEventListener(AGENT_LIVE_APPROVAL_DECISION_EVENT, onPanelDecision);
    return () => {
      window.removeEventListener(AGENT_LIVE_APPROVAL_DECISION_EVENT, onPanelDecision);
    };
  }, [agentId, activeThread?.id, onApprovalDecision]);

  const transcriptScrollKeys = React.useMemo(
    () =>
      buildTranscriptScrollKeys(
        timelineItems,
        `${displayedTranscriptRows.length}:${running ? 1 : 0}:${effectivePendingApproval?.id ?? ''}:${approvalPlacement}:${Boolean(activeThread?.quotaHandoffOffer)}:${Boolean(activeThread?.reflectionCandidate)}:${liveVoiceTurn?.stage ?? ''}:${liveVoiceTurn?.detail ?? ''}`,
      ),
    [
      timelineItems,
      displayedTranscriptRows.length,
      running,
      effectivePendingApproval?.id,
      approvalPlacement,
      activeThread?.quotaHandoffOffer,
      activeThread?.reflectionCandidate,
      liveVoiceTurn?.stage,
      liveVoiceTurn?.detail,
    ],
  );
  const {
    handleScroll: handleTranscriptScroll,
    scrollToBottom,
    pauseLiveEdge,
    syncLiveEdge,
  } = useTranscriptLiveEdge(
    transcriptRef,
    threadId,
    atLiveEdgeRef,
    {
      contentKey: transcriptScrollKeys.contentKey,
      followTrigger: transcriptScrollKeys.followTrigger,
      overflowPauseMinPx: 48,
      onPauseChange: setAutoScrollPaused,
    },
  );
  const composerRegionRef = useRef<HTMLDivElement>(null);
  const userItemIds = useMemo(
    () =>
      timelineItems
        .filter((item) => item.kind === 'user' && !item.internalDispatch)
        .map((item) => item.id),
    [timelineItems],
  );
  const { enteredFromDraft, capturePreSendGeometry } = useDraftAndTurnTransition({
    threadId: effectiveThreadId,
    isDraft: effectiveIsDraft,
    userItemIds,
    reducedMotion,
    transcriptRef,
    composerRegionRef,
  });
  const { loadingEarlier, showAllMessages: handleShowEarlier } = useTranscriptFullHistory({
    threadId: effectiveThreadId,
    displayedRowsLength: displayedTranscriptRows.length,
    hasEarlierItems: Boolean(activeThread?.hasEarlierItems),
    transcriptRef,
    pauseLiveEdge,
    setVisibleLimit,
    onEnsureFullHydrated,
  });
  const onChangePromptRef = useRef(onChangePrompt);
  onChangePromptRef.current = onChangePrompt;
  const promptRef = useRef(prompt);
  promptRef.current = prompt;

  const rewindFromMessage = useCallback(
    async (messageId: string) => {
      if (!activeThread?.id || isEphemeralDraftId(activeThread.id)) return;
      if (onRewindThread) {
        await onRewindThread(messageId);
      } else {
        const result = await rewindThreadTranscript(activeThread.id, messageId);
        if (result?.error) throw new Error(result.error);
      }
      setHiddenFromId(messageId);
    },
    [activeThread?.id, onRewindThread]
  );

  const handleRestoreFiles = useCallback(
    async (messageId: string) => {
      if (!activeThread?.id || isEphemeralDraftId(activeThread.id)) return;
      const result = await restoreThreadCheckpoint(activeThread.id);
      if (!result?.restored || result.error) {
        throw new Error(
          result?.error || translate(chatComposerToolsMessages, 'fileRestoreDidNotRun')
        );
      }
      await rewindFromMessage(messageId);
    },
    [activeThread?.id, rewindFromMessage]
  );

  const isFileRestoreAllowed = fileRestoreAllowed(
    Boolean(activeThread?.providerCanRewind),
    Boolean(activeThread?.isolatedCheckout)
  );

  const handleEditUserMessage = useCallback(
    (text: string) => {
      const nextPrompt = composeRewoundPrompt(promptRef.current, text);
      onChangePromptRef.current(nextPrompt);
      const el =
        (surfaceRef.current?.querySelector('textarea') as HTMLTextAreaElement | null) ??
        (document.querySelector('.chat-composer textarea') as HTMLTextAreaElement | null);
      if (el) {
        el.focus();
        el.setSelectionRange(nextPrompt.length, nextPrompt.length);
      }
    },
    [],
  );

  const isHeaderWorking = Boolean(running || (unifiedHeader && unifiedHeader.currentRunningCount > 0));

  return (
    <div ref={surfaceRef} className="_surface_85ff1_11 agent-chat-surface">
      {/* Unified 44px Header + Option A Chat Switcher */}
      <header className="agent-pane__header agent-pane__header--unified">
        <div className="agent-chat-header__left">
          <AgentAvatar
            id={agentId}
            name={agentName}
            avatar={agentAvatar}
            size={32}
            state={isHeaderWorking ? 'running' : 'idle'}
            variant="avatar"
            label={agentName}
          />
          {unifiedHeader ? (
            <>
              <span className="agent-pane__identity agent-chat-header__identity">
                <h1>{agentName}</h1>
              </span>
              <span className="agent-chat-header__sep" aria-hidden="true">
                ·
              </span>
            </>
          ) : null}

          <AgentChatSwitcher
            agentName={agentName}
            tabs={tabs}
            selectedId={selectedId}
            onSelect={onSelect}
            getTabPrefetchHandlers={(tabId) => getThreadPrefetchHandlers(tabId, agentId)}
            onNew={onNew}
            onRename={onRename}
            onArchive={onArchive}
            onTogglePin={onTogglePin}
            onOpenArchived={() => {
              if (onOpenArchived) onOpenArchived();
              else setArchivedModalOpen(true);
            }}
          />

          <button
            type="button"
            className="agent-chat-header__new-btn"
            data-testid="agent-new-chat-btn"
            aria-label={t('newChatWithAgent', { name: agentName })}
            title={t('newChatWithAgent', { name: agentName })}
            onClick={onNew}
          >
            <PlusIcon size={13} strokeWidth={2.5} />
          </button>
        </div>

        <div className="agent-chat-header__right">
          {unifiedHeader && unifiedHeader.currentRunningCount > 0 ? (
            <span className="running-pill running-pill--live">
              <i />
              {t('workingCount', { count: unifiedHeader.currentRunningCount })}
            </span>
          ) : null}

          <div className="agent-chat-header__more-wrap">
            <div ref={autoSlotRef} className="agent-chat-header__auto-slot">
              <AgentAutoPilot
                surface="thread"
                profile={{ id: agentId, name: agentName, engine: effectiveProvider }}
                threadId={activeThread?.id ?? null}
                workspaceId={effectiveWsId ?? null}
                threadRunning={running}
                threadItems={timelineItems}
                onSubmitThreadPrompt={async (nextPrompt) => {
                  capturePreSendGeometry();
                  if (activeThread?.id) {
                    try {
                      await invokeCommand('start_agent_chat_turn', {
                        threadId: activeThread.id,
                        agentId,
                        prompt: nextPrompt,
                        attachments: [],
                      });
                    } catch {
                      onChangePrompt(nextPrompt);
                      onSend();
                    }
                  } else if (onSendInitial) {
                    onSendInitial(nextPrompt);
                  } else {
                    onChangePrompt(nextPrompt);
                    onSend();
                  }
                }}
              />
            </div>

            <button
              ref={moreBtnRef}
              type="button"
              className={`agent-chat-header__icon-btn${
                moreOpen ? ' agent-chat-header__icon-btn--active' : ''
              }`}
              data-testid="agent-chat-more-btn"
              aria-label={t('moreActionsAria')}
              title={t('moreActionsAria')}
              aria-haspopup="menu"
              aria-expanded={moreOpen}
              onClick={() => setMoreOpen((prev) => !prev)}
            >
              <MoreHorizontal size={15} aria-hidden="true" />
            </button>

            {moreOpen ? (
              <div
                ref={moreMenuRef}
                role="menu"
                className="agent-chat-more__menu"
                data-testid="agent-chat-more-menu"
                aria-label={t('moreActionsAria')}
              >
                {activeThread?.id ? (
                  <button
                    type="button"
                    role="menuitem"
                    className="agent-chat-more__item"
                    data-testid="agent-chat-more-open-thread"
                    title={t('openInThreadTitle')}
                    aria-label={t('openInThreadAria')}
                    onClick={() => {
                      setMoreOpen(false);
                      window.dispatchEvent(
                        new CustomEvent('kite:select-thread', {
                          detail: { threadId: activeThread.id, mode: 'chat' },
                        })
                      );
                    }}
                  >
                    <ArrowUpRight size={13} aria-hidden="true" />
                    <span>{t('openInThreadLabel')}</span>
                  </button>
                ) : null}

                <button
                  type="button"
                  role="menuitem"
                  className="agent-chat-more__item"
                  data-testid="agent-chat-more-archived"
                  aria-label={t('archivedChatsWithAgent', { name: agentName })}
                  title={t('archivedChatsTitle')}
                  onClick={() => {
                    setMoreOpen(false);
                    if (onOpenArchived) onOpenArchived();
                    else setArchivedModalOpen(true);
                  }}
                >
                  <ArchiveIcon size={13} />
                  <span>{t('archivedChatsTitle')}</span>
                </button>

                {unifiedHeader?.onOpenRooms ? (
                  <button
                    type="button"
                    role="menuitem"
                    className="agent-chat-more__item"
                    data-testid="agent-chat-more-rooms"
                    aria-label={t('openAgentRoomsAria')}
                    title={t('openAgentRoomsTitle')}
                    onClick={() => {
                      setMoreOpen(false);
                      unifiedHeader.onOpenRooms?.();
                    }}
                  >
                    <MessagesSquare size={13} aria-hidden="true" />
                    <span>{t('rooms')}</span>
                  </button>
                ) : null}

                <button
                  type="button"
                  role="menuitem"
                  className="agent-chat-more__item"
                  data-testid="agent-chat-more-auto"
                  onClick={() => {
                    setMoreOpen(false);
                    const trigger = autoSlotRef.current?.querySelector<HTMLButtonElement>(
                      '.agent-auto__trigger, .agent-auto__capsule'
                    );
                    trigger?.click();
                  }}
                >
                  <Sparkles size={13} aria-hidden="true" />
                  <span>{t('autoModeItemLabel')}</span>
                </button>
              </div>
            ) : null}
          </div>

          {unifiedHeader ? (
            <>
              <button
                type="button"
                className={`agent-header-btn${
                  unifiedHeader.inspectorVisible ? ' agent-header-btn--active' : ''
                } agent-pane__inspector-toggle`}
                aria-label={t('toggleInspectorAria')}
                aria-pressed={unifiedHeader.inspectorVisible}
                title={
                  unifiedHeader.inspectorVisible
                    ? t('hideControlPanelTitle')
                    : t('showControlPanelTitle')
                }
                onClick={unifiedHeader.onToggleInspector}
              >
                <Inbox size={13} aria-hidden="true" />
                <span>{t('inspectorLabel')}</span>
                {unifiedHeader.needsYouCount > 0 || unifiedHeader.sensitiveApprovalCount > 0 ? (
                  <span
                    className={`agent-header-btn__count${
                      unifiedHeader.sensitiveApprovalCount > 0
                        ? ' agent-header-btn__count--sensitive'
                        : ''
                    }`}
                    data-testid="agent-inspector-approval-count"
                    aria-label={
                      unifiedHeader.sensitiveApprovalCount > 0
                        ? unifiedHeader.sensitiveModules.length > 0
                          ? t(
                              unifiedHeader.sensitiveApprovalCount === 1
                                ? 'sensitiveApprovalOneWithModules'
                                : 'sensitiveApprovalManyWithModules',
                              {
                                count: unifiedHeader.sensitiveApprovalCount,
                                modules: unifiedHeader.sensitiveModules.join(', '),
                              }
                            )
                          : t(
                              unifiedHeader.sensitiveApprovalCount === 1
                                ? 'sensitiveApprovalOne'
                                : 'sensitiveApprovalMany',
                              { count: unifiedHeader.sensitiveApprovalCount }
                            )
                        : t(
                            unifiedHeader.needsYouCount === 1
                              ? 'itemsNeedYouOne'
                              : 'itemsNeedYouMany',
                            { count: unifiedHeader.needsYouCount }
                          )
                    }
                  >
                    <span
                      className={`agent-header-btn__dot${
                        unifiedHeader.sensitiveApprovalCount > 0
                          ? ' agent-header-btn__dot--sensitive'
                          : ''
                      }`}
                      aria-hidden="true"
                    />
                    <span>
                      {unifiedHeader.sensitiveApprovalCount > 0
                        ? unifiedHeader.sensitiveApprovalCount
                        : unifiedHeader.needsYouCount}
                    </span>
                  </span>
                ) : unifiedHeader.pendingSuggestionsCount > 0 ? (
                  <span
                    className="agent-header-btn__dot"
                    aria-label={t(
                      unifiedHeader.pendingSuggestionsCount === 1
                        ? 'pendingProposalOne'
                        : 'pendingProposalMany',
                      { count: unifiedHeader.pendingSuggestionsCount }
                    )}
                  />
                ) : null}
              </button>

              <button
                type="button"
                className="agent-edit-toggle agent-pane__edit"
                onClick={unifiedHeader.onToggleEdit}
                aria-label={t('editAgentAria')}
                aria-pressed={false}
                title={t('editAgentTitle')}
              >
                <Settings size={13} aria-hidden="true" />
                <span>{t('configureLabel')}</span>
              </button>
            </>
          ) : null}
        </div>
      </header>

      {/* Main agent chat body */}
      <section
        aria-label={t('agentChatAria', { name: agentName })}
        className={`_body_85ff1_45${isVoiceActiveOnAgent ? ' chat-thread-main--voice-active' : ''}`}
        data-voice-stage={isVoiceActiveOnAgent ? 'true' : undefined}
        data-voice-stage-state={isVoiceActiveOnAgent ? voiceHeroState : undefined}
      >
        {/* 1. Notice if created by routine */}
        {(activeThread as any)?.routineId ? (
          <div className="_readOnlyNote_85ff1_113">
            {t('routineChatNotice')}
          </div>
        ) : null}

        {/* 2. Direct conversation layout */}
        <div
          className={`chat-thread-layout _layout_85ff1_81 scroll-quiet${
            effectiveIsDraft ? ' chat-thread-layout--draft' : ''
          }${effectiveIsDraft && isVoiceActiveOnAgent ? ' chat-thread-layout--voice-draft' : ''}`}
        >
          <AgentProactiveBriefing
            agentId={agentId}
            agentName={agentName}
            isDraft={effectiveIsDraft}
            inspectorVisible={effectiveInspectorVisible}
            onStartPrompt={(promptText) => {
              if (!promptText.trim()) return;
              capturePreSendGeometry();
              if (isDraft && !activeThread && onSendInitial) {
                onSendInitial(promptText);
              } else {
                onSend(promptText);
              }
            }}
          />
          <div className="chat-thread-layout__body">
            <AnimatePresence initial={false}>
              {effectiveIsDraft ? null : (
                <AgentTranscriptMotion
                  key={transcriptMotionKey}
                  reducedMotion={reducedMotion}
                  skipInitialFade={enteredFromDraft}
                  transcriptRef={transcriptRef}
                  onScroll={handleTranscriptScroll}
                >
                  <AgentChatTranscriptContent
                    threadId={effectiveThreadId}
                    threadMode={activeThread?.mode}
                    effectiveWsId={effectiveWsId ?? null}
                    activeItems={timelineItems}
                    transcriptRows={displayedTranscriptRows}
                    totalRows={activeTranscriptRows.length}
                    hasEarlierItems={Boolean(activeThread?.hasEarlierItems)}
                    totalItemsCount={activeThread?.totalItemsCount}
                    loadingEarlier={loadingEarlier}
                    onShowEarlier={handleShowEarlier}
                    liveAt={activeLiveAt}
                    running={running}
                    pendingApproval={effectivePendingApproval}
                    inlineApproval={approvalPlacement === 'inline' ? effectivePendingApproval : null}
                    approvalPlacement={approvalPlacement}
                    onChangeApprovalPlacement={setApprovalPlacement}
                    onApprovalDecision={onApprovalDecision}
                    swarmState={activeThread?.swarmState}
                    stoppedByBuilder={Boolean(activeThread?.stoppedByBuilder)}
                    durationSeconds={activeThread?.usage?.durationSeconds}
                    subagentRuns={activeThread?.subagentRuns}
                    quotaHandoffOffer={activeThread?.quotaHandoffOffer}
                    reflectionCandidate={activeThread?.reflectionCandidate}
                    dismissedReflectionNote={dismissedReflectionNote}
                    onDismissReflection={(note) => setDismissedReflectionNote(note)}
                    enterFor={enterFor}
                    isFileRestoreAllowed={isFileRestoreAllowed}
                    onRewindTranscript={rewindFromMessage}
                    onRestoreFiles={handleRestoreFiles}
                    onEditUserMessage={handleEditUserMessage}
                    dismissedOfferKeys={dismissedOfferKeys}
                    onDismissOffer={handleDismissOffer}
                    onOfferCustomize={handleOfferCustomize}
                    voiceTranscriptCard={
                      !isVoiceActiveOnAgent && latestThreadReceipt ? (
                        <VoiceTranscriptCard receipt={latestThreadReceipt} />
                      ) : null
                    }
                  />
                </AgentTranscriptMotion>
              )}
            </AnimatePresence>
            {!effectiveIsDraft && autoScrollPaused ? (
              <button
                type="button"
                className="chat-transcript__jump-latest"
                data-testid="thread-jump-latest"
                onClick={scrollToBottom}
              >
                <ArrowDown size={13} strokeWidth={2} aria-hidden="true" />
                <span>{t('jumpToLatest')}</span>
              </button>
            ) : null}
          </div>

          <AnimatePresence initial={false} mode="popLayout">
            {effectiveIsDraft ? (
              <DraftHeroMotion
                key="agent-draft-hero"
                reducedMotion={reducedMotion}
                className={`chat-draft-hero agent-chat-hero${
                  isVoiceActiveOnAgent ? ' chat-draft-hero--voice' : ''
                } scroll-quiet`}
              >
                {isVoiceActiveOnAgent ? (
                  <>
                    <div
                      className="chat-voice-stage"
                      data-testid="thread-voice-hero"
                      data-state={voiceHeroState}
                    >
                      <span
                        className="chat-voice-stage__eyebrow"
                        data-testid="thread-voice-eyebrow"
                      >
                        <span className="chat-voice-stage__dot" aria-hidden="true" />
                        <span>{voiceEyebrowLabel}</span>
                      </span>
                    </div>
                    <h1>
                      {voiceHeroState === 'muted'
                        ? t('voiceHeroMuted')
                        : voiceHeroState === 'speaking'
                        ? t('voiceHeroSpeaking')
                        : voiceHeroState === 'thinking'
                        ? t('voiceHeroThinking', { name: agentName })
                        : voiceHeroState === 'transcribing'
                        ? t('voiceHeroTranscribing')
                        : t('voiceHeroListening', { name: agentName })}
                    </h1>
                    <p>{t('voiceHeroSubtitle', { name: agentName })}</p>
                  </>
                ) : (
                  <>
                    <AgentAvatar
                      id={agentId}
                      name={agentName}
                      avatar={agentAvatar}
                      variant="hero"
                      size={96}
                      interactive
                      mood={prompt.trim().length > 0 ? 'curious' : 'idle'}
                      state={running ? 'running' : 'idle'}
                      triggerKey={effectiveThreadId ?? agentId}
                      label={t('agentCompanionAria', { name: agentName })}
                    />
                    <h1>{t('draftHeroHeading')}</h1>
                    <p>{t('draftHeroSubtitle', { name: agentName })}</p>
                  </>
                )}
              </DraftHeroMotion>
            ) : null}
          </AnimatePresence>

          <div
            ref={composerRegionRef}
            className="chat-thread-layout__composer"
            data-testid="thread-composer-region"
          >
            {session && <SessionLifecycleBar projection={session} />}
            {failureBanner}

            <BackgroundTasksPill threadId={effectiveThreadId} />

            <ConsultativeDraftCard
              threadId={effectiveThreadId}
              onConfirm={() => handleSendVoiceTurn(t('voiceConfirmPrompt'))}
            />

            <VoiceTeleprompterDock
              open={isVoiceActiveOnAgent}
              showUserTurns={false}
              lines={voice.liveTeleprompterLines ?? []}
              isThinking={Boolean(liveVoiceTurn && liveVoiceTurn.stage !== 'speaking')}
              isTranscribing={Boolean(voice.isTranscribing)}
              isListening={Boolean(voice.isListening && !voice.micMuted)}
              speakerMuted={voice.speakerMuted}
              micMuted={voice.micMuted}
              speakerLevel={0}
              micLevel={0}
              getMicLevel={() => voiceSessionStore.getAudioLevels().mic}
              getSpeakerLevel={() => voiceSessionStore.getAudioLevels().speaker}
              subscribeAudioLevels={(cb) => voiceSessionStore.subscribeAudioLevels(cb)}
              startedAt={voice.startedAt}
              linkPhase={voice.phase === 'starting' ? 'connecting' : undefined}
              micPrompt={Boolean(voice.micFlatlined)}
              statusHint={voice.voiceError?.message || voice.inactivityNotice || undefined}
              playbackSpeed={voicePlaybackSpeed}
              onChangePlaybackSpeed={handleVoiceSpeedChange}
              onToggleMicMuted={() => voice.toggleMicMuted()}
              onToggleSpeakerMuted={() => voice.toggleSpeakerMuted()}
              onEndSession={() => voice.stopSession()}
              showCallActions={false}
              getAudioTime={getActiveVoiceAudioTime}
            />

            {!isVoiceActiveOnAgent && voice.inactivityNotice ? (
              <div
                data-testid="voice-inactivity-notice"
                role="status"
                className="kite-voice-inactivity-notice"
              >
                <span>{voice.inactivityNotice}</span>
                <button
                  type="button"
                  onClick={() => voice.setInactivityNotice(null)}
                  className="kite-voice-inactivity-notice__dismiss"
                >
                  {t('dismissNoticeGotIt')}
                </button>
              </div>
            ) : null}

            <ChatComposer
              threadId={effectiveThreadId}
              threadItems={timelineItems}
              conversationStarted={!effectiveIsDraft || queuedRuns.length > 0}
              {...composerChangedFilesProps}
              queuedRunsSlot={queuedRuns.length > 0 ? (
                <QueuedRunsControl
                  rows={queuedRuns}
                  expanded={queueExpanded}
                  editingId={editingQueuedId}
                  onToggle={() => setQueueExpanded((v) => !v)}
                  onSendNow={handleSendNowQueued}
                  onEdit={handleStartQueueEdit}
                  onCancelEdit={handleCancelQueueEdit}
                  onRemove={handleRemoveQueuedRun}
                />
              ) : null}
              agentName={agentName}
              engineLabel={engineLabel}
              threadMode={activeThread ? activeThread.mode : draftMode ?? 'fullAccess'}
              threadProvider={effectiveProvider}
              threadModel={effectiveModel}
              threadEffort={activeThread ? activeThread.effort || null : draftEffort ?? null}
              threadOrchestrator={
                activeThread ? activeThread.orchestrator ?? null : draftOrchestrator ?? null
              }
              threadPlan={activeThread ? Boolean((activeThread as any).plan) : false}
              threadAgent={effectiveAgent}
              threadBranch={gitBranch}
              branches={branches}
              threadWorkspaceId={effectiveWsId ?? null}
              threadWorkspaceName={effectiveWorkspaceName || t('localWorkspace')}
              workspaces={composerWorkspaces}
              agents={agents}
              availableCommands={activeThread?.availableCommands}
              onSwitchBranch={handleSwitchBranch}
              onCreateBranch={handleCreateBranch}
              onSelectWorkspace={handleSelectWorkspace}
              running={running}
              prompt={prompt}
              attachments={attachments}
              totalTokens={totalTokens}
              declaration={declaration}
              ensureDynamicAgents={ensureDynamicAgents}
              isRefreshingModels={isRefreshingModels}
              onRefreshModels={onRefreshModels}
              onChangePrompt={onChangePrompt}
              onHeightChange={syncLiveEdge}
              onQueue={activeThread ? handleQueueFromComposer : undefined}
              onSteer={
                activeThread && onSteerPrompt
                  ? (text, atts) => {
                      capturePreSendGeometry();
                      return onSteerPrompt(text, atts);
                    }
                  : undefined
              }
              editingQueuedId={editingQueuedId}
              onCancelQueueEdit={handleCancelQueueEdit}
              onEditLastQueued={
                queuedRuns.length > 0
                  ? () => handleStartQueueEdit(queuedRuns[queuedRuns.length - 1].id)
                  : undefined
              }
              paused={
                !running &&
                (activeThread?.turnFailure?.kind === 'usageLimit' ||
                  Boolean(activeThread?.stoppedByBuilder) ||
                  queuedRuns.length > 0)
              }
              onSend={() => {
                capturePreSendGeometry();
                if (isDraft && !activeThread && onSendInitial) {
                  onSendInitial(prompt);
                } else {
                  onSend();
                }
              }}
              onFreshContext={() => {
                if (!activeThread?.id) return;
                return invokeCommand('update_chat_configuration', {
                  threadId: activeThread.id,
                  freshContext: true,
                }).catch((err) => {
                  console.warn('[AgentChatShell] Failed to apply freshContext:', err);
                });
              }}
              onCompact={() => {
                if (!activeThread) return;
                const text = compactSendText(effectiveProvider);
                if (!text) return;
                capturePreSendGeometry();
                onSend(text);
              }}
              onStop={onStop}
              onSendVoiceTurn={(text) => {
                capturePreSendGeometry();
                return handleSendVoiceTurn(text);
              }}
              onStartVoiceMode={() => void startVoiceMode()}
              onPickAttachments={onPickAttachments}
              onStageFiles={onStageFiles}
              onStagePaths={onStagePaths}
              onRemoveAttachment={onRemoveAttachment}
              onUpdateConfig={onUpdateConfig}
              pendingApproval={effectivePendingApproval}
              approvalDisplay={
                approvalPlacement === 'inline' && !effectiveIsDraft
                  ? autoScrollPaused
                    ? 'slim'
                    : 'none'
                  : 'docked'
              }
              approvalPlacement={approvalPlacement}
              onChangeApprovalPlacement={setApprovalPlacement}
              onJumpToApproval={scrollToBottom}
              onApprovalDecision={onApprovalDecision}
            />
          </div>

          <div aria-hidden="true" className="chat-thread-layout__tail" />
        </div>
      </section>

      {/* Archived Chats Modal for this Agent */}
      <ArchivedChatsModal
        isOpen={archivedModalOpen}
        onClose={() => setArchivedModalOpen(false)}
        profileId={agentId}
        onRestored={(restoredId) => {
          setArchivedModalOpen(false);
          if (restoredId) {
            onSelect(restoredId);
          } else {
            onNew();
          }
        }}
      />
    </div>
  );
};

// Backwards-compatible export for AgentChatShell
export const AgentChatShell = AgentChatSurface;
