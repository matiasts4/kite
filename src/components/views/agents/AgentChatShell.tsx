import React, { useState, useRef, useEffect, useCallback, useMemo } from 'react';
import { ArrowDown } from 'lucide-react';
import { AnimatePresence } from 'motion/react';
import { useReduceMotion } from '../../../motion/standard/context';
import { prefersReducedMotion } from '../../../motion/contract';
import { AgentProactiveBriefing } from './AgentProactiveBriefing';
import { groupTranscriptRows, liveActivityRowIndex } from '../chat/ChatItemRow';
import { projectThreadTaskLists } from '../chat/taskList/taskListModel';
import { ThreadHud } from '../chat/hud/ThreadHud';
import { BackgroundTasksPill } from '../chat/BackgroundTasksPill';
import { QueuedRunsControl } from '../chat/QueuedRunsControl';
import { ChatComposer } from '../chat/ChatComposer';
import { DraftHeroMotion, useDraftAndTurnTransition } from '../chat/DraftTransitionMotion';
import { ConsultativeDraftCard } from '../chat/ConsultativeDraftCard';
import { useApprovalPlacement } from '../chat/approvalPlacement';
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
import { ArchivedChatsModal } from '../modals/ArchivedChatsModal';
import { useThreadFailureBanner } from '../chat/ThreadErrorBanner';
import { useTranscriptFullHistory } from '../chat/hooks/useTranscriptFullHistory';
import { AgentAvatar } from '../../AgentAvatar';
import { translate, useMessages } from '../../../lib/i18n';
import { agentShellHubMessages } from '../../../lib/i18n/messages/agentShellHub';
import { chatComposerToolsMessages } from '../../../lib/i18n/messages/chatComposerTools';
import {
  invokeCommand,
  rewindThreadTranscript,
  restoreThreadCheckpoint,
} from '../../../lib/ipc';
import { voiceSessionStore } from '../../../lib/operator/voice/voiceSessionStore';
import { isEphemeralDraftId } from '../chat/ephemeralDraft';
import { compactSendText, fileRestoreAllowed } from '../chat/threadInteraction';
import { VoiceTeleprompterDock } from '../chat/composer/VoiceTeleprompterDock';
import { VoiceTranscriptCard } from '../chat/VoiceTranscriptCard';
import { getActiveVoiceAudioTime } from '../../../lib/operator/voice/pcm24kPlayer';
import {
  buildTranscriptScrollKeys,
  useTranscriptLiveEdge,
  useTranscriptMotion,
} from '../../../motion/useTranscriptMotion';
import type { ChatProvider } from '../chat/types';
import {
  INITIAL_VISIBLE_AGENT_ROWS,
  INITIAL_VISIBLE_AGENT_UNDERLYING_ITEMS,
  sliceAgentTranscriptRows,
  type AgentChatSurfaceProps,
  type AgentChatTab,
  type AgentUnifiedHeaderConfig,
} from './shell/agentChatShellHelpers';
import { AgentTranscriptMotion } from './shell/AgentTranscriptMotion';
import { AgentChatTranscriptContent } from './shell/AgentChatTranscriptContent';
import { AgentChatHeader } from './shell/AgentChatHeader';
import { useAgentGitBranches, useAgentQueuedRuns } from './shell/useAgentQueuedRuns';
import { useAgentVoiceTimeline } from './shell/useAgentVoiceTimeline';

