import { useState, useEffect, useLayoutEffect, useRef, useMemo, useCallback } from 'react';
import { getCurrentWebview } from '@tauri-apps/api/webview';
import {
  invokeCommand,
  isTauriEnvironment,
  regenerateChatThreadTitle,
  rewindThreadTranscript,
  type ChatThreadTitleUpdatedPayload,
} from '../../../lib/ipc';
import type { ProviderSlashCommand } from '../../../types';
import { toast } from '../../../lib/toast';
import { voiceSessionStore } from '../../../lib/operator/voice/voiceSessionStore';
import { rebindDockScopeState, resolveDockScopeKey } from '../../dock/dockScopeStore';
import type { ChatItem } from '../../../types';
import {
  THREAD_SPLIT_ACTION_EVENT,
  consumePendingThreadSplit,
  type ThreadSplitActionDetail,
} from '../../../lib/threadSplitNav';
import {
  ChatProvider,
  ChatMode,
  ChatAttachment,
  QueuedRunItem,
  ExtendedChatThread,
  OrchestratorSelection,
  engineToChatProvider,
} from './types';
import {
  buildTreeFromThreadIds,
  createThreadLeaf,
  findLeafById,
  findLeafByThreadId,
  getAllThreadLeaves,
  getThreadIdsInTree,
  replaceLeafThread,
  validateAndPruneTree,
} from './threadSplitTree';
import { expandCitations } from './citationChip';
import { expandMentions } from './mentionChip';
import { expandBrowserContext } from './browserContextChip';
import { mergeOrchestratorSelection, reconcileEffortForModel } from './driverDeclaration';
import { useChatAttachments } from './hooks/useChatAttachments';
import { useChatModels } from './hooks/useChatModels';
import { useChatAgents } from './hooks/useChatAgents';
import {
  applyDraftPatch,
  createDraftConfig,
  draftThreadRequest,
  type ChatConfigPatch,
  type ChatDraftConfig,
} from './hooks/useChatDraftConfig';
import { getSavedSelectedProvider, saveSelectedEffort } from './modelPersistence';
import {
  clearHeldThreadSelection,
  holdThreadSelection,
  registerNewThreadHandler,
} from '../../../lib/newThreadRequest';
import {
  buildEphemeralDraftThread,
  isDefaultDraftTitle,
  isEphemeralDraftId,
} from './ephemeralDraft';
import type { PlanActionPayload } from './ChatPlanPanel';
import {
  useChatConnectionBindings,
  readThreadSendBinding,
  withResolvedSendBindings,
} from './hooks/useChatConnectionBindings';
import {
  useChatGridPersistence,
  hydrateInitialChatState,
  loadChatSummariesWithFallback,
  loadSavedGrid,
  loadThreadWithFallback,
  pickPreferredAgentThread,
  readCachedThread,
  readLastSelectedAgentThread,
  sortAgentSummariesByTabOrder,
  threadMatchesAgentScope,
  toThreadSummary,
  writeLastSelectedAgentThread,
} from './hooks/useChatGridPersistence';
import {
  buildOptimisticUserTurnPayload,
  useChatTurnActions,
  type InFlightSendEntry,
} from './hooks/useChatTurnActions';
import { useSubagentEvents } from './hooks/useSubagentEvents';

export { readThreadSendBinding, withResolvedSendBindings };

export const MAX_HYDRATED_THREADS_IN_MEMORY = 8;

export function emitSessionThreadTouched(threadId: string | null | undefined): void {
  if (!threadId || isEphemeralDraftId(threadId) || typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent('kite:session-thread-touched', { detail: { threadId } })
  );
}

export function emitMarkThreadRead(threadId: string | null | undefined): void {
  if (!threadId || isEphemeralDraftId(threadId) || typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent('kite:mark-thread-read', { detail: { threadId } })
  );
}

/**
 * Bounded LRU dehydration for `threadsMap`.
 * Keeps protected threads (open in grid/focused/drafts), running/waiting threads,
 * and ephemeral drafts, while evicting oldest idle threads above `maxHydrated`.
 */
export function evictExcessHydratedThreads(
  map: Record<string, ExtendedChatThread>,
  protectedIds: Iterable<string>,
  lruOrder: readonly string[],
  maxHydrated: number = MAX_HYDRATED_THREADS_IN_MEMORY
): Record<string, ExtendedChatThread> {
  const keys = Object.keys(map);
  if (keys.length <= maxHydrated) return map;

  const keep = new Set<string>();
  for (const id of protectedIds) {
    if (id && map[id]) keep.add(id);
  }
  for (const [id, thread] of Object.entries(map)) {
    if (
      isEphemeralDraftId(id) ||
      thread?.status === 'running' ||
      thread?.status === 'waiting'
    ) {
      keep.add(id);
    }
  }

  const lruSet = new Set(lruOrder);
  const evictable: string[] = [];
  for (const id of keys) {
    if (!lruSet.has(id) && !keep.has(id)) {
      evictable.push(id);
    }
  }
  for (const id of lruOrder) {
    if (map[id] && !keep.has(id)) {
      evictable.push(id);
    }
  }

  const excess = keys.length - maxHydrated;
  if (excess <= 0 || evictable.length === 0) return map;

  const toDrop = new Set(evictable.slice(0, excess));
  if (toDrop.size === 0) return map;

  const next: Record<string, ExtendedChatThread> = {};
  for (const key of keys) {
    if (!toDrop.has(key)) {
      next[key] = map[key];
    }
  }
  return next;
}

function areStringArraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

/**
 * Structural check over the lifecycle fields that drive subagent cards. Step
 * transcripts are intentionally ignored: IPC snapshots omit them and live events
 * merge them in locally, so comparing `items` would always report a difference.
 */
export function areSubagentRunsEquivalent(
  current: ExtendedChatThread['subagentRuns'] | null,
  incoming: ExtendedChatThread['subagentRuns'] | null
): boolean {
  const a = current ?? [];
  const b = incoming ?? [];
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i];
    const y = b[i];
    if (
      x.subagentId !== y.subagentId ||
      x.status !== y.status ||
      x.stepCount !== y.stepCount ||
      x.updatedAtUnixMs !== y.updatedAtUnixMs ||
      x.latestActivity !== y.latestActivity ||
      (x.childThreadId ?? null) !== (y.childThreadId ?? null)
    ) {
      return false;
    }
  }
  return true;
}

function areOrchestratorSelectionsEqual(
  a: OrchestratorSelection | null | undefined,
  b: OrchestratorSelection | null | undefined
): boolean {
  const ap = a?.planner ?? null;
  const bp = b?.planner ?? null;
  const ae = a?.executor ?? null;
  const be = b?.executor ?? null;
  return (
    (ap?.modelId ?? null) === (bp?.modelId ?? null) &&
    (ap?.effort ?? null) === (bp?.effort ?? null) &&
    (ae?.modelId ?? null) === (be?.modelId ?? null) &&
    (ae?.effort ?? null) === (be?.effort ?? null)
  );
}

function areThreadSnapshotsEquivalent(
  current: ExtendedChatThread | undefined,
  incoming: ExtendedChatThread
): boolean {
  if (!current || current.id !== incoming.id) return false;
  if (
    current.status !== incoming.status ||
    current.title !== incoming.title ||
    current.model !== incoming.model ||
    current.mode !== incoming.mode ||
    current.effort !== incoming.effort ||
    !areOrchestratorSelectionsEqual(current.orchestrator, incoming.orchestrator) ||
    current.plan !== incoming.plan ||
    current.provider !== incoming.provider ||
    current.workspaceId !== incoming.workspaceId ||
    (current.connectionId ?? null) !== (incoming.connectionId ?? null) ||
    current.pinned !== incoming.pinned ||
    current.stoppedByBuilder !== incoming.stoppedByBuilder ||
    current.updatedAtUnixMs !== incoming.updatedAtUnixMs ||
    current.revision !== incoming.revision ||
    current.usage?.inputTokens !== incoming.usage?.inputTokens ||
    current.usage?.outputTokens !== incoming.usage?.outputTokens
  ) {
    return false;
  }
  if (
    current.pendingApproval ||
    incoming.pendingApproval ||
    current.pendingUserInput ||
    incoming.pendingUserInput ||
    current.turnFailure ||
    incoming.turnFailure ||
    current.swarmState ||
    incoming.swarmState ||
    current.quotaHandoffOffer ||
    incoming.quotaHandoffOffer ||
    current.reflectionCandidate ||
    incoming.reflectionCandidate ||
    (current.queuedRuns?.length ?? 0) > 0 ||
    (incoming.queuedRuns?.length ?? 0) > 0 ||
    !areSubagentRunsEquivalent(current.subagentRuns, incoming.subagentRuns)
  ) {
    return false;
  }
  const curItems = current.items ?? [];
  const nextItems = incoming.items ?? [];
  if (curItems.length !== nextItems.length) return false;
  for (let i = 0; i < curItems.length; i += 1) {
    const cur = curItems[i];
    const next = nextItems[i];
    if (
      cur.id !== next.id ||
      cur.kind !== next.kind ||
      cur.title !== next.title ||
      cur.status !== next.status ||
      cur.streaming !== next.streaming ||
      cur.exitCode !== next.exitCode ||
      cur.text !== next.text ||
      cur.detail !== next.detail ||
      (cur.attachments?.length ?? 0) !== (next.attachments?.length ?? 0)
    ) {
      return false;
    }
  }
  return true;
}

