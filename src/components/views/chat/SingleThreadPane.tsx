import React, { useRef, useEffect, useState, useCallback, useMemo } from 'react';
import { ArrowDown } from 'lucide-react';
import { AnimatePresence, motion } from 'motion/react';
import { translate } from '../../../lib/i18n/core';
import { useMessages } from '../../../lib/i18n/react';
import {
  chatComposerToolsMessages,
} from '../../../lib/i18n/messages/chatComposerTools';
import { useReduceMotion } from '../../../motion/standard/context';
import { prefersReducedMotion } from '../../../motion/contract';
import { shift, tweens } from '../../../motion/standard/tokens';
import {
  FolderIcon,
  FileCodeIcon,
} from './ChatIcons';
import { useVoiceSession, voiceSessionStore, type VoiceTurnRecord } from '../../../lib/operator/voice/voiceSessionStore';
import { isDefaultDraftTitle, isEphemeralDraftId } from './ephemeralDraft';
import { unregisteredWorkingDirectoryOf } from '../../../lib/workspacePathLabel';
import {
  ensureWorkspaceEntries,
  useWorkspaceEntries,
} from '../../../lib/workspaceEntriesCache';
import {
  extractSeededThreadMessages,
  flushPendingVoiceTranscriptTail,
  syncCompletedVoiceTurnsToThread,
} from './voiceTranscript';
import { projectCleanVoiceTimelineItems } from './voiceTimelineProjection';
import { VoiceTeleprompterDock } from './composer/VoiceTeleprompterDock';
import { VoiceTranscriptCard } from './VoiceTranscriptCard';
import { ContextClearFade } from './CompactionDividerRow';
import { ensureVoiceCallReceiptsHook } from '../../../lib/operator/voice/voiceCallReceipts';
import { useThreadVoiceReceipt } from '../../../lib/voice/voiceReceiptCache';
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
  addWorkspaceByPath,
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
import {
  ChatItemRow,
  ChatWorkGroup,
  groupTranscriptRows,
  liveActivityRowIndex,
} from './ChatItemRow';
import { dedupeSubagentRuns, SubagentGroupRow } from './SubagentActivityCard';
import { matchSubagentRun } from './subagentRunHelpers';
import { filterTranscriptForVisibility, readToolVisibility, TOOL_VISIBILITY_EVENT, type ToolVisibilityMode } from './toolVisibility';
import { BackgroundTasksPill } from './BackgroundTasksPill';
import { QueuedRunsControl, type QueuedRunRow } from './QueuedRunsControl';
import { SideChatPane } from './SideChatPane';
import { TurnActivityStatus } from './TurnActivityStatus';
import { ChatComposer } from './ChatComposer';
import { ConsultativeDraftCard } from './ConsultativeDraftCard';
import { ThemeHeroFigure } from '../../theme/ThemeHeroFigure';
import {
  loadOperatorConfig,
  saveOperatorConfig,
} from '../../../lib/operator/operatorConfig';
import { SessionLifecycleBar } from './SessionLifecycleBar';
import { declarationFromCatalog } from './driverDeclaration';
import { getSavedSelectedModel, getSavedSelectedAgent } from './modelPersistence';
import { formatModelDisplayName } from '../../../lib/modelDisplayName';
import type { DriverDeclaration, SessionProjection } from '../../../lib/session/types';
import { ChatPlanPanel, PlanActionPayload } from './ChatPlanPanel';
import { useThreadFailureBanner } from './ThreadErrorBanner';
import { HtmlRenderFrame } from './HtmlRenderFrame';
import { ComposerPendingUserInputPanel } from './ComposerPendingUserInputPanel';
import { ChatApprovalCard, type ApprovalDecision } from './ChatApprovalCard';
import { useApprovalPlacement, type ApprovalPlacement } from './approvalPlacement';
import { ThreadUsageCard } from './ThreadUsageCard';
import { bringBackAllowed, childApprovals, childStopIds, directMessageNotice } from './childApprovals';
import { fileRestoreAllowed, resolveCompactionCapability } from './threadInteraction';
import { compactThreadContext } from '../../../lib/ipc/sessionContext';
import { QuotaHandoffBanner } from '../../chat/QuotaHandoffBanner';
import { AgentReflectionCard } from './AgentReflectionCard';
import {
  buildTranscriptScrollKeys,
  useTranscriptLiveEdge,
  useTranscriptMotion,
} from '../../../motion/useTranscriptMotion';
import { DraftHeroMotion, useDraftAndTurnTransition } from './DraftTransitionMotion';
import { ThreadTurnRail } from './ThreadTurnRail';
import {
  buildComposerChangedFilesProps,
  composeRewoundPrompt,
  changedFilesForTurn,
} from './pane/threadTurnHelpers';
import { useThreadBranches } from './pane/useThreadBranches';
import { SingleThreadHeader } from './pane/SingleThreadHeader';
import { useTranscriptFullHistory } from './hooks/useTranscriptFullHistory';
import type { ShowViewSpec } from '../../../lib/show/types';
import type { TranscriptSurfaceHome } from '../../../lib/surfaces/surfaceStore';
import {
  ThreadInlineSurfaceChrome,
  useThreadInlineSurfaces,
} from '../../surfaces/ThreadInlineSurfaceChrome';

