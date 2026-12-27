import { useState, useEffect, useRef, useMemo, useCallback } from 'react';
import {
  ChatProvider,
  QueuedRunItem,
  ExtendedChatThread,
} from './types';
import { getThreadIdsInTree } from './threadSplitTree';
import { reconcileEffortForModel } from './driverDeclaration';
import { useChatAttachments } from './hooks/useChatAttachments';
import { useChatModels } from './hooks/useChatModels';
import { useChatAgents } from './hooks/useChatAgents';
import { createDraftConfig, type ChatDraftConfig } from './hooks/useChatDraftConfig';
import {
  useChatConnectionBindings,
  readThreadSendBinding,
  withResolvedSendBindings,
} from './hooks/useChatConnectionBindings';
import {
  useChatGridPersistence,
  hydrateInitialChatState,
} from './hooks/useChatGridPersistence';
import {
  useChatTurnActions,
  type InFlightSendEntry,
} from './hooks/useChatTurnActions';
import { useSubagentEvents } from './hooks/useSubagentEvents';
import {
  MAX_HYDRATED_THREADS_IN_MEMORY,
  areSubagentRunsEquivalent,
  emitMarkThreadRead,
  emitSessionThreadTouched,
  evictExcessHydratedThreads,
  resolveDefaultProvider,
} from './session/threadCache';
import { useThreadHydration } from './session/useThreadHydration';
import { useThreadActions } from './session/useThreadActions';
import { useThreadLifecycle } from './session/useThreadLifecycle';
import { useThreadConfig } from './session/useThreadConfig';
import { useStreamSubscriptions } from './session/useStreamSubscriptions';

export {
  readThreadSendBinding,
  withResolvedSendBindings,
  MAX_HYDRATED_THREADS_IN_MEMORY,
  emitSessionThreadTouched,
  emitMarkThreadRead,
  evictExcessHydratedThreads,
  areSubagentRunsEquivalent,
};

export interface UseChatSessionProps {
  workspaceId: string | null;
  agentId?: string | null;
  agentName?: string;
  agentEngine?: string;
  engineLabel?: string;
  threadId?: string | null;
  agents?: any[];
  embedded?: boolean;
  ownsNewThreadRequests?: boolean;
  onThreadsChanged?: () => void;
}

