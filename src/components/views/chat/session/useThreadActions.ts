import {
  useCallback,
  useEffect,
  useRef,
  type Dispatch,
  type MutableRefObject,
  type SetStateAction,
} from 'react';
import { invokeCommand, rewindThreadTranscript } from '../../../../lib/ipc';
import { voiceSessionStore } from '../../../../lib/operator/voice/voiceSessionStore';
import { rebindDockScopeState, resolveDockScopeKey } from '../../../dock/dockScopeStore';
import { holdThreadSelection } from '../../../../lib/newThreadRequest';
import type { ChatItem } from '../../../../types';
import type { PlanActionPayload } from '../ChatPlanPanel';
import { expandBrowserContext } from '../browserContextChip';
import { isThreadCompacting } from '../chatItemHelpers';
import { expandCitations } from '../citationChip';
import { isDefaultDraftTitle, isEphemeralDraftId } from '../ephemeralDraft';
import { draftThreadRequest, type ChatDraftConfig } from '../hooks/useChatDraftConfig';
import { toThreadSummary, writeLastSelectedAgentThread } from '../hooks/useChatGridPersistence';
import {
  buildOptimisticUserTurnPayload,
  type InFlightSendEntry,
} from '../hooks/useChatTurnActions';
import { expandMentions } from '../mentionChip';
import {
  findLeafByThreadId,
  createThreadLeaf,
  getThreadIdsInTree,
  replaceLeafThread,
  type ThreadSplitNode,
} from '../threadSplitTree';
import type { ChatAttachment, ExtendedChatThread, QueuedRunItem } from '../types';
import {
  MAX_HYDRATED_THREADS_IN_MEMORY,
  emitSessionThreadTouched,
  evictExcessHydratedThreads,
} from './threadCache';

export interface UseThreadActionsParams {
  agentId: string | null | undefined;
  isMountedRef: MutableRefObject<boolean>;
  threadsMap: Record<string, ExtendedChatThread>;
  threadsMapRef: MutableRefObject<Record<string, ExtendedChatThread>>;
  setThreadsMap: Dispatch<SetStateAction<Record<string, ExtendedChatThread>>>;
  setKnownThreadsList: Dispatch<SetStateAction<ExtendedChatThread[]>>;
  knownThreadsListRef: MutableRefObject<ExtendedChatThread[]>;
  promptMapRef: MutableRefObject<Record<string, string>>;
  setPromptMap: Dispatch<SetStateAction<Record<string, string>>>;
  attachmentsMapRef: MutableRefObject<Record<string, ChatAttachment[]>>;
  writeAttachments: (threadId: string, attachments: ChatAttachment[]) => void;
  threadConnectionsRef: MutableRefObject<Record<string, string | null>>;
  selectThreadConnection: (threadId: string, connectionId: string | null) => Promise<void>;
  threadWithResolvedBinding: (thread: ExtendedChatThread) => ExtendedChatThread;
  splitTree: ThreadSplitNode | null;
  splitTreeRef: MutableRefObject<ThreadSplitNode | null>;
  gridThreadIdsRef: MutableRefObject<string[]>;
  focusedThreadIdRef: MutableRefObject<string | null>;
  commitSplitState: (
    nextTree: ThreadSplitNode | null,
    nextFocusedLeafId: string | null,
    options?: { clearMaximize?: boolean; persist?: boolean }
  ) => void;
  persistGrid: (nextTreeOrIds: ThreadSplitNode | string[] | null, nextFocused: string | null) => Promise<void>;
  persistAgentTabOrder: (orderedIds: string[]) => Promise<void>;
  ensureFullThreadHydrated?: (threadId: string) => Promise<void>;
  hydratedLruRef: MutableRefObject<string[]>;
  touchHydratedLru: (threadId: string | null | undefined) => void;
  getProtectedThreadIds: (extraId?: string | null) => string[];
  inFlightSendsRef: MutableRefObject<Map<string, InFlightSendEntry>>;
  markInFlightSend: (threadId: string, userItemId: string) => number;
  clearInFlightSend: (threadId: string, sendSeq: number) => void;
  activePollThreadsRef: MutableRefObject<Map<string, string>>;
  activePollRunsRef: MutableRefObject<Set<string>>;
  pendingQueuedRunsRef: MutableRefObject<Record<string, QueuedRunItem[] | undefined>>;
  backendDrainingCompactionQueueRef?: MutableRefObject<Set<string>>;
  compactionSettledFallbackRef?: MutableRefObject<Set<string>>;
  isRunning: Record<string, boolean>;
  isRunningRef: MutableRefObject<Record<string, boolean>>;
  setIsRunning: Dispatch<SetStateAction<Record<string, boolean>>>;
  rawHandleSendPrompt: (
    threadId: string,
    overridePrompt?: string,
    overrideThread?: ExtendedChatThread,
    planAction?: PlanActionPayload,
    overrideAttachments?: ChatAttachment[],
    sendOptions?: { preseededUserItem?: ChatItem }
  ) => Promise<boolean>;
  handleCancelTurn: (threadId: string, options?: { preserveChildren?: boolean }) => Promise<boolean>;
  reconcileThreadRef: MutableRefObject<(threadId: string) => Promise<void>>;
  notifyThreadsChanged: () => void;
}