import {
  INITIAL_VISIBLE_TRANSCRIPT_ROWS,
  INITIAL_VISIBLE_UNDERLYING_ITEMS,
  VOICE_EYEBROW_KEYS,
  VOICE_STAGE_QUICK_PROMPTS,
  renderVoiceQuickPromptIcon,
  sliceTranscriptRowsByWindow,
} from './pane/transcriptWindow';

export {
  composeRewoundPrompt,
  changedFilesForTurn,
  INITIAL_VISIBLE_TRANSCRIPT_ROWS,
  INITIAL_VISIBLE_UNDERLYING_ITEMS,
  sliceTranscriptRowsByWindow,
};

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
  ensureDynamicModels?: (provider: ChatProvider) => void;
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
  onRewindThread?: (messageId: string) => Promise<void>;
  onLoadEarlierItems?: () => void | Promise<void>;
  onEnsureFullHydrated?: () => void | Promise<void>;
  embedded?: boolean;
  showRightDockToggle?: boolean;
  rightDockVisible?: boolean; dockPosition?: 'right' | 'bottom'; onToggleRightDock?: () => void;
  isTopLeftPane?: boolean;
  onPullBackRemoteThread?: () => Promise<void> | void; pullingBackRemoteThread?: boolean; onReconnectRemoteHost?: () => Promise<void> | void;
}

interface SingleThreadTranscriptProps {
  threadId: string;
  threadMode?: ExtendedChatThread['mode'];
  activeWsId: string | null;
  timelineItems: ExtendedChatThread['items'];
  displayedRows: ReturnType<typeof groupTranscriptRows>;
  totalRows: number;
  hasEarlierItems?: boolean;
  totalItemsCount?: number;
  loadingEarlier?: boolean;
  lastTurnAtUnixMs?: number | null;
  isHydratingTail?: boolean;
  liveWorkIdx: number;
  running: boolean;
  pendingApproval: ExtendedChatThread['pendingApproval'];
  inlineApproval?: ExtendedChatThread['pendingApproval'];
  inlineChildApprovals?: Array<{ threadId: string; title: string; approval: NonNullable<ExtendedChatThread['pendingApproval']> }>;
  approvalPlacement?: ApprovalPlacement;
  onChangeApprovalPlacement?: (next: ApprovalPlacement) => void;
  onApprovalDecision?: (decision: ApprovalDecision, reqId: string) => void;
  onChildApprovalDecision?: (childThreadId: string, decision: ApprovalDecision, reqId: string) => void;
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
  workspacePath?: string | null;
  surfaceHomes?: ReadonlyMap<number, TranscriptSurfaceHome>;
  liveShowViews?: readonly ShowViewSpec[];
  onShowViewUpdated?: (view: ShowViewSpec) => void;
}

