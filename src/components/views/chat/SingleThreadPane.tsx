import React, { useRef, useEffect, useState, useCallback } from 'react';
import { ArrowDown } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { useReduceMotion } from '../../../motion/standard/context';
import { prefersReducedMotion } from '../../../motion/contract';
import { shift, springs, tweens } from '../../../motion/standard/tokens';
import {
  FolderIcon,
  FileCodeIcon,
} from './ChatIcons';
import { useVoiceSession, voiceSessionStore, type VoiceTurnRecord } from '../../../lib/operator/voice/voiceSessionStore';
import { isDefaultDraftTitle, isEphemeralDraftId } from './ephemeralDraft';
import {
  buildVoiceSessionBoundaryItem,
  flushPendingVoiceTranscriptTail,
  liveVoiceStageItem,
  mergeTimeline,
  voiceTurnsToChatItems,
} from './voiceTranscript';
import { VoiceTeleprompterDock } from './composer/VoiceTeleprompterDock';
import { VoiceTranscriptCard } from './VoiceTranscriptCard';
import {
  ensureVoiceCallReceiptsHook,
  listVoiceCallReceipts,
  type VoiceCallReceipt,
} from '../../../lib/operator/voice/voiceCallReceipts';
import { ensureVoiceSessionPrewarmHook } from '../../../lib/operator/voice/sessionPrewarm';
import { getActiveVoiceAudioTime } from '../../../lib/operator/voice/pcm24kPlayer';
import { clampVoicePlaybackSpeed } from '../../../lib/operator/voice/callResilience';
import { subscribeTrace } from '../../../lib/operator/trace/trace';
import { runOperatorTurn } from '../../../lib/operator';
import {
  ExtendedChatThread,
  ChatAttachment,
  ModelOption,
  OrchestratorCatalogConfig,
  OrchestratorSelection,
  ChatProvider,
  ChatMode,
  PROVIDER_CATALOG,
  getActivePlan,
} from './types';
import type { CatalogEmptyKind } from './catalogEmptyState';
import {
  invokeCommand,
  rewindThreadTranscript,
  restoreThreadCheckpoint,
  renameChatThread,
} from '../../../lib/ipc';
import {
  SCROLL_TO_THREAD_ITEM_EVENT,
  consumePendingScrollToThreadItem,
  type ScrollToThreadItemDetail,
} from '../../../lib/ipc/chat';
import { ChatItemRow, ChatWorkGroup, groupTranscriptRows, liveActivityRowIndex } from './ChatItemRow';
import { dedupeSubagentRuns, SubagentGroupRow } from './SubagentActivityCard';
import { matchSubagentRun } from './subagentRunHelpers';
import { filterTranscriptForVisibility, readToolVisibility, TOOL_VISIBILITY_EVENT, type ToolVisibilityMode } from './toolVisibility';
import { QueuedRunsControl, type QueuedRunRow } from './QueuedRunsControl';
import { SideChatPane } from './SideChatPane';
import { TurnActivityStatus } from './TurnActivityStatus';
import { ChatComposer } from './ChatComposer';
import { ConsultativeDraftCard } from './ConsultativeDraftCard';
import { ThemeHeroFigure } from '../../theme/ThemeHeroFigure';
import { ZedOrb, type ZedOrbState } from '../../ZedOrb';
import {
  loadOperatorConfig,
  saveOperatorConfig,
  sanitizeZedFigure,
  type ZedFigureId,
} from '../../../lib/operator/operatorConfig';
import {
  getVoicePalette,
  normalizeVoiceRgb,
} from '../../../lib/operator/config/voicePalettes';
import type { VoiceGlowPalette } from './composer/composerVoiceGlowShader';
import { SessionLifecycleBar } from './SessionLifecycleBar';
import { declarationFromCatalog } from './driverDeclaration';
import { getSavedSelectedModel, getSavedSelectedAgent } from './modelPersistence';
import type { DriverDeclaration, SessionProjection } from '../../../lib/session/types';
import { ChatPlanPanel, PlanActionPayload } from './ChatPlanPanel';
import { useThreadFailureBanner } from './ThreadErrorBanner';
import { HtmlRenderFrame } from './HtmlRenderFrame';
import { ComposerPendingUserInputPanel } from './ComposerPendingUserInputPanel';
import { ChatApprovalCard, type ApprovalDecision } from './ChatApprovalCard';
import { ThreadUsageCard } from './ThreadUsageCard';
import { bringBackAllowed, childApprovals, childStopIds, directMessageNotice } from './childApprovals';
import { compactSendText, fileRestoreAllowed } from './threadInteraction';
import { QuotaHandoffBanner } from '../../chat/QuotaHandoffBanner';
import { AgentReflectionCard } from './AgentReflectionCard';
import {
  buildTranscriptScrollKeys,
  useTranscriptLiveEdge,
  useTranscriptMotion,
} from '../../../motion/useTranscriptMotion';
import { ThreadTurnRail } from './ThreadTurnRail';
import {
  buildComposerChangedFilesProps,
  composeRewoundPrompt,
  changedFilesForTurn,
} from './pane/threadTurnHelpers';
import { useThreadBranches } from './pane/useThreadBranches';
import { SingleThreadHeader } from './pane/SingleThreadHeader';

export { composeRewoundPrompt, changedFilesForTurn };

export const INITIAL_VISIBLE_TRANSCRIPT_ROWS = 48;
export const INITIAL_VISIBLE_UNDERLYING_ITEMS = 150;

