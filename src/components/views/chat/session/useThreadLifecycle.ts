import {
  useCallback,
  useEffect,
  useRef,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from 'react';
import type React from 'react';
import { invokeCommand, regenerateChatThreadTitle } from '../../../../lib/ipc';
import { toast } from '../../../../lib/toast';
import { voiceSessionStore } from '../../../../lib/operator/voice/voiceSessionStore';
import { rebindDockScopeState, resolveDockScopeKey } from '../../../dock/dockScopeStore';
import {
  clearHeldThreadSelection,
  holdThreadSelection,
  registerNewThreadHandler,
} from '../../../../lib/newThreadRequest';
import type { ChatItem } from '../../../../types';
import type { PlanActionPayload } from '../ChatPlanPanel';
import { buildEphemeralDraftThread, isEphemeralDraftId } from '../ephemeralDraft';
import {
  createDraftConfig,
  draftThreadRequest,
  type ChatDraftConfig,
} from '../hooks/useChatDraftConfig';
import {
  readLastSelectedAgentThread,
  threadMatchesAgentScope,
  toThreadSummary,
  writeLastSelectedAgentThread,
} from '../hooks/useChatGridPersistence';
import { buildOptimisticUserTurnPayload } from '../hooks/useChatTurnActions';
import { mergeThreadMetadataUpdate } from './threadCache';
import {
  createThreadLeaf,
  findLeafById,
  findLeafByThreadId,
  getAllThreadLeaves,
  getThreadIdsInTree,
  replaceLeafThread,
  type ThreadSplitNode,
} from '../threadSplitTree';
import type {
  ChatAttachment,
  ExtendedChatThread,
} from '../types';
import {
  MAX_HYDRATED_THREADS_IN_MEMORY,
  emitSessionThreadTouched,
  evictExcessHydratedThreads,
} from './threadCache';

export interface UseThreadLifecycleParams {
  agentId: string | null | undefined;
  workspaceId: string | null;
  embedded: boolean;
  ownsNewThreadRequests: boolean | undefined;
  currentAgent: any;
  draftConfig: ChatDraftConfig;
  isMountedRef: MutableRefObject<boolean>;
  threadsMap: Record<string, ExtendedChatThread>;
  threadsMapRef: MutableRefObject<Record<string, ExtendedChatThread>>;
  setThreadsMap: Dispatch<SetStateAction<Record<string, ExtendedChatThread>>>;
  knownThreadsListRef: MutableRefObject<ExtendedChatThread[]>;
  setKnownThreadsList: Dispatch<SetStateAction<ExtendedChatThread[]>>;
  gridThreadIds: string[];
  gridThreadIdsRef: MutableRefObject<string[]>;
  focusedThreadId: string | null;
  focusedThreadIdRef: MutableRefObject<string | null>;
  splitTreeRef: MutableRefObject<ThreadSplitNode | null>;
  focusedLeafIdRef: MutableRefObject<string | null>;
  maximizedLeafId: string | null;
  promptMapRef: MutableRefObject<Record<string, string>>;
  setPromptMap: Dispatch<SetStateAction<Record<string, string>>>;
  attachmentsMapRef: MutableRefObject<Record<string, ChatAttachment[]>>;
  writeAttachments: (threadId: string, attachments: ChatAttachment[]) => void;
  titleInput: string;
  setEditingTitleId: Dispatch<SetStateAction<string | null>>;
  setShowHistoryPopover: Dispatch<SetStateAction<boolean>>;
  setRegeneratingThreadIds: Dispatch<SetStateAction<Set<string>>>;
  markRecentlyUpdatedTitle: (threadId: string) => void;
  setIsLoadingInitial: (next: boolean) => void;
  isRunningRef: MutableRefObject<Record<string, boolean>>;
  setIsRunning: Dispatch<SetStateAction<Record<string, boolean>>>;
  switchRequestSeqRef: MutableRefObject<number>;
  hydratedLruRef: MutableRefObject<string[]>;
  touchHydratedLru: (threadId: string | null | undefined) => void;
  getProtectedThreadIds: (extraId?: string | null) => string[];
  markInFlightSend: (threadId: string, userItemId: string) => number;
  clearInFlightSend: (threadId: string, sendSeq: number) => void;
  threadWithResolvedBinding: (thread: ExtendedChatThread) => ExtendedChatThread;
  commitSplitState: (
    nextTree: ThreadSplitNode | null,
    nextFocusedLeafId: string | null,
    options?: { clearMaximize?: boolean; persist?: boolean }
  ) => void;
  persistGrid: (nextTreeOrIds: ThreadSplitNode | string[] | null, nextFocused: string | null) => Promise<void>;
  persistAgentTabOrder: (orderedIds: string[]) => Promise<void>;
  handleFocusLeaf: (leafId: string) => void;
  handleCloseLeaf: (leafId: string) => void;
  handleClosePane: (threadId: string) => void;
  handleOpenThreadInSplit: (threadId: string, axis: 'vertical' | 'horizontal') => string | null;
  handleAssignThreadToLeaf: (leafId: string, threadId: string) => void;
  handleDropThreadOnLeaf: (
    targetLeafId: string,
    droppedThreadId: string,
    zone: 'left' | 'right' | 'top' | 'bottom' | 'replace'
  ) => void;
  ensureThreadLoaded: (threadId: string) => Promise<void>;
  syncFocusedThreadToApp: (nextThreadId: string | null, options?: { passive?: boolean }) => void;
  switchToThread: (threadId: string, options?: { userInitiated?: boolean }) => Promise<void>;
  discardEphemeralDraft: (draftId: string) => void;
  hasRetainableDraftText: (draftId: string, draft?: ExtendedChatThread | null) => boolean;
  handleSendPrompt: (
    threadId: string,
    overridePrompt?: string,
    overrideThread?: ExtendedChatThread,
    planAction?: PlanActionPayload,
    overrideAttachments?: ChatAttachment[],
    sendOptions?: { preseededUserItem?: ChatItem }
  ) => Promise<boolean>;
  notifyThreadsChanged: () => void;
}

export function useThreadLifecycle({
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
}: UseThreadLifecycleParams) {
  const handleStartThreadFromHome = async (promptText: string) => {
    const requestSeq = ++switchRequestSeqRef.current;
    const draftKey = agentId ? `draft-${agentId}` : 'draft';
    const draftAttachments = attachmentsMapRef.current[draftKey] || [];
    const trimmedPrompt = promptText.trim();
    if ((!trimmedPrompt && draftAttachments.length === 0) || trimmedPrompt.length > 120_000) {
      return;
    }

    const request = draftThreadRequest(draftConfig, agentId);
    const activeFocusedWsId =
      focusedThreadIdRef.current && threadsMapRef.current[focusedThreadIdRef.current]
        ? (threadsMapRef.current[focusedThreadIdRef.current].workspaceId ?? null)
        : null;
    const homeWorkspaceId =
      draftConfig.workspaceId !== undefined
        ? draftConfig.workspaceId
        : activeFocusedWsId ?? (embedded || agentId ? workspaceId : null);

    const prevPrompt = promptMapRef.current[draftKey];
    const prevSplitTree = splitTreeRef.current;
    const prevFocusedLeafId = focusedLeafIdRef.current;
    const prevGridIds = gridThreadIdsRef.current;
    const prevFocusedThreadId = focusedThreadIdRef.current;

    const optimisticDraftBase = buildEphemeralDraftThread({
      agentId,
      workspaceId: homeWorkspaceId ?? null,
      draftConfig: {
        ...draftConfig,
        workspaceId: homeWorkspaceId ?? null,
      },
    });
    const optimisticId = optimisticDraftBase.id;
    const { userItem } = buildOptimisticUserTurnPayload(
      trimmedPrompt,
      optimisticDraftBase.provider,
      draftAttachments
    );
    const optimisticThread = threadWithResolvedBinding({
      ...optimisticDraftBase,
      items: [userItem],
      status: 'running',
    });
    const optimisticLeaf = createThreadLeaf(optimisticId, agentId ? optimisticId : undefined);

    if (draftKey in promptMapRef.current) {
      setPromptMap((prev) => {
        if (!(draftKey in prev)) return prev;
        const next = { ...prev };
        delete next[draftKey];
        return next;
      });
    }
    if (draftAttachments.length > 0) {
      writeAttachments(draftKey, []);
    }
    const optimisticSendSeq = markInFlightSend(optimisticId, userItem.id);
    threadsMapRef.current = {
      ...threadsMapRef.current,
      [optimisticId]: optimisticThread,
    };
    setThreadsMap((prev) => {
      touchHydratedLru(optimisticId);
      const updated = { ...prev, [optimisticId]: optimisticThread };
      return evictExcessHydratedThreads(
        updated,
        getProtectedThreadIds(optimisticId),
        hydratedLruRef.current,
        MAX_HYDRATED_THREADS_IN_MEMORY
      );
    });
    setIsRunning((prev) => ({ ...prev, [optimisticId]: true }));
    if (!prevFocusedThreadId) {
      rebindDockScopeState('thread:none', resolveDockScopeKey('chat', optimisticId));
    }
    gridThreadIdsRef.current = [optimisticId];
    focusedThreadIdRef.current = optimisticId;
    commitSplitState(optimisticLeaf, optimisticLeaf.id, { clearMaximize: true, persist: false });
    setIsLoadingInitial(false);

    const dropOptimisticDraft = () => {
      clearInFlightSend(optimisticId, optimisticSendSeq);
      const nextMapRef = { ...threadsMapRef.current };
      delete nextMapRef[optimisticId];
      threadsMapRef.current = nextMapRef;
      setThreadsMap((prev) => {
        if (!(optimisticId in prev)) return prev;
        const next = { ...prev };
        delete next[optimisticId];
        return next;
      });
      setIsRunning((prev) => {
        if (!(optimisticId in prev)) return prev;
        const next = { ...prev };
        delete next[optimisticId];
        return next;
      });
    };

    try {
      const thread = agentId
        ? await invokeCommand<ExtendedChatThread>('create_agent_chat', {
            ...request,
            ...(homeWorkspaceId ? { workspaceId: homeWorkspaceId } : {}),
          })
        : await invokeCommand<ExtendedChatThread>('create_general_chat', {
            ...request,
            workspaceId: homeWorkspaceId,
          });

      if (!isMountedRef.current) return;
      if (switchRequestSeqRef.current !== requestSeq) {
        dropOptimisticDraft();
        return;
      }

      const tid = thread.id;
      const boundThread = threadWithResolvedBinding({
        ...thread,
        ...(draftConfig.effort !== undefined && thread.effort === undefined
          ? { effort: draftConfig.effort }
          : {}),
        ...(draftConfig.orchestrator !== undefined && thread.orchestrator === undefined
          ? { orchestrator: draftConfig.orchestrator }
          : {}),
        ...(draftConfig.agent && !(thread as { agent?: string | null }).agent
          ? { agent: draftConfig.agent }
          : {}),
        ...(!thread.items || thread.items.length === 0 ? { items: [userItem] } : {}),
        ...(thread.status !== 'running' ? { status: 'running' as const } : {}),
      });
      const summaryThread = toThreadSummary(boundThread);
      voiceSessionStore.rebindThread(optimisticId, tid);
      rebindDockScopeState(
        resolveDockScopeKey('chat', optimisticId),
        resolveDockScopeKey('chat', tid)
      );
      window.dispatchEvent(
        new CustomEvent('kite:thread-materialized', { detail: { draftId: optimisticId, realId: tid } })
      );
      holdThreadSelection(tid);

      const nextMapRef = { ...threadsMapRef.current };
      delete nextMapRef[optimisticId];
      nextMapRef[tid] = boundThread;
      threadsMapRef.current = nextMapRef;

      const materializedSendSeq = markInFlightSend(tid, userItem.id);
      clearInFlightSend(optimisticId, optimisticSendSeq);

      setThreadsMap((prev) => {
        touchHydratedLru(tid);
        const { [optimisticId]: _droppedOptimistic, [tid]: _reordered, ...rest } = prev;
        const updated = { ...rest, [tid]: boundThread };
        return evictExcessHydratedThreads(
          updated,
          getProtectedThreadIds(tid),
          hydratedLruRef.current,
          MAX_HYDRATED_THREADS_IN_MEMORY
        );
      });
      setIsRunning((prev) => {
        const next = { ...prev };
        delete next[optimisticId];
        next[tid] = true;
        return next;
      });
      emitSessionThreadTouched(tid);
      setKnownThreadsList((prev) => [summaryThread, ...prev.filter((t) => t.id !== tid)]);
      const nextTree = replaceLeafThread(
        splitTreeRef.current ?? optimisticLeaf,
        optimisticLeaf.id,
        tid
      );
      gridThreadIdsRef.current = getThreadIdsInTree(nextTree);
      focusedThreadIdRef.current = tid;
      commitSplitState(nextTree, optimisticLeaf.id, { clearMaximize: true, persist: false });
      setIsLoadingInitial(false);
      if (agentId) {
        writeLastSelectedAgentThread(agentId, tid);
        void persistAgentTabOrder([
          tid,
          ...knownThreadsListRef.current.map((t) => t.id).filter((id) => id !== tid),
        ]);
        window.dispatchEvent(
          new CustomEvent('kite:select-thread', { detail: { threadId: tid, agentId, mode: 'agent' } })
        );
      } else {
        void persistGrid(nextTree, optimisticLeaf.id);
        window.dispatchEvent(
          new CustomEvent('kite:select-thread', { detail: { threadId: tid, mode: 'chat' } })
        );
      }
      try {
        const dispatched = await handleSendPrompt(tid, promptText, boundThread, undefined, draftAttachments, {
          preseededUserItem: userItem,
        });
        if (!dispatched) {
          notifyThreadsChanged();
        }
      } finally {
        clearInFlightSend(tid, materializedSendSeq);
      }
    } catch (err) {
      console.error('[ChatView] Failed to start thread from Chat Home:', err);
      if (!isMountedRef.current) return;
      dropOptimisticDraft();
      if (switchRequestSeqRef.current === requestSeq) {
        gridThreadIdsRef.current = prevGridIds;
        focusedThreadIdRef.current = prevFocusedThreadId;
        commitSplitState(prevSplitTree, prevFocusedLeafId, {
          clearMaximize: false,
          persist: false,
        });
        if (prevPrompt !== undefined) {
          setPromptMap((prev) => ({ ...prev, [draftKey]: prevPrompt }));
        }
        if (draftAttachments.length > 0) {
          writeAttachments(draftKey, draftAttachments);
        }
      }
    }
  };

  const handleCreateNewThread = async (
    targetWorkspaceId?: string | null | unknown,
    options?: { targetLeafId?: string; forceNew?: boolean }
  ): Promise<string | undefined> => {
    ++switchRequestSeqRef.current;
    const activeFocusedId = focusedThreadIdRef.current ?? focusedThreadId;
    const activeFocusedThread = activeFocusedId ? threadsMapRef.current[activeFocusedId] ?? threadsMap[activeFocusedId] : null;
    const fallbackWorkspaceId = (workspaceId ?? null) !== null
      ? workspaceId
      : agentId
      ? null
      : embedded
      ? workspaceId
      : activeFocusedThread
      ? (activeFocusedThread.workspaceId ?? null)
      : null;
    const scopeWorkspaceId =
      typeof targetWorkspaceId === 'string'
        ? targetWorkspaceId
        : targetWorkspaceId === null
        ? null
        : fallbackWorkspaceId;
    const latest = createDraftConfig(
      draftConfig.provider,
      currentAgent?.defaultModel || draftConfig.model || null,
      draftConfig.agent ?? null,
      currentAgent
        ? {
            ...currentAgent,
            workspaceId: agentId ? (scopeWorkspaceId ?? null) : undefined,
          }
        : {
            defaultEffort: draftConfig.effort,
            workspaceId: agentId ? (scopeWorkspaceId ?? null) : undefined,
          }
    );

    const currentThread = activeFocusedThread;
    const currentScopeMatches = currentThread
      ? (agentId
          ? currentThread.profileId === agentId
          : (currentThread.workspaceId ?? null) === (scopeWorkspaceId ?? null))
      : false;
    const isCurrentReusableDraft = Boolean(
      !options?.forceNew &&
        currentThread &&
        isEphemeralDraftId(currentThread.id) &&
        currentScopeMatches &&
        currentThread.status !== 'running' &&
        !isRunningRef.current[currentThread.id] &&
        (!currentThread.items || currentThread.items.length === 0) &&
        currentThread.hasContent !== true
    );

    if (isCurrentReusableDraft && currentThread) {
      const hasTypedContent = hasRetainableDraftText(currentThread.id, currentThread);
      const refreshedDraft = hasTypedContent
        ? threadWithResolvedBinding({
            ...currentThread,
            updatedAtUnixMs: Date.now(),
          })
        : threadWithResolvedBinding({
            ...currentThread,
            provider: latest.provider,
            mode: latest.mode,
            plan: latest.plan ?? (latest.mode === 'readOnly'),
            model: latest.model ?? null,
            effort: latest.effort ?? null,
            orchestrator: latest.orchestrator ?? null,
            agent: latest.agent ?? null,
            updatedAtUnixMs: Date.now(),
          });
      threadsMapRef.current = {
        ...threadsMapRef.current,
        [currentThread.id]: refreshedDraft,
      };
      setThreadsMap((prev) => ({
        ...prev,
        [currentThread.id]: refreshedDraft,
      }));
      setIsLoadingInitial(false);
      clearHeldThreadSelection();
      window.dispatchEvent(
        new CustomEvent('kite:select-thread', {
          detail: agentId
            ? { threadId: currentThread.id, agentId, mode: 'agent' }
            : { threadId: currentThread.id, mode: 'chat' },
        })
      );
      if (scopeWorkspaceId && (embedded || agentId)) {
        window.dispatchEvent(
          new CustomEvent('kite:select-workspace', { detail: { workspaceId: scopeWorkspaceId } })
        );
      }
      return currentThread.id;
    }

    const parkedTypedDraft = !options?.forceNew
      ? Object.values(threadsMapRef.current)
          .filter(
            (candidate) =>
              isEphemeralDraftId(candidate.id) &&
              threadMatchesAgentScope(candidate, agentId) &&
              (candidate.workspaceId ?? null) === (scopeWorkspaceId ?? null) &&
              candidate.status !== 'running' &&
              !isRunningRef.current[candidate.id] &&
              (!candidate.items || candidate.items.length === 0) &&
              candidate.hasContent !== true &&
              !(agentId
                ? gridThreadIdsRef.current.includes(candidate.id) || focusedThreadIdRef.current === candidate.id
                : Boolean(findLeafByThreadId(splitTreeRef.current, candidate.id))) &&
              hasRetainableDraftText(candidate.id, candidate)
          )
          .sort((a, b) => (b.updatedAtUnixMs ?? 0) - (a.updatedAtUnixMs ?? 0))[0] ?? null
      : null;

    const boundThread = parkedTypedDraft
      ? threadWithResolvedBinding({
          ...parkedTypedDraft,
          updatedAtUnixMs: Date.now(),
        })
      : threadWithResolvedBinding(
          buildEphemeralDraftThread({
            agentId,
            workspaceId: scopeWorkspaceId ?? null,
            draftConfig: latest,
          })
        );
    const tid = boundThread.id;
    clearHeldThreadSelection();

    const currentTree = splitTreeRef.current;
    const currentLeaves = getAllThreadLeaves(currentTree);
    const isSplitInsertion =
      !agentId && (Boolean(options?.targetLeafId) || currentLeaves.length > 1);
    const targetLeafId =
      options?.targetLeafId ?? focusedLeafIdRef.current ?? currentLeaves[0]?.id ?? null;
    const nextTree = isSplitInsertion
      ? (currentTree && targetLeafId
          ? replaceLeafThread(currentTree, targetLeafId, tid)
          : createThreadLeaf(tid))
      : createThreadLeaf(tid, agentId ? tid : undefined);
    const resolvedLeafId =
      isSplitInsertion && targetLeafId && findLeafById(nextTree, targetLeafId)
        ? targetLeafId
        : nextTree.id;
    const nextGridIds = getThreadIdsInTree(nextTree);

    threadsMapRef.current = {
      ...threadsMapRef.current,
      [tid]: boundThread,
    };
    setThreadsMap((prev) => {
      touchHydratedLru(tid);
      const { [tid]: _reordered, ...rest } = prev;
      const updated = { ...rest, [tid]: boundThread };
      return evictExcessHydratedThreads(
        updated,
        getProtectedThreadIds(tid),
        hydratedLruRef.current,
        MAX_HYDRATED_THREADS_IN_MEMORY
      );
    });
    emitSessionThreadTouched(tid);

    gridThreadIdsRef.current = nextGridIds;
    focusedThreadIdRef.current = tid;
    commitSplitState(nextTree, resolvedLeafId, {
      clearMaximize: !isSplitInsertion || Boolean(maximizedLeafId && maximizedLeafId !== resolvedLeafId),
      persist: false,
    });
    setIsLoadingInitial(false);
    setShowHistoryPopover(false);
    if (agentId) {
      window.dispatchEvent(
        new CustomEvent('kite:select-thread', { detail: { threadId: tid, agentId, mode: 'agent' } })
      );
    } else {
      window.dispatchEvent(
        new CustomEvent('kite:select-thread', { detail: { threadId: tid, mode: 'chat' } })
      );
    }
    if (scopeWorkspaceId && (embedded || agentId)) {
      window.dispatchEvent(
        new CustomEvent('kite:select-workspace', { detail: { workspaceId: scopeWorkspaceId } })
      );
    }
    return tid;
  };

  const createNewThreadRef = useRef(handleCreateNewThread);
  createNewThreadRef.current = handleCreateNewThread;

  useEffect(() => {
    if (!ownsNewThreadRequests) return;
    return registerNewThreadHandler((requestedWorkspaceId) => {
      void createNewThreadRef.current(requestedWorkspaceId);
    });
  }, [ownsNewThreadRequests]);

  const handleFocusLeafWithSync = useCallback(
    (leafId: string) => {
      handleFocusLeaf(leafId);
      const target = findLeafById(splitTreeRef.current, leafId);
      if (target?.threadId) {
        syncFocusedThreadToApp(target.threadId);
      }
    },
    [handleFocusLeaf, syncFocusedThreadToApp]
  );

  const handleCloseLeafWithSync = useCallback(
    (leafId: string) => {
      handleCloseLeaf(leafId);
      const nextLeaf = focusedLeafIdRef.current
        ? findLeafById(splitTreeRef.current, focusedLeafIdRef.current)
        : null;
      if (nextLeaf?.threadId) {
        syncFocusedThreadToApp(nextLeaf.threadId, { passive: true });
      }
    },
    [handleCloseLeaf, syncFocusedThreadToApp]
  );

  const handleClosePaneWithSync = useCallback(
    (threadId: string) => {
      handleClosePane(threadId);
      const nextLeaf = focusedLeafIdRef.current
        ? findLeafById(splitTreeRef.current, focusedLeafIdRef.current)
        : null;
      if (nextLeaf?.threadId) {
        syncFocusedThreadToApp(nextLeaf.threadId, { passive: true });
      }
    },
    [handleClosePane, syncFocusedThreadToApp]
  );

  const handleOpenThreadInSplitWithSync = useCallback(
    (threadId: string, axis: 'vertical' | 'horizontal') => {
      const openedLeafId = handleOpenThreadInSplit(threadId, axis);
      if (openedLeafId) {
        void ensureThreadLoaded(threadId);
        syncFocusedThreadToApp(threadId);
      }
      return openedLeafId;
    },
    [handleOpenThreadInSplit, ensureThreadLoaded, syncFocusedThreadToApp]
  );

  const handleAssignThreadToLeafWithSync = useCallback(
    (leafId: string, threadId: string) => {
      emitSessionThreadTouched(threadId);
      handleAssignThreadToLeaf(leafId, threadId);
      void ensureThreadLoaded(threadId);
      syncFocusedThreadToApp(threadId);
    },
    [handleAssignThreadToLeaf, ensureThreadLoaded, syncFocusedThreadToApp]
  );

  const handleDropThreadOnLeafWithSync = useCallback(
    (targetLeafId: string, droppedThreadId: string, zone: 'left' | 'right' | 'top' | 'bottom' | 'replace') => {
      emitSessionThreadTouched(droppedThreadId);
      handleDropThreadOnLeaf(targetLeafId, droppedThreadId, zone);
      void ensureThreadLoaded(droppedThreadId);
      syncFocusedThreadToApp(droppedThreadId);
    },
    [handleDropThreadOnLeaf, ensureThreadLoaded, syncFocusedThreadToApp]
  );

  const handleCreateNewThreadInLeaf = useCallback(
    async (leafId: string) => {
      await createNewThreadRef.current(undefined, { targetLeafId: leafId, forceNew: true });
    },
    []
  );

  const handleLoadThread = (threadId: string) =>
    switchToThread(threadId, { userInitiated: true });

  const handlePinThread = async (
    threadId: string,
    eOrPinned?: React.MouseEvent | boolean,
  ) => {
    if (
      eOrPinned &&
      typeof eOrPinned === 'object' &&
      'stopPropagation' in eOrPinned &&
      typeof eOrPinned.stopPropagation === 'function'
    ) {
      eOrPinned.stopPropagation();
    }
    if (isEphemeralDraftId(threadId)) return;
    const hydratedThread = threadsMapRef.current[threadId];
    const summaryEntry = knownThreadsListRef.current.find((t) => t.id === threadId);
    const current = hydratedThread ?? summaryEntry;
    if (!current) return;
    const nextPinned =
      typeof eOrPinned === 'boolean' ? eOrPinned : !Boolean(current.pinned);
    try {
      const updated = await invokeCommand<ExtendedChatThread>('set_chat_thread_pinned', {
        threadId,
        pinned: nextPinned,
      });
      if (!isMountedRef.current) return;
      const summaryUpdated = toThreadSummary({
        ...current,
        ...updated,
        pinned: updated?.pinned ?? nextPinned,
      });
      setThreadsMap((prev) =>
        prev[threadId]
          ? {
              ...prev,
              [threadId]: {
                ...mergeThreadMetadataUpdate(prev[threadId], updated),
                pinned: summaryUpdated.pinned,
              },
            }
          : prev,
      );
      setKnownThreadsList((prev) =>
        prev.map((t) => (t.id === threadId ? { ...t, ...summaryUpdated } : t)),
      );
      notifyThreadsChanged();
    } catch (err) {
      console.error('[ChatView] set_chat_thread_pinned failed:', err);
    }
  };

  const handleArchiveThread = async (threadId: string, e?: React.MouseEvent) => {
    if (e) e.stopPropagation();
    if (isEphemeralDraftId(threadId)) {
      if (gridThreadIds.includes(threadId)) {
        handleClosePane(threadId);
      }
      discardEphemeralDraft(threadId);
      return;
    }
    try {
      if (agentId) {
        await invokeCommand<{ deleted: boolean }>('archive_agent_chat_thread', { agentId, threadId });
      } else {
        await invokeCommand<{ deleted: boolean }>('archive_chat_thread', { threadId });
      }
      if (!isMountedRef.current) return;
      if (agentId && readLastSelectedAgentThread(agentId) === threadId) {
        writeLastSelectedAgentThread(agentId, null);
      }
      setKnownThreadsList((prev) => prev.filter((t) => t.id !== threadId));
      if (gridThreadIds.includes(threadId)) {
        handleClosePane(threadId);
      }
      notifyThreadsChanged();
    } catch (err) {
      console.error('[ChatView] archive_chat_thread failed:', err);
    }
  };

  const handleRenameThread = async (threadId: string, newTitle?: string) => {
    const finalTitle = (newTitle ?? titleInput).trim();
    if (!finalTitle) {
      setEditingTitleId(null);
      return;
    }
    if (isEphemeralDraftId(threadId)) {
      const existing = threadsMapRef.current[threadId];
      if (existing) {
        const updatedDraft: ExtendedChatThread = {
          ...existing,
          title: finalTitle,
          updatedAtUnixMs: Date.now(),
        };
        threadsMapRef.current = {
          ...threadsMapRef.current,
          [threadId]: updatedDraft,
        };
        setThreadsMap((prev) => ({ ...prev, [threadId]: updatedDraft }));
      }
      setEditingTitleId(null);
      return;
    }
    try {
      const updated = agentId
        ? await invokeCommand<ExtendedChatThread>('rename_agent_chat_thread', {
            agentId,
            threadId,
            title: finalTitle,
          })
        : await invokeCommand<ExtendedChatThread>('rename_chat_thread', {
            threadId,
            title: finalTitle,
          });
      if (!isMountedRef.current) return;
      const summaryUpdated = toThreadSummary(updated);
      setThreadsMap((prev) => ({
        ...prev,
        [threadId]: mergeThreadMetadataUpdate(prev[threadId], updated),
      }));
      setKnownThreadsList((prev) => prev.map((t) => (t.id === threadId ? summaryUpdated : t)));
      setEditingTitleId(null);
      notifyThreadsChanged();
    } catch (err) {
      console.error('[ChatView] rename_chat_thread failed:', err);
    } finally {
      if (isMountedRef.current) setEditingTitleId(null);
    }
  };

  const handleRegenerateThreadTitle = async (threadId: string) => {
    if (!threadId || isEphemeralDraftId(threadId)) return;
    setRegeneratingThreadIds((prev) => {
      if (prev.has(threadId)) return prev;
      const next = new Set(prev);
      next.add(threadId);
      return next;
    });
    try {
      const updated = await regenerateChatThreadTitle(threadId, agentId ?? null);
      if (!isMountedRef.current) return;
      if (updated?.titleOrigin === 'generated') {
        toast.info('Title updated using local fallback');
      }
      if (updated) {
        const summaryUpdated = toThreadSummary(updated);
        setThreadsMap((prev) => ({
          ...prev,
          [threadId]: mergeThreadMetadataUpdate(prev[threadId], updated),
        }));
        setKnownThreadsList((prev) => prev.map((t) => (t.id === threadId ? summaryUpdated : t)));
        markRecentlyUpdatedTitle(threadId);
        notifyThreadsChanged();
      }
    } catch (err) {
      console.error('[ChatView] regenerate_chat_thread_title failed:', err);
    } finally {
      if (isMountedRef.current) {
        setRegeneratingThreadIds((prev) => {
          if (!prev.has(threadId)) return prev;
          const next = new Set(prev);
          next.delete(threadId);
          return next;
        });
      }
    }
  };

  return {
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
  };
}