/** Memoized transcript and turn-rail subtree so composer typing never re-renders message rows. */
const SingleThreadTranscript = React.memo(function SingleThreadTranscript({
  threadId,
  threadMode,
  activeWsId,
  timelineItems,
  displayedRows,
  totalRows,
  hasEarlierItems = false,
  totalItemsCount,
  loadingEarlier = false,
  lastTurnAtUnixMs = null,
  isHydratingTail = false,
  liveWorkIdx,
  running,
  pendingApproval,
  inlineApproval,
  inlineChildApprovals,
  approvalPlacement,
  onChangeApprovalPlacement,
  onApprovalDecision,
  onChildApprovalDecision,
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
  workspacePath = null,
  surfaceHomes,
  liveShowViews,
  onShowViewUpdated,
}: SingleThreadTranscriptProps) {
  const { t } = useMessages(chatComposerToolsMessages);
  const dedupedSubagentRuns = React.useMemo(
    () => dedupeSubagentRuns(subagentRuns),
    [subagentRuns]
  );
  const timelineIndexById = React.useMemo(() => {
    const map = new Map<string, number>();
    timelineItems.forEach((it, idx) => map.set(it.id, idx));
    return map;
  }, [timelineItems]);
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
          {(displayedRows.length < totalRows || hasEarlierItems) && (
            <div className="chat-transcript__earlier" style={{ display: 'flex', justifyContent: 'center', padding: '12px 0' }}>
              <button
                type="button"
                className="secondary-button chat-transcript__earlier-btn"
                disabled={loadingEarlier}
                onClick={onShowEarlier}
                style={{ fontSize: '12px', padding: '6px 14px', borderRadius: 'var(--control-radius, 8px)' }}
              >
                {t('showEarlierMessages', { shown: displayedRows.length, total: hasEarlierItems ? (totalItemsCount ?? totalRows) : totalRows })}
              </button>
            </div>
          )}
          {isHydratingTail && displayedRows.length === 0 ? (
            <div className="chat-transcript__skeleton" data-testid="thread-tail-skeleton" role="status" aria-busy="true" aria-label="Loading conversation">
              <div className="chat-transcript__skeleton-line chat-transcript__skeleton-line--short" />
              <div className="chat-transcript__skeleton-line chat-transcript__skeleton-line--card" />
              <div className="chat-transcript__skeleton-line chat-transcript__skeleton-line--mid" />
            </div>
          ) : null}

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
                    workspaceId={activeWsId}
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
                    workspacePath={workspacePath}
                    surfaceHomeMeta={
                      surfaceHomes && timelineIndexById.has(row.item.id)
                        ? surfaceHomes.get(timelineIndexById.get(row.item.id)!) ?? null
                        : null
                    }
                    liveShowViews={liveShowViews}
                    onShowViewUpdated={onShowViewUpdated}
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
            fallbackStartUnixMs={lastTurnAtUnixMs}
            swarmState={swarmState ?? null}
            interrupted={stoppedByBuilder && !running}
            durationSeconds={durationSeconds}
          />

          {/* Inline Approval Card(s) in Thread Scroll (Option B — zero thread obstruction) */}
          {inlineApproval && onApprovalDecision ? (
            <div className="chat-inline-approval-slot" data-testid="thread-inline-approval-slot">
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

          {inlineChildApprovals && inlineChildApprovals.length > 0 && onApprovalDecision ? (
            <div className="chat-inline-approval-slot" data-testid="thread-inline-child-approvals">
              {inlineChildApprovals.map((child) => (
                <div
                  key={child.threadId}
                  className="child-thread-approval"
                  aria-label={child.title}
                >
                  <span className="child-thread-approval__label">{child.title}</span>
                  <ChatApprovalCard
                    approval={child.approval}
                    variant="inline"
                    placement={approvalPlacement}
                    onChangePlacement={onChangeApprovalPlacement}
                    onDecision={(decision, reqId) =>
                      onChildApprovalDecision
                        ? onChildApprovalDecision(child.threadId, decision, reqId)
                        : onApprovalDecision(decision, reqId)
                    }
                  />
                </div>
              ))}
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
  showRightDockToggle = true,
  isTopLeftPane = true,
  running,
  prompt,
  attachments,
  liveRunsCount: _liveRunsCount,
  dynamicModels,
  orchestratorConfig = null,
  catalogState = null,
  dynamicAgents = [],
  ensureDynamicAgents,
  ensureDynamicModels,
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
  onRewindThread,
  onLoadEarlierItems,
  onEnsureFullHydrated, isRefreshingModels, onRefreshModels,
  rightDockVisible, dockPosition, onToggleRightDock,
  onPullBackRemoteThread, pullingBackRemoteThread = false, onReconnectRemoteHost,
}) => {
  const { t } = useMessages(chatComposerToolsMessages);
  const isRemoteThread = Boolean(thread.remoteHost);
  const activeWsId = thread.workspaceId || (embedded ? workspaceId : null);
  const localFsWsId = isRemoteThread ? null : activeWsId;
  const workspaceEntries = useWorkspaceEntries(localFsWsId);
  const wasRunningForEntriesRef = useRef(running);
  useEffect(() => {
    if (wasRunningForEntriesRef.current && !running && localFsWsId) void ensureWorkspaceEntries(localFsWsId, { force: true });
    wasRunningForEntriesRef.current = running;
  }, [running, localFsWsId]);
  const currentWorkspace = activeWsId ? workspaces?.find((w) => w.id === activeWsId) : undefined;
  const effectiveWorkspaceName = isRemoteThread
    ? thread.remoteHost?.remoteWorkspaceName || workspaceName || currentWorkspace?.displayName || currentWorkspace?.name || null
    : activeWsId ? currentWorkspace?.displayName || currentWorkspace?.name || (embedded ? workspaceName : null) || t('workspaceFallback') : null;
  const unregisteredWorkingDir = isRemoteThread || activeWsId ? null : unregisteredWorkingDirectoryOf(thread);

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

  const branchState = useThreadBranches({ workspaceId: localFsWsId });

  const paneRef = useRef<HTMLElement>(null);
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
  useEffect(() => {
    if (!hiddenFromId) return;
    const safeItems = Array.isArray(thread.items) ? thread.items : [];
    const stillPresent = safeItems.some(
      (item) => item.id === hiddenFromId && item.kind === 'user'
    );
    if (!stillPresent) {
      setHiddenFromId(null);
    }
  }, [thread.items, hiddenFromId]);

  const rewindFromMessage = useCallback(
    async (messageId: string) => {
      if (onRewindThread) {
        await onRewindThread(messageId);
      } else {
        const result = await rewindThreadTranscript(thread.id, messageId);
        if (result?.error) throw new Error(result.error);
      }
      setHiddenFromId(messageId);
    },
    [thread.id, onRewindThread]
  );
  const handleRestoreFiles = useCallback(async (messageId: string) => {
    const result = await restoreThreadCheckpoint(thread.id);
    if (!result?.restored || result.error) {
      throw new Error(
        result?.error || translate(chatComposerToolsMessages, 'fileRestoreDidNotRun'),
      );
    }
    await rewindFromMessage(messageId);
  }, [thread.id, rewindFromMessage]);
  const onChangePromptRef = useRef(onChangePrompt);
  onChangePromptRef.current = onChangePrompt;

  const handleEditUserMessage = useCallback((text: string) => {
    onChangePromptRef.current(composeRewoundPrompt(promptRef.current, text));
    const el = paneRef.current?.querySelector('.chat-composer textarea, textarea') as HTMLTextAreaElement | null;
    el?.focus();
  }, []);

  const providerMeta = (PROVIDER_CATALOG as Record<string, any>)[thread.provider] || PROVIDER_CATALOG.claude;
  const currentModelOption = dynamicModels.find((m) => m.id === thread.model);
  const currentModelName = currentModelOption?.name
    ? formatModelDisplayName(currentModelOption.name)
    : thread.model
      ? formatModelDisplayName(thread.model)
      : t('automatic');

  const totalTokens = (thread.usage?.inputTokens || 0) + (thread.usage?.outputTokens || 0);
  const directNotice = directMessageNotice(thread);
  const onUpdateConfigRef = useRef(onUpdateConfig);
  onUpdateConfigRef.current = onUpdateConfig;
  const handleSelectHeaderWorkspace = useCallback((wsId: string | null) => {
    onUpdateConfigRef.current({ workspaceId: wsId });
  }, []);
  const handleAddFolderAsProject = useCallback(async (folderPath: string) => {
    try {
      const created = await addWorkspaceByPath(folderPath);
      if (created?.id) {
        onUpdateConfigRef.current({ workspaceId: created.id });
        window.dispatchEvent(new CustomEvent('kite:workspaces-changed'));
        window.dispatchEvent(new CustomEvent('kite:threads-changed'));
      }
    } catch (err) {
      console.error('[SingleThreadPane] addWorkspaceByPath failed:', err);
    }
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
  const syncedVoiceTurnIdsRef = useRef<Map<string, string>>(new Map());
  const transcriptItemsRef = useRef(transcriptItems);
  transcriptItemsRef.current = transcriptItems;

  const seededTextMessages = React.useMemo(
    () => extractSeededThreadMessages(transcriptItems),
    [transcriptItems]
  );
  const seededTextSignature = React.useMemo(
    () => seededTextMessages.map((m) => `${m.role}:${m.content}`).join('\u0000'),
    [seededTextMessages]
  );

  useEffect(() => {
    if (!thread.id || thread.id === 'draft') return;
    voiceSessionStore.seedThreadTextHistory(thread.id, seededTextMessages);
  }, [thread.id, seededTextSignature, seededTextMessages]);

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
    syncCompletedVoiceTurns(thread.id, voiceTurns, transcriptItems);
  }, [thread.id, voiceTurns, transcriptItems, syncCompletedVoiceTurns]);

  useEffect(() => {
    setVoiceSessionEndedAt(undefined);
  }, [thread.id]);

  useEffect(() => {
    return voiceSessionStore.onSessionEnded(({ threadId: endedThreadId, turns, interimTranscript }) => {
      if (endedThreadId !== thread.id) return;
      setVoiceSessionEndedAt(Date.now());
      const flushed = flushPendingVoiceTranscriptTail(
        interimTranscript ?? voiceSessionStore.getSnapshot().interimTranscript ?? '',
        thread.id,
        turns
      );
      if (flushed) {
        voiceSessionStore.addThreadVoiceTurn(thread.id, flushed);
      }
      const allTurns = flushed ? [...turns, flushed] : turns;
      syncCompletedVoiceTurns(thread.id, allTurns, transcriptItemsRef.current);
    });
  }, [thread.id, syncCompletedVoiceTurns]);

  useEffect(() => {
    const vs = voiceSessionStore.getSnapshot();
    const canClaimThreadSurface =
      vs.boundThreadId === thread.id ||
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
        latest.boundThreadId === thread.id
      ) {
        voiceSessionStore.setActiveSurface('orb');
      }
    };
  }, [thread.id, voice.phase, voice.boundThreadId, voice.directorMode]);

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
                void renameChatThread(
                  persistedId,
                  translate(chatComposerToolsMessages, 'voiceSessionTitle'),
                  'provisional',
                )
                  .then(() => window.dispatchEvent(new CustomEvent('kite:threads-changed')))
                  .catch((err) => console.warn('[SingleThreadPane] Voice rename failed:', err));
              }
            }
          });
        }
        setLiveVoiceTurn({
          turnId: event.turnId,
          stage: 'planning',
          detail: translate(chatComposerToolsMessages, 'voiceThinkingPlanning'),
        });
      } else if (event.ev === 'plan.created') {
        const detail = (event as any).chatReachKind === 'read'
          ? translate(chatComposerToolsMessages, 'voiceReadingPrevConversation')
          : (event as any).chatReachKind === 'index'
          ? translate(chatComposerToolsMessages, 'voiceCheckingConversationIndex')
          : translate(chatComposerToolsMessages, 'voicePlanningWithProvider', {
              provider: (event as any).provider || translate(chatComposerToolsMessages, 'assistantFallback'),
            });
        setLiveVoiceTurn((prev) => (prev ? { ...prev, stage: 'planning', detail } : null));
      } else if (event.ev === 'action.start') {
        setLiveVoiceTurn((prev) =>
          prev
            ? {
                ...prev,
                stage: 'executing',
                detail: translate(chatComposerToolsMessages, 'voiceExecutingAction', {
                  type: (event as any).type,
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
                detail: translate(chatComposerToolsMessages, 'voiceVerifyingReceipt'),
              }
            : null
        );
      } else if (event.ev === 'tts.speak') {
        setLiveVoiceTurn((prev) =>
          prev
            ? {
                ...prev,
                stage: 'speaking',
                detail: translate(chatComposerToolsMessages, 'voiceSynthesizingReply'),
              }
            : null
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
        detail: translate(chatComposerToolsMessages, 'thinkingEllipsis'),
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
    (voice.boundThreadId === thread.id ||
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

  const voiceEyebrowLabel = t(VOICE_EYEBROW_KEYS[voiceHeroState]);

  const latestThreadReceipt = useThreadVoiceReceipt(thread.id, voiceSessionEndedAt);

  // Project only call boundaries, fallback post-call summary, and Thinker milestones into main chat.
  const timelineItems = React.useMemo(
    () =>
      projectCleanVoiceTimelineItems({
        threadId: thread.id,
        voiceTurns,
        transcriptItems,
        isVoiceActiveHere,
        voiceSessionEndedAt,
        hasPostCallReceipt: Boolean(latestThreadReceipt),
        subagentRuns: dedupeSubagentRuns(thread.subagentRuns),
        rawThreadItems: Array.isArray(thread.items) ? thread.items : undefined,
      }),
    [transcriptItems, voiceTurns, isVoiceActiveHere, voiceSessionEndedAt, thread.id, thread.subagentRuns, thread.items, latestThreadReceipt]
  );

  const workspacePath = (currentWorkspace as { path?: string } | undefined)?.path ?? unregisteredWorkingDir?.path ?? null;
  const inlineSurfaces = useThreadInlineSurfaces({ threadId: thread.id, timelineItems, promptRef, onChangePromptRef, paneRef });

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

  const boundAgentMeta = React.useMemo(() => {
    const profileId = (thread as ExtendedChatThread & { profileId?: string | null }).profileId;
    if (!profileId) {
      return { agentId: null, agentName: null, agentAvatar: null };
    }
    const matched = agents.find((a) => a.id === profileId) as
      | { id: string; name?: string; engine?: string; avatar?: string | null }
      | undefined;
    return {
      agentId: profileId,
      agentName: matched?.name || agentName || null,
      agentAvatar: matched?.avatar ?? null,
    };
  }, [thread, agents, agentName]);

  // A voice session always opens its own conversation: reuse the current thread only when it is
  // still blank, otherwise start a fresh thread and bind the session to it.
  const startVoiceMode = useCallback(async () => {
    const isBlank = transcriptItems.length === 0 && voiceTurns.length === 0 && !running;
    if (isBlank) {
      let targetId = thread.id;
      if (isEphemeralDraftId(targetId) && onEnsurePersistedThread) {
        try {
          const persistedId = await onEnsurePersistedThread(targetId);
          if (persistedId) targetId = persistedId;
        } catch (err) {
          console.warn('[SingleThreadPane] Could not persist draft voice thread:', err);
        }
      }
      voiceSessionStore.startSession(targetId, 'thread', boundAgentMeta);
      return;
    }
    let targetId: string | null = thread.id;
    try {
      const created = await onNewThread();
      if (typeof created === 'string' && created) targetId = created;
    } catch (err) {
      console.warn('[SingleThreadPane] Could not open a new voice thread:', err);
    }
    if (targetId && isEphemeralDraftId(targetId) && onEnsurePersistedThread) {
      try {
        const persistedId = await onEnsurePersistedThread(targetId);
        if (persistedId) targetId = persistedId;
      } catch (err) {
        console.warn('[SingleThreadPane] Could not persist new voice thread:', err);
      }
    }
    voiceSessionStore.startSession(targetId, 'thread', boundAgentMeta);
    if (targetId && targetId !== thread.id && !isEphemeralDraftId(targetId)) {
      void renameChatThread(
        targetId,
        translate(chatComposerToolsMessages, 'voiceSessionTitle'),
        'provisional',
      )
        .then(() => window.dispatchEvent(new CustomEvent('kite:threads-changed')))
        .catch((err) => console.warn('[SingleThreadPane] Voice rename failed:', err));
    }
  }, [thread.id, transcriptItems.length, voiceTurns.length, running, onNewThread, onEnsurePersistedThread, boundAgentMeta]);

  const isDraft = timelineItems.length === 0 && !running && !thread.isHydratingTail;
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
  const [approvalPlacement, setApprovalPlacement] = useApprovalPlacement();
  const effectivePendingApproval = session?.pendingApprovals[0] ?? thread.pendingApproval ?? null;
  const activeChildApprovals = React.useMemo(
    () => childApprovals(thread.id, knownThreadsList),
    [thread.id, knownThreadsList],
  );
  const transcriptScrollKeys = React.useMemo(
    () =>
      buildTranscriptScrollKeys(
        timelineItems,
        `${displayedRows.length}:${running ? 1 : 0}:${effectivePendingApproval?.id ?? ''}:${activeChildApprovals.length}:${approvalPlacement}:${Boolean(thread.quotaHandoffOffer)}:${liveVoiceTurn?.stage ?? ''}:${liveVoiceTurn?.detail ?? ''}`,
      ),
    [
      timelineItems,
      displayedRows.length,
      running,
      effectivePendingApproval?.id,
      activeChildApprovals.length,
      approvalPlacement,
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
      hydrating: Boolean(thread.isHydratingTail),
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
    threadId: thread.id,
    isDraft,
    userItemIds,
    reducedMotion: reduceMotion,
    transcriptRef,
    composerRegionRef,
  });
  const {
    loadingEarlier,
    showAllMessages: handleShowEarlier,
    ensureAllVisible: handleEnsureAllVisible,
  } = useTranscriptFullHistory({
    threadId: thread.id,
    displayedRowsLength: displayedRows.length,
    hasEarlierItems: Boolean(thread.hasEarlierItems),
    transcriptRef,
    pauseLiveEdge,
    setVisibleLimit,
    onEnsureFullHydrated,
    onFallbackLoadEarlier: onLoadEarlierItems,
  });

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
        setVisibleLimit(Number.POSITIVE_INFINITY);
      } else if (thread.hasEarlierItems && onEnsureFullHydrated) {
        setVisibleLimit(Number.POSITIVE_INFINITY);
        void onEnsureFullHydrated();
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
  }, [pendingScrollItem, thread.id, thread.hasEarlierItems, onEnsureFullHydrated, timelineItems.length, displayedRows.length, totalRows, pauseLiveEdge]);
  const [isClearingContext, setIsClearingContext] = useState(false);
  const clearFadeTimerRef = useRef<number | null>(null);
  useEffect(() => () => {
    if (clearFadeTimerRef.current !== null) {
      window.clearTimeout(clearFadeTimerRef.current);
      clearFadeTimerRef.current = null;
    }
  }, []);
  const handleDismissReflection = useCallback((note: string | null) => {
    setDismissedReflectionNote(note);
  }, []);
  const composerChangedFilesProps = React.useMemo(
    () =>
      buildComposerChangedFilesProps(
        timelineItems,
        activeWsId,
        effectiveWorkspaceName,
        thread.subagentRuns,
        thread.changedFilesSummary,
      ),
    [timelineItems, activeWsId, effectiveWorkspaceName, thread.subagentRuns, thread.changedFilesSummary]
  );
  const workspaceOptions = React.useMemo(
    () => workspaces?.map((w) => ({ id: w.id, name: w.displayName || w.name || t('workspaceFallback') })),
    [workspaces, t]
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
          unregisteredWorkingDir={unregisteredWorkingDir}
          workspaces={workspaces}
          currentWorkspaceId={activeWsId}
          onSelectWorkspace={handleSelectHeaderWorkspace}
          onAddFolderAsProject={handleAddFolderAsProject}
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
          running={running} onNewThread={onNewThread}
          rightDockVisible={rightDockVisible} dockPosition={dockPosition} onToggleRightDock={onToggleRightDock}
          showRightDockToggle={showRightDockToggle} isTopLeftPane={isTopLeftPane}
          isMulti={isMulti} canSplit={canSplit} isMaximized={isMaximized}
          onSplit={onSplit} onSwapPane={onSwapPane} onEqualizePanes={onEqualizePanes}
          onToggleMaximize={onToggleMaximize} onClosePane={onClosePane}
          onPullBackRemoteThread={onPullBackRemoteThread} pullingBackRemoteThread={pullingBackRemoteThread}
          onReconnectRemoteHost={onReconnectRemoteHost}
        />
      )}

      {/* Frame containing Main Transcript */}
      <div className="chat-thread-frame">
        <div
          className={`chat-thread-main${isVoiceActiveHere ? ' chat-thread-main--voice-active' : ''}`}
          data-voice-stage={isVoiceActiveHere ? 'true' : undefined}
          data-voice-stage-state={isVoiceActiveHere ? voiceHeroState : undefined}
        >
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
                    initial={reduceMotion || enteredFromDraft ? false : { opacity: 0, y: shift.handoff }}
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
                    <ContextClearFade clearing={isClearingContext}>
                      <SingleThreadTranscript
                      threadId={thread.id}
                      activeWsId={activeWsId ?? null}
                      timelineItems={timelineItems}
                      displayedRows={displayedRows}
                      totalRows={totalRows}
                      hasEarlierItems={Boolean(thread.hasEarlierItems)}
                      totalItemsCount={thread.totalItemsCount}
                      loadingEarlier={loadingEarlier}
                      lastTurnAtUnixMs={thread.lastTurnAtUnixMs ?? null}
                      isHydratingTail={Boolean(thread.isHydratingTail)}
                      liveWorkIdx={liveWorkIdx}
                      running={running}
                      pendingApproval={effectivePendingApproval}
                      inlineApproval={approvalPlacement === 'inline' ? effectivePendingApproval : null}
                      threadMode={thread.mode}
                      inlineChildApprovals={approvalPlacement === 'inline' ? activeChildApprovals : undefined}
                      approvalPlacement={approvalPlacement}
                      onChangeApprovalPlacement={setApprovalPlacement}
                      onApprovalDecision={onApprovalDecision}
                      onChildApprovalDecision={onChildApprovalDecision}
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
                      workspacePath={workspacePath}
                      surfaceHomes={inlineSurfaces.surfaceHomes}
                      liveShowViews={inlineSurfaces.liveShowViews}
                      onShowViewUpdated={inlineSurfaces.onShowViewUpdated}
                      />
                    </ContextClearFade>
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
                  <span>{t('jumpToLatest')}</span>
                </button>
              ) : null}
            </div>

            {/* Draft hero rendered when empty */}
            <AnimatePresence initial={false} mode="popLayout">
              {isDraft ? (
                <DraftHeroMotion
                  key="thread-draft-hero"
                  reducedMotion={reduceMotion}
                  className={`${agentName ? 'chat-draft-hero agent-chat-hero' : 'chat-draft-hero'}${
                    isVoiceActiveHere ? ' chat-draft-hero--voice' : ''
                  } scroll-quiet`}
                >
                {isVoiceActiveHere ? (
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
                      t('voiceHeroMuted')
                    ) : voiceHeroState === 'speaking' ? (
                      t('voiceHeroSpeaking')
                    ) : voiceHeroState === 'thinking' ? (
                      t('voiceHeroThinking')
                    ) : voiceHeroState === 'transcribing' ? (
                      t('voiceHeroTranscribing')
                    ) : effectiveWorkspaceName ? (
                      <>
                        {t('voiceHeroReadyInWorkspacePrefix')}
                        <strong className="chat-draft-hero__folder">{effectiveWorkspaceName}</strong>
                      </>
                    ) : (
                      t('voiceHeroReady')
                    )
                  ) : agentName ? (
                    t('draftHeroAgentPrompt')
                  ) : effectiveWorkspaceName ? (
                    <>
                      {t('draftHeroWorkspacePrefix')}
                      <strong className="chat-draft-hero__folder">{effectiveWorkspaceName}</strong>?
                    </>
                  ) : (
                    t('draftHeroDefault')
                  )}
                </h1>
                <p>
                  {isVoiceActiveHere
                    ? t('voiceHeroSubtitle')
                    : agentName
                    ? null
                    : effectiveWorkspaceName
                    ? t('draftHeroSubtitleWorkspace')
                    : t('draftHeroSubtitleDefault')}
                </p>
                {isVoiceActiveHere && (
                  <div
                    className="chat-voice-stage__prompts"
                    data-testid="thread-voice-quick-prompts"
                    aria-label={t('voiceQuickActionsAria')}
                  >
                    {VOICE_STAGE_QUICK_PROMPTS.map((suggestion, index) => {
                      const promptText = t(suggestion.key);
                      return (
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
                          onClick={() => void handleSendVoiceTurn(promptText)}
                        >
                          <span className="chat-voice-prompt-chip__icon" aria-hidden="true">
                            {renderVoiceQuickPromptIcon(suggestion.id)}
                          </span>
                          <span className="chat-voice-prompt-chip__label">{promptText}</span>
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
                      );
                    })}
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
                    <span>{t('addAFolder')}</span>
                  </button>
                )}
                </DraftHeroMotion>
              ) : null}
            </AnimatePresence>

            <div
              ref={composerRegionRef}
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
                  onSend={(text, planAction) => {
                    capturePreSendGeometry();
                    return onSend(text, planAction);
                  }}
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
                  title={t('showHiddenArtifact')}
                >
                  <FileCodeIcon size={11} />
                  <span>
                    {t('viewArtifactPrefix', {
                      status: activePlan.status === 'ready' ? t('proposedPlan') : activePlan.status,
                    })}
                  </span>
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
            {(approvalPlacement === 'docked' || isDraft) &&
              activeChildApprovals.map((child) => (
                <div key={child.threadId} className="child-thread-approval" aria-label={child.title}>
                  <span className="child-thread-approval__label">{child.title}</span>
                  <ChatApprovalCard
                    approval={child.approval}
                    variant="docked"
                    placement={approvalPlacement}
                    onChangePlacement={setApprovalPlacement}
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

            <BackgroundTasksPill threadId={thread.id} />

            <ConsultativeDraftCard
              threadId={thread.id}
              onConfirm={() => handleSendVoiceTurn('confirmar')}
            />

            <VoiceTeleprompterDock
              open={isVoiceActiveHere}
              showUserTurns={true}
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
                  {t('gotIt')}
                </button>
              </div>
            ) : null}

            <ChatComposer
              threadId={thread.id}
              threadItems={transcriptItems}
              conversationStarted={!isDraft || queuedRuns.length > 0}
              hideExecutionHostSelector={isRemoteThread}
              {...composerChangedFilesProps}
              queuedRunsSlot={
                queuedRuns.length > 0 ? (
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
                ) : null
              }
              agentId={boundAgentMeta.agentId}
              agentName={boundAgentMeta.agentName || agentName}
              agentAvatar={boundAgentMeta.agentAvatar}
              companionHasError={Boolean(thread.turnFailure)}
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
              onSteer={
                directNotice || !onSteerPrompt
                  ? undefined
                  : (text, atts) => {
                      capturePreSendGeometry();
                      return onSteerPrompt(text, atts);
                    }
              }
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
              threadWorkspaceName={
                effectiveWorkspaceName || unregisteredWorkingDir?.name || t('localWorkspaceShort')
              }
              unregisteredWorkingDir={unregisteredWorkingDir}
              workspaces={workspaceOptions}
              files={workspaceEntries.files as string[]}
              folders={workspaceEntries.folders as string[]}
              agents={agents}
              availableCommands={thread.availableCommands}
              onSelectWorkspace={handleSelectHeaderWorkspace}
              onAddFolderAsProject={handleAddFolderAsProject}
              onSwitchBranch={branchState.handleSwitchBranch}
              onCreateBranch={branchState.handleCreateBranch}
              running={running}
              prompt={prompt}
              attachments={attachments}
              totalTokens={totalTokens}
              threadUsage={thread.usage}
              threadContextUsage={thread.contextUsage}
              compactionCheckpoint={thread.compactionCheckpoint}
              contextWindowTokens={thread.contextWindowTokens}
              declaration={declaration}
              ensureDynamicAgents={ensureDynamicAgents}
              ensureDynamicModels={ensureDynamicModels}
              isRefreshingModels={isRefreshingModels}
              onRefreshModels={onRefreshModels}
              onChangePrompt={onChangePrompt}
              onHeightChange={syncLiveEdge}
              onSend={
                directNotice
                  ? () => undefined
                  : () => {
                      capturePreSendGeometry();
                      return onSend();
                    }
              }
              onFreshContext={() => {
                setIsClearingContext(true);
                if (clearFadeTimerRef.current !== null) {
                  window.clearTimeout(clearFadeTimerRef.current);
                }
                clearFadeTimerRef.current = window.setTimeout(() => {
                  clearFadeTimerRef.current = null;
                  setIsClearingContext(false);
                }, 180);
                return invokeCommand('update_chat_configuration', {
                  threadId: thread.id,
                  freshContext: true,
                }).catch((err) => {
                  console.warn('[SingleThreadPane] Failed to apply freshContext:', err);
                });
              }}
              onCompact={(instructions) => {
                if (directNotice) return;
                const cap = resolveCompactionCapability(thread.provider, thread.availableCommands);
                if (!cap.supported) return;
                if (cap.mode === 'deterministic') {
                  void compactThreadContext(thread.id, instructions)
                    .then(() => window.dispatchEvent(new CustomEvent('kite:threads-changed')))
                    .catch((err) => {
                      console.warn('[SingleThreadPane] Failed to compact thread context:', err);
                    });
                  return;
                }
                const baseCmd = cap.command ?? '/compact';
                const cmd =
                  cap.supportsInstructions && instructions?.trim()
                    ? `${baseCmd} ${instructions.trim()}`
                    : baseCmd;
                if (running && onQueuePrompt) {
                  void onQueuePrompt(cmd, []);
                  return;
                }
                capturePreSendGeometry();
                void onSend(cmd);
              }}
              onStop={stopRunning}
              onSendVoiceTurn={(text) => {
                capturePreSendGeometry();
                return handleSendVoiceTurn(text);
              }}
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
              pendingApproval={effectivePendingApproval}
              approvalDisplay={
                approvalPlacement === 'inline' && !isDraft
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
        </div>
        <ThreadInlineSurfaceChrome
          threadId={thread.id}
          workspaceId={activeWsId ?? null}
          workspacePath={workspacePath}
          controller={inlineSurfaces}
        />
      </div>
    </section>
  );
};

export const SingleThreadPane = React.memo(SingleThreadPaneInner);