export function sliceTranscriptRowsByWindow(
  transcriptRows: ReturnType<typeof groupTranscriptRows>,
  visibleLimit: number
): ReturnType<typeof groupTranscriptRows> {
  const totalRows = transcriptRows.length;
  if (totalRows === 0 || visibleLimit >= totalRows) {
    if (visibleLimit > totalRows) return transcriptRows;
  }
  const scaledItemBudget = Math.max(
    INITIAL_VISIBLE_UNDERLYING_ITEMS,
    Math.round((visibleLimit / INITIAL_VISIBLE_TRANSCRIPT_ROWS) * INITIAL_VISIBLE_UNDERLYING_ITEMS)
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

export interface SingleThreadPaneProps {
  thread: ExtendedChatThread;
  workspaceId: string | null;
  workspaceName?: string;
  workspaces?: Array<{ id: string; displayName?: string; name?: string }>;
  agents?: Array<{ id: string; name?: string; engine?: string }>;
  agentName?: string;
  engineLabel?: string;
  isFocused: boolean;
  isMulti: boolean;
  running: boolean;
  prompt: string;
  attachments: ChatAttachment[];
  liveRunsCount: number;
  dynamicModels: ModelOption[];
  orchestratorConfig?: OrchestratorCatalogConfig | null;
  catalogState?: CatalogEmptyKind | null;
  dynamicAgents?: any[];
  ensureDynamicAgents?: (provider: ChatProvider) => void;
  /** Declaration supplied by the session layer for this thread. */
  driverDeclaration?: DriverDeclaration | null;
  /** Projection supplied by the session layer for this thread. */
  session?: SessionProjection | null;
  isRefreshingModels?: boolean;
  onRefreshModels?: (provider: ChatProvider) => void;
  activeDropdown?: { threadId: string; type: 'provider' | 'model' | 'mode' } | null;
  editingTitleId: string | null;
  titleInput: string;
  showHistoryPopover?: boolean;
  knownThreadsList?: ExtendedChatThread[];
  onFocus: () => void;
  onClosePane: () => void;
  canSplit?: boolean;
  isMaximized?: boolean;
  onSplit?: (axis: 'vertical' | 'horizontal') => void;
  onSwapPane?: () => void;
  onEqualizePanes?: () => void;
  onToggleMaximize?: () => void;
  onToggleHistory?: () => void;
  onNewThread: () => void | Promise<string | null | undefined | void>;
  onSelectHistoryThread?: (id: string) => void;
  onPinThread?: (id: string, e: React.MouseEvent) => void;
  onArchiveThread?: (id: string, e: React.MouseEvent) => void;
  onStartRename: (id: string, title: string) => void;
  onSaveRename: () => void;
  onChangeTitleInput: (val: string) => void;
  onCancelRename: () => void;
  onRegenerateTitle?: (threadId: string) => void;
  regeneratingTitle?: boolean;
  titleRecentlyUpdated?: boolean;
  onChangePrompt: (val: string) => void;
  onSend: (overridePrompt?: string, planAction?: PlanActionPayload) => Promise<boolean | void> | void;
  onEnsurePersistedThread?: (threadId: string) => Promise<string | null>;
  onQueuePrompt?: (text: string, attachments?: ChatAttachment[]) => void;
  onUpdateQueuedRuns?: (nextQueue: QueuedRunRow[], removedAttachments?: ChatAttachment[]) => void;
  onSendNowQueuedRun?: (rowId: string) => void;
  onSteerPrompt?: (text: string, attachments?: ChatAttachment[]) => void | Promise<boolean | void>;
  onSetAttachments?: (items: ChatAttachment[]) => void;
  onStop: () => void;
  onStopThread?: (threadId: string) => void;
  onPickAttachments: (kind?: 'files' | 'folder') => void;
  onStageFiles: (files: File[]) => void;
  onStagePaths: (paths: string[]) => void;
  onRemoveAttachment: (resId: string) => void;
  onDropdownToggle?: (type: 'provider' | 'model' | 'mode') => void;
  onUpdateConfig: (patch: { provider?: ChatProvider; mode?: ChatMode; model?: string | null; effort?: string | null; orchestrator?: OrchestratorSelection | null; plan?: boolean; agent?: string | null; connectionId?: string | null; workspaceId?: string | null }) => void;
  onApprovalDecision(decision: ApprovalDecision, reqId: string): void;
  onChildApprovalDecision?(
    childThreadId: string,
    decision: ApprovalDecision,
    reqId: string
  ): void;
  embedded?: boolean;
}

const VOICE_STAGE_QUICK_PROMPTS = [
  { id: 'agents', text: '¿Qué agentes están activos?' },
  { id: 'terminals', text: 'Abre dos terminales' },
  { id: 'summary', text: 'Resume la terminal activa' },
] as const;

type VoiceQuickPromptId = (typeof VOICE_STAGE_QUICK_PROMPTS)[number]['id'];

function renderVoiceQuickPromptIcon(id: VoiceQuickPromptId) {
  const props = {
    width: 12,
    height: 12,
    viewBox: '0 0 24 24',
    fill: 'none',
    stroke: 'currentColor',
    strokeWidth: 2,
    strokeLinecap: 'round' as const,
    strokeLinejoin: 'round' as const,
    'aria-hidden': true,
  };
  if (id === 'agents') {
    return (
      <svg {...props}>
        <path d="M12 8V4H8" />
        <rect width="16" height="12" x="4" y="8" rx="2" />
        <path d="M2 14h2" />
        <path d="M20 14h2" />
        <path d="M15 13v2" />
        <path d="M9 13v2" />
      </svg>
    );
  }
  if (id === 'terminals') {
    return (
      <svg {...props}>
        <polyline points="4 17 10 11 4 5" />
        <line x1="12" y1="19" x2="20" y2="19" />
      </svg>
    );
  }
  return (
    <svg {...props}>
      <path d="M15 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V7Z" />
      <path d="M14 2v4a2 2 0 0 0 2 2h4" />
      <path d="M10 9H8" />
      <path d="M16 13H8" />
      <path d="M16 17H8" />
    </svg>
  );
}

interface SingleThreadTranscriptProps {
  threadId: string;
  activeWsId: string | null;
  timelineItems: ExtendedChatThread['items'];
  displayedRows: ReturnType<typeof groupTranscriptRows>;
  totalRows: number;
  liveWorkIdx: number;
  running: boolean;
  pendingApproval: ExtendedChatThread['pendingApproval'];
  quotaHandoffOffer: ExtendedChatThread['quotaHandoffOffer'];
  reflectionCandidate: ExtendedChatThread['reflectionCandidate'];
  dismissedReflectionNote: string | null;
  stoppedByBuilder: boolean;
  durationSeconds?: number | null;
  subagentRuns: ExtendedChatThread['subagentRuns'];
  swarmState: ExtendedChatThread['swarmState'];
  isFileRestoreAllowed: boolean;
  transcriptRef: React.RefObject<HTMLDivElement>;
  onScroll: React.UIEventHandler<HTMLDivElement>;
  onEnsureAllVisible: () => void;
  onBeforeTurnNavigate: () => void;
  onShowEarlier: () => void;
  enterFor: (id: string) => boolean;
  onRewindTranscript: (messageId: string) => Promise<void>;
  onRestoreFiles: (messageId: string) => Promise<void>;
  onEditUserMessage: (text: string) => void;
  onDismissReflection: (note: string | null) => void;
  voiceTranscriptCard?: React.ReactNode;
}

/** Memoized transcript and turn-rail subtree so composer typing never re-renders message rows. */
const SingleThreadTranscript = React.memo(function SingleThreadTranscript({
  threadId,
  activeWsId,
  timelineItems,
  displayedRows,
  totalRows,
  liveWorkIdx,
  running,
  pendingApproval,
  quotaHandoffOffer,
  reflectionCandidate,
  dismissedReflectionNote,
  stoppedByBuilder,
  durationSeconds,
  subagentRuns,
  swarmState,
  isFileRestoreAllowed,
  transcriptRef,
  onScroll,
  onEnsureAllVisible,
  onBeforeTurnNavigate,
  onShowEarlier,
  enterFor,
  onRewindTranscript,
  onRestoreFiles,
  onEditUserMessage,
  onDismissReflection,
  voiceTranscriptCard,
}: SingleThreadTranscriptProps) {
  const dedupedSubagentRuns = React.useMemo(
    () => dedupeSubagentRuns(subagentRuns),
    [subagentRuns]
  );
  return (
    <>
      <ThreadTurnRail
        items={timelineItems}
        running={running}
        transcriptRef={transcriptRef}
        onEnsureAllVisible={onEnsureAllVisible}
        onBeforeNavigate={onBeforeTurnNavigate}
      />
      <div
        className="chat-transcript"
        ref={transcriptRef}
        onScroll={onScroll}
      >
        <div className="chat-transcript__column">
          {displayedRows.length < totalRows && (
            <div
              className="chat-transcript__earlier"
              style={{
                display: 'flex',
                justifyContent: 'center',
                padding: '12px 0',
              }}
            >
              <button
                type="button"
                className="secondary-button chat-transcript__earlier-btn"
                onClick={onShowEarlier}
                style={{
                  fontSize: '12px',
                  padding: '6px 14px',
                  borderRadius: 'var(--control-radius, 8px)',
                }}
              >
                Show earlier messages ({displayedRows.length} of {totalRows} shown)
              </button>
            </div>
          )}

          {displayedRows.map((row, rowIdx) => {
            const rowKey =
              row.kind === 'work' || row.kind === 'subagentGroup'
                ? row.id
                : row.item.id;
            return (
              <React.Fragment key={rowKey}>
                {row.kind === 'item' && row.item.kind === 'assistant' && /<html[\s\S]*<\/html>/i.test(row.item.text) ? (
                  <HtmlRenderFrame html={row.item.text.match(/<html[\s\S]*<\/html>/i)?.[0] ?? row.item.text} />
                ) : null}
                {row.kind === 'work' ? (
                  <ChatWorkGroup
                    items={row.items}
                    running={running && rowIdx === liveWorkIdx}
                    enterFor={enterFor}
                    interrupted={stoppedByBuilder && rowIdx === displayedRows.length - 1}
                  />
                ) : row.kind === 'subagentGroup' ? (
                  <SubagentGroupRow
                    items={row.items}
                    threadId={threadId}
                    workspaceId={activeWsId}
                    subagentRuns={dedupedSubagentRuns}
                    enterFor={enterFor}
                  />
                ) : (
                  <ChatItemRow
                    item={row.item}
                    threadId={threadId}
                    workspaceId={activeWsId}
                    matchedSubagentRun={
                      (row.item.kind === 'tool' || row.item.kind === 'command') &&
                      (row.item.toolKind === 'subagent' || Boolean(row.item.subagentMeta))
                        ? matchSubagentRun(row.item, dedupedSubagentRuns)
                        : null
                    }
                    swarmState={swarmState ?? null}
                    enter={enterFor(row.item.id)}
                    fileRestoreEnabled={isFileRestoreAllowed}
                    onRewindTranscript={onRewindTranscript}
                    onRestoreFiles={onRestoreFiles}
                    onEditUserMessage={onEditUserMessage}
                  />
                )}
              </React.Fragment>
            );
          })}

          {voiceTranscriptCard}

          <TurnActivityStatus
            running={running}
            pendingApproval={pendingApproval}
            items={timelineItems}
            swarmState={swarmState ?? null}
            interrupted={stoppedByBuilder && !running}
            durationSeconds={durationSeconds}
          />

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
      </div>
    </>
  );
});

const SingleThreadPaneInner: React.FC<SingleThreadPaneProps> = ({
  thread,
  workspaceId,
  workspaceName,
  workspaces,
  agents = [],
  agentName,
  engineLabel,
  isFocused,
  isMulti,
  embedded = false,
  running,
  prompt,
  attachments,
  liveRunsCount: _liveRunsCount,
  dynamicModels,
  orchestratorConfig = null,
  catalogState = null,
  dynamicAgents = [],
  ensureDynamicAgents,
  driverDeclaration,
  session,
  editingTitleId,
  titleInput,
  onFocus,
  onClosePane,
  canSplit = true,
  isMaximized = false,
  onSplit,
  onSwapPane,
  onEqualizePanes,
  onToggleMaximize,
  onToggleHistory: _onToggleHistory,
  onNewThread,
  onSelectHistoryThread: _onSelectHistoryThread,
  onPinThread: _onPinThread,
  onArchiveThread: _onArchiveThread,
  onStartRename,
  onSaveRename,
  onChangeTitleInput,
  onCancelRename,
  onRegenerateTitle,
  regeneratingTitle = false,
  titleRecentlyUpdated = false,
  onChangePrompt,
  onSend,
  onEnsurePersistedThread,
  onQueuePrompt,
  onUpdateQueuedRuns,
  onSendNowQueuedRun,
  onSteerPrompt,
  onSetAttachments,
  onStop,
  onStopThread,
  knownThreadsList = [],
  onPickAttachments,
  onStageFiles,
  onStagePaths,
  onRemoveAttachment,
  onDropdownToggle: _onDropdownToggle,
  onUpdateConfig,
  onApprovalDecision,
  onChildApprovalDecision,
  isRefreshingModels,
  onRefreshModels,
}) => {
  const activeWsId = thread.workspaceId || (embedded ? workspaceId : null);
  const currentWorkspace = activeWsId ? workspaces?.find((w) => w.id === activeWsId) : undefined;
  const effectiveWorkspaceName = activeWsId
    ? currentWorkspace?.displayName ||
      currentWorkspace?.name ||
      (embedded ? workspaceName : null) ||
      'Workspace'
    : null;

  const effectiveModel = thread.model || getSavedSelectedModel(thread.provider);
  const effectiveAgent = (thread as any).agent || (thread as any).workMode || getSavedSelectedAgent(thread.provider) || null;

  const declaration = React.useMemo(
    () =>
      driverDeclaration ??
      declarationFromCatalog({
        provider: thread.provider,
        selectedModel: effectiveModel,
        dynamicModels,
        dynamicAgents,
        orchestratorConfig: thread.provider === 'antigravity' ? orchestratorConfig : null,
      }),
    [driverDeclaration, thread.provider, effectiveModel, dynamicModels, dynamicAgents, orchestratorConfig]
  );

  const branchState = useThreadBranches({ workspaceId: activeWsId });

  const paneRef = useRef<HTMLElement>(null);
  const threadMainRef = useRef<HTMLDivElement>(null);
  const voiceStageRef = useRef<HTMLDivElement>(null);
  const transcriptRef = useRef<HTMLDivElement>(null);
  const contextReduceMotion = useReduceMotion();
  const reduceMotion = contextReduceMotion || prefersReducedMotion();
  const [hiddenFromId, setHiddenFromId] = useState<string | null>(null);
  const [visibleLimit, setVisibleLimit] = useState<number>(INITIAL_VISIBLE_TRANSCRIPT_ROWS);
  const [dismissedReflectionNote, setDismissedReflectionNote] = useState<string | null>(null);
  const [autoScrollPaused, setAutoScrollPaused] = useState(false);
  const [pendingScrollItem, setPendingScrollItem] = useState<{ itemId: string; nonce: number } | null>(null);
  const scrollNonceRef = useRef(0);
  const searchHighlightTimerRef = useRef<number | null>(null);
  const highlightedElRef = useRef<HTMLElement | null>(null);

  const atLiveEdgeRef = useRef(true);
  const promptRef = useRef(prompt);
  promptRef.current = prompt;
  const transcriptItems = React.useMemo(() => {
    const safeItems = Array.isArray(thread.items) ? thread.items : [];
    if (!hiddenFromId) return safeItems;
    const index = safeItems.findIndex((item) => item.id === hiddenFromId && item.kind === 'user');
    if (index < 0) return safeItems;
    return safeItems.slice(0, index);
  }, [thread.items, hiddenFromId]);
  const transcriptItemIds = React.useMemo(
    () => transcriptItems.map((item) => item.id),
    [transcriptItems]
  );
  const enterFor = useTranscriptMotion(thread.id, transcriptItemIds);
  useEffect(() => {
    setHiddenFromId(null);
    setVisibleLimit(INITIAL_VISIBLE_TRANSCRIPT_ROWS);
    setAutoScrollPaused(false);
    const pending = consumePendingScrollToThreadItem(thread.id);
    setPendingScrollItem(pending ? { itemId: pending.itemId, nonce: ++scrollNonceRef.current } : null);
  }, [thread.id]);

  useEffect(() => {
    const onScrollToThreadItem = (event: Event) => {
      const detail = (event as CustomEvent<ScrollToThreadItemDetail>).detail;
      if (!detail || detail.threadId !== thread.id || !detail.itemId) return;
      consumePendingScrollToThreadItem(thread.id);
      setPendingScrollItem({ itemId: detail.itemId, nonce: ++scrollNonceRef.current });
    };
    window.addEventListener(SCROLL_TO_THREAD_ITEM_EVENT, onScrollToThreadItem);
    return () => {
      window.removeEventListener(SCROLL_TO_THREAD_ITEM_EVENT, onScrollToThreadItem);
    };
  }, [thread.id]);

  useEffect(() => {
    return () => {
      if (searchHighlightTimerRef.current !== null) {
        window.clearTimeout(searchHighlightTimerRef.current);
        searchHighlightTimerRef.current = null;
      }
      highlightedElRef.current?.classList.remove('chat-turn--search-highlight');
      highlightedElRef.current = null;
    };
  }, [thread.id]);
  const rewindFromMessage = useCallback(async (messageId: string) => {
    const result = await rewindThreadTranscript(thread.id, messageId);
    if (result?.error) throw new Error(result.error);
    setHiddenFromId(messageId);
  }, [thread.id]);
  const handleRestoreFiles = useCallback(async (messageId: string) => {
    const result = await restoreThreadCheckpoint(thread.id);
    if (!result?.restored || result.error) {
      throw new Error(result?.error || 'File restore did not run.');
    }
    await rewindFromMessage(messageId);
  }, [thread.id, rewindFromMessage]);
  const onChangePromptRef = useRef(onChangePrompt);
  onChangePromptRef.current = onChangePrompt;

  const handleEditUserMessage = useCallback((text: string) => {
    onChangePromptRef.current(composeRewoundPrompt(promptRef.current, text));
    const el = paneRef.current?.querySelector('.chat-composer textarea') as HTMLTextAreaElement | null;
    el?.focus();
  }, []);

  const providerMeta = (PROVIDER_CATALOG as Record<string, any>)[thread.provider] || PROVIDER_CATALOG.claude;
  const currentModelOption = dynamicModels.find((m) => m.id === thread.model);
  const currentModelName = currentModelOption?.name || (thread.model ? thread.model : 'Automatic');

  const totalTokens = (thread.usage?.inputTokens || 0) + (thread.usage?.outputTokens || 0);
  const directNotice = directMessageNotice(thread);
  const onUpdateConfigRef = useRef(onUpdateConfig);
  onUpdateConfigRef.current = onUpdateConfig;
  const handleSelectHeaderWorkspace = useCallback((wsId: string | null) => {
    onUpdateConfigRef.current({ workspaceId: wsId });
  }, []);
  const usageCardNode = React.useMemo(
    () => (
      <ThreadUsageCard
        reported={thread.usageReported}
        inputTokens={thread.usage?.inputTokens}
        outputTokens={thread.usage?.outputTokens}
        contextWindowTokens={thread.contextWindowTokens}
      />
    ),
    [
      thread.usageReported,
      thread.usage?.inputTokens,
      thread.usage?.outputTokens,
      thread.contextWindowTokens,
    ]
  );
  const stopRunning = () => {
    try {
      if (onStopThread) {
        for (const id of childStopIds(thread.id, knownThreadsList, thread.subagentRuns)) onStopThread(id);
      }
    } finally {
      onStop();
    }
  };
  const activePlan = getActivePlan(thread);
  const [dismissedPlanIds, setDismissedPlanIds] = useState<Set<string>>(new Set());
  const isPlanDismissed = activePlan ? dismissedPlanIds.has(activePlan.id) : false;

  const voice = useVoiceSession();
  const [voiceTurns, setVoiceTurns] = useState<VoiceTurnRecord[]>(() =>
    voice.getThreadVoiceTurns(thread.id)
  );
  const [voiceSessionEndedAt, setVoiceSessionEndedAt] = useState<number | undefined>(undefined);
  const [liveVoiceTurn, setLiveVoiceTurn] = useState<{
    turnId: string;
    stage: string;
    detail?: string;
  } | null>(null);

  useEffect(() => {
    setVoiceSessionEndedAt(undefined);
  }, [thread.id]);

  useEffect(() => {
    return voiceSessionStore.onSessionEnded(({ threadId: endedThreadId, turns }) => {
      if (endedThreadId !== thread.id) return;
      setVoiceSessionEndedAt(Date.now());
      const flushed = flushPendingVoiceTranscriptTail(
        voiceSessionStore.getSnapshot().interimTranscript || '',
        thread.id,
        turns
      );
      if (flushed) {
        voiceSessionStore.addThreadVoiceTurn(thread.id, flushed);
      }
    });
  }, [thread.id]);

  useEffect(() => {
    const vs = voiceSessionStore.getSnapshot();
    if (
      (vs.phase === 'active' || vs.phase === 'starting') &&
      (!vs.boundThreadId || vs.boundThreadId === thread.id)
    ) {
      voiceSessionStore.setActiveSurface('thread');
    }
    return () => {
      const latest = voiceSessionStore.getSnapshot();
      if (
        (latest.phase === 'active' || latest.phase === 'starting') &&
        latest.boundThreadId === thread.id
      ) {
        voiceSessionStore.setActiveSurface('orb');
      }
    };
  }, [thread.id, voice.phase, voice.boundThreadId]);

  useEffect(() => {
    setVoiceTurns(voice.getThreadVoiceTurns(thread.id));
  }, [thread.id, voice.phase, voice.turnsVersion]);

  useEffect(() => {
    return subscribeTrace((event) => {
      const isBound = voice.boundThreadId
        ? voice.boundThreadId === thread.id
        : voice.activeSurface === 'thread';
      if (!isBound) return;

      if (event.ev === 'turn.start') {
        if (isEphemeralDraftId(thread.id) && onEnsurePersistedThread) {
          const draftId = thread.id;
          const shouldApplyDefaultVoiceTitle = isDefaultDraftTitle(thread.title);
          void onEnsurePersistedThread(draftId).then((persistedId) => {
            if (persistedId && persistedId !== draftId) {
              voiceSessionStore.rebindThread(draftId, persistedId);
              if (shouldApplyDefaultVoiceTitle) {
                void renameChatThread(persistedId, 'Sesión de voz', 'provisional')
                  .then(() => window.dispatchEvent(new CustomEvent('kite:threads-changed')))
                  .catch((err) => console.warn('[SingleThreadPane] Voice rename failed:', err));
              }
            }
          });
        }
        setLiveVoiceTurn({
          turnId: event.turnId,
          stage: 'planning',
          detail: 'Pensando y planificando acciones…',
        });
      } else if (event.ev === 'plan.created') {
        const detail = (event as any).chatReachKind === 'read'
          ? 'Leyendo conversación anterior…'
          : (event as any).chatReachKind === 'index'
          ? 'Consultando índice de conversaciones…'
          : 'Planificando con ' + ((event as any).provider || 'asistente') + '…';
        setLiveVoiceTurn((prev) => (prev ? { ...prev, stage: 'planning', detail } : null));
      } else if (event.ev === 'action.start') {
        setLiveVoiceTurn((prev) =>
          prev ? { ...prev, stage: 'executing', detail: `Ejecutando ${(event as any).type}…` } : null
        );
      } else if (event.ev === 'action.verify') {
        setLiveVoiceTurn((prev) =>
          prev ? { ...prev, stage: 'verifying', detail: 'Verificando recibo…' } : null
        );
      } else if (event.ev === 'tts.speak') {
        setLiveVoiceTurn((prev) =>
          prev ? { ...prev, stage: 'speaking', detail: 'Sintetizando respuesta de voz…' } : null
        );
      } else if (event.ev === 'turn.end') {
        setLiveVoiceTurn(null);
        setVoiceTurns(voice.getThreadVoiceTurns(thread.id));
      }
    });
  }, [thread.id, voice.boundThreadId, voice.activeSurface, onEnsurePersistedThread]);

  const handleSendVoiceTurn = useCallback(async (text: string) => {
    const clean = text.trim();
    if (!clean) return;
    let targetThreadId = thread.id;
    if (isEphemeralDraftId(targetThreadId) && onEnsurePersistedThread) {
      const persistedId = await onEnsurePersistedThread(targetThreadId);
      if (!persistedId) return;
      voiceSessionStore.rebindThread(targetThreadId, persistedId);
      targetThreadId = persistedId;
    }
    const currentTitle = (thread.title || '').trim();
    if (!currentTitle || ['New Chat', 'New Agent Chat', 'Chat', 'Chat Thread'].includes(currentTitle)) {
      const firstLine = clean
        .split(/\r?\n/)
        .map((line) => line.replace(/^\s*(?:#+\s*|>\s*|[-*+]\s+)/, '').trim())
        .find((line) => line.length > 0);
      if (firstLine) {
        const derived = firstLine.length > 60 ? `${firstLine.slice(0, 59).trimEnd()}…` : firstLine;
        void renameChatThread(targetThreadId, derived, 'provisional')
          .then(() => {
            window.dispatchEvent(new CustomEvent('kite:threads-changed'));
          })
          .catch((err) => console.warn('[SingleThreadPane] Voice draft rename failed:', err));
      }
    }
    try {
      setLiveVoiceTurn({
        turnId: `turn-${Date.now()}`,
        stage: 'planning',
        detail: 'Pensando…',
      });
      if (voiceSessionStore.hasTextTurnExecutor()) {
        await voiceSessionStore.submitTextTurn(clean, targetThreadId, thread.workspaceId ?? undefined);
        return;
      }
      const startedAt = Date.now();
      const res = await runOperatorTurn(clean, {
        workspaceId: thread.workspaceId ?? undefined,
        mode: 'thread',
        source: 'texto',
        ttsEnabled: !voice.speakerMuted,
        muted: voice.speakerMuted,
        history: voiceSessionStore.getConversationHistory(targetThreadId),
      });
      if (res) {
        voice.addThreadVoiceTurn(targetThreadId, {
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
    } catch (err: any) {
      console.warn('[SingleThreadPane] Failed to execute voice turn:', err);
    } finally {
      setLiveVoiceTurn(null);
    }
  }, [thread.id, thread.title, thread.workspaceId, voice.speakerMuted, onEnsurePersistedThread]);

  const isVoiceActiveHere =
    (voice.phase === 'active' || voice.phase === 'starting') &&
    (voice.boundThreadId === thread.id || (voice.activeSurface === 'thread' && !voice.boundThreadId));

  const [voiceFigure, setVoiceFigure] = useState<ZedFigureId>(() =>
    sanitizeZedFigure(loadOperatorConfig().persona?.figure)
  );
  const [voiceRgbPalette, setVoiceRgbPalette] = useState(() =>
    getVoicePalette(loadOperatorConfig().persona?.voice).palette
  );
  const voicePalette: VoiceGlowPalette = normalizeVoiceRgb(voiceRgbPalette);

  useEffect(() => {
    const syncPersona = (event?: Event) => {
      const detail = (
        event as CustomEvent<{ persona?: { figure?: string; voice?: string } }> | undefined
      )?.detail;
      const cfg = loadOperatorConfig().persona;
      setVoiceFigure(sanitizeZedFigure(detail?.persona?.figure ?? cfg?.figure));
      setVoiceRgbPalette(getVoicePalette(detail?.persona?.voice ?? cfg?.voice).palette);
    };
    window.addEventListener('kite:operator-config-updated', syncPersona);
    window.addEventListener('kite:operator-config-changed', syncPersona);
    return () => {
      window.removeEventListener('kite:operator-config-updated', syncPersona);
      window.removeEventListener('kite:operator-config-changed', syncPersona);
    };
  }, []);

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

  useEffect(() => {
    if (!isVoiceActiveHere) return;
    let lastUpdatedAt = 0;
    let lastMainLevel = -1;
    let lastMicLevel = -1;

    const applyAudioLevels = (force = false) => {
      const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
      if (!force && now - lastUpdatedAt < 80) return;
      const { mic, speaker } = voiceSessionStore.getAudioLevels();
      const maxLevel = Math.max(mic, speaker);
      if (force || Math.abs(maxLevel - lastMainLevel) >= 0.04) {
        threadMainRef.current?.style.setProperty('--voice-level', String(maxLevel));
        lastMainLevel = maxLevel;
        lastUpdatedAt = now;
      }
      if (force || Math.abs(mic - lastMicLevel) >= 0.04) {
        voiceStageRef.current?.style.setProperty('--voice-level', String(mic));
        lastMicLevel = mic;
        lastUpdatedAt = now;
      }
    };

    applyAudioLevels(true);
    return voiceSessionStore.subscribeAudioLevels(() => {
      applyAudioLevels(false);
    });
  }, [isVoiceActiveHere]);

  const voiceStageStyle = isVoiceActiveHere
    ? ({
        '--voice-deep-rgb': voiceRgbPalette.deep.join(', '),
        '--voice-core-rgb': voiceRgbPalette.core.join(', '),
        '--voice-glint-rgb': voiceRgbPalette.glint.join(', '),
        '--voice-level': '0',
      } as React.CSSProperties)
    : undefined;

  const voiceOrbState: ZedOrbState =
    voiceHeroState === 'muted'
      ? 'muted'
      : voiceHeroState === 'speaking'
      ? 'speaking'
      : voiceHeroState === 'thinking' || voiceHeroState === 'transcribing'
      ? 'thinking'
      : 'listening';

  const voiceEyebrowLabel =
    voiceHeroState === 'muted'
      ? 'MICRÓFONO EN PAUSA'
      : voiceHeroState === 'speaking'
      ? 'RESPONDIENDO EN VOZ ALTA'
      : voiceHeroState === 'thinking'
      ? 'COORDINANDO EN KITE'
      : voiceHeroState === 'transcribing'
      ? 'TRANSCRIBIENDO VOZ'
      : 'SESIÓN DE VOZ · EN VIVO';

  const [latestThreadReceipt, setLatestThreadReceipt] = useState<VoiceCallReceipt | null>(null);

  // Voice turns are projected as regular chat items so they render with the exact same rows,
  // widths and spacing as any other conversation.
  const timelineItems = React.useMemo(() => {
    const projected = voiceTurnsToChatItems(voiceTurns, {
      includeSessionSummary: !isVoiceActiveHere && voiceTurns.length > 0 && !latestThreadReceipt,
      sessionEndedAt: voiceSessionEndedAt,
    });
    if (voiceTurns.length > 0) {
      const firstAt = voiceTurns.reduce(
        (min, t) => (t.createdAt > 0 ? Math.min(min, t.createdAt) : min),
        Number.POSITIVE_INFINITY
      );
      const startTs = Number.isFinite(firstAt) ? Math.max(1, firstAt - 1) : 1;
      projected.unshift(buildVoiceSessionBoundaryItem(thread.id, 'started', startTs));
      if (!isVoiceActiveHere) {
        const lastTurn = voiceTurns[voiceTurns.length - 1];
        const endTs = voiceSessionEndedAt ?? lastTurn?.completedAt ?? lastTurn?.createdAt ?? Date.now();
        const durationMs = Number.isFinite(firstAt) && endTs > firstAt ? endTs - firstAt : undefined;
        const summaryIdx = projected.findIndex((item) => item.id === 'voice-session-summary');
        const endItem = buildVoiceSessionBoundaryItem(thread.id, 'ended', endTs + 1, durationMs);
        if (summaryIdx >= 0) {
          projected.splice(summaryIdx, 0, endItem);
        } else {
          projected.push(endItem);
        }
      }
    }
    const merged = mergeTimeline(transcriptItems, projected);
    return liveVoiceTurn ? [...merged, liveVoiceStageItem(liveVoiceTurn)] : merged;
  }, [transcriptItems, voiceTurns, liveVoiceTurn, isVoiceActiveHere, voiceSessionEndedAt, thread.id, latestThreadReceipt]);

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
    const refreshReceipt = async () => {
      try {
        const list = await listVoiceCallReceipts(15);
        if (!active) return;
        const match = list.find((item) => item.boundThreadId === thread.id) ?? null;
        setLatestThreadReceipt(match);
      } catch (err) {
        console.warn('[SingleThreadPane] Failed to load thread voice receipt:', err);
      }
    };
    void refreshReceipt();
    const handleUpdated = (ev: Event) => {
      const custom = ev as CustomEvent<VoiceCallReceipt>;
      if (custom.detail?.boundThreadId === thread.id) {
        setLatestThreadReceipt(custom.detail);
      }
    };
    window.addEventListener('kite:voice-receipt-updated', handleUpdated);
    return () => {
      active = false;
      window.removeEventListener('kite:voice-receipt-updated', handleUpdated);
    };
  }, [thread.id, voiceSessionEndedAt]);

  // A voice session always opens its own conversation: reuse the current thread only when it is
  // still blank, otherwise start a fresh thread and bind the session to it.
  const startVoiceMode = useCallback(async () => {
    const isBlank = transcriptItems.length === 0 && voiceTurns.length === 0 && !running;
    if (isBlank) {
      voiceSessionStore.startSession(thread.id, 'thread');
      return;
    }
    let targetId: string | null = thread.id;
    try {
      const created = await onNewThread();
      if (typeof created === 'string' && created) targetId = created;
    } catch (err) {
      console.warn('[SingleThreadPane] Could not open a new voice thread:', err);
    }
    voiceSessionStore.startSession(targetId, 'thread');
    if (targetId && targetId !== thread.id && !isEphemeralDraftId(targetId)) {
      void renameChatThread(targetId, 'Sesión de voz', 'provisional')
        .then(() => window.dispatchEvent(new CustomEvent('kite:threads-changed')))
        .catch((err) => console.warn('[SingleThreadPane] Voice rename failed:', err));
    }
  }, [thread.id, transcriptItems.length, voiceTurns.length, running, onNewThread]);

  const isDraft = timelineItems.length === 0 && !running;
  const [toolVisibility, setToolVisibility] = useState<ToolVisibilityMode>(() => readToolVisibility());
  const [queuedRuns, setQueuedRuns] = useState<QueuedRunRow[]>(thread.queuedRuns ?? []);
  const [queueExpanded, setQueueExpanded] = useState(false);
  const [editingQueuedId, setEditingQueuedId] = useState<string | null>(null);
  const savedDraftBeforeEditRef = useRef<{ prompt: string; attachments: ChatAttachment[] } | null>(null);
  const [sideQuestion, setSideQuestion] = useState<string | null>(null);
  useEffect(() => {
    setEditingQueuedId(null);
    savedDraftBeforeEditRef.current = null;
  }, [thread.id]);
  useEffect(() => {
    const onSide = (event: Event) => {
      const detail = (event as CustomEvent<{ threadId?: string; question?: string }>).detail;
      if (detail?.threadId === thread.id && detail.question) setSideQuestion(detail.question);
    };
    window.addEventListener('kite:side-chat', onSide);
    return () => window.removeEventListener('kite:side-chat', onSide);
  }, [thread.id]);
  useEffect(() => {
    setQueuedRuns(thread.queuedRuns ?? []);
  }, [thread.queuedRuns]);

  const commitQueuedRuns = useCallback(
    (next: QueuedRunRow[], removedAttachments?: ChatAttachment[]) => {
      setQueuedRuns(next);
      if (onUpdateQueuedRuns) {
        onUpdateQueuedRuns(next, removedAttachments);
      } else {
        void invokeCommand('update_chat_configuration', { threadId: thread.id, queuedRuns: next });
      }
    },
    [onUpdateQueuedRuns, thread.id]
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
  useEffect(() => {
    const onVisibility = (event: Event) => {
      const mode = (event as CustomEvent<ToolVisibilityMode>).detail;
      if (mode) setToolVisibility(mode);
    };
    window.addEventListener(TOOL_VISIBILITY_EVENT, onVisibility);
    return () => window.removeEventListener(TOOL_VISIBILITY_EVENT, onVisibility);
  }, []);
  const transcriptRows = React.useMemo(
    () => groupTranscriptRows(filterTranscriptForVisibility(timelineItems, toolVisibility)),
    [timelineItems, toolVisibility]
  );
  const totalRows = transcriptRows.length;
  const displayedRows = React.useMemo(
    () => sliceTranscriptRowsByWindow(transcriptRows, visibleLimit),
    [transcriptRows, visibleLimit]
  );
  const liveWorkIdx = React.useMemo(
    () => (running ? liveActivityRowIndex(displayedRows) : -1),
    [running, displayedRows]
  );
  const transcriptScrollKeys = React.useMemo(
    () =>
      buildTranscriptScrollKeys(
        timelineItems,
        `${displayedRows.length}:${running ? 1 : 0}:${Boolean(thread.pendingApproval)}:${Boolean(thread.quotaHandoffOffer)}:${liveVoiceTurn?.stage ?? ''}:${liveVoiceTurn?.detail ?? ''}`,
      ),
    [
      timelineItems,
      displayedRows.length,
      running,
      thread.pendingApproval,
      thread.quotaHandoffOffer,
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
    thread.id,
    atLiveEdgeRef,
    {
      contentKey: transcriptScrollKeys.contentKey,
      followTrigger: `${transcriptScrollKeys.followTrigger}:${voiceTurns.length}:${liveVoiceTurn?.turnId ?? ''}`,
      overflowPauseMinPx: 48,
      onPauseChange: setAutoScrollPaused,
    },
  );
  const handleEnsureAllVisible = useCallback(() => {
    setVisibleLimit(totalRows + 200);
  }, [totalRows]);

  useEffect(() => {
    if (!pendingScrollItem) return;
    const expiry = window.setTimeout(() => {
      setPendingScrollItem((cur) => (cur?.nonce === pendingScrollItem.nonce ? null : cur));
    }, 10_000);
    return () => window.clearTimeout(expiry);
  }, [pendingScrollItem]);

  useEffect(() => {
    if (!pendingScrollItem) return;
    const root = transcriptRef.current ?? paneRef.current;
    if (!root) return;
    const escapedId =
      typeof CSS !== 'undefined' && typeof CSS.escape === 'function'
        ? CSS.escape(pendingScrollItem.itemId)
        : pendingScrollItem.itemId.replace(/["\\]/g, '\\$&');
    const target = root.querySelector<HTMLElement>(`[data-message-id="${escapedId}"]`);
    if (!target) {
      if (displayedRows.length < totalRows) {
        setVisibleLimit(totalRows + 200);
      }
      return;
    }

    pauseLiveEdge();
    const highlightEl = (target.closest('.chat-turn') as HTMLElement | null) ?? target;
    if (typeof highlightEl.scrollIntoView === 'function') {
      highlightEl.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    if (searchHighlightTimerRef.current !== null) {
      window.clearTimeout(searchHighlightTimerRef.current);
      searchHighlightTimerRef.current = null;
    }
    if (highlightedElRef.current && highlightedElRef.current !== highlightEl) {
      highlightedElRef.current.classList.remove('chat-turn--search-highlight');
    }
    highlightEl.classList.remove('chat-turn--search-highlight');
    void highlightEl.offsetWidth;
    highlightEl.classList.add('chat-turn--search-highlight');
    highlightedElRef.current = highlightEl;
    searchHighlightTimerRef.current = window.setTimeout(() => {
      highlightEl.classList.remove('chat-turn--search-highlight');
      if (highlightedElRef.current === highlightEl) {
        highlightedElRef.current = null;
      }
      searchHighlightTimerRef.current = null;
    }, 1800);
    setPendingScrollItem(null);
  }, [pendingScrollItem, thread.id, timelineItems.length, displayedRows.length, totalRows, pauseLiveEdge]);
  const handleShowEarlier = useCallback(() => {
    pauseLiveEdge();
    if (!transcriptRef.current) {
      setVisibleLimit((prev) => prev + 200);
      return;
    }
    const prevScrollHeight = transcriptRef.current.scrollHeight;
    setVisibleLimit((prev) => prev + 200);
    requestAnimationFrame(() => {
      if (transcriptRef.current) {
        const diff = transcriptRef.current.scrollHeight - prevScrollHeight;
        transcriptRef.current.scrollTop += diff;
      }
    });
  }, [pauseLiveEdge]);
  const handleDismissReflection = useCallback((note: string | null) => {
    setDismissedReflectionNote(note);
  }, []);
  const composerChangedFilesProps = React.useMemo(
    () => buildComposerChangedFilesProps(transcriptItems, activeWsId, effectiveWorkspaceName),
    [transcriptItems, activeWsId, effectiveWorkspaceName]
  );
  const workspaceOptions = React.useMemo(
    () => workspaces?.map((w) => ({ id: w.id, name: w.displayName || w.name || 'Workspace' })),
    [workspaces]
  );
  const isFileRestoreAllowed = fileRestoreAllowed(
    Boolean(thread.providerCanRewind),
    Boolean(thread.isolatedCheckout),
  );
  const { failureBanner } = useThreadFailureBanner(thread, () => onSend());

  return (
    <section
      ref={paneRef}
      onClick={onFocus}
      className={
        embedded
          ? `code-thread-pane chat-surface chat-surface--thread agent-chat-surface${
              isMulti ? ' chat-surface--grid-pane' : ''
            }${isFocused ? ' chat-surface--grid-focused' : ''}`
          : agentName
          ? 'pane chat-surface chat-surface--thread agent-chat-surface min-h-0'
          : `pane chat-surface chat-surface--thread agent-chat-surface${
              isMulti ? ' chat-surface--grid-pane' : ''
            }${isFocused ? ' chat-surface--grid-focused' : ''}`
      }
    >
      {/* Thread Header — Thread mode only. Agent chats use the tab rail; embedded code panes use CodePaneHeader. */}
      {(agentName || embedded) ? <div className="chat-thread-header-area">{usageCardNode}</div> : null}
      {!agentName && !embedded && (
        <SingleThreadHeader
          thread={thread}
          effectiveWorkspaceName={effectiveWorkspaceName}
          workspaces={workspaces}
          currentWorkspaceId={activeWsId}
          onSelectWorkspace={handleSelectHeaderWorkspace}
          branchState={branchState}
          editingTitleId={editingTitleId}
          titleInput={titleInput}
          onStartRename={onStartRename}
          onSaveRename={onSaveRename}
          onChangeTitleInput={onChangeTitleInput}
          onCancelRename={onCancelRename}
          onRegenerateTitle={onRegenerateTitle}
          regeneratingTitle={regeneratingTitle}
          titleRecentlyUpdated={titleRecentlyUpdated}
          providerMeta={providerMeta}
          currentModelName={currentModelName}
          usageCard={usageCardNode}
          running={running}
          onNewThread={onNewThread}
          isMulti={isMulti}
          canSplit={canSplit}
          isMaximized={isMaximized}
          onSplit={onSplit}
          onSwapPane={onSwapPane}
          onEqualizePanes={onEqualizePanes}
          onToggleMaximize={onToggleMaximize}
          onClosePane={onClosePane}
        />
      )}

      {/* Frame containing Main Transcript */}
      <div className="chat-thread-frame">
        <div
          ref={threadMainRef}
          className={`chat-thread-main${isVoiceActiveHere ? ' chat-thread-main--voice-active' : ''}`}
          data-voice-stage={isVoiceActiveHere ? 'true' : undefined}
          data-voice-stage-state={isVoiceActiveHere ? voiceHeroState : undefined}
          style={voiceStageStyle}
        >
          {isVoiceActiveHere ? (
            <div
              className="chat-voice-atmosphere"
              data-testid="voice-stage-atmosphere"
              data-state={voiceHeroState}
              aria-hidden="true"
            >
              <div className="chat-voice-atmosphere__aurora" />
              <div className="chat-voice-atmosphere__grid" />
              <div className="chat-voice-atmosphere__vignette" />
            </div>
          ) : null}
          <div
            className={`chat-thread-layout${isDraft ? ' chat-thread-layout--draft' : ''}${
              isDraft && isVoiceActiveHere ? ' chat-thread-layout--voice-draft' : ''
            }`}
          >
            {/* Layout body: renders null when isDraft to prevent empty transcript pushing hero up */}
            <div className="chat-thread-layout__body">
              <AnimatePresence initial={false}>
                {isDraft ? null : (
                  <motion.div
                    key="thread-transcript"
                    initial={reduceMotion ? false : { opacity: 0, y: shift.handoff }}
                    animate={{ opacity: 1, y: 0 }}
                    exit={
                      reduceMotion
                        ? { opacity: 0, transition: tweens.instant }
                        : { opacity: 0, transition: tweens.swap }
                    }
                    transition={reduceMotion ? tweens.instant : tweens.fade}
                    style={{
                      display: 'flex',
                      flex: '1 1 0',
                      minWidth: 0,
                      minHeight: 0,
                      flexDirection: 'column',
                    }}
                  >
                    <SingleThreadTranscript
                      threadId={thread.id}
                      activeWsId={activeWsId ?? null}
                      timelineItems={timelineItems}
                      displayedRows={displayedRows}
                      totalRows={totalRows}
                      liveWorkIdx={liveWorkIdx}
                      running={running}
                      pendingApproval={thread.pendingApproval}
                      quotaHandoffOffer={thread.quotaHandoffOffer}
                      reflectionCandidate={thread.reflectionCandidate}
                      dismissedReflectionNote={dismissedReflectionNote}
                      stoppedByBuilder={Boolean(thread.stoppedByBuilder)}
                      durationSeconds={thread.usage?.durationSeconds}
                      subagentRuns={thread.subagentRuns}
                      swarmState={thread.swarmState ?? null}
                      isFileRestoreAllowed={isFileRestoreAllowed}
                      transcriptRef={transcriptRef}
                      onScroll={handleTranscriptScroll}
                      onEnsureAllVisible={handleEnsureAllVisible}
                      onBeforeTurnNavigate={pauseLiveEdge}
                      onShowEarlier={handleShowEarlier}
                      enterFor={enterFor}
                      onRewindTranscript={rewindFromMessage}
                      onRestoreFiles={handleRestoreFiles}
                      onEditUserMessage={handleEditUserMessage}
                      onDismissReflection={handleDismissReflection}
                      voiceTranscriptCard={
                        !isVoiceActiveHere && latestThreadReceipt ? (
                          <VoiceTranscriptCard receipt={latestThreadReceipt} />
                        ) : null
                      }
                    />
                  </motion.div>
                )}
              </AnimatePresence>
              {!isDraft && autoScrollPaused ? (
                <button
                  type="button"
                  className="chat-transcript__jump-latest"
                  data-testid="thread-jump-latest"
                  onClick={scrollToBottom}
                >
                  <ArrowDown size={13} strokeWidth={2} aria-hidden="true" />
                  <span>Jump to latest</span>
                </button>
              ) : null}
            </div>

            {/* Draft hero rendered when empty */}
            <AnimatePresence initial={false} mode="popLayout">
              {isDraft ? (
                <motion.div
                  key="thread-draft-hero"
                  initial={reduceMotion ? false : { opacity: 0, y: shift.handoff }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={
                    reduceMotion
                      ? { opacity: 0, transition: tweens.instant }
                      : { opacity: 0, y: -10, scale: 0.98, transition: tweens.swap }
                  }
                  transition={reduceMotion ? tweens.instant : tweens.fade}
                  className={`${agentName ? 'chat-draft-hero agent-chat-hero' : 'chat-draft-hero'}${
                    isVoiceActiveHere ? ' chat-draft-hero--voice' : ''
                  } scroll-quiet`}
                >
                {isVoiceActiveHere ? (
                  <div
                    ref={voiceStageRef}
                    className="chat-voice-stage"
                    data-testid="thread-voice-hero"
                    data-state={voiceHeroState}
                    style={{ '--voice-level': '0' } as React.CSSProperties}
                  >
                    <div className="chat-voice-stage__frame">
                      <span className="chat-voice-stage__halo" aria-hidden="true" />
                      <span className="chat-voice-stage__orbit" aria-hidden="true" />
                      <span className="chat-voice-stage__sonar" aria-hidden="true" />
                      <span
                        className="chat-voice-stage__sonar chat-voice-stage__sonar--delayed"
                        aria-hidden="true"
                      />
                      <span className="chat-voice-stage__reticle" aria-hidden="true" />
                      <ZedOrb
                        figure={voiceFigure}
                        state={voiceOrbState}
                        size={128}
                        level={0}
                        getLevel={() => voiceSessionStore.getAudioLevels().mic}
                        interactive={true}
                        onClick={() => voice.toggleMicMuted()}
                        title={
                          voice.micMuted
                            ? 'Haz clic para reactivar el micrófono'
                            : 'Haz clic para pausar el micrófono'
                        }
                        ariaLabel={
                          voice.micMuted
                            ? 'Reactivar micrófono de la sesión de voz'
                            : 'Pausar micrófono de la sesión de voz'
                        }
                      />
                    </div>
                    <span
                      className="chat-voice-stage__eyebrow"
                      data-testid="thread-voice-eyebrow"
                    >
                      <span className="chat-voice-stage__dot" aria-hidden="true" />
                      <span>{voiceEyebrowLabel}</span>
                    </span>
                  </div>
                ) : (
                  <ThemeHeroFigure
                    mood={prompt.trim().length > 0 ? 'curious' : 'idle'}
                    triggerKey={thread.id}
                    variant="hero"
                  />
                )}
                <h1>
                  {isVoiceActiveHere ? (
                    voiceHeroState === 'muted' ? (
                      'Micrófono en pausa'
                    ) : voiceHeroState === 'speaking' ? (
                      'Respondiendo en voz alta'
                    ) : voiceHeroState === 'thinking' ? (
                      'Ejecutando en el espacio de trabajo'
                    ) : voiceHeroState === 'transcribing' ? (
                      'Transcribiendo tu orden…'
                    ) : effectiveWorkspaceName ? (
                      <>
                        Listo para coordinar en{' '}
                        <strong className="chat-draft-hero__folder">{effectiveWorkspaceName}</strong>
                      </>
                    ) : (
                      'Listo para coordinar'
                    )
                  ) : agentName ? (
                    'What should we build?'
                  ) : effectiveWorkspaceName ? (
                    <>
                      What are we shipping in{' '}
                      <strong className="chat-draft-hero__folder">{effectiveWorkspaceName}</strong>?
                    </>
                  ) : (
                    "What's on your mind?"
                  )}
                </h1>
                <p>
                  {isVoiceActiveHere
                    ? 'Habla con naturalidad o escribe abajo. Cada orden, terminal y resultado queda trazado en este hilo.'
                    : agentName
                    ? null
                    : effectiveWorkspaceName
                    ? 'Pick a model. Then say the work.'
                    : 'Pick a model. Then ask.'}
                </p>
                {isVoiceActiveHere && (
                  <div
                    className="chat-voice-stage__prompts"
                    data-testid="thread-voice-quick-prompts"
                    aria-label="Acciones rápidas de voz"
                  >
                    {VOICE_STAGE_QUICK_PROMPTS.map((suggestion, index) => (
                      <motion.button
                        key={suggestion.id}
                        type="button"
                        initial={reduceMotion ? false : { opacity: 0, y: 10, scale: 0.96 }}
                        animate={{ opacity: 1, y: 0, scale: 1 }}
                        transition={
                          reduceMotion
                            ? tweens.instant
                            : { ...tweens.fade, delay: 0.08 + index * 0.045 }
                        }
                        className="chat-voice-prompt-chip"
                        data-prompt-kind={suggestion.id}
                        disabled={voiceHeroState === 'thinking'}
                        onClick={() => void handleSendVoiceTurn(suggestion.text)}
                      >
                        <span className="chat-voice-prompt-chip__icon" aria-hidden="true">
                          {renderVoiceQuickPromptIcon(suggestion.id)}
                        </span>
                        <span className="chat-voice-prompt-chip__label">{suggestion.text}</span>
                        <svg
                          width={12}
                          height={12}
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke="currentColor"
                          strokeWidth={2}
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden="true"
                          className="chat-voice-prompt-chip__arrow"
                        >
                          <path d="M5 12h14" />
                          <path d="m12 5 7 7-7 7" />
                        </svg>
                      </motion.button>
                    ))}
                  </div>
                )}
                {!isVoiceActiveHere && !agentName && !effectiveWorkspaceName && (
                  <button
                    type="button"
                    className="secondary-button action-button--row chat-draft-hero__action"
                    onClick={() => {
                      window.dispatchEvent(
                        new CustomEvent('kite:add-workspace', { detail: { threadId: thread.id } })
                      );
                    }}
                  >
                    <FolderIcon size={13} />
                    <span>Add a folder</span>
                  </button>
                )}
                </motion.div>
              ) : null}
            </AnimatePresence>

            <motion.div
              layout={reduceMotion ? false : 'position'}
              layoutDependency={isDraft}
              transition={reduceMotion ? tweens.instant : springs.selection}
              className="chat-thread-layout__composer chat-thread-layout__composer--thread"
              data-testid="thread-composer-region"
            >
              {/* Composer Area with Proposed Plan Panel mounted directly above */}
            {activePlan && !isPlanDismissed && (
              <div style={{ width: '100%', display: 'flex', justifyContent: 'center', padding: '0 var(--space-6)', boxSizing: 'border-box' }}>
                <ChatPlanPanel
                  key={`plan-${thread.id}-${activePlan.id}`}
                  plan={activePlan}
                  disabled={running || thread.status === 'waiting'}
                  onSend={(text, planAction) => onSend(text, planAction)}
                  onDismiss={() => setDismissedPlanIds((prev) => new Set(prev).add(activePlan.id))}
                />
              </div>
            )}
            {activePlan && isPlanDismissed && (
              <div style={{ width: '100%', display: 'flex', justifyContent: 'center', padding: '0 var(--space-6) 6px', boxSizing: 'border-box' }}>
                <button
                  type="button"
                  onClick={() => setDismissedPlanIds((prev) => {
                    const next = new Set(prev);
                    next.delete(activePlan.id);
                    return next;
                  })}
                  style={{
                    background: 'var(--chip-fill)',
                    border: '1px solid var(--block-stroke)',
                    borderRadius: 'var(--radius-pill, 999px)',
                    padding: '3px 10px',
                    fontSize: '11px',
                    color: 'var(--text-secondary)',
                    cursor: 'pointer',
                    display: 'inline-flex',
                    alignItems: 'center',
                    gap: '6px',
                  }}
                  title="Show hidden artifact"
                >
                  <FileCodeIcon size={11} />
                  <span>View artifact: {activePlan.status === 'ready' ? 'Proposed Plan' : activePlan.status}</span>
                </button>
              </div>
            )}

            {session && <SessionLifecycleBar projection={session} />}

            {thread.pendingUserInput?.questions && thread.pendingUserInput.questions.length > 0 ? (
              <ComposerPendingUserInputPanel
                questions={thread.pendingUserInput.questions}
                onSubmit={(answers) => {
                  void invokeCommand('respond_chat_user_input', {
                    threadId: thread.id,
                    answers,
                  });
                }}
              />
            ) : null}
            {childApprovals(thread.id, knownThreadsList).map((child) => (
              <div key={child.threadId} className="child-thread-approval rounded-card" aria-label={child.title}>
                <strong>{child.title}</strong>
                <ChatApprovalCard
                  approval={child.approval}
                  onDecision={(decision, reqId) =>
                    onChildApprovalDecision
                      ? onChildApprovalDecision(child.threadId, decision, reqId)
                      : onApprovalDecision(decision, reqId)
                  }
                />
              </div>
            ))}
            {directNotice ? <p role="status">{directNotice}</p> : null}
            {sideQuestion ? (
              <SideChatPane
                question={sideQuestion}
                parentRunning={running}
                onClose={() => setSideQuestion(null)}
                onBringBack={(text) => {
                  if (!bringBackAllowed(running)) return;
                  onChangePrompt(text);
                  setSideQuestion(null);
                }}
              />
            ) : null}
            {failureBanner}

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

            <ConsultativeDraftCard
              threadId={thread.id}
              onConfirm={() => handleSendVoiceTurn('confirmar')}
            />

            <VoiceTeleprompterDock
              open={isVoiceActiveHere}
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
              voicePalette={voicePalette}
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

            {!isVoiceActiveHere && voice.inactivityNotice ? (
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
                  Entendido
                </button>
              </div>
            ) : null}

            <ChatComposer
              hideVoiceFooterSpeedControl={true}
              threadId={thread.id}
              threadItems={transcriptItems}
              conversationStarted={!isDraft || queuedRuns.length > 0}
              {...composerChangedFilesProps}
              agentName={agentName}
              engineLabel={engineLabel}
              threadMode={thread.mode}
              threadPlan={thread.plan}
              threadProvider={thread.provider}
              threadModel={effectiveModel}
              threadEffort={thread.effort}
              threadOrchestrator={thread.orchestrator ?? null}
              threadAgent={effectiveAgent}
              threadConnectionId={thread.connectionId ?? null}
              catalogState={catalogState}
              onQueue={directNotice ? undefined : handleQueueFromComposer}
              onSteer={directNotice ? undefined : onSteerPrompt}
              editingQueuedId={editingQueuedId}
              onCancelQueueEdit={handleCancelQueueEdit}
              onEditLastQueued={
                queuedRuns.length > 0
                  ? () => handleStartQueueEdit(queuedRuns[queuedRuns.length - 1].id)
                  : undefined
              }
              threadBranch={branchState.gitBranch}
              branches={branchState.branches}
              threadWorkspaceId={activeWsId ?? null}
              threadWorkspaceName={effectiveWorkspaceName || 'Local'}
              workspaces={workspaceOptions}
              agents={agents}
              availableCommands={thread.availableCommands}
              onSelectWorkspace={handleSelectHeaderWorkspace}
              onSwitchBranch={branchState.handleSwitchBranch}
              onCreateBranch={branchState.handleCreateBranch}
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
              onSend={directNotice ? () => undefined : () => onSend()}
              onFreshContext={() =>
                invokeCommand('update_chat_configuration', {
                  threadId: thread.id,
                  freshContext: true,
                }).catch((err) => {
                  console.warn('[SingleThreadPane] Failed to apply freshContext:', err);
                })
              }
              onCompact={() => {
                if (directNotice) return;
                const text = compactSendText(thread.provider);
                if (!text) return;
                void onSend(text);
              }}
              onStop={stopRunning}
              onSendVoiceTurn={handleSendVoiceTurn}
              onStartVoiceMode={() => void startVoiceMode()}
              paused={
                !running &&
                (thread.turnFailure?.kind === 'usageLimit' ||
                  Boolean(thread.stoppedByBuilder) ||
                  queuedRuns.length > 0)
              }
              onPickAttachments={onPickAttachments}
              onStageFiles={onStageFiles}
              onStagePaths={onStagePaths}
              onRemoveAttachment={onRemoveAttachment}
              onUpdateConfig={onUpdateConfig}
              onSelectConnection={(connectionId) => onUpdateConfig({ connectionId })}
              pendingApproval={session?.pendingApprovals[0] ?? thread.pendingApproval}
              onApprovalDecision={onApprovalDecision}
            />
            </motion.div>

            <div aria-hidden="true" className="chat-thread-layout__tail" />
          </div>
        </div>
      </div>
    </section>
  );
};

export const SingleThreadPane = React.memo(SingleThreadPaneInner);