export function useThreadActions({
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
  ensureFullThreadHydrated,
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
}: UseThreadActionsParams) {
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
    [
      attachmentsMapRef,
      selectThreadConnection,
      setPromptMap,
      setThreadsMap,
      threadConnectionsRef,
      threadsMapRef,
      writeAttachments,
    ]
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
    [promptMapRef]
  );

  useEffect(() => {
    // Union committed state with live refs so intermediate renders during
    // layout-effect thread switches never discard the incoming or outgoing draft.
    const activeIds = new Set<string>([
      ...getThreadIdsInTree(splitTree),
      ...getThreadIdsInTree(splitTreeRef.current),
      ...(focusedThreadIdRef.current ? [focusedThreadIdRef.current] : []),
    ]);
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
  }, [splitTree, splitTreeRef, focusedThreadIdRef, discardEphemeralDraft, hasRetainableDraftText, threadsMapRef]);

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
      if (threadsMapRef.current[threadId]?.hasEarlierItems && ensureFullThreadHydrated) {
        await ensureFullThreadHydrated(threadId);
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
      if (!thread || isThreadCompacting(thread.items)) return;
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
      if (isThreadCompacting(thread.items)) {
        handleQueuePrompt(threadId, text, explicitAttachments);
        return true;
      }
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
    [handleCancelTurn, handleQueuePrompt, handleSendPrompt, isRunning, isRunningRef, writeAttachments]
  );

  const prevRunningStateRef = useRef<Record<string, boolean>>({});
  useEffect(() => {
    const prevRunning = prevRunningStateRef.current;
    const nextRunning: Record<string, boolean> = {};
    for (const [tid, thread] of Object.entries(threadsMap)) {
      const currentlyRunning = Boolean(isRunning[tid]) || thread.status === 'running';
      nextRunning[tid] = currentlyRunning;
      const wasRunning = Boolean(prevRunning[tid]);
      if (wasRunning && !currentlyRunning && backendDrainingCompactionQueueRef?.current.has(tid)) {
        backendDrainingCompactionQueueRef.current.delete(tid);
        continue;
      }
      const compactionFallbackDrain =
        wasRunning && !currentlyRunning && Boolean(compactionSettledFallbackRef?.current.has(tid));
      if (compactionFallbackDrain) {
        compactionSettledFallbackRef?.current.delete(tid);
      }
      const queue = pendingQueuedRunsRef.current[tid] ?? thread.queuedRuns ?? [];
      const statusAllowsDrain =
        thread.status === 'idle' || (compactionFallbackDrain && thread.status === 'error');
      const failureAllowsDrain = !thread.turnFailure || compactionFallbackDrain;
      if (
        wasRunning &&
        !currentlyRunning &&
        statusAllowsDrain &&
        !thread.stoppedByBuilder &&
        !thread.pendingApproval &&
        !(thread.pendingUserInput?.questions && thread.pendingUserInput.questions.length > 0) &&
        failureAllowsDrain &&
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

  return {
    discardEphemeralDraft,
    hasRetainableDraftText,
    materializeEphemeralDraft,
    ensurePersistedThread,
    handleSendPrompt,
    handleRewindThread,
    handleUpdateQueuedRuns,
    handleQueuePrompt,
    handleSendNowQueuedRun,
    handleSteerPrompt,
  };
}
