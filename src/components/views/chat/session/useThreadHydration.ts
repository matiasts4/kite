import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from 'react';
import { buildEphemeralDraftThread, isEphemeralDraftId } from '../ephemeralDraft';
import { initEmbeddedChatView, useHealMissingGridThreads } from './embeddedHydration';
import {
  createDraftConfig,
  type ChatDraftConfig,
} from '../hooks/useChatDraftConfig';
import {
  hydrateInitialChatState,
  loadChatSummariesWithFallback,
  loadSavedGrid,
  loadThreadWithFallback,
  pickPreferredAgentThread,
  readCachedThread,
  sortAgentSummariesByTabOrder,
  threadMatchesAgentScope,
  toThreadSummary,
  writeLastSelectedAgentThread,
  type SavedGridState,
} from '../hooks/useChatGridPersistence';
import type { InFlightSendEntry } from '../hooks/useChatTurnActions';
import type { ChatProvider, ExtendedChatThread, LiveChatRun, QueuedRunItem } from '../types';
import {
  buildTreeFromThreadIds,
  createThreadLeaf,
  findLeafById,
  findLeafByThreadId,
  getAllThreadLeaves,
  getThreadIdsInTree,
  replaceLeafThread,
  validateAndPruneTree,
  type ThreadSplitNode,
} from '../threadSplitTree';
import {
  MAX_HYDRATED_THREADS_IN_MEMORY,
  areStringArraysEqual,
  areThreadSnapshotsEquivalent,
  emitMarkThreadRead,
  emitSessionThreadTouched,
  evictExcessHydratedThreads,
  mergeFullHydratedThread,
  mergeHydratingThreadSnapshot,
  resolveLoadTailOptions,
} from './threadCache';
import {
  DEFAULT_TAIL_LIMIT,
  loadThreadDeduplicated,
  readPrefetchedThread,
} from './threadPrefetch';

export interface UseThreadHydrationParams {
  agentId: string | null | undefined;
  workspaceId: string | null;
  initialThreadId: string | null | undefined;
  agents: any[] | undefined;
  embedded: boolean;
  defaultProvider: ChatProvider;
  maximizedLeafId: string | null;
  skipInitialSpinnerRef: MutableRefObject<boolean>;
  isMountedRef: MutableRefObject<boolean>;
  threadsMap?: Record<string, ExtendedChatThread>;
  threadsMapRef: MutableRefObject<Record<string, ExtendedChatThread>>;
  setThreadsMap: Dispatch<SetStateAction<Record<string, ExtendedChatThread>>>;
  knownThreadsListRef: MutableRefObject<ExtendedChatThread[]>;
  setKnownThreadsList: Dispatch<SetStateAction<ExtendedChatThread[]>>;
  gridThreadIds: string[];
  gridThreadIdsRef: MutableRefObject<string[]>;
  setGridThreadIds: Dispatch<SetStateAction<string[]>>;
  focusedThreadIdRef: MutableRefObject<string | null>;
  setFocusedThreadId: Dispatch<SetStateAction<string | null>>;
  splitTreeRef: MutableRefObject<ThreadSplitNode | null>;
  commitSplitState: (
    nextTree: ThreadSplitNode | null,
    nextFocusedLeafId: string | null,
    options?: { clearMaximize?: boolean; persist?: boolean }
  ) => void;
  persistGrid: (nextTreeOrIds: ThreadSplitNode | string[] | null, nextFocused: string | null) => Promise<void>;
  persistAgentTabOrder: (orderedIds: string[]) => Promise<void>;
  setIsLoadingInitial: (next: boolean) => void;
  setSwitchRejectedSeq: Dispatch<SetStateAction<number>>;
  setDraftConfig: Dispatch<SetStateAction<ChatDraftConfig>>;
  setShowHistoryPopover: Dispatch<SetStateAction<boolean>>;
  threadWithResolvedBinding: (thread: ExtendedChatThread) => ExtendedChatThread;
  hydratedLruRef: MutableRefObject<string[]>;
  touchHydratedLru: (threadId: string | null | undefined) => void;
  getProtectedThreadIds: (extraId?: string | null) => string[];
  inFlightSendsRef: MutableRefObject<Map<string, InFlightSendEntry>>;
  sendSeqRef: MutableRefObject<Record<string, number>>;
  activePollThreadsRef: MutableRefObject<Map<string, string>>;
  activePollRunsRef: MutableRefObject<Set<string>>;
  configUpdateSeqRef: MutableRefObject<Record<string, number>>;
  pendingQueuedRunsRef: MutableRefObject<Record<string, QueuedRunItem[] | undefined>>;
  isRunningRef: MutableRefObject<Record<string, boolean>>;
  setIsRunning: Dispatch<SetStateAction<Record<string, boolean>>>;
  liveRuns: LiveChatRun[];
  hasCheckedLiveRuns: boolean;
  attachPollRun: (
    threadId: string,
    runId: string,
    nextSequence?: number,
    preserveExisting?: boolean
  ) => void;
  checkLiveRuns: () => Promise<void>;
  checkLiveRunsRef: MutableRefObject<() => Promise<void>>;
  fetchDynamicModels: (provider: ChatProvider, force?: boolean) => Promise<void>;
  notifyThreadsChanged: () => void;
  switchRequestSeqRef: MutableRefObject<number>;
  activeSwitchTargetRef: MutableRefObject<string | null>;
  reconcileThreadRef: MutableRefObject<(threadId: string) => Promise<void>>;
}