export {
  INITIAL_VISIBLE_AGENT_ROWS,
  INITIAL_VISIBLE_AGENT_UNDERLYING_ITEMS,
  sliceAgentTranscriptRows,
  type AgentChatTab,
  type AgentUnifiedHeaderConfig,
  type AgentChatSurfaceProps,
};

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
  ensureDynamicModels,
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
  const effectiveWorkspacePath = (currentWorkspace as { path?: string } | undefined)?.path ?? null;
  const effectiveWorkspaceName =
    currentWorkspace?.displayName ||
    currentWorkspace?.name ||
    workspaceName ||
    (effectiveWsId ? t('workspaceFallback') : null);

  const { gitBranch, branches, handleSwitchBranch, handleCreateBranch } =
    useAgentGitBranches(effectiveWsId);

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
    [driverDeclaration, effectiveProvider, effectiveModel, dynamicModels, dynamicAgents, orchestratorConfig],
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

  const {
    queuedRuns,
    queueExpanded,
    setQueueExpanded,
    editingQueuedId,
    handleCancelQueueEdit,
    handleStartQueueEdit,
    handleRemoveQueuedRun,
    handleSendNowQueued,
    handleQueueFromComposer,
  } = useAgentQueuedRuns({
    activeThread,
    prompt,
    attachments,
    onChangePrompt,
    onSetAttachments,
    onQueuePrompt,
    onUpdateQueuedRuns,
    onSendNowQueuedRun,
  });

  useEffect(() => {
    setDismissedReflectionNote(null);
    setVisibleLimit(INITIAL_VISIBLE_AGENT_ROWS);
  }, [activeThread?.id]);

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
      (item) => item.id === hiddenFromId && item.kind === 'user',
    );
    if (!stillPresent) {
      setHiddenFromId(null);
    }
  }, [rawActiveItems, hiddenFromId]);

  const activeItems = React.useMemo(() => {
    if (!hiddenFromId) return rawActiveItems;
    const index = rawActiveItems.findIndex(
      (item) => item.id === hiddenFromId && item.kind === 'user',
    );
    return index < 0 ? rawActiveItems : rawActiveItems.slice(0, index);
  }, [rawActiveItems, hiddenFromId]);

  const {
    voice,
    voiceTurns,
    latestThreadReceipt,
    liveVoiceTurn,
    voicePlaybackSpeed,
    handleVoiceSpeedChange,
    handleSendVoiceTurn,
    isVoiceActiveOnAgent,
    voiceHeroState,
    voiceEyebrowLabel,
    timelineItems,
    startVoiceMode,
  } = useAgentVoiceTimeline({
    agentId,
    agentName,
    effectiveThreadId,
    effectiveWsId,
    activeThread,
    activeItems,
    running,
    onNew,
    onEnsurePersistedThread,
  });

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

  const enterFor = useTranscriptMotion(
    threadId,
    React.useMemo(() => timelineItems.map((item) => item.id), [timelineItems]),
  );
  const taskListProjection = React.useMemo(
    () => projectThreadTaskLists(timelineItems),
    [timelineItems],
  );
  const activeTranscriptRows = React.useMemo(
    () => groupTranscriptRows(timelineItems, effectiveThreadId, taskListProjection),
    [timelineItems, effectiveThreadId, taskListProjection],
  );
  const displayedTranscriptRows = React.useMemo(
    () => sliceAgentTranscriptRows(activeTranscriptRows, visibleLimit),
    [activeTranscriptRows, visibleLimit],
  );
  const activeLiveAt = React.useMemo(
    () => (running || Boolean(liveVoiceTurn) ? liveActivityRowIndex(displayedTranscriptRows) : -1),
    [running, liveVoiceTurn, displayedTranscriptRows],
  );
  const [hudOpen, setHudOpen] = useState(false);
  const composerChangedFilesProps = React.useMemo(
    () =>
      buildComposerChangedFilesProps(
        timelineItems,
        effectiveWsId,
        effectiveWorkspaceName,
        activeThread?.subagentRuns,
        activeThread?.changedFilesSummary,
        {
          hasEarlierItems: Boolean(activeThread?.hasEarlierItems),
          earlierChangedFilesSummary: activeThread?.earlierChangedFilesSummary,
        },
      ),
    [
      timelineItems,
      effectiveWsId,
      effectiveWorkspaceName,
      activeThread?.subagentRuns,
      activeThread?.changedFilesSummary,
      activeThread?.hasEarlierItems,
      activeThread?.earlierChangedFilesSummary,
    ],
  );
  const hasActiveHud =
    !effectiveIsDraft &&
    (Boolean(taskListProjection.activeList) || composerChangedFilesProps.changedFiles.length > 0);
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
    [activeThread?.id, onRewindThread],
  );

  const handleRestoreFiles = useCallback(
    async (messageId: string) => {
      if (!activeThread?.id || isEphemeralDraftId(activeThread.id)) return;
      const result = await restoreThreadCheckpoint(activeThread.id);
      if (!result?.restored || result.error) {
        throw new Error(
          result?.error || translate(chatComposerToolsMessages, 'fileRestoreDidNotRun'),
        );
      }
      await rewindFromMessage(messageId);
    },
    [activeThread?.id, rewindFromMessage],
  );

  const isFileRestoreAllowed = fileRestoreAllowed(
    Boolean(activeThread?.providerCanRewind),
    Boolean(activeThread?.isolatedCheckout),
  );

  const handleEditUserMessage = useCallback((text: string) => {
    const nextPrompt = composeRewoundPrompt(promptRef.current, text);
    onChangePromptRef.current(nextPrompt);
    const el =
      (surfaceRef.current?.querySelector('textarea') as HTMLTextAreaElement | null) ??
      (document.querySelector('.chat-composer textarea') as HTMLTextAreaElement | null);
    if (el) {
      el.focus();
      el.setSelectionRange(nextPrompt.length, nextPrompt.length);
    }
  }, []);

  return (
    <div ref={surfaceRef} className="_surface_85ff1_11 agent-chat-surface">
      <AgentChatHeader
        agentId={agentId}
        agentName={agentName}
        agentAvatar={agentAvatar}
        effectiveProvider={effectiveProvider}
        effectiveWsId={effectiveWsId}
        activeThread={activeThread}
        timelineItems={timelineItems}
        tabs={tabs}
        selectedId={selectedId}
        running={running}
        unifiedHeader={unifiedHeader}
        onSelect={onSelect}
        onNew={onNew}
        onRename={onRename}
        onArchive={onArchive}
        onTogglePin={onTogglePin}
        onOpenArchived={onOpenArchived}
        onOpenArchivedFallback={() => setArchivedModalOpen(true)}
        onChangePrompt={onChangePrompt}
        onSend={onSend}
        onSendInitial={onSendInitial}
        capturePreSendGeometry={capturePreSendGeometry}
      />

      <section
        aria-label={t('agentChatAria', { name: agentName })}
        className={`_body_85ff1_45${isVoiceActiveOnAgent ? ' chat-thread-main--voice-active' : ''}`}
        data-voice-stage={isVoiceActiveOnAgent ? 'true' : undefined}
        data-voice-stage-state={isVoiceActiveOnAgent ? voiceHeroState : undefined}
      >
        {(activeThread as any)?.routineId ? (
          <div className="_readOnlyNote_85ff1_113">{t('routineChatNotice')}</div>
        ) : null}

        <div
          className={`chat-thread-layout _layout_85ff1_81 scroll-quiet${
            effectiveIsDraft ? ' chat-thread-layout--draft' : ''
          }${effectiveIsDraft && isVoiceActiveOnAgent ? ' chat-thread-layout--voice-draft' : ''}${
            hasActiveHud ? ' chat-thread-layout--with-hud' : ''
          }${hasActiveHud && hudOpen ? ' chat-thread-layout--hud-open' : ''}`}
          data-has-hud={hasActiveHud ? 'true' : undefined}
          data-hud-open={hasActiveHud ? (hudOpen ? 'true' : 'false') : undefined}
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
          <div
            className={`chat-thread-layout__body${hasActiveHud ? ' chat-thread-layout__body--with-hud' : ''}`}
            data-has-hud={hasActiveHud ? 'true' : undefined}
          >
            <div className="chat-thread-layout__transcript-stage">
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
                    workspacePath={effectiveWorkspacePath}
                    taskListEntries={taskListProjection.byItemId}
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
            {!effectiveIsDraft ? (
              <ThreadHud
                threadId={effectiveThreadId}
                activeTaskList={taskListProjection.activeList}
                running={running}
                onOpenChange={setHudOpen}
                changedFiles={composerChangedFilesProps.changedFiles}
                changedFilesWorkspaceName={composerChangedFilesProps.changedFilesWorkspaceName}
                onOpenTurnDiff={composerChangedFilesProps.onOpenTurnDiff}
                onOpenChangedFile={composerChangedFilesProps.onOpenChangedFile}
              />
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
            className="chat-thread-layout__composer chat-thread-layout__composer--thread"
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
              agentId={agentId}
              agentName={agentName}
              agentAvatar={agentAvatar}
              companionHasError={Boolean(activeThread?.turnFailure)}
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
              ensureDynamicModels={ensureDynamicModels}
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

      <ArchivedChatsModal
        isOpen={archivedModalOpen}
        onClose={() => setArchivedModalOpen(false)}
        profileId={agentId}
        onRestored={(restoredId) => {
          setArchivedModalOpen(false);
          if (restoredId) onSelect(restoredId);
          else onNew();
        }}
      />
    </div>
  );
};

export const AgentChatShell = AgentChatSurface;