export function useChatSession({
  workspaceId,
  agentId,
  agentEngine,
  threadId: initialThreadId,
  agents,
  embedded = false,
  ownsNewThreadRequests,
  onThreadsChanged,
}: UseChatSessionProps) {
  const currentAgent = agentId ? agents?.find((a) => a.id === agentId) : undefined;
  const defaultProvider: ChatProvider = resolveDefaultProvider(agentEngine, currentAgent?.engine);

  // Synchronous cache hydration so Thread paints immediately without blocking on IPC
  const initialHydration = useMemo(
    () =>
      hydrateInitialChatState(agentId, initialThreadId, {
        embedded,
        defaultProvider,
        workspaceId,
      }),
    // Computed strictly for initial mount state; later agent/thread changes reconcile in initChatView
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );
  const skipInitialSpinnerRef = useRef(initialHydration.hydrated);

  const [threadsMap, setThreadsMap] = useState<Record<string, ExtendedChatThread>>(
    () => initialHydration.threadsMap
  );
  const [knownThreadsList, setKnownThreadsList] = useState<ExtendedChatThread[]>(
    () => initialHydration.summaries
  );
  const [isLoadingInitial, setIsLoadingInitialState] = useState(() => !initialHydration.hydrated);
  const isLoadingInitialRef = useRef(isLoadingInitial);
  const setIsLoadingInitial = useCallback((next: boolean) => {
    isLoadingInitialRef.current = next;
    setIsLoadingInitialState(next);
  }, []);
  const [switchRejectedSeq, setSwitchRejectedSeq] = useState(0);

  // Agent surface draft: provider, mode, model and effort chosen before the
  // first thread exists. An existing thread's own fields take precedence.
  const [draftConfig, setDraftConfig] = useState<ChatDraftConfig>(() =>
    createDraftConfig(
      defaultProvider,
      currentAgent?.defaultModel || null,
      null,
      currentAgent
        ? { ...currentAgent, workspaceId: agentId ? (workspaceId ?? null) : undefined }
        : agentId
          ? { workspaceId: workspaceId ?? null }
          : undefined
    )
  );

  const [showHistoryPopover, setShowHistoryPopover] = useState(false);
  const [editingTitleId, setEditingTitleId] = useState<string | null>(null);
  const [titleInput, setTitleInput] = useState('');
  const [regeneratingThreadIds, setRegeneratingThreadIds] = useState<Set<string>>(() => new Set());
  const [recentlyUpdatedTitleIds, setRecentlyUpdatedTitleIds] = useState<Set<string>>(() => new Set());
  const recentlyUpdatedTitleTimersRef = useRef<Map<string, number>>(new Map());
  const [activeDropdown, setActiveDropdown] = useState<{ threadId: string; type: 'provider' | 'model' | 'mode' } | null>(null);

  const [promptMap, setPromptMap] = useState<Record<string, string>>({});
  const promptMapRef = useRef(promptMap);
  promptMapRef.current = promptMap;

  const {
    attachmentsMap,
    attachmentsMapRef,
    writeAttachments,
    handlePickAttachments,
    handleStageFiles,
    stageDroppedAttachments,
    handleRemoveAttachment,
  } = useChatAttachments();

  const {
    dynamicModelsMap,
    catalogStateMap,
    orchestratorConfig,
    isRefreshingModels,
    fetchDynamicModels,
    ensureDynamicModels,
    refreshModels,
  } = useChatModels(defaultProvider);
  const dynamicModelsMapRef = useRef(dynamicModelsMap);
  dynamicModelsMapRef.current = dynamicModelsMap;

  const reconcileEffortForSelection = useCallback(
    (provider: ChatProvider, modelId: string | null, candidateEffort: string | null): string | null => {
      if (!candidateEffort || modelId === null) return null;
      const catalog = dynamicModelsMapRef.current[provider];
      if (!catalog || catalog.length === 0) return candidateEffort;
      const modelMeta = catalog.find((entry) => entry.id === modelId);
      return modelMeta ? reconcileEffortForModel(modelMeta, candidateEffort) : candidateEffort;
    },
    []
  );

  const { dynamicAgentsMap, ensureDynamicAgents, refreshAgents } = useChatAgents(defaultProvider);

  const isMountedRef = useRef(true);
  const activePollRunsRef = useRef<Set<string>>(new Set());
  const activePollThreadsRef = useRef<Map<string, string>>(new Map());
  const inFlightSendsRef = useRef<Map<string, InFlightSendEntry>>(new Map());
  const sendSeqRef = useRef<Record<string, number>>({});
  const configUpdateSeqRef = useRef<Record<string, number>>({});
  const reconcileThreadRef = useRef<(threadId: string) => Promise<void>>(async () => {});
  const checkLiveRunsRef = useRef<() => Promise<void>>(async () => {});
  const switchRequestSeqRef = useRef(0);
  const activeSwitchTargetRef = useRef<string | null>(null);
  const pendingQueuedRunsRef = useRef<Record<string, QueuedRunItem[] | undefined>>({});
  const backendDrainingCompactionQueueRef = useRef<Set<string>>(new Set());
  const compactionSettledFallbackRef = useRef<Set<string>>(new Set());
  const hydratedLruRef = useRef<string[]>([]);

  const touchHydratedLru = useCallback((threadId: string | null | undefined) => {
    if (!threadId) return;
    const next = hydratedLruRef.current.filter((id) => id !== threadId);
    next.push(threadId);
    hydratedLruRef.current = next;
  }, []);

  const markInFlightSend = useCallback((threadId: string, userItemId: string): number => {
    const seq = (sendSeqRef.current[threadId] ?? 0) + 1;
    sendSeqRef.current[threadId] = seq;
    inFlightSendsRef.current.set(threadId, { sendSeq: seq, userItemId });
    return seq;
  }, []);

  const clearInFlightSend = useCallback((threadId: string, sendSeq: number) => {
    if (inFlightSendsRef.current.get(threadId)?.sendSeq === sendSeq) {
      inFlightSendsRef.current.delete(threadId);
    }
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      activePollRunsRef.current.clear();
      activePollThreadsRef.current.clear();
      inFlightSendsRef.current.clear();
      for (const timer of recentlyUpdatedTitleTimersRef.current.values()) {
        window.clearTimeout(timer);
      }
      recentlyUpdatedTitleTimersRef.current.clear();
    };
  }, []);

  const markRecentlyUpdatedTitle = useCallback((threadId: string) => {
    const prevTimer = recentlyUpdatedTitleTimersRef.current.get(threadId);
    if (prevTimer !== undefined) {
      window.clearTimeout(prevTimer);
    }
    setRecentlyUpdatedTitleIds((prev) => {
      if (prev.has(threadId)) return prev;
      const next = new Set(prev);
      next.add(threadId);
      return next;
    });
    const timer = window.setTimeout(() => {
      recentlyUpdatedTitleTimersRef.current.delete(threadId);
      if (!isMountedRef.current) return;
      setRecentlyUpdatedTitleIds((prev) => {
        if (!prev.has(threadId)) return prev;
        const next = new Set(prev);
        next.delete(threadId);
        return next;
      });
    }, 1200);
    recentlyUpdatedTitleTimersRef.current.set(threadId, timer);
  }, []);

  useSubagentEvents({ setThreadsMap, isMountedRef });

  const {
    threadConnectionsRef,
    threadWithResolvedBinding,
    selectThreadConnection,
  } = useChatConnectionBindings({
    threadsMap,
    setThreadsMap,
    isMountedRef,
  });

  const {
    splitTree,
    splitTreeRef,
    focusedLeafId,
    focusedLeafIdRef,
    maximizedLeafId,
    gridThreadIds,
    setGridThreadIds,
    focusedThreadId,
    setFocusedThreadId,
    commitSplitState,
    persistGrid,
    persistAgentTabOrder,
    handleFocusLeaf,
    handleSplitLeaf,
    handleOpenThreadInSplit,
    handleAssignThreadToLeaf,
    handleResizeSplit,
    handleCommitSplitLayout,
    handleEqualizePanes,
    handleSwapPane,
    handleToggleMaximizePane,
    handleToggleSplit,
    handleDropThreadOnLeaf,
    handleDropThread,
    handleCloseLeaf,
    handleClosePane,
  } = useChatGridPersistence({
    agentId,
    workspaceId,
    embedded,
    draftConfig,
    threadsMap,
    setThreadsMap,
    knownThreadsList,
    setKnownThreadsList,
    threadWithResolvedBinding,
    attachmentsMapRef,
    writeAttachments,
    isMountedRef,
    initialGrid: initialHydration.grid,
  });

  const focusedThreadIdRef = useRef(focusedThreadId);
  focusedThreadIdRef.current = focusedThreadId;
  const knownThreadsListRef = useRef(knownThreadsList);
  knownThreadsListRef.current = knownThreadsList;
  const threadsMapRef = useRef(threadsMap);
  threadsMapRef.current = threadsMap;
  const gridThreadIdsRef = useRef(gridThreadIds);
  gridThreadIdsRef.current = gridThreadIds;

  const notifyThreadsChanged = () => {
    window.dispatchEvent(new CustomEvent('kite:threads-changed'));
    onThreadsChanged?.();
  };

  const getProtectedThreadIds = useCallback(
    (extraId?: string | null): string[] => {
      const protectedSet = new Set<string>([
        ...gridThreadIdsRef.current,
        ...(splitTreeRef.current ? getThreadIdsInTree(splitTreeRef.current) : []),
        ...(focusedThreadIdRef.current ? [focusedThreadIdRef.current] : []),
      ]);
      for (const [id, running] of Object.entries(isRunningRef.current)) {
        if (running) protectedSet.add(id);
      }
      for (const [id, draft] of Object.entries(promptMapRef.current)) {
        if (draft && draft.trim().length > 0) protectedSet.add(id);
      }
      for (const [id, atts] of Object.entries(attachmentsMapRef.current)) {
        if (atts && atts.length > 0) protectedSet.add(id);
      }
      if (extraId) protectedSet.add(extraId);
      return Array.from(protectedSet);
    },
    []
  );

  const isThreadVisible = useCallback(
    (tid: string): boolean =>
      gridThreadIdsRef.current.includes(tid) || focusedThreadIdRef.current === tid,
    []
  );

  const {
    isRunning,
    isRunningRef,
    setIsRunning,
    liveRuns,
    hasCheckedLiveRuns,
    checkLiveRuns,
    attachPollRun,
    handleApproval,
    handleCancelTurn,
    handleSendPrompt: rawHandleSendPrompt,
    handleUserInputResponse,
  } = useChatTurnActions({
    agentId,
    threadsMap,
    threadsMapRef,
    setThreadsMap,
    promptMap,
    setPromptMap,
    attachmentsMap,
    writeAttachments,
    threadWithResolvedBinding,
    notifyThreadsChanged,
    isMountedRef,
    activePollRunsRef,
    activePollThreadsRef,
    inFlightSendsRef,
    sendSeqRef,
    pendingQueuedRunsRef,
    backendDrainingCompactionQueueRef,
    compactionSettledFallbackRef,
    reconcileThread: (tid) => reconcileThreadRef.current(tid),
    getProtectedThreadIds,
    isThreadVisible,
  });
  checkLiveRunsRef.current = checkLiveRuns;

  const {
    ensureThreadLoaded,
    switchToThread,
    loadEarlierItems,
    ensureFullThreadHydrated,
    reconcileThread,
    syncFocusedThreadToApp,
  } = useThreadHydration({
    agentId,
    workspaceId,
    initialThreadId,
    agents,
    embedded,
    defaultProvider,
    maximizedLeafId,
    skipInitialSpinnerRef,
    isMountedRef,
    threadsMap,
    threadsMapRef,
    setThreadsMap,
    knownThreadsListRef,
    setKnownThreadsList,
    gridThreadIds,
    gridThreadIdsRef,
    setGridThreadIds,
    focusedThreadIdRef,
    setFocusedThreadId,
    splitTreeRef,
    commitSplitState,
    persistGrid,
    persistAgentTabOrder,
    setIsLoadingInitial,
    setSwitchRejectedSeq,
    setDraftConfig,
    setShowHistoryPopover,
    threadWithResolvedBinding,
    hydratedLruRef,
    touchHydratedLru,
    getProtectedThreadIds,
    inFlightSendsRef,
    sendSeqRef,
    activePollThreadsRef,
    activePollRunsRef,
    configUpdateSeqRef,
    pendingQueuedRunsRef,
    isRunningRef,
    setIsRunning,
    liveRuns,
    hasCheckedLiveRuns,
    attachPollRun,
    checkLiveRuns,
    checkLiveRunsRef,
    fetchDynamicModels,
    notifyThreadsChanged,
    switchRequestSeqRef,
    activeSwitchTargetRef,
    reconcileThreadRef,
  });

  const {
    discardEphemeralDraft,
    hasRetainableDraftText,
    ensurePersistedThread,
    handleSendPrompt,
    handleRewindThread,
    handleUpdateQueuedRuns,
    handleQueuePrompt,
    handleSendNowQueuedRun,
    handleSteerPrompt,
  } = useThreadActions({
    agentId,
    isMountedRef,
    threadsMap,
    threadsMapRef,
    setThreadsMap,
    setKnownThreadsList,
    knownThreadsListRef,
    promptMapRef,
    setPromptMap,
    attachmentsMapRef,
    writeAttachments,
    threadConnectionsRef,
    selectThreadConnection,
    threadWithResolvedBinding,
    splitTree,
    splitTreeRef,
    gridThreadIdsRef,
    focusedThreadIdRef,
    commitSplitState,
    persistGrid,
    persistAgentTabOrder,
    hydratedLruRef,
    touchHydratedLru,
    getProtectedThreadIds,
    inFlightSendsRef,
    markInFlightSend,
    clearInFlightSend,
    activePollThreadsRef,
    activePollRunsRef,
    pendingQueuedRunsRef,
    backendDrainingCompactionQueueRef,
    compactionSettledFallbackRef,
    isRunning,
    isRunningRef,
    setIsRunning,
    rawHandleSendPrompt,
    handleCancelTurn,
    reconcileThreadRef,
    notifyThreadsChanged,
  });

  const {
    handleStartThreadFromHome,
    handleCreateNewThread,
    handleCreateNewThreadInLeaf,
    handleFocusLeafWithSync,
    handleCloseLeafWithSync,
    handleClosePaneWithSync,
    handleOpenThreadInSplitWithSync,
    handleAssignThreadToLeafWithSync,
    handleDropThreadOnLeafWithSync,
    handleLoadThread,
    handlePinThread,
    handleArchiveThread,
    handleRenameThread,
    handleRegenerateThreadTitle,
  } = useThreadLifecycle({
    agentId,
    workspaceId,
    embedded,
    ownsNewThreadRequests,
    currentAgent,
    draftConfig,
    isMountedRef,
    threadsMap,
    threadsMapRef,
    setThreadsMap,
    knownThreadsListRef,
    setKnownThreadsList,
    gridThreadIds,
    gridThreadIdsRef,
    focusedThreadId,
    focusedThreadIdRef,
    splitTreeRef,
    focusedLeafIdRef,
    maximizedLeafId,
    promptMapRef,
    setPromptMap,
    attachmentsMapRef,
    writeAttachments,
    titleInput,
    setEditingTitleId,
    setShowHistoryPopover,
    setRegeneratingThreadIds,
    markRecentlyUpdatedTitle,
    setIsLoadingInitial,
    isRunningRef,
    setIsRunning,
    switchRequestSeqRef,
    hydratedLruRef,
    touchHydratedLru,
    getProtectedThreadIds,
    markInFlightSend,
    clearInFlightSend,
    threadWithResolvedBinding,
    commitSplitState,
    persistGrid,
    persistAgentTabOrder,
    handleFocusLeaf,
    handleCloseLeaf,
    handleClosePane,
    handleOpenThreadInSplit,
    handleAssignThreadToLeaf,
    handleDropThreadOnLeaf,
    ensureThreadLoaded,
    syncFocusedThreadToApp,
    switchToThread,
    discardEphemeralDraft,
    hasRetainableDraftText,
    handleSendPrompt,
    notifyThreadsChanged,
  });

  const {
    handleDraftConfigChange,
    handleUpdateConfig,
  } = useThreadConfig({
    agentId,
    isMountedRef,
    threadsMap,
    threadsMapRef,
    setThreadsMap,
    setKnownThreadsList,
    setDraftConfig,
    setActiveDropdown,
    isRunningRef,
    activePollThreadsRef,
    pendingQueuedRunsRef,
    configUpdateSeqRef,
    threadWithResolvedBinding,
    selectThreadConnection,
    reconcileEffortForSelection,
    fetchDynamicModels,
    ensureDynamicAgents,
    notifyThreadsChanged,
  });

  useStreamSubscriptions({
    agentId,
    workspaceId,
    embedded,
    draftConfig,
    isMountedRef,
    focusedThreadIdRef,
    gridThreadIdsRef,
    splitTreeRef,
    focusedLeafIdRef,
    activePollThreadsRef,
    inFlightSendsRef,
    checkLiveRunsRef,
    reconcileThreadRef,
    setThreadsMap,
    setKnownThreadsList,
    stageDroppedAttachments,
    markRecentlyUpdatedTitle,
    handleStartThreadFromHome,
    handleUpdateConfig,
    handleSplitLeaf,
    handleOpenThreadInSplitWithSync,
    handleCloseLeafWithSync,
    handleEqualizePanes,
  });

  return {
    defaultProvider,
    draftConfig,
    splitTree,
    focusedLeafId,
    maximizedLeafId,
    gridThreadIds,
    focusedThreadId,
    focusedThreadIdRef,
    activeSwitchTargetRef,
    isLoadingInitialRef,
    switchRejectedSeq,
    threadsMap,
    knownThreadsList,
    isRunning,
    liveRuns,
    isLoadingInitial,
    showHistoryPopover,
    setShowHistoryPopover,
    editingTitleId,
    setEditingTitleId,
    titleInput,
    setTitleInput,
    activeDropdown,
    setActiveDropdown,
    promptMap,
    setPromptMap,
    attachmentsMap,
    dynamicModelsMap,
    catalogStateMap,
    orchestratorConfig,
    dynamicAgentsMap,
    ensureDynamicAgents,
    refreshAgents,
    ensureDynamicModels,
    isRefreshingModels,
    refreshModels,
    setFocusedThreadId,
    persistGrid,
    handleStartThreadFromHome,
    handleCreateNewThread,
    handleCreateNewThreadInLeaf,
    handleLoadThread,
    loadEarlierItems,
    ensureFullThreadHydrated,
    handleFocusLeaf: handleFocusLeafWithSync,
    handleSplitLeaf,
    handleOpenThreadInSplit: handleOpenThreadInSplitWithSync,
    handleAssignThreadToLeaf: handleAssignThreadToLeafWithSync,
    handleResizeSplit,
    handleCommitSplitLayout,
    handleEqualizePanes,
    handleSwapPane,
    handleToggleMaximizePane,
    handleToggleSplit,
    handleDropThreadOnLeaf: handleDropThreadOnLeafWithSync,
    handleDropThread,
    handleCloseLeaf: handleCloseLeafWithSync,
    handleClosePane: handleClosePaneWithSync,
    handlePinThread,
    handleArchiveThread,
    handleRenameThread,
    handleRegenerateThreadTitle,
    regeneratingThreadIds,
    recentlyUpdatedTitleIds,
    handleDraftConfigChange,
    handleUpdateConfig,
    handleApproval,
    handleCancelTurn,
    handlePickAttachments,
    handleStageFiles,
    stageDroppedAttachments,
    handleRemoveAttachment,
    writeAttachments,
    handleQueuePrompt,
    handleUpdateQueuedRuns,
    handleSendNowQueuedRun,
    handleSteerPrompt,
    handleSendPrompt,
    ensurePersistedThread,
    handleUserInputResponse,
    setKnownThreadsList,
    persistAgentTabOrder,
    reconcileThread,
    handleRewindThread,
  };
}