export function useThreadHydration({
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
}: UseThreadHydrationParams) {
  const prevAgentIdRef = useRef(agentId);
  const prevWorkspaceIdRef = useRef(workspaceId);
  const prevLiveThreadIdsRef = useRef<Set<string>>(new Set());
  const reconciledStaleThreadsRef = useRef<Set<string>>(new Set());
  const hasInitializedRef = useRef(false);
  const initialThreadIdRef = useRef(initialThreadId);
  initialThreadIdRef.current = initialThreadId;

  const applySwitchedThread = (
    threadId: string,
    rawThread: ExtendedChatThread,
    {
      updateLayout,
      persistLayout,
    }: { updateLayout: boolean; persistLayout: boolean }
  ) => {
    if (!threadMatchesAgentScope(rawThread, agentId)) {
      return;
    }
    const boundBase = threadWithResolvedBinding(rawThread);
    const inFlightQueue = pendingQueuedRunsRef.current[threadId];
    const boundThread =
      inFlightQueue !== undefined
        ? { ...boundBase, queuedRuns: inFlightQueue }
        : boundBase;
    const hasActivePoller = activePollThreadsRef.current.has(threadId);
    const inFlightSend = inFlightSendsRef.current.get(threadId);
    setThreadsMap((prev) => {
      const existing = prev[threadId];
      if (existing?.isHydratingTail && !boundThread.isHydratingTail) {
        const merged = mergeHydratingThreadSnapshot(existing, boundThread, {
          preserveInFlightRunning: Boolean(inFlightSend && existing.status === 'running'),
          preserveQueue: inFlightQueue === undefined,
        });
        touchHydratedLru(threadId);
        const { [threadId]: _reordered, ...rest } = prev;
        return evictExcessHydratedThreads(
          { ...rest, [threadId]: merged },
          getProtectedThreadIds(threadId),
          hydratedLruRef.current,
          MAX_HYDRATED_THREADS_IN_MEMORY
        );
      }
      if (
        inFlightSend &&
        existing &&
        (!boundThread.items?.some((item) => item.id === inFlightSend.userItemId) ||
          (existing.status === 'running' && boundThread.status !== 'running'))
      ) {
        return prev;
      }
      if (
        hasActivePoller &&
        boundThread.status === 'running' &&
        existing &&
        (existing.items?.length ?? 0) > (boundThread.items?.length ?? 0)
      ) {
        return prev;
      }
      const merged =
        inFlightQueue === undefined &&
        existing?.queuedRuns &&
        existing.queuedRuns.length > 0 &&
        (boundThread.queuedRuns?.length ?? 0) === 0
          ? { ...boundThread, queuedRuns: existing.queuedRuns }
          : boundThread;
      if (areThreadSnapshotsEquivalent(existing, merged)) {
        return prev;
      }
      touchHydratedLru(threadId);
      const { [threadId]: _reordered, ...rest } = prev;
      const updated = { ...rest, [threadId]: merged };
      return evictExcessHydratedThreads(
        updated,
        getProtectedThreadIds(threadId),
        hydratedLruRef.current,
        MAX_HYDRATED_THREADS_IN_MEMORY
      );
    });
    if (!isEphemeralDraftId(threadId)) {
      const summaryThread = toThreadSummary(boundThread);
      setKnownThreadsList((prev) => {
        const existing = prev.find((t) => t.id === threadId);
        if (existing && areThreadSnapshotsEquivalent(existing, summaryThread)) {
          return prev;
        }
        return existing
          ? prev.map((t) => (t.id === threadId ? summaryThread : t))
          : [summaryThread, ...prev];
      });
    }
    if (updateLayout) {
      if (agentId) {
        const currentGrid = gridThreadIdsRef.current;
        const nextGrid = currentGrid.includes(threadId) ? currentGrid : [threadId];
        if (!currentGrid.includes(threadId)) {
          gridThreadIdsRef.current = nextGrid;
          setGridThreadIds(nextGrid);
        }
        focusedThreadIdRef.current = threadId;
        setFocusedThreadId(threadId);
        if (persistLayout) {
          void persistGrid(nextGrid, threadId);
        }
      } else {
        const currentTree = splitTreeRef.current;
        const existingLeaf = findLeafByThreadId(currentTree, threadId);
        if (existingLeaf) {
          focusedThreadIdRef.current = threadId;
          commitSplitState(currentTree, existingLeaf.id, {
            clearMaximize: Boolean(maximizedLeafId && maximizedLeafId !== existingLeaf.id),
            persist: persistLayout,
          });
          gridThreadIdsRef.current = getThreadIdsInTree(currentTree);
        } else {
          const leaves = getAllThreadLeaves(currentTree);
          const targetLeafId = focusedLeafIdRef_fromTree(currentTree, leaves);
          const nextTree =
            currentTree && targetLeafId && (leaves.length > 1 || leaves[0]?.threadId === null)
              ? replaceLeafThread(currentTree, targetLeafId, threadId)
              : createThreadLeaf(threadId);
          const nextLeafId =
            currentTree && targetLeafId && (leaves.length > 1 || leaves[0]?.threadId === null)
              ? targetLeafId
              : nextTree.id;
          gridThreadIdsRef.current = getThreadIdsInTree(nextTree);
          focusedThreadIdRef.current = threadId;
          commitSplitState(nextTree, nextLeafId, {
            clearMaximize: false,
            persist: persistLayout,
          });
        }
      }
    }
    setIsLoadingInitial(false);
  };

  function focusedLeafIdRef_fromTree(
    currentTree: ThreadSplitNode | null,
    leaves: ReturnType<typeof getAllThreadLeaves>
  ): string | null {
    const currentFocused = focusedThreadIdRef.current;
    if (currentFocused && currentTree) {
      const byThread = findLeafByThreadId(currentTree, currentFocused);
      if (byThread) return byThread.id;
    }
    return leaves[0]?.id ?? null;
  }

  const ensureThreadLoaded = useCallback(
    async (threadId: string) => {
      if (!threadId || isEphemeralDraftId(threadId)) return;
      const rawCached = threadsMapRef.current[threadId] ?? readCachedThread(threadId);
      const cached = threadMatchesAgentScope(rawCached, agentId) ? rawCached : null;
      if (cached && cached.id && !threadsMapRef.current[threadId]) {
        applySwitchedThread(threadId, cached, {
          updateLayout: false,
          persistLayout: false,
        });
      }
      if (inFlightSendsRef.current.has(threadId)) return;
      const sendSeqAtStart = sendSeqRef.current[threadId] ?? 0;
      try {
        const fresh = await loadThreadWithFallback(
          threadId,
          agentId,
          resolveLoadTailOptions(threadsMapRef.current[threadId], DEFAULT_TAIL_LIMIT)
        );
        if (
          !isMountedRef.current ||
          inFlightSendsRef.current.has(threadId) ||
          (sendSeqRef.current[threadId] ?? 0) !== sendSeqAtStart
        ) {
          return;
        }
        if (fresh && fresh.id && threadMatchesAgentScope(fresh, agentId)) {
          applySwitchedThread(threadId, fresh, {
            updateLayout: false,
            persistLayout: false,
          });
        }
      } catch (err) {
        console.warn('[ChatView] ensureThreadLoaded notice:', err);
      }
    },
    [agentId]
  );

  const switchToThread = async (
    threadId: string,
    options?: { userInitiated?: boolean }
  ) => {
    const rawCached = isEphemeralDraftId(threadId)
      ? null
      : (threadsMapRef.current[threadId] ??
        readPrefetchedThread(threadId) ??
        readCachedThread(threadId));
    const cached = threadMatchesAgentScope(rawCached, agentId) ? rawCached : null;
    const knownSummary = knownThreadsListRef.current.find((entry) => entry.id === threadId);

    if (options?.userInitiated) {
      emitSessionThreadTouched(threadId);
      const alreadyRead =
        knownSummary?.unread === false && (cached ? cached.unread === false : true);
      if (!alreadyRead) {
        emitMarkThreadRead(threadId);
      }
      setKnownThreadsList((prev) =>
        prev.some((entry) => entry.id === threadId && entry.unread)
          ? prev.map((entry) =>
              entry.id === threadId
                ? { ...entry, unread: false, isSettled: true }
                : entry,
            )
          : prev,
      );
    }
    const requestSeq = ++switchRequestSeqRef.current;
    activeSwitchTargetRef.current = threadId;
    setShowHistoryPopover(false);

    if (agentId && options?.userInitiated && !isEphemeralDraftId(threadId)) {
      writeLastSelectedAgentThread(agentId, threadId);
    }

    if (isEphemeralDraftId(threadId)) {
      activeSwitchTargetRef.current = null;
      const existingDraft = threadsMapRef.current[threadId];
      if (existingDraft && threadMatchesAgentScope(existingDraft, agentId)) {
        applySwitchedThread(threadId, existingDraft, {
          updateLayout: true,
          persistLayout: false,
        });
        return;
      }
      // If an ephemeral draft tab was restored or discarded, materialize a clean
      // blank draft instead of silently leaving the previous thread on screen.
      const draftConfig = createDraftConfig(defaultProvider, null, null, agentId ? { workspaceId: workspaceId ?? null } : undefined);
      const freshDraft = threadWithResolvedBinding(
        buildEphemeralDraftThread({ id: threadId, agentId, workspaceId: workspaceId ?? null, draftConfig }),
      );
      threadsMapRef.current = { ...threadsMapRef.current, [threadId]: freshDraft };
      setThreadsMap((prev) => ({ ...prev, [threadId]: freshDraft }));
      applySwitchedThread(threadId, freshDraft, { updateLayout: true, persistLayout: false });
      return;
    }

    const hasImmediateSnapshot = Boolean(cached && cached.id && !cached.isHydratingTail);
    let hasFrame0Layout = Boolean(cached && cached.id);
    if (cached && cached.id) {
      const resolvedCached =
        options?.userInitiated && cached.unread
          ? { ...cached, unread: false, isSettled: true }
          : cached;
      applySwitchedThread(threadId, resolvedCached, {
        updateLayout: true,
        persistLayout: !agentId,
      });
    } else if (knownSummary && threadMatchesAgentScope(knownSummary, agentId)) {
      hasFrame0Layout = true;
      const optimisticShell: ExtendedChatThread = {
        ...knownSummary,
        mode: knownSummary.mode ?? 'acceptEdits',
        items: [],
        isHydratingTail: true,
        ...(options?.userInitiated && knownSummary.unread
          ? { unread: false, isSettled: true }
          : {}),
      };
      applySwitchedThread(threadId, optimisticShell, {
        updateLayout: true,
        persistLayout: !agentId,
      });
    }

    const sendSeqAtStart = sendSeqRef.current[threadId] ?? 0;
    const rejectSwitch = () => {
      if (hasFrame0Layout) {
        setThreadsMap((prev) =>
          prev[threadId]?.isHydratingTail ? { ...prev, [threadId]: { ...prev[threadId], isHydratingTail: false } } : prev
        );
      }
      activeSwitchTargetRef.current = null;
      setSwitchRejectedSeq((n) => n + 1);
    };
    try {
      const fresh = await loadThreadDeduplicated(threadId, agentId, {
        tailLimit: DEFAULT_TAIL_LIMIT,
      });
      if (!isMountedRef.current || switchRequestSeqRef.current !== requestSeq) {
        return;
      }
      const currentThread = threadsMapRef.current[threadId];
      const sendChanged = inFlightSendsRef.current.has(threadId) || (sendSeqRef.current[threadId] ?? 0) !== sendSeqAtStart;
      if (sendChanged && (hasImmediateSnapshot || (currentThread && !currentThread.isHydratingTail))) return;
      if (fresh && fresh.id && threadMatchesAgentScope(fresh, agentId)) {
        const resolvedFresh: ExtendedChatThread =
          options?.userInitiated && fresh.unread
            ? { ...fresh, unread: false, isSettled: true, isHydratingTail: false }
            : { ...fresh, isHydratingTail: false };
        applySwitchedThread(threadId, resolvedFresh, {
          updateLayout: !hasFrame0Layout,
          persistLayout: !agentId && !hasFrame0Layout,
        });
        if (resolvedFresh.status === 'running' && !activePollThreadsRef.current.has(threadId)) {
          void checkLiveRunsRef.current();
        }
      } else if (!hasImmediateSnapshot && switchRequestSeqRef.current === requestSeq) {
        rejectSwitch();
      }
    } catch (err) {
      console.error('[ChatView] Failed to load chat thread:', err);
      if (isMountedRef.current && !hasImmediateSnapshot && switchRequestSeqRef.current === requestSeq) {
        rejectSwitch();
      }
    } finally {
      if (switchRequestSeqRef.current === requestSeq) {
        activeSwitchTargetRef.current = null;
      }
    }
  };

  const ensureFullThreadHydrated = useCallback(
    async (threadId: string) => {
      const current = threadsMapRef.current[threadId];
      if (!current || !current.hasEarlierItems || isEphemeralDraftId(threadId)) {
        return;
      }
      try {
        const full = await loadThreadDeduplicated(threadId, agentId);
        if (!isMountedRef.current || !full || !full.id || !threadMatchesAgentScope(full, agentId)) {
          return;
        }
        const boundFull = threadWithResolvedBinding(full);
        const inFlightQueue = pendingQueuedRunsRef.current[threadId];
        const fullWithQueue =
          inFlightQueue !== undefined ? { ...boundFull, queuedRuns: inFlightQueue } : boundFull;
        const hasLiveTail =
          activePollThreadsRef.current.has(threadId) || inFlightSendsRef.current.has(threadId);
        setThreadsMap((prev) => {
          const latest = prev[threadId];
          if (!latest) return prev;
          const merged = mergeFullHydratedThread(latest, fullWithQueue, {
            preserveLiveTail: hasLiveTail || latest.status === 'running',
          });
          touchHydratedLru(threadId);
          return { ...prev, [threadId]: merged };
        });
      } catch (err) {
        console.warn('[ChatView] ensureFullThreadHydrated notice:', err);
      }
    },
    [agentId]
  );

  const loadEarlierItems = ensureFullThreadHydrated;

  const reconcileThread = useCallback(
    async (threadId: string) => {
      if (!threadId || isEphemeralDraftId(threadId) || inFlightSendsRef.current.has(threadId)) return;
      try {
        const configSeqAtStart = configUpdateSeqRef.current[threadId] ?? 0;
        const sendSeqAtStart = sendSeqRef.current[threadId] ?? 0;
        const fresh = await loadThreadWithFallback(
          threadId,
          agentId,
          resolveLoadTailOptions(threadsMapRef.current[threadId], DEFAULT_TAIL_LIMIT)
        );
        if (
          !isMountedRef.current ||
          !fresh ||
          !fresh.id ||
          !threadMatchesAgentScope(fresh, agentId) ||
          (configUpdateSeqRef.current[threadId] ?? 0) !== configSeqAtStart ||
          inFlightSendsRef.current.has(threadId) ||
          (sendSeqRef.current[threadId] ?? 0) !== sendSeqAtStart
        ) {
          return;
        }
        const boundBase = threadWithResolvedBinding(fresh);
        const inFlightQueue = pendingQueuedRunsRef.current[threadId];
        const bound =
          inFlightQueue !== undefined
            ? { ...boundBase, queuedRuns: inFlightQueue }
            : boundBase;
        const hasActivePoller = activePollThreadsRef.current.has(threadId);
        const shouldSkipRunningSnapshot = (
          existing: ExtendedChatThread | undefined
        ): boolean =>
          Boolean(
            inFlightSendsRef.current.has(threadId) ||
              (bound.status === 'running' &&
                existing &&
                ((!hasActivePoller && existing.status !== 'running') ||
                  (existing.status === 'running' &&
                    (existing.items?.length ?? 0) > (bound.items?.length ?? 0))))
          );
        const existingThread = threadsMapRef.current[threadId];
        const skipRunningRegression = shouldSkipRunningSnapshot(existingThread);
        const threadChanged =
          !skipRunningRegression && !areThreadSnapshotsEquivalent(existingThread, bound);

        setThreadsMap((prev) => {
          const existing = prev[threadId];
          if (shouldSkipRunningSnapshot(existing)) {
            return prev;
          }
          if (areThreadSnapshotsEquivalent(existing, bound)) {
            return prev;
          }
          touchHydratedLru(threadId);
          const { [threadId]: _reordered, ...rest } = prev;
          const updated = { ...rest, [threadId]: bound };
          return evictExcessHydratedThreads(
            updated,
            getProtectedThreadIds(threadId),
            hydratedLruRef.current,
            MAX_HYDRATED_THREADS_IN_MEMORY
          );
        });
        const summaryBound = toThreadSummary(bound);
        const existingSummary = knownThreadsListRef.current.find((t) => t.id === threadId);
        const summaryChanged =
          !existingSummary ||
          !areThreadSnapshotsEquivalent(toThreadSummary(existingSummary), summaryBound);
        setKnownThreadsList((prev) => {
          const existing = prev.find((t) => t.id === threadId);
          if (existing && areThreadSnapshotsEquivalent(toThreadSummary(existing), summaryBound)) {
            return prev;
          }
          return existing
            ? prev.map((t) => (t.id === threadId ? summaryBound : t))
            : [summaryBound, ...prev];
        });
        const runningCleared =
          bound.status !== 'running' &&
          !inFlightSendsRef.current.has(threadId) &&
          Boolean(isRunningRef.current[threadId]);
        if (bound.status !== 'running' && !inFlightSendsRef.current.has(threadId)) {
          setIsRunning((prev) => (prev[threadId] ? { ...prev, [threadId]: false } : prev));
        }
        if (threadChanged || summaryChanged || runningCleared) {
          notifyThreadsChanged();
        }
      } catch (err) {
        console.warn('[ChatView] reconcileThread failed:', err);
      }
    },
    [agentId]
  );
  reconcileThreadRef.current = reconcileThread;

  useEffect(() => {
    if (!hasCheckedLiveRuns) return;
    const nextLiveIds = new Set(liveRuns.map((r) => r.threadId));

    for (const run of liveRuns) {
      const tid = run.threadId;
      reconciledStaleThreadsRef.current.delete(tid);
      if (inFlightSendsRef.current.has(tid)) continue;
      const isVisibleOrLoaded =
        gridThreadIdsRef.current.includes(tid) || Boolean(threadsMapRef.current[tid]);
      if (isVisibleOrLoaded && run.runId && !activePollRunsRef.current.has(run.runId)) {
        attachPollRun(tid, run.runId, run.nextSequence ?? 0, true);
        void reconcileThread(tid);
      }
    }

    for (const prevTid of prevLiveThreadIdsRef.current) {
      if (nextLiveIds.has(prevTid) || inFlightSendsRef.current.has(prevTid)) continue;
      const t = threadsMapRef.current[prevTid];
      if (!t) continue;
      const hasInFlightItem = (t.items ?? []).some(
        (it) =>
          Boolean(it.streaming) ||
          ['running', 'inProgress', 'pending', 'in_progress', 'started'].includes(
            String(it.status ?? '')
          )
      );
      if (t.status === 'running' || hasInFlightItem) {
        void reconcileThread(prevTid);
      }
    }

    for (const tid of gridThreadIdsRef.current) {
      const t = threadsMapRef.current[tid];
      if (
        t &&
        t.status === 'running' &&
        !nextLiveIds.has(tid) &&
        !activePollThreadsRef.current.has(tid) &&
        !inFlightSendsRef.current.has(tid) &&
        !reconciledStaleThreadsRef.current.has(tid)
      ) {
        reconciledStaleThreadsRef.current.add(tid);
        void reconcileThread(tid);
      }
    }

    prevLiveThreadIdsRef.current = nextLiveIds;
  }, [liveRuns, hasCheckedLiveRuns, gridThreadIds]);

  const syncFocusedThreadToApp = useCallback(
    (nextThreadId: string | null, options?: { passive?: boolean }) => {
      if (agentId || embedded || !nextThreadId) return;
      focusedThreadIdRef.current = nextThreadId;
      if (nextThreadId === initialThreadIdRef.current) return;
      window.dispatchEvent(
        new CustomEvent('kite:select-thread', {
          detail: {
            threadId: nextThreadId,
            mode: 'chat',
            ...(options?.passive ? { passive: true } : {}),
          },
        })
      );
    },
    [agentId, embedded]
  );

  const initChatView = async () => {
    const requestSeq = ++switchRequestSeqRef.current;
    const hydratedOnMount = skipInitialSpinnerRef.current;
    skipInitialSpinnerRef.current = false;
    if (!hydratedOnMount && gridThreadIdsRef.current.length === 0) {
      setIsLoadingInitial(true);
    }
    void fetchDynamicModels(defaultProvider, false);
    void checkLiveRuns();

    if (embedded && !agentId) {
      await initEmbeddedChatView({ targetTid: initialThreadIdRef.current, agentId, workspaceId, defaultProvider, requestSeq, switchRequestSeqRef, isMountedRef, gridThreadIdsRef, threadsMapRef, setThreadsMap, setKnownThreadsList, setIsLoadingInitial, threadWithResolvedBinding, applySwitchedThread, loadSummaries: loadChatSummariesWithFallback });
      return;
    }

    try {
      const [initialSummaries, savedGrid]: [ExtendedChatThread[], SavedGridState | null] = agentId
        ? [await loadChatSummariesWithFallback(agentId), null]
        : await Promise.all([loadChatSummariesWithFallback(agentId), loadSavedGrid(initialThreadIdRef.current)]);
      if (!isMountedRef.current) return;
      if (switchRequestSeqRef.current !== requestSeq) { setIsLoadingInitial(false); return; }

      let summaries = initialSummaries;
      setKnownThreadsList(summaries);

      if (agentId) {
        if (summaries.length > 0) {
          const ordered = sortAgentSummariesByTabOrder(summaries);
          summaries = ordered;
          void persistAgentTabOrder(ordered.map((thread) => thread.id).filter(Boolean));
          const preferred = pickPreferredAgentThread(ordered, agentId, initialThreadIdRef.current);
          if (preferred?.id) {
            const thread = await loadThreadWithFallback(preferred.id, agentId, { tailLimit: DEFAULT_TAIL_LIMIT });
            if (!isMountedRef.current || switchRequestSeqRef.current !== requestSeq) return;
            if (thread?.id) {
              const wasUnread = Boolean(thread.unread || preferred.unread);
              const resolvedThread = wasUnread
                ? { ...thread, unread: false, isSettled: true }
                : thread;
              const boundThread = threadWithResolvedBinding(resolvedThread);
              if (wasUnread) {
                emitMarkThreadRead(thread.id);
                setKnownThreadsList((prev) =>
                  prev.some((entry) => entry.id === thread.id && entry.unread)
                    ? prev.map((entry) =>
                        entry.id === thread.id
                          ? { ...entry, unread: false, isSettled: true }
                          : entry,
                      )
                    : prev,
                );
              }
              setThreadsMap((prev) => {
                touchHydratedLru(thread.id);
                const { [thread.id]: _reordered, ...rest } = prev;
                const updated = { ...rest, [thread.id]: boundThread };
                return evictExcessHydratedThreads(
                  updated,
                  getProtectedThreadIds(thread.id),
                  hydratedLruRef.current,
                  MAX_HYDRATED_THREADS_IN_MEMORY
                );
              });
              const agentLeaf = createThreadLeaf(thread.id, thread.id);
              gridThreadIdsRef.current = [thread.id];
              focusedThreadIdRef.current = thread.id;
              commitSplitState(agentLeaf, agentLeaf.id, { clearMaximize: true, persist: false });
              setIsLoadingInitial(false);
              return;
            }
          }
        }
        if (isMountedRef.current && switchRequestSeqRef.current === requestSeq) {
          gridThreadIdsRef.current = [];
          focusedThreadIdRef.current = null;
          commitSplitState(null, null, { clearMaximize: true, persist: false });
          setIsLoadingInitial(false);
        }
        return;
      }

      const loadedIds = savedGrid?.threadIds ?? [];
      const focused = savedGrid?.focusedThreadId ?? null;

      if (loadedIds.length > 0) {
        const loadedEntries = await Promise.all(
          loadedIds.map(async (tid) => {
            const t = await loadThreadWithFallback(tid, agentId, { tailLimit: DEFAULT_TAIL_LIMIT });
            if (t && t.id) return [tid, threadWithResolvedBinding(t)] as const;
            return null;
          })
        );

        const loadedMap: Record<string, ExtendedChatThread> = {};
        for (const entry of loadedEntries) {
          if (entry) {
            loadedMap[entry[0]] = entry[1];
          }
        }

        const validSet = new Set(Object.keys(loadedMap));
        const validIds = loadedIds.filter((id) => validSet.has(id));
        if (!isMountedRef.current) return;
        if (switchRequestSeqRef.current !== requestSeq) {
          setIsLoadingInitial(false);
          return;
        }
        const prunedRoot =
          savedGrid?.root
            ? validateAndPruneTree(savedGrid.root, { stripPickers: true, allowedThreadIds: validSet })
            : buildTreeFromThreadIds(validIds);
        const resolvedIds = getThreadIdsInTree(prunedRoot);
        const preferredLeaf =
          (savedGrid?.focusedLeafId ? findLeafById(prunedRoot, savedGrid.focusedLeafId) : null) ??
          (focused ? findLeafByThreadId(prunedRoot, focused) : null) ??
          getAllThreadLeaves(prunedRoot)[0] ??
          null;
        const nextFocused = preferredLeaf?.threadId ?? resolvedIds[0] ?? null;
        const protectedIds = new Set<string>([
          ...getProtectedThreadIds(),
          ...resolvedIds,
          ...(nextFocused ? [nextFocused] : []),
        ]);
        setThreadsMap((prev) => {
          let changed = false;
          const next = { ...prev };
          for (const [id, loadedThread] of Object.entries(loadedMap)) {
            if (
              (configUpdateSeqRef.current[id] ?? 0) > 0 ||
              (sendSeqRef.current[id] ?? 0) > 0 ||
              inFlightSendsRef.current.has(id)
            ) {
              continue;
            }
            if (!areThreadSnapshotsEquivalent(prev[id], loadedThread)) {
              delete next[id];
              next[id] = loadedThread;
              changed = true;
            }
          }
          if (!changed) {
            return Object.keys(prev).length > MAX_HYDRATED_THREADS_IN_MEMORY
              ? evictExcessHydratedThreads(
                  prev,
                  protectedIds,
                  hydratedLruRef.current,
                  MAX_HYDRATED_THREADS_IN_MEMORY
                )
              : prev;
          }
          for (const id of Object.keys(loadedMap)) {
            touchHydratedLru(id);
          }
          return evictExcessHydratedThreads(
            next,
            getProtectedThreadIds(),
            hydratedLruRef.current,
            MAX_HYDRATED_THREADS_IN_MEMORY
          );
        });
        if (resolvedIds.length > 0 && prunedRoot) {
          const sameIds = areStringArraysEqual(gridThreadIdsRef.current, resolvedIds);
          const sameFocus = focusedThreadIdRef.current === nextFocused;
          const sameTree =
            Boolean(splitTreeRef.current) &&
            JSON.stringify(splitTreeRef.current) === JSON.stringify(prunedRoot);
          if (!sameIds || !sameFocus || !sameTree) {
            gridThreadIdsRef.current = resolvedIds;
            focusedThreadIdRef.current = nextFocused;
            commitSplitState(prunedRoot, preferredLeaf?.id ?? null, { persist: false });
          }
          setIsLoadingInitial(false);
          return;
        }
      }

      if (isMountedRef.current && switchRequestSeqRef.current === requestSeq) {
        gridThreadIdsRef.current = [];
        focusedThreadIdRef.current = null;
        commitSplitState(null, null, { clearMaximize: true, persist: false });
        setIsLoadingInitial(false);
      }
    } catch (e) {
      console.error('[ChatView] Failed to initialize chat view:', e);
      if (isMountedRef.current) {
        if (!hydratedOnMount && switchRequestSeqRef.current === requestSeq) {
          gridThreadIdsRef.current = [];
          focusedThreadIdRef.current = null;
          commitSplitState(null, null, { clearMaximize: true, persist: false });
        }
        setIsLoadingInitial(false);
      }
    }
  };

  // Initial load reconciles once with the backend (or when switching agents).
  // Use layout timing so switching modes/threads hydrates cached state before first paint.
  useLayoutEffect(() => {
    const agentChanged = prevAgentIdRef.current !== agentId;
    const workspaceChanged = prevWorkspaceIdRef.current !== workspaceId;
    if (!hasInitializedRef.current || agentChanged) {
      hasInitializedRef.current = true;
      prevAgentIdRef.current = agentId;
      prevWorkspaceIdRef.current = workspaceId;
      if (agentChanged) {
        const nextAgent = agents?.find((a) => a.id === agentId) ?? null;
        setDraftConfig(
          createDraftConfig(
            defaultProvider,
            nextAgent?.defaultModel || null,
            null,
            nextAgent
              ? { ...nextAgent, workspaceId: agentId ? (workspaceId ?? null) : undefined }
              : agentId
                ? { workspaceId: workspaceId ?? null }
                : undefined
          )
        );
        const nextHydration = hydrateInitialChatState(agentId, initialThreadId);
        skipInitialSpinnerRef.current = nextHydration.hydrated;
        setKnownThreadsList(nextHydration.summaries);
        setThreadsMap((prev) => {
          for (const id of Object.keys(nextHydration.threadsMap)) {
            touchHydratedLru(id);
          }
          const merged = { ...prev, ...nextHydration.threadsMap };
          return evictExcessHydratedThreads(
            merged,
            getProtectedThreadIds(),
            hydratedLruRef.current,
            MAX_HYDRATED_THREADS_IN_MEMORY
          );
        });
        gridThreadIdsRef.current = nextHydration.grid.threadIds;
        focusedThreadIdRef.current = nextHydration.grid.focusedThreadId;
        commitSplitState(
          nextHydration.grid.root ?? buildTreeFromThreadIds(nextHydration.grid.threadIds),
          nextHydration.grid.focusedLeafId ?? null,
          { clearMaximize: true, persist: false }
        );
        setIsLoadingInitial(!nextHydration.hydrated);
      }
      activeSwitchTargetRef.current = null;
      void initChatView();
      return;
    }

    if (workspaceChanged) {
      prevWorkspaceIdRef.current = workspaceId;
      if (agentId) {
        const nextWs = workspaceId ?? null;
        setDraftConfig((prev) => ({ ...prev, workspaceId: nextWs }));
        const focusedId = focusedThreadIdRef.current;
        const focusedDraft = focusedId ? threadsMapRef.current[focusedId] : null;
        if (
          focusedDraft &&
          isEphemeralDraftId(focusedDraft.id) &&
          (focusedDraft.items ?? []).length === 0 &&
          (focusedDraft.workspaceId ?? null) !== nextWs
        ) {
          const updatedDraft = threadWithResolvedBinding({
            ...focusedDraft,
            workspaceId: nextWs,
          });
          threadsMapRef.current = {
            ...threadsMapRef.current,
            [updatedDraft.id]: updatedDraft,
          };
          setThreadsMap((prev) => ({ ...prev, [updatedDraft.id]: updatedDraft }));
        }
      }
    }

    if (!initialThreadId) {
      if (activeSwitchTargetRef.current) {
        ++switchRequestSeqRef.current;
        activeSwitchTargetRef.current = null;
      }
      return;
    }
    if (activeSwitchTargetRef.current === initialThreadId) {
      return;
    }
    if (
      focusedThreadIdRef.current === initialThreadId &&
      Boolean(threadsMapRef.current[initialThreadId]) &&
      gridThreadIdsRef.current.includes(initialThreadId)
    ) {
      if (activeSwitchTargetRef.current) {
        ++switchRequestSeqRef.current;
        activeSwitchTargetRef.current = null;
      }
      return;
    }
    void switchToThread(initialThreadId);
  }, [workspaceId, agentId, initialThreadId]);

  useHealMissingGridThreads({ enabledRef: hasInitializedRef, gridThreadIds, threadsMap, agentId, workspaceId, defaultProvider, activeSwitchTargetRef, threadsMapRef, setThreadsMap, setIsLoadingInitial, threadWithResolvedBinding, ensureThreadLoaded });

  return {
    applySwitchedThread,
    ensureThreadLoaded,
    switchToThread,
    loadEarlierItems,
    ensureFullThreadHydrated,
    reconcileThread,
    syncFocusedThreadToApp,
  };
}