function mergeThreadConfigUpdate(
  existing: ExtendedChatThread | undefined,
  mergedThread: ExtendedChatThread,
  pendingQueue: QueuedRunItem[] | undefined,
  isLiveTurn: boolean
): ExtendedChatThread {
  if (!existing || !isLiveTurn) {
    return pendingQueue !== undefined
      ? { ...mergedThread, queuedRuns: pendingQueue }
      : mergedThread;
  }
  const resolvedQueuedRuns = pendingQueue ?? existing.queuedRuns ?? mergedThread.queuedRuns;
  const existingExtra = existing as ExtendedChatThread & Record<string, unknown>;
  return {
    ...mergedThread,
    items: existing.items,
    status: existing.status,
    ...(resolvedQueuedRuns !== undefined ? { queuedRuns: resolvedQueuedRuns } : {}),
    stoppedByBuilder: existing.stoppedByBuilder,
    pendingApproval: existing.pendingApproval,
    pendingUserInput: existing.pendingUserInput,
    turnFailure: existing.turnFailure,
    subagentRuns: existing.subagentRuns,
    swarmState: existing.swarmState,
    quotaHandoffOffer: existing.quotaHandoffOffer,
    reflectionCandidate: existing.reflectionCandidate,
    usage: existing.usage,
    ...(existingExtra.liveActivity !== undefined
      ? { liveActivity: existingExtra.liveActivity }
      : {}),
  };
}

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
  // Synchronous cache hydration so Thread paints immediately without blocking on IPC
  const initialHydration = useMemo(
    () => hydrateInitialChatState(agentId, initialThreadId),
    // Computed strictly for initial mount state; later agent/thread changes reconcile in initChatView
    // eslint-disable-next-line react-hooks/exhaustive-deps
    []
  );
  const skipInitialSpinnerRef = useRef(initialHydration.hydrated);

  // Threads State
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

  const currentAgent = agentId ? agents?.find((a) => a.id === agentId) : undefined;

  const defaultProvider: ChatProvider = (() => {
    if (agentEngine) {
      return engineToChatProvider(agentEngine);
    }
    if (currentAgent?.engine) {
      return engineToChatProvider(currentAgent.engine);
    }
    const saved = getSavedSelectedProvider();
    if (saved && ['claude', 'codex', 'cursor', 'grok', 'opencode', 'antigravity'].includes(saved)) {
      return saved as ChatProvider;
    }
    return 'antigravity';
  })();

  // Agent surface draft: provider, mode, model and effort chosen before the
  // first thread exists. An existing thread's own fields take precedence. The
  // draft inherits the agent profile's default model so the first thread does
  // not silently reset a configured model to Automatic.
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

  // UI state
  const [showHistoryPopover, setShowHistoryPopover] = useState(false);
  const [editingTitleId, setEditingTitleId] = useState<string | null>(null);
  const [titleInput, setTitleInput] = useState('');
  const [regeneratingThreadIds, setRegeneratingThreadIds] = useState<Set<string>>(() => new Set());
  const [recentlyUpdatedTitleIds, setRecentlyUpdatedTitleIds] = useState<Set<string>>(() => new Set());
  const recentlyUpdatedTitleTimersRef = useRef<Map<string, number>>(new Map());
  const [activeDropdown, setActiveDropdown] = useState<{ threadId: string; type: 'provider' | 'model' | 'mode' } | null>(null);

  // Composer inputs per thread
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
    refreshModels,
  } = useChatModels(defaultProvider);
  const dynamicModelsMapRef = useRef(dynamicModelsMap);
  dynamicModelsMapRef.current = dynamicModelsMap;

  const reconcileEffortForSelection = useCallback(
    (provider: ChatProvider, modelId: string | null, candidateEffort: string | null): string | null => {
      if (!candidateEffort) return null;
      if (modelId === null) {
        return null;
      }
      const catalog = dynamicModelsMapRef.current[provider];
      if (!catalog || catalog.length === 0) {
        return candidateEffort;
      }
      const modelMeta = catalog.find((entry) => entry.id === modelId);
      if (!modelMeta) {
        return candidateEffort;
      }
      return reconcileEffortForModel(modelMeta, candidateEffort);
    },
    []
  );

  const { dynamicAgentsMap, ensureDynamicAgents, refreshAgents } = useChatAgents(defaultProvider);

  const isMountedRef = useRef(true);
  const activePollRunsRef = useRef<Set<string>>(new Set());
  const activePollThreadsRef = useRef<Map<string, string>>(new Map());
  const inFlightSendsRef = useRef<Map<string, InFlightSendEntry>>(new Map());
  const sendSeqRef = useRef<Record<string, number>>({});
  const prevLiveThreadIdsRef = useRef<Set<string>>(new Set());
  const reconciledStaleThreadsRef = useRef<Set<string>>(new Set());
  const configUpdateSeqRef = useRef<Record<string, number>>({});
  const reconcileThreadRef = useRef<(threadId: string) => Promise<void>>(async () => {});
  const checkLiveRunsRef = useRef<() => Promise<void>>(async () => {});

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
  const prevAgentIdRef = useRef(agentId);
  const prevWorkspaceIdRef = useRef(workspaceId);
  const switchRequestSeqRef = useRef(0);
  const activeSwitchTargetRef = useRef<string | null>(null);
  const pendingQueuedRunsRef = useRef<Record<string, QueuedRunItem[] | undefined>>({});
  const autoDispatchingQueueRef = useRef<Set<string>>(new Set());
  const materializingDraftsRef = useRef<Map<string, Promise<ExtendedChatThread | null>>>(new Map());
  const sendingDraftsRef = useRef<Set<string>>(new Set());

  const discardEphemeralDraft = useCallback(
    (draftId: string) => {
      if (!isEphemeralDraftId(draftId)) return;
      const staged = attachmentsMapRef.current[draftId] || [];
      for (const item of staged) {
        if (item?.resourceId) {
          void invokeCommand('release_chat_attachment', {
            threadId: draftId,
            resourceId: item.resourceId,
          });
        }
      }
      if (staged.length > 0) {
        writeAttachments(draftId, []);
      }
      if (threadConnectionsRef.current[draftId]) {
        void selectThreadConnection(draftId, null);
      }
      setPromptMap((prev) => {
        if (!(draftId in prev)) return prev;
        const next = { ...prev };
        delete next[draftId];
        return next;
      });
      if (threadsMapRef.current[draftId]) {
        const nextRef = { ...threadsMapRef.current };
        delete nextRef[draftId];
        threadsMapRef.current = nextRef;
      }
      setThreadsMap((prev) => {
        if (!(draftId in prev)) return prev;
        const next = { ...prev };
        delete next[draftId];
        return next;
      });
    },
    [attachmentsMapRef, selectThreadConnection, threadConnectionsRef, writeAttachments]
  );

  const hasRetainableDraftText = useCallback(
    (draftId: string, draft?: ExtendedChatThread | null): boolean => {
      if (!isEphemeralDraftId(draftId)) return false;
      const promptText = promptMapRef.current[draftId];
      if (typeof promptText === 'string' && promptText.trim().length > 0) return true;
      if (draft && Array.isArray(draft.items) && draft.items.length > 0) return true;
      if (voiceSessionStore.getThreadVoiceTurns(draftId).length > 0) return true;
      return false;
    },
    []
  );

  useEffect(() => {
    const activeIds = new Set(getThreadIdsInTree(splitTree));
    for (const [id, draft] of Object.entries(threadsMapRef.current)) {
      if (
        isEphemeralDraftId(id) &&
        !activeIds.has(id) &&
        !materializingDraftsRef.current.has(id) &&
        !hasRetainableDraftText(id, draft)
      ) {
        discardEphemeralDraft(id);
      }
    }
  }, [splitTree, discardEphemeralDraft, hasRetainableDraftText]);

  const hydratedLruRef = useRef<string[]>([]);
  const touchHydratedLru = useCallback((threadId: string | null | undefined) => {
    if (!threadId) return;
    const next = hydratedLruRef.current.filter((id) => id !== threadId);
    next.push(threadId);
    hydratedLruRef.current = next;
  }, []);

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
          const targetLeafId = focusedLeafIdRef.current ?? leaves[0]?.id ?? null;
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
        const fresh = await loadThreadWithFallback(threadId, agentId);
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
    if (options?.userInitiated) {
      emitSessionThreadTouched(threadId);
      emitMarkThreadRead(threadId);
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
      }
      return;
    }

    const rawCached = threadsMapRef.current[threadId] ?? readCachedThread(threadId);
    const cached = threadMatchesAgentScope(rawCached, agentId) ? rawCached : null;
    const hasImmediateSnapshot = Boolean(cached && cached.id);
    if (cached && cached.id) {
      const resolvedCached =
        options?.userInitiated && cached.unread
          ? { ...cached, unread: false, isSettled: true }
          : cached;
      applySwitchedThread(threadId, resolvedCached, {
        updateLayout: true,
        persistLayout: !agentId,
      });
    }

    const sendSeqAtStart = sendSeqRef.current[threadId] ?? 0;
    try {
      const fresh = await loadThreadWithFallback(threadId, agentId);
      if (!isMountedRef.current || switchRequestSeqRef.current !== requestSeq) {
        return;
      }
      if (
        hasImmediateSnapshot &&
        (inFlightSendsRef.current.has(threadId) ||
          (sendSeqRef.current[threadId] ?? 0) !== sendSeqAtStart)
      ) {
        return;
      }
      if (fresh && fresh.id && threadMatchesAgentScope(fresh, agentId)) {
        const resolvedFresh =
          options?.userInitiated && fresh.unread
            ? { ...fresh, unread: false, isSettled: true }
            : fresh;
        applySwitchedThread(threadId, resolvedFresh, {
          updateLayout: !hasImmediateSnapshot,
          persistLayout: !agentId && !hasImmediateSnapshot,
        });
        if (resolvedFresh.status === 'running' && !activePollThreadsRef.current.has(threadId)) {
          void checkLiveRunsRef.current();
        }
      } else if (!hasImmediateSnapshot && switchRequestSeqRef.current === requestSeq) {
        activeSwitchTargetRef.current = null;
        setSwitchRejectedSeq((n) => n + 1);
      }
    } catch (err) {
      console.error('[ChatView] Failed to load chat thread:', err);
      if (isMountedRef.current && !hasImmediateSnapshot && switchRequestSeqRef.current === requestSeq) {
        activeSwitchTargetRef.current = null;
        setSwitchRejectedSeq((n) => n + 1);
      }
    } finally {
      if (switchRequestSeqRef.current === requestSeq) {
        activeSwitchTargetRef.current = null;
      }
    }
  };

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
    reconcileThread: (tid) => reconcileThreadRef.current(tid),
    getProtectedThreadIds,
    isThreadVisible,
  });
  checkLiveRunsRef.current = checkLiveRuns;

  const materializeEphemeralDraft = useCallback(
    async (
      draftId: string,
      options?: {
        preserveComposerState?: boolean;
        seedItems?: ChatItem[];
        seedStatus?: ExtendedChatThread['status'];
        skipNotifyThreadsChanged?: boolean;
      }
    ): Promise<ExtendedChatThread | null> => {
      if (!isEphemeralDraftId(draftId)) {
        return threadsMapRef.current[draftId] ?? null;
      }
      const existingInFlight = materializingDraftsRef.current.get(draftId);
      if (existingInFlight) {
        return existingInFlight;
      }

      const work = (async (): Promise<ExtendedChatThread | null> => {
        const draft = threadsMapRef.current[draftId];
        if (!draft) return null;

        const draftAgent = (draft as { agent?: string | null; workMode?: string | null }).agent
          ?? (draft as { workMode?: string | null }).workMode
          ?? null;
        const draftCfg: ChatDraftConfig = {
          provider: draft.provider,
          mode: draft.mode,
          model: draft.model ?? null,
          effort: draft.effort ?? null,
          orchestrator: draft.orchestrator ?? null,
          agent: draftAgent,
          plan: draft.plan,
          ...(draft.workspaceId !== undefined ? { workspaceId: draft.workspaceId } : {}),
        };
        const request = draftThreadRequest(draftCfg, agentId);
        let created = agentId
          ? await invokeCommand<ExtendedChatThread>('create_agent_chat', {
              ...request,
              ...(draft.workspaceId ? { workspaceId: draft.workspaceId } : {}),
            })
          : await invokeCommand<ExtendedChatThread>('create_general_chat', {
              ...request,
              workspaceId: draft.workspaceId ?? null,
            });
        if (!isMountedRef.current || !created?.id) return null;

        const realId = created.id;

        if (!agentId && draftAgent) {
          try {
            const configured = await invokeCommand<ExtendedChatThread>('update_chat_configuration', {
              threadId: realId,
              provider: draftCfg.provider,
              mode: draftCfg.mode,
              model: draftCfg.model,
              effort: draftCfg.effort,
              ...(draftCfg.orchestrator ? { orchestrator: draftCfg.orchestrator } : {}),
              plan: draft.plan,
              agent: draftAgent,
              workspaceId: draft.workspaceId ?? null,
            });
            if (configured?.id) {
              created = configured;
            }
          } catch (err) {
            console.warn('[ChatView] Failed applying draft agent config:', err);
          }
        }

        if (!isDefaultDraftTitle(draft.title)) {
          try {
            const renamed = agentId
              ? await invokeCommand<ExtendedChatThread>('rename_agent_chat_thread', {
                  agentId,
                  threadId: realId,
                  title: draft.title.trim(),
                })
              : await invokeCommand<ExtendedChatThread>('rename_chat_thread', {
                  threadId: realId,
                  title: draft.title.trim(),
                });
            if (renamed?.id) {
              created = renamed;
            }
          } catch (err) {
            console.warn('[ChatView] Failed applying draft custom title:', err);
          }
        }

        const explicitConnectionId = threadConnectionsRef.current[draftId] ?? null;
        if (explicitConnectionId) {
          await selectThreadConnection(realId, explicitConnectionId);
          await selectThreadConnection(draftId, null);
        }

        if (!isMountedRef.current) return null;

        const liveDraft = threadsMapRef.current[draftId];
        const seedItems = options?.seedItems?.length
          ? options.seedItems
          : liveDraft?.items;
        const seedStatus = options?.seedStatus ?? liveDraft?.status;
        const boundThread = threadWithResolvedBinding({
          ...created,
          ...(draft.effort !== undefined && created.effort === undefined ? { effort: draft.effort } : {}),
          ...(draft.orchestrator !== undefined && created.orchestrator === undefined
            ? { orchestrator: draft.orchestrator }
            : {}),
          ...(draftAgent && !(created as { agent?: string | null }).agent ? { agent: draftAgent } : {}),
          ...(seedItems && seedItems.length > 0 && (!created.items || created.items.length === 0)
            ? { items: seedItems }
            : {}),
          ...(seedStatus === 'running' && created.status !== 'running'
            ? { status: 'running' as const }
            : {}),
        });
        const summaryThread = toThreadSummary(boundThread);
        // Rebind active voice session & per-thread dock scope before updating React state so
        // SingleThreadPane and RightDock never observe a transient draft->real mismatch frame.
        voiceSessionStore.rebindThread(draftId, realId);
        rebindDockScopeState(
          resolveDockScopeKey('chat', draftId),
          resolveDockScopeKey('chat', realId)
        );
        window.dispatchEvent(
          new CustomEvent('kite:thread-materialized', { detail: { draftId, realId } })
        );
        holdThreadSelection(realId);

        const currentTree = splitTreeRef.current;
        const existingLeaf = findLeafByThreadId(currentTree, draftId);
        const nextTree = existingLeaf && currentTree
          ? replaceLeafThread(currentTree, existingLeaf.id, realId)
          : createThreadLeaf(realId, agentId ? realId : undefined);
        const resolvedLeafId = existingLeaf ? existingLeaf.id : nextTree.id;
        const nextGridIds = getThreadIdsInTree(nextTree);

        const nextMapRef = { ...threadsMapRef.current };
        delete nextMapRef[draftId];
        nextMapRef[realId] = boundThread;
        threadsMapRef.current = nextMapRef;

        // Transfer in-flight send ownership to realId BEFORE updating splitTree / gridThreadIds
        // so the liveRuns/gridThreadIds stale-running effect never fires reconcileThread(realId)
        // against the freshly created empty backend thread while start_chat_turn is pending.
        const draftInFlight = inFlightSendsRef.current.get(draftId);
        const pendingUserItemId =
          draftInFlight?.userItemId ??
          seedItems?.find((item) => item.kind === 'user')?.id ??
          null;
        if (pendingUserItemId && (draftInFlight || seedStatus === 'running')) {
          markInFlightSend(realId, pendingUserItemId);
          if (draftInFlight) {
            clearInFlightSend(draftId, draftInFlight.sendSeq);
          }
        }

        setThreadsMap((prev) => {
          touchHydratedLru(realId);
          const { [draftId]: _droppedDraft, [realId]: _reordered, ...rest } = prev;
          const updated = { ...rest, [realId]: boundThread };
          return evictExcessHydratedThreads(
            updated,
            getProtectedThreadIds(realId),
            hydratedLruRef.current,
            MAX_HYDRATED_THREADS_IN_MEMORY
          );
        });
        emitSessionThreadTouched(realId);
        setIsRunning((prev) => {
          if (!prev[draftId] && seedStatus !== 'running') return prev;
          const next = { ...prev };
          delete next[draftId];
          next[realId] = true;
          return next;
        });
        setKnownThreadsList((prev) => [summaryThread, ...prev.filter((t) => t.id !== realId)]);

        if (options?.preserveComposerState !== false) {
          const draftPrompt = promptMapRef.current[draftId];
          if (draftPrompt !== undefined) {
            setPromptMap((prev) => {
              const next = { ...prev };
              if (draftPrompt) {
                next[realId] = draftPrompt;
              }
              delete next[draftId];
              return next;
            });
          }
          const draftAtts = attachmentsMapRef.current[draftId];
          if (draftAtts && draftAtts.length > 0) {
            writeAttachments(realId, draftAtts);
            writeAttachments(draftId, []);
          }
        }

        gridThreadIdsRef.current = nextGridIds;
        if (focusedThreadIdRef.current === draftId || !focusedThreadIdRef.current) {
          focusedThreadIdRef.current = realId;
        }
        commitSplitState(nextTree, resolvedLeafId, { persist: false });

        if (agentId) {
          writeLastSelectedAgentThread(agentId, realId);
          void persistAgentTabOrder([
            realId,
            ...knownThreadsListRef.current.map((t) => t.id).filter((id) => id !== realId),
          ]);
          window.dispatchEvent(
            new CustomEvent('kite:select-thread', { detail: { threadId: realId, agentId, mode: 'agent' } })
          );
        } else {
          void persistGrid(nextTree, resolvedLeafId);
          window.dispatchEvent(
            new CustomEvent('kite:select-thread', { detail: { threadId: realId, mode: 'chat' } })
          );
        }
        if (boundThread.workspaceId) {
          window.dispatchEvent(
            new CustomEvent('kite:thread-workspace-assigned', {
              detail: { threadId: realId, workspaceId: boundThread.workspaceId },
            })
          );
        }
        if (!options?.skipNotifyThreadsChanged) {
          notifyThreadsChanged();
        }
        return boundThread;
      })();

      materializingDraftsRef.current.set(draftId, work);
      try {
        return await work;
      } catch (err) {
        console.error('[ChatView] Failed to materialize ephemeral draft:', err);
        return null;
      } finally {
        if (materializingDraftsRef.current.get(draftId) === work) {
          materializingDraftsRef.current.delete(draftId);
        }
      }
    },
    [
      agentId,
      attachmentsMapRef,
      clearInFlightSend,
      commitSplitState,
      isMountedRef,
      markInFlightSend,
      persistAgentTabOrder,
      persistGrid,
      selectThreadConnection,
      threadConnectionsRef,
      threadWithResolvedBinding,
      writeAttachments,
    ]
  );

  const ensurePersistedThread = useCallback(
    async (threadId: string): Promise<string | null> => {
      if (!threadId) return null;
      if (!isEphemeralDraftId(threadId)) return threadId;
      const materialized = await materializeEphemeralDraft(threadId, { preserveComposerState: true });
      return materialized?.id ?? null;
    },
    [materializeEphemeralDraft]
  );

  const handleSendPrompt = useCallback(
    async (
      threadId: string,
      overridePrompt?: string,
      overrideThread?: ExtendedChatThread,
      planAction?: PlanActionPayload,
      overrideAttachments?: ChatAttachment[],
      sendOptions?: { preseededUserItem?: ChatItem }
    ): Promise<boolean> => {
      if (!isEphemeralDraftId(threadId)) {
        const dispatched = await rawHandleSendPrompt(
          threadId,
          overridePrompt,
          overrideThread,
          planAction,
          overrideAttachments,
          sendOptions
        );
        if (dispatched) {
          emitSessionThreadTouched(threadId);
        }
        return dispatched;
      }

      const rawPrompt = overridePrompt !== undefined ? overridePrompt : promptMapRef.current[threadId] || '';
      const trimmedPrompt = rawPrompt.trim();
      const currentAttachments =
        overrideAttachments !== undefined
          ? overrideAttachments
          : attachmentsMapRef.current[threadId] || [];

      if ((!trimmedPrompt && currentAttachments.length === 0) || trimmedPrompt.length > 120_000) {
        return false;
      }
      if (sendingDraftsRef.current.has(threadId)) {
        return false;
      }

      const draftThread = overrideThread || threadsMapRef.current[threadId] || threadsMap[threadId];
      const { userItem } = buildOptimisticUserTurnPayload(
        trimmedPrompt,
        draftThread?.provider ?? '',
        currentAttachments
      );
      const prevPrompt = overridePrompt === undefined ? promptMapRef.current[threadId] : undefined;
      const prevAtts =
        overrideAttachments === undefined ? attachmentsMapRef.current[threadId] : undefined;

      // Commit optimistic user item & clear composer synchronously on frame 0 so the draft->thread
      // transition starts immediately without a blank-composer gap while create_general_chat runs.
      if (overridePrompt === undefined) {
        setPromptMap((prev) => {
          if (!(threadId in prev)) return prev;
          const next = { ...prev };
          delete next[threadId];
          return next;
        });
      }
      if (overrideAttachments === undefined && currentAttachments.length > 0) {
        writeAttachments(threadId, []);
      }
      const draftSendSeq = markInFlightSend(threadId, userItem.id);
      if (draftThread) {
        const optimisticDraft: ExtendedChatThread = {
          ...draftThread,
          items: [...(draftThread.items ?? []), userItem],
          status: 'running',
          stoppedByBuilder: false,
          turnFailure: undefined,
        };
        threadsMapRef.current = {
          ...threadsMapRef.current,
          [threadId]: optimisticDraft,
        };
        setThreadsMap((prev) => ({
          ...prev,
          [threadId]: optimisticDraft,
        }));
      }
      setIsRunning((prev) => ({ ...prev, [threadId]: true }));

      sendingDraftsRef.current.add(threadId);
      let handedRealId: string | null = null;
      let handedSendSeq: number | null = null;
      try {
        const materialized = await materializeEphemeralDraft(threadId, {
          preserveComposerState: false,
          seedItems: [userItem],
          seedStatus: 'running',
          skipNotifyThreadsChanged: true,
        });
        if (!materialized) {
          clearInFlightSend(threadId, draftSendSeq);
          if (draftThread) {
            const rolledBack: ExtendedChatThread = {
              ...draftThread,
              items: [],
              status: 'idle',
            };
            threadsMapRef.current = {
              ...threadsMapRef.current,
              [threadId]: rolledBack,
            };
            setThreadsMap((prev) => ({
              ...prev,
              [threadId]: rolledBack,
            }));
          }
          setIsRunning((prev) => ({ ...prev, [threadId]: false }));
          if (prevPrompt !== undefined) {
            setPromptMap((prev) => ({ ...prev, [threadId]: prevPrompt }));
          }
          if (prevAtts && prevAtts.length > 0) {
            writeAttachments(threadId, prevAtts);
          }
          return false;
        }
        handedRealId = materialized.id;
        handedSendSeq = inFlightSendsRef.current.get(materialized.id)?.sendSeq ?? null;
        const dispatched = await rawHandleSendPrompt(
          materialized.id,
          rawPrompt,
          materialized,
          planAction,
          currentAttachments,
          { preseededUserItem: userItem }
        );
        if (!dispatched) {
          notifyThreadsChanged();
        }
        return dispatched;
      } finally {
        clearInFlightSend(threadId, draftSendSeq);
        if (handedRealId && handedSendSeq !== null) {
          clearInFlightSend(handedRealId, handedSendSeq);
        }
        sendingDraftsRef.current.delete(threadId);
      }
    },
    [
      attachmentsMapRef,
      clearInFlightSend,
      markInFlightSend,
      materializeEphemeralDraft,
      notifyThreadsChanged,
      rawHandleSendPrompt,
      writeAttachments,
    ]
  );

  const handleRewindThread = useCallback(
    async (threadId: string, messageId: string): Promise<void> => {
      if (!threadId || !messageId || isEphemeralDraftId(threadId)) {
        throw new Error('That thread is not stored.');
      }
      const trackedRunId = activePollThreadsRef.current.get(threadId);
      if (trackedRunId) {
        activePollRunsRef.current.delete(trackedRunId);
        activePollThreadsRef.current.delete(threadId);
      }
      const result = await rewindThreadTranscript(threadId, messageId);
      if (result?.error) {
        throw new Error(result.error);
      }
      if (!isMountedRef.current) return;
      setIsRunning((prev) => (prev[threadId] ? { ...prev, [threadId]: false } : prev));
      const returnedThread = result?.thread;
      if (returnedThread && returnedThread.id) {
        const boundThread = threadWithResolvedBinding(returnedThread);
        threadsMapRef.current = {
          ...threadsMapRef.current,
          [threadId]: boundThread,
        };
        setThreadsMap((prev) => {
          touchHydratedLru(threadId);
          const { [threadId]: _reordered, ...rest } = prev;
          const updated = { ...rest, [threadId]: boundThread };
          return evictExcessHydratedThreads(
            updated,
            getProtectedThreadIds(threadId),
            hydratedLruRef.current,
            MAX_HYDRATED_THREADS_IN_MEMORY
          );
        });
        const summaryThread = toThreadSummary(boundThread);
        setKnownThreadsList((prev) =>
          prev.map((t) => (t.id === threadId ? summaryThread : t))
        );
        notifyThreadsChanged();
      } else {
        await reconcileThreadRef.current(threadId);
      }
    },
    [getProtectedThreadIds, isMountedRef, threadWithResolvedBinding, touchHydratedLru]
  );

  const reconcileThread = useCallback(
    async (threadId: string) => {
      if (!threadId || isEphemeralDraftId(threadId) || inFlightSendsRef.current.has(threadId)) return;
      try {
        const configSeqAtStart = configUpdateSeqRef.current[threadId] ?? 0;
        const sendSeqAtStart = sendSeqRef.current[threadId] ?? 0;
        const fresh = await loadThreadWithFallback(threadId, agentId);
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

  const handleUpdateQueuedRuns = useCallback(
    (threadId: string, nextQueue: QueuedRunItem[], removedAttachments?: ChatAttachment[]) => {
      if (!threadId) return;
      if (removedAttachments && removedAttachments.length > 0) {
        for (const item of removedAttachments) {
          if (item?.resourceId) {
            void invokeCommand('release_chat_attachment', { threadId, resourceId: item.resourceId });
          }
        }
      }
      pendingQueuedRunsRef.current[threadId] = nextQueue;
      if (threadsMapRef.current[threadId]) {
        threadsMapRef.current = {
          ...threadsMapRef.current,
          [threadId]: {
            ...threadsMapRef.current[threadId],
            queuedRuns: nextQueue,
          },
        };
      }
      setThreadsMap((prev) => {
        const existing = prev[threadId];
        if (!existing) return prev;
        return {
          ...prev,
          [threadId]: {
            ...existing,
            queuedRuns: nextQueue,
          },
        };
      });
      void invokeCommand<ExtendedChatThread>('update_chat_configuration', {
        threadId,
        queuedRuns: nextQueue,
      })
        .then((updated) => {
          if (pendingQueuedRunsRef.current[threadId] !== nextQueue) {
            return;
          }
          delete pendingQueuedRunsRef.current[threadId];
          if (isMountedRef.current && updated && updated.id) {
            const resolvedQueue = updated.queuedRuns ?? nextQueue;
            if (threadsMapRef.current[threadId]) {
              threadsMapRef.current = {
                ...threadsMapRef.current,
                [threadId]: {
                  ...threadsMapRef.current[threadId],
                  queuedRuns: resolvedQueue,
                },
              };
            }
            setThreadsMap((prev) => {
              const cur = prev[threadId];
              if (!cur) return prev;
              return {
                ...prev,
                [threadId]: {
                  ...cur,
                  queuedRuns: resolvedQueue,
                },
              };
            });
          }
        })
        .catch(() => {
          if (pendingQueuedRunsRef.current[threadId] === nextQueue) {
            delete pendingQueuedRunsRef.current[threadId];
          }
        });
    },
    []
  );

  const handleQueuePrompt = useCallback(
    (threadId: string, text: string, explicitAttachments?: ChatAttachment[]) => {
      const thread = threadsMapRef.current[threadId];
      if (!thread) return;
      const atts =
        explicitAttachments !== undefined
          ? explicitAttachments
          : attachmentsMapRef.current[threadId] || [];
      const cleaned = expandBrowserContext(expandMentions(expandCitations(text.trim())));
      if (!cleaned && atts.length === 0) return;
      setPromptMap((prev) => ({ ...prev, [threadId]: '' }));
      writeAttachments(threadId, []);
      const currentQueue = pendingQueuedRunsRef.current[threadId] ?? thread.queuedRuns ?? [];
      const nextRow: QueuedRunItem = {
        id: `q-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
        text: cleaned,
        ...(atts.length > 0 ? { attachments: atts } : {}),
        createdAtUnixMs: Date.now(),
      };
      handleUpdateQueuedRuns(threadId, [...currentQueue, nextRow]);
    },
    [handleUpdateQueuedRuns, writeAttachments]
  );

  const handleSendNowQueuedRun = useCallback(
    async (threadId: string, rowId: string) => {
      const thread = threadsMapRef.current[threadId];
      if (!thread) return;
      const currentQueue = pendingQueuedRunsRef.current[threadId] ?? thread.queuedRuns ?? [];
      const row = currentQueue.find((entry) => entry.id === rowId);
      if (!row) return;
      const rest = currentQueue.filter((entry) => entry.id !== rowId);
      autoDispatchingQueueRef.current.add(threadId);
      try {
        handleUpdateQueuedRuns(threadId, rest);
        if (isRunningRef.current[threadId] || isRunning[threadId] || thread.status === 'running') {
          const cancelled = await handleCancelTurn(threadId, { preserveChildren: true });
          if (!cancelled) {
            handleUpdateQueuedRuns(threadId, currentQueue);
            return;
          }
        }
        const latestThread = threadsMapRef.current[threadId] || { ...thread, queuedRuns: rest, status: 'idle' };
        await handleSendPrompt(
          threadId,
          row.text,
          { ...latestThread, queuedRuns: rest, status: 'idle', stoppedByBuilder: false },
          undefined,
          row.attachments ?? []
        );
      } finally {
        autoDispatchingQueueRef.current.delete(threadId);
      }
    },
    [handleCancelTurn, handleSendPrompt, handleUpdateQueuedRuns, isRunning, isRunningRef]
  );

  const handleSteerPrompt = useCallback(
    async (threadId: string, text: string, explicitAttachments?: ChatAttachment[]): Promise<boolean> => {
      const thread = threadsMapRef.current[threadId];
      if (!thread) return false;
      const atts =
        explicitAttachments !== undefined
          ? explicitAttachments
          : attachmentsMapRef.current[threadId] || [];
      const cleaned = expandBrowserContext(expandMentions(expandCitations(text.trim())));
      if (!cleaned && atts.length === 0) return false;
      autoDispatchingQueueRef.current.add(threadId);
      try {
        if (isRunningRef.current[threadId] || isRunning[threadId] || thread.status === 'running') {
          const cancelled = await handleCancelTurn(threadId, { preserveChildren: true });
          if (!cancelled) return false;
        }
        setPromptMap((prev) => ({ ...prev, [threadId]: '' }));
        writeAttachments(threadId, []);
        const latestThread = threadsMapRef.current[threadId] || { ...thread, status: 'idle' };
        const activeQueue = pendingQueuedRunsRef.current[threadId] ?? latestThread.queuedRuns;
        return await handleSendPrompt(
          threadId,
          cleaned,
          {
            ...latestThread,
            ...(activeQueue !== undefined ? { queuedRuns: activeQueue } : {}),
            status: 'idle',
            stoppedByBuilder: false,
          },
          undefined,
          atts
        );
      } finally {
        autoDispatchingQueueRef.current.delete(threadId);
      }
    },
    [handleCancelTurn, handleSendPrompt, isRunning, isRunningRef, writeAttachments]
  );

  const prevRunningStateRef = useRef<Record<string, boolean>>({});
  useEffect(() => {
    const prevRunning = prevRunningStateRef.current;
    const nextRunning: Record<string, boolean> = {};
    for (const [tid, thread] of Object.entries(threadsMap)) {
      const currentlyRunning = Boolean(isRunning[tid]) || thread.status === 'running';
      nextRunning[tid] = currentlyRunning;
      const wasRunning = Boolean(prevRunning[tid]);
      const queue = pendingQueuedRunsRef.current[tid] ?? thread.queuedRuns ?? [];
      if (
        wasRunning &&
        !currentlyRunning &&
        thread.status === 'idle' &&
        !thread.stoppedByBuilder &&
        !thread.pendingApproval &&
        !(thread.pendingUserInput?.questions && thread.pendingUserInput.questions.length > 0) &&
        !thread.turnFailure &&
        queue.length > 0 &&
        !autoDispatchingQueueRef.current.has(tid)
      ) {
        autoDispatchingQueueRef.current.add(tid);
        const [nextRow, ...rest] = queue;
        handleUpdateQueuedRuns(tid, rest);
        const updatedThread: ExtendedChatThread = {
          ...thread,
          queuedRuns: rest,
          status: 'idle',
        };
        void handleSendPrompt(
          tid,
          nextRow.text,
          updatedThread,
          undefined,
          nextRow.attachments ?? []
        ).finally(() => {
          autoDispatchingQueueRef.current.delete(tid);
        });
      }
    }
    prevRunningStateRef.current = nextRunning;
  }, [threadsMap, isRunning, handleUpdateQueuedRuns, handleSendPrompt]);

  useEffect(() => {
    let unlisten: (() => void) | undefined;
    let cancelled = false;
    void getCurrentWebview()
      .onDragDropEvent((event) => {
        const payload = event.payload;
        if (payload.type !== 'drop') return;
        if (payload.paths.length === 0) return;
        const threadId = focusedThreadIdRef.current || (agentId ? `draft-${agentId}` : null);
        if (!threadId) return;
        void stageDroppedAttachments(threadId, payload.paths);
      })
      .then((stop) => {
        if (cancelled) stop();
        else unlisten = stop;
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [stageDroppedAttachments]);

  useEffect(() => {
    const tauriInternals = (
      window as unknown as { __TAURI_INTERNALS__?: { transformCallback?: unknown } }
    ).__TAURI_INTERNALS__;
    if (!isTauriEnvironment() || typeof tauriInternals?.transformCallback !== 'function') return;
    let unlisten: (() => void) | undefined;
    let cancelled = false;

    void import('@tauri-apps/api/event')
      .then(({ listen }) =>
        listen<ChatThreadTitleUpdatedPayload>('chat-thread-title-updated', (event) => {
          if (cancelled || !isMountedRef.current) return;
          const payload = event.payload;
          if (!payload?.threadId || typeof payload.title !== 'string') return;
          const {
            threadId: targetId,
            title: nextTitle,
            titleOrigin: nextOriginRaw,
            updatedAtUnixMs,
          } = payload;
          const nextOrigin = typeof nextOriginRaw === 'string' ? nextOriginRaw : undefined;
          let matched = false;

          setThreadsMap((prev) => {
            const existing = prev[targetId];
            if (!existing) return prev;
            matched = true;
            const nextUpdated =
              typeof updatedAtUnixMs === 'number' ? updatedAtUnixMs : existing.updatedAtUnixMs;
            const resolvedOrigin = nextOrigin ?? existing.titleOrigin;
            if (
              existing.title === nextTitle &&
              existing.titleOrigin === resolvedOrigin &&
              existing.updatedAtUnixMs === nextUpdated
            ) {
              return prev;
            }
            return {
              ...prev,
              [targetId]: {
                ...existing,
                title: nextTitle,
                ...(nextOrigin !== undefined ? { titleOrigin: nextOrigin } : {}),
                ...(typeof updatedAtUnixMs === 'number'
                  ? { updatedAtUnixMs }
                  : {}),
              },
            };
          });

          setKnownThreadsList((prev) => {
            let changed = false;
            const next = prev.map((t) => {
              if (t.id !== targetId) return t;
              matched = true;
              const nextUpdated =
                typeof updatedAtUnixMs === 'number' ? updatedAtUnixMs : t.updatedAtUnixMs;
              const resolvedOrigin = nextOrigin ?? t.titleOrigin;
              if (
                t.title === nextTitle &&
                t.titleOrigin === resolvedOrigin &&
                t.updatedAtUnixMs === nextUpdated
              ) {
                return t;
              }
              changed = true;
              return {
                ...t,
                title: nextTitle,
                ...(nextOrigin !== undefined ? { titleOrigin: nextOrigin } : {}),
                ...(typeof updatedAtUnixMs === 'number'
                  ? { updatedAtUnixMs }
                  : {}),
              };
            });
            return changed ? next : prev;
          });

          if (matched) {
            markRecentlyUpdatedTitle(targetId);
          }
        })
      )
      .then((stop) => {
        if (cancelled) stop();
        else unlisten = stop;
      })
      .catch((err) => {
        console.warn('[ChatView] Failed to subscribe to chat-thread-title-updated:', err);
      });

    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [isMountedRef, markRecentlyUpdatedTitle]);

  useEffect(() => {
    const tauriInternals = (
      window as unknown as { __TAURI_INTERNALS__?: { transformCallback?: unknown } }
    ).__TAURI_INTERNALS__;
    if (!isTauriEnvironment() || typeof tauriInternals?.transformCallback !== 'function') return;
    let unlisten: (() => void) | undefined;
    let cancelled = false;

    void import('@tauri-apps/api/event')
      .then(({ listen }) =>
        listen<{ threadId?: string; availableCommands?: ProviderSlashCommand[] }>(
          'chat-thread-commands-updated',
          (event) => {
            if (cancelled || !isMountedRef.current) return;
            const payload = event.payload;
            if (!payload?.threadId || !Array.isArray(payload.availableCommands)) return;
            const targetId = payload.threadId;
            const nextCommands = payload.availableCommands;

            setThreadsMap((prev) => {
              const existing = prev[targetId];
              if (!existing) return prev;
              return {
                ...prev,
                [targetId]: {
                  ...existing,
                  availableCommands: nextCommands,
                },
              };
            });

            setKnownThreadsList((prev) => {
              let changed = false;
              const next = prev.map((t) => {
                if (t.id !== targetId) return t;
                changed = true;
                return {
                  ...t,
                  availableCommands: nextCommands,
                };
              });
              return changed ? next : prev;
            });
          }
        )
      )
      .then((stop) => {
        if (cancelled) stop();
        else unlisten = stop;
      })
      .catch((err) => {
        console.warn('[ChatView] Failed to subscribe to chat-thread-commands-updated:', err);
      });

    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [isMountedRef]);

  useEffect(() => {
    let cancelled = false;
    let seq = 0;
    const handleThreadsChanged = () => {
      const mySeq = ++seq;
      void loadChatSummariesWithFallback(agentId).then((summaries) => {
        if (!cancelled && isMountedRef.current && mySeq === seq) {
          setKnownThreadsList(summaries);
          const hasUnattachedRunningVisibleThread = summaries.some(
            (summary) =>
              (gridThreadIdsRef.current.includes(summary.id) ||
                focusedThreadIdRef.current === summary.id) &&
              summary.status === 'running' &&
              !activePollThreadsRef.current.has(summary.id) &&
              !inFlightSendsRef.current.has(summary.id)
          );
          if (hasUnattachedRunningVisibleThread) {
            void checkLiveRunsRef.current();
          }
          setThreadsMap((prev) => {
            let changed = false;
            const next = { ...prev };
            for (const summary of summaries) {
              const existing = next[summary.id];
              if (!existing) continue;
              if (
                existing.title !== summary.title ||
                existing.titleOrigin !== summary.titleOrigin ||
                (existing.workspaceId ?? null) !== (summary.workspaceId ?? null) ||
                (existing.workingDirectory ?? null) !== (summary.workingDirectory ?? null) ||
                existing.pinned !== summary.pinned
              ) {
                next[summary.id] = {
                  ...existing,
                  title: summary.title,
                  titleOrigin: summary.titleOrigin,
                  workspaceId: summary.workspaceId,
                  workingDirectory: summary.workingDirectory ?? null,
                  pinned: summary.pinned,
                };
                changed = true;
              }
            }
            return changed ? next : prev;
          });
        }
      });
    };
    window.addEventListener('kite:threads-changed', handleThreadsChanged);
    return () => {
      cancelled = true;
      window.removeEventListener('kite:threads-changed', handleThreadsChanged);
    };
  }, [agentId, isMountedRef]);

  const hasInitializedRef = useRef(false);
  const initialThreadIdRef = useRef(initialThreadId);
  initialThreadIdRef.current = initialThreadId;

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

  const initChatView = async () => {
    const requestSeq = ++switchRequestSeqRef.current;
    const hydratedOnMount = skipInitialSpinnerRef.current;
    skipInitialSpinnerRef.current = false;
    if (!hydratedOnMount && gridThreadIdsRef.current.length === 0) {
      setIsLoadingInitial(true);
    }
    void fetchDynamicModels(defaultProvider, false);
    void checkLiveRuns();
    try {
      const [initialSummaries, savedGrid] = agentId
        ? [await loadChatSummariesWithFallback(agentId), null]
        : await Promise.all([
            loadChatSummariesWithFallback(agentId),
            loadSavedGrid(initialThreadIdRef.current),
          ]);
      if (!isMountedRef.current) return;
      if (switchRequestSeqRef.current !== requestSeq) {
        setIsLoadingInitial(false);
        return;
      }

      let summaries = initialSummaries;
      setKnownThreadsList(summaries);

      if (agentId) {
        if (summaries.length > 0) {
          const ordered = sortAgentSummariesByTabOrder(summaries);
          summaries = ordered;
          void persistAgentTabOrder(ordered.map((thread) => thread.id).filter(Boolean));
          const preferred = pickPreferredAgentThread(ordered, agentId, initialThreadIdRef.current);
          if (preferred?.id) {
            const thread = await loadThreadWithFallback(preferred.id, agentId);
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

      // Apply saved thread grid fetched in parallel above
      const loadedIds = savedGrid?.threadIds ?? [];
      const focused = savedGrid?.focusedThreadId ?? null;

      // If there are thread IDs in grid, load them in parallel
      if (loadedIds.length > 0) {
        const loadedEntries = await Promise.all(
          loadedIds.map(async (tid) => {
            const t = await loadThreadWithFallback(tid, agentId);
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

      // No open threads -> render Chat Home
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

    // Commit an optimistic running draft on frame 0 in the same batch that clears
    // the composer so the user prompt never disappears into an empty composer box.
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

  useEffect(() => {
    if (agentId) return;
    const handleOpenTask = (e: Event) => {
      const custom = e as CustomEvent<{ taskId: string; title: string; description: string }>;
      if (!custom.detail) return;
      const { taskId, title, description } = custom.detail;
      const prompt = `Solve task [${taskId}]: ${title}\n\n${description}`.trim();
      void handleStartThreadFromHome(prompt);
    };
    window.addEventListener('kite:open-task-in-chat', handleOpenTask);
    return () => window.removeEventListener('kite:open-task-in-chat', handleOpenTask);
  }, [draftConfig, agentId, workspaceId, embedded]);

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

    // Reuse the open draft if the currently focused thread in this pane is already an
    // ephemeral draft (blank or typed unsent) in the requested scope, unless forceNew is set.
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

    // Restore the newest parked typed unsent draft in this scope before spawning a blank draft.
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

  const splitActionHandlerRef = useRef<(detail: ThreadSplitActionDetail) => void>(() => {});
  splitActionHandlerRef.current = (detail: ThreadSplitActionDetail) => {
    if (agentId || embedded) return;
    if (detail.action === 'split-picker') {
      const targetLeafId =
        detail.targetLeafId ??
        focusedLeafIdRef.current ??
        getAllThreadLeaves(splitTreeRef.current)[0]?.id;
      if (targetLeafId) {
        handleSplitLeaf(targetLeafId, detail.axis, null);
      }
      return;
    }
    if (detail.action === 'open-in-split') {
      handleOpenThreadInSplitWithSync(detail.threadId, detail.axis);
      return;
    }
    if (detail.action === 'close-focused') {
      const leaves = getAllThreadLeaves(splitTreeRef.current);
      if (leaves.length <= 1) return;
      const targetLeafId = focusedLeafIdRef.current ?? leaves[0]?.id;
      if (targetLeafId) {
        handleCloseLeafWithSync(targetLeafId);
      }
      return;
    }
    if (detail.action === 'equalize') {
      handleEqualizePanes();
      return;
    }
    if (detail.action === 'remove-thread') {
      const leaf = findLeafByThreadId(splitTreeRef.current, detail.threadId);
      if (leaf) {
        handleCloseLeafWithSync(leaf.id);
      }
      return;
    }
    if (detail.action === 'keep-only') {
      const keepSet = new Set(detail.threadIds.filter(Boolean));
      if (keepSet.size === 0) return;
      const leaves = getAllThreadLeaves(splitTreeRef.current);
      const matchingLeaves = leaves.filter((leaf) => leaf.threadId && keepSet.has(leaf.threadId));
      if (matchingLeaves.length === 0) return;
      for (const leaf of leaves) {
        if (!leaf.threadId || !keepSet.has(leaf.threadId)) {
          handleCloseLeafWithSync(leaf.id);
        }
      }
      handleEqualizePanes();
    }
  };

  useEffect(() => {
    if (agentId || embedded) return;
    const pending = consumePendingThreadSplit();
    if (pending) {
      splitActionHandlerRef.current(pending);
    }
    const onSplitAction = (event: Event) => {
      const detail = (event as CustomEvent<ThreadSplitActionDetail>).detail;
      if (!detail) return;
      consumePendingThreadSplit();
      splitActionHandlerRef.current(detail);
    };
    window.addEventListener(THREAD_SPLIT_ACTION_EVENT, onSplitAction);
    return () => {
      window.removeEventListener(THREAD_SPLIT_ACTION_EVENT, onSplitAction);
    };
  }, [agentId, embedded]);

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
                ...prev[threadId],
                ...updated,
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
      setThreadsMap((prev) => ({ ...prev, [threadId]: updated }));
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
          [threadId]: prev[threadId] ? { ...prev[threadId], ...updated } : updated,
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

  const handleDraftConfigChange = (patch: ChatConfigPatch) => {
    if (patch.provider) {
      void ensureDynamicAgents(patch.provider);
      void fetchDynamicModels(patch.provider);
    }
    setDraftConfig((prev) => {
      const next = applyDraftPatch(prev, patch);
      if (patch.model !== undefined || patch.provider !== undefined || patch.effort !== undefined) {
        const reconciled = reconcileEffortForSelection(next.provider, next.model, next.effort);
        if (reconciled !== next.effort) {
          saveSelectedEffort(next.provider, next.model, reconciled);
          return { ...next, effort: reconciled };
        }
      }
      return next;
    });
  };

  const handleUpdateConfig = async (
    threadId: string,
    patch: {
      provider?: ChatProvider;
      mode?: ChatMode;
      model?: string | null;
      effort?: string | null;
      orchestrator?: OrchestratorSelection | null;
      plan?: boolean;
      agent?: string | null;
      connectionId?: string | null;
      workspaceId?: string | null;
    }
  ) => {
    const thread = threadsMapRef.current[threadId] ?? threadsMap[threadId];
    if (!thread) return;
    const seq = (configUpdateSeqRef.current[threadId] ?? 0) + 1;
    configUpdateSeqRef.current[threadId] = seq;
    const currentConfig: ChatDraftConfig = {
      provider: thread.provider,
      mode: thread.mode,
      model: thread.model ?? null,
      effort: thread.effort ?? null,
      orchestrator: thread.orchestrator ?? null,
      agent: (thread as any).agent || (thread as any).workMode || null,
    };
    const {
      provider,
      mode,
      model,
      effort: patchedEffort,
      agent,
      orchestrator,
    } = applyDraftPatch(currentConfig, patch);
    const effort =
      patch.model !== undefined || patch.provider !== undefined || patch.effort !== undefined
        ? reconcileEffortForSelection(provider, model, patchedEffort)
        : patchedEffort;
    if (effort !== patchedEffort) {
      saveSelectedEffort(provider, model, effort);
    }
    const providerChanged = provider !== thread.provider;
    const nextOrchestrator =
      patch.orchestrator !== undefined
        ? mergeOrchestratorSelection(thread.orchestrator, patch.orchestrator)
        : orchestrator ?? null;
    const connectionOnly =
      patch.connectionId !== undefined &&
      patch.provider === undefined &&
      patch.mode === undefined &&
      patch.model === undefined &&
      patch.effort === undefined &&
      patch.orchestrator === undefined &&
      patch.plan === undefined &&
      patch.agent === undefined &&
      patch.workspaceId === undefined;

    if (patch.connectionId !== undefined) {
      await selectThreadConnection(threadId, patch.connectionId);
    }
    if (providerChanged) {
      void ensureDynamicAgents(provider);
      void fetchDynamicModels(provider);
      // A binding belonged to the previous provider, so it is cleared before
      // the new provider's verified connection, if any, is resolved.
      await selectThreadConnection(threadId, null);
    }
    if (connectionOnly) {
      setActiveDropdown(null);
      return;
    }

    if (isEphemeralDraftId(threadId)) {
      const nextWorkspaceId =
        patch.workspaceId !== undefined ? patch.workspaceId : (thread.workspaceId ?? null);
      const nextAgent = agent ?? (thread as { agent?: string | null; workMode?: string | null }).agent ?? (thread as { workMode?: string | null }).workMode ?? null;
      const nextPlan =
        patch.plan !== undefined
          ? patch.plan
          : patch.mode !== undefined
            ? mode === 'readOnly'
            : thread.plan;
      const updatedDraft = threadWithResolvedBinding({
        ...thread,
        provider,
        mode,
        model,
        effort: effort ?? null,
        orchestrator: nextOrchestrator,
        plan: nextPlan,
        agent: nextAgent,
        workspaceId: nextWorkspaceId,
        updatedAtUnixMs: Date.now(),
      });
      threadsMapRef.current = {
        ...threadsMapRef.current,
        [threadId]: updatedDraft,
      };
      setThreadsMap((prev) => ({
        ...prev,
        [threadId]: updatedDraft,
      }));
      setDraftConfig({
        provider,
        mode,
        model,
        effort: effort ?? null,
        orchestrator: nextOrchestrator,
        agent: nextAgent,
        plan: nextPlan,
      });
      if (patch.workspaceId !== undefined) {
        window.dispatchEvent(
          new CustomEvent('kite:thread-workspace-assigned', {
            detail: { threadId, workspaceId: nextWorkspaceId },
          })
        );
      }
      void fetchDynamicModels(provider);
      void ensureDynamicAgents(provider);
      if (isMountedRef.current) setActiveDropdown(null);
      return;
    }

    const shouldSendOrchestrator =
      patch.orchestrator !== undefined || thread.orchestrator !== undefined || providerChanged;

    try {
      let updated = await invokeCommand<ExtendedChatThread>('update_chat_configuration', {
        threadId,
        provider,
        mode,
        model,
        effort: effort ?? null,
        ...(shouldSendOrchestrator ? { orchestrator: nextOrchestrator } : {}),
        plan: patch.plan !== undefined ? patch.plan : thread.plan,
        agent: agent ?? (thread as any).agent ?? (thread as any).workMode,
        providerOptions: effort ? [{ id: 'effort', value: effort }] : [],
        workspaceId: patch.workspaceId !== undefined ? patch.workspaceId : (thread.workspaceId ?? null),
      });
      if (agentId && (patch.provider !== undefined || patch.model !== undefined)) {
        updated = await invokeCommand<ExtendedChatThread>('set_agent_chat_model', {
          agentId,
          threadId,
          expectedRevision: updated.revision || thread.revision,
          provider,
          model: model ?? null,
        });
      }
      if (agentId && patch.mode !== undefined) {
        updated = await invokeCommand<ExtendedChatThread>('set_agent_chat_plan', {
          agentId,
          threadId,
          expectedRevision: updated.revision || thread.revision,
          plan: mode === 'readOnly',
        });
      }
      if (!isMountedRef.current || configUpdateSeqRef.current[threadId] !== seq) return;
      const resolvedBackendEffort =
        updated.effort !== undefined ? updated.effort : (effort ?? null);
      if (updated.effort !== undefined && updated.effort !== effort) {
        saveSelectedEffort(provider, model, updated.effort);
      }
      const resolvedBackendOrchestrator =
        updated.orchestrator !== undefined ? updated.orchestrator : nextOrchestrator;
      const mergedThread = threadWithResolvedBinding({
        ...updated,
        effort: resolvedBackendEffort,
        ...(resolvedBackendOrchestrator !== undefined
          ? { orchestrator: resolvedBackendOrchestrator }
          : {}),
      });
      const pendingQueue = pendingQueuedRunsRef.current[threadId];
      const currentSnapshot = threadsMapRef.current[threadId];
      const nextThread = mergeThreadConfigUpdate(
        currentSnapshot,
        mergedThread,
        pendingQueue,
        Boolean(
          currentSnapshot &&
            (currentSnapshot.status === 'running' ||
              isRunningRef.current[threadId] ||
              activePollThreadsRef.current.has(threadId))
        )
      );
      if (currentSnapshot) {
        threadsMapRef.current = {
          ...threadsMapRef.current,
          [threadId]: nextThread,
        };
      }
      setThreadsMap((prev) => {
        const cur = prev[threadId];
        const isLiveTurn = Boolean(
          cur &&
            (cur.status === 'running' ||
              isRunningRef.current[threadId] ||
              activePollThreadsRef.current.has(threadId))
        );
        return {
          ...prev,
          [threadId]: mergeThreadConfigUpdate(
            cur,
            mergedThread,
            pendingQueuedRunsRef.current[threadId],
            isLiveTurn
          ),
        };
      });
      const summaryNext = toThreadSummary(nextThread);
      setKnownThreadsList((prev) => prev.map((t) => (t.id === threadId ? summaryNext : t)));
      notifyThreadsChanged();
      if (patch.workspaceId !== undefined) {
        window.dispatchEvent(
          new CustomEvent('kite:thread-workspace-assigned', {
            detail: { threadId, workspaceId: mergedThread.workspaceId ?? null },
          })
        );
      }

      void fetchDynamicModels(provider);
      void ensureDynamicAgents(provider);
    } catch (err) {
      console.error('[ChatView] update_chat_configuration error:', err);
    } finally {
      if (isMountedRef.current) setActiveDropdown(null);
    }
  };

  const handleUpdateConfigRef = useRef(handleUpdateConfig);
  handleUpdateConfigRef.current = handleUpdateConfig;

  useEffect(() => {
    if (agentId) return;
    const onAssignWorkspace = (e: Event) => {
      const custom = e as CustomEvent<{ threadId?: string; workspaceId?: string | null }>;
      const workspaceIdToAssign = custom.detail?.workspaceId;
      if (workspaceIdToAssign === undefined) return;
      const targetThreadId =
        custom.detail?.threadId ?? focusedThreadIdRef.current ?? null;
      if (!targetThreadId) return;
      void handleUpdateConfigRef.current(targetThreadId, {
        workspaceId: workspaceIdToAssign,
      });
    };
    window.addEventListener('kite:assign-thread-workspace', onAssignWorkspace);
    return () => {
      window.removeEventListener('kite:assign-thread-workspace', onAssignWorkspace);
    };
  }, [agentId]);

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
    isRefreshingModels,
    refreshModels,
    setFocusedThreadId,
    persistGrid,
    handleStartThreadFromHome,
    handleCreateNewThread,
    handleCreateNewThreadInLeaf,
    handleLoadThread,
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
