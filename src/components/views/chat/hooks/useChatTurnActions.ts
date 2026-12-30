import { useState, useEffect, useRef, useCallback } from 'react';
import type { Dispatch, SetStateAction, MutableRefObject } from 'react';
import type { ChatItem } from '../../../../types';
import { invokeCommand } from '../../../../lib/ipc';
import {
  areLiveChatRunsEqual,
  fetchSharedLiveChatRuns,
  isLiveChatRunsFetchInFlight,
  subscribeLiveChatRuns,
} from '../../../../lib/liveChatRunsStore';
import type { ExtendedChatThread, ChatAttachment, LiveChatRun, QueuedRunItem } from '../types';
import type { PlanActionPayload } from '../ChatPlanPanel';
import type { ApprovalDecision } from '../ChatApprovalCard';
import { expandCitations } from '../citationChip';
import { expandMentions, mentionSpans } from '../mentionChip';
import { expandBrowserContext } from '../browserContextChip';
import { expandCrossProviderSwarmPrompt } from '../threadInteraction';
import { pollTurnUpdates } from '../turnPolling';
import { readThreadSendBinding } from './useChatConnectionBindings';
import { pruneThreadsMapLru } from './useChatGridPersistence';
import { DEFAULT_TAIL_LIMIT } from '../session/threadPrefetch';
import { resolveLoadTailOptions } from '../session/threadCache';

export function createClientUserItemId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return `u${crypto.randomUUID().replace(/-/g, '')}`;
  }
  return `u-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
}

export function buildOptimisticUserTurnPayload(
  rawPrompt: string,
  provider: string,
  attachments: ChatAttachment[],
  userItemId?: string
): { expandedPrompt: string; promptText: string; userItem: ChatItem } {
  const expandedPrompt = expandBrowserContext(expandMentions(expandCitations(rawPrompt)));
  const agentMentions = mentionSpans(rawPrompt).filter((span) => span.mention.kind === 'agent');
  const uniqueAgentMentions = Array.from(
    new Map(agentMentions.map((span) => [span.mention.id, span.mention])).values()
  );
  const basePromptText =
    uniqueAgentMentions.length > 0
      ? `${expandedPrompt}\n\n[Specialist routing: ${uniqueAgentMentions
          .map((m) => `@${m.label || m.id} (agent:${m.id})`)
          .join(', ')}]`
      : expandedPrompt;
  const promptText = expandCrossProviderSwarmPrompt(basePromptText, provider);

  const userItem: ChatItem = {
    id: userItemId || createClientUserItemId(),
    kind: 'user',
    text: expandedPrompt,
    title: null,
    detail: null,
    status: 'completed',
    streaming: false,
    exitCode: null,
    createdAtUnixMs: Date.now(),
    attachments,
  };

  return { expandedPrompt, promptText, userItem };
}

export interface InFlightSendEntry {
  sendSeq: number;
  userItemId: string;
}

export interface UseChatTurnActionsOptions {
  agentId?: string | null;
  threadsMap: Record<string, ExtendedChatThread>;
  threadsMapRef?: MutableRefObject<Record<string, ExtendedChatThread>>;
  setThreadsMap: Dispatch<SetStateAction<Record<string, ExtendedChatThread>>>;
  promptMap: Record<string, string>;
  setPromptMap: Dispatch<SetStateAction<Record<string, string>>>;
  attachmentsMap: Record<string, ChatAttachment[]>;
  writeAttachments: (threadId: string, attachments: ChatAttachment[]) => void;
  threadWithResolvedBinding: (thread: ExtendedChatThread) => ExtendedChatThread;
  notifyThreadsChanged: () => void;
  isMountedRef: MutableRefObject<boolean>;
  activePollRunsRef: MutableRefObject<Set<string>>;
  activePollThreadsRef?: MutableRefObject<Map<string, string>>;
  inFlightSendsRef?: MutableRefObject<Map<string, InFlightSendEntry>>;
  sendSeqRef?: MutableRefObject<Record<string, number>>;
  pendingQueuedRunsRef?: MutableRefObject<Record<string, QueuedRunItem[] | undefined>>;
  backendDrainingCompactionQueueRef?: MutableRefObject<Set<string>>;
  compactionSettledFallbackRef?: MutableRefObject<Set<string>>;
  reconcileThread?: (threadId: string) => Promise<void> | void;
  getProtectedThreadIds?: (extraId?: string | null) => string[];
  isThreadVisible?: (threadId: string) => boolean;
}

export function useChatTurnActions({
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
  reconcileThread,
  getProtectedThreadIds,
  isThreadVisible,
}: UseChatTurnActionsOptions) {
  const [isRunning, setIsRunningState] = useState<Record<string, boolean>>({});
  const isRunningRef = useRef<Record<string, boolean>>(isRunning);
  const localInFlightSendsRef = useRef<Map<string, InFlightSendEntry>>(new Map());
  const localSendSeqRef = useRef<Record<string, number>>({});
  const effectiveInFlightSendsRef = inFlightSendsRef ?? localInFlightSendsRef;
  const effectiveSendSeqRef = sendSeqRef ?? localSendSeqRef;
  const isThreadVisibleRef = useRef(isThreadVisible);
  isThreadVisibleRef.current = isThreadVisible;
  const [liveRuns, setLiveRuns] = useState<LiveChatRun[]>([]);
  const [hasCheckedLiveRuns, setHasCheckedLiveRuns] = useState(false);
  const isCheckingLiveRunsRef = useRef(false);

  const setIsRunning: Dispatch<SetStateAction<Record<string, boolean>>> = useCallback(
    (updater) => {
      const next =
        typeof updater === 'function' ? updater(isRunningRef.current) : updater;
      isRunningRef.current = next;
      setIsRunningState(next);
    },
    []
  );

  const attachPollRun = (
    threadId: string,
    runId: string,
    afterSeq = 0,
    markRunning = true
  ) => {
    if (!isMountedRef.current || !runId || activePollRunsRef.current.has(runId)) return;
    backendDrainingCompactionQueueRef?.current.delete(threadId);
    compactionSettledFallbackRef?.current.delete(threadId);
    activePollRunsRef.current.add(runId);
    activePollThreadsRef?.current.set(threadId, runId);
    if (markRunning) {
      setIsRunning((prev) => (prev[threadId] ? prev : { ...prev, [threadId]: true }));
    }
    void pollTurnUpdates({
      runId,
      threadId,
      afterSeq,
      agentId,
      isMountedRef,
      activePollRunsRef,
      activePollThreadsRef,
      setThreadsMap,
      setIsRunning,
      pendingQueuedRunsRef,
      backendDrainingCompactionQueueRef,
      compactionSettledFallbackRef,
      notifyThreadsChanged,
      reconcileThread,
      isThreadVisible: isThreadVisible
        ? (tid) => isThreadVisibleRef.current?.(tid) ?? true
        : undefined,
    });
  };

  const checkLiveRuns = async () => {
    if (isCheckingLiveRunsRef.current || isLiveChatRunsFetchInFlight()) return;
    isCheckingLiveRunsRef.current = true;
    try {
      const runs = await fetchSharedLiveChatRuns(true);
      if (isMountedRef.current && Array.isArray(runs)) {
        setLiveRuns((prev) => (areLiveChatRunsEqual(prev, runs) ? prev : runs));
        setHasCheckedLiveRuns(true);
      }
    } catch {
      // Ignore background failure or timeout
    } finally {
      isCheckingLiveRunsRef.current = false;
    }
  };

  // Shared deduplicated poll for live chat runs
  useEffect(() => {
    return subscribeLiveChatRuns((runs) => {
      if (!isMountedRef.current) return;
      setLiveRuns((prev) => (areLiveChatRunsEqual(prev, runs) ? prev : runs));
      setHasCheckedLiveRuns(true);
    });
  }, []);

  const handleApproval = async (
    threadId: string,
    decision: ApprovalDecision,
    requestId: string
  ) => {
    try {
      const updated = await invokeCommand<ExtendedChatThread>('respond_chat_approval', {
        threadId,
        decision,
        requestId,
      });
      if (isMountedRef.current) {
        setThreadsMap((prev) => ({ ...prev, [threadId]: updated }));
      }
      notifyThreadsChanged();
    } catch (err) {
      console.error('[ChatView] respond_chat_approval error:', err);
    }
  };

  const handleCancelTurn = async (
    threadId: string,
    options?: { preserveChildren?: boolean }
  ): Promise<boolean> => {
    const preserveChildren = Boolean(options?.preserveChildren);
    const payload = preserveChildren ? { threadId, preserveChildren: true } : { threadId };
    try {
      if (agentId) {
        await invokeCommand<void>('cancel_agent_chat_turn', payload);
      } else {
        await invokeCommand<void>('cancel_chat_turn', payload);
      }
      if (activePollThreadsRef) {
        const trackedRunId = activePollThreadsRef.current.get(threadId);
        if (trackedRunId) {
          activePollRunsRef.current.delete(trackedRunId);
          activePollThreadsRef.current.delete(threadId);
        }
      } else {
        activePollRunsRef.current.clear();
      }
      if (!isMountedRef.current) return true;
      setIsRunning((prev) => ({ ...prev, [threadId]: false }));
      setThreadsMap((prev) => {
        const t = prev[threadId];
        return t
          ? {
              ...prev,
              [threadId]: {
                ...t,
                status: 'idle',
                stoppedByBuilder: preserveChildren ? Boolean(t.stoppedByBuilder) : true,
              },
            }
          : prev;
      });
      notifyThreadsChanged();
      return true;
    } catch (err) {
      console.error('[ChatView] cancel_chat_turn error:', err);
      return false;
    }
  };

  const handleSendPrompt = async (
    threadId: string,
    overridePrompt?: string,
    overrideThread?: ExtendedChatThread,
    planAction?: PlanActionPayload,
    overrideAttachments?: ChatAttachment[],
    sendOptions?: { preseededUserItem?: ChatItem }
  ): Promise<boolean> => {
    const thread = overrideThread || threadsMapRef?.current[threadId] || threadsMap[threadId];
    const rawPrompt = (overridePrompt !== undefined ? overridePrompt : promptMap[threadId] || '').trim();
    const isBareCompactionPrompt = /^\/(compact|compress)(?:\s|$)/i.test(rawPrompt);
    const currentAttachments = isBareCompactionPrompt
      ? []
      : overrideAttachments !== undefined
        ? overrideAttachments
        : (attachmentsMap[threadId] || []);
    const preseededUserItem = sendOptions?.preseededUserItem;
    const { expandedPrompt, promptText, userItem } = buildOptimisticUserTurnPayload(
      rawPrompt,
      thread?.provider ?? '',
      currentAttachments,
      preseededUserItem?.id
    );
    const resolvedUserItem = preseededUserItem
      ? preseededUserItem
      : isBareCompactionPrompt
        ? { ...userItem, internalCompaction: true }
        : userItem;

    if (
      !promptText &&
      currentAttachments.length === 0 &&
      thread &&
      !isRunningRef.current[threadId]
    ) {
      if ((thread.queuedRuns?.length ?? 0) > 0) {
        const [nextQueued, ...restQueue] = thread.queuedRuns!;
        const updatedThread: ExtendedChatThread = {
          ...thread,
          queuedRuns: restQueue,
          stoppedByBuilder: false,
        };
        setThreadsMap((prev) => ({
          ...prev,
          [threadId]: {
            ...(prev[threadId] || updatedThread),
            queuedRuns: restQueue,
            stoppedByBuilder: false,
          },
        }));
        void invokeCommand('update_chat_configuration', {
          threadId,
          queuedRuns: restQueue,
        });
        return handleSendPrompt(
          threadId,
          nextQueued.text,
          updatedThread,
          planAction,
          nextQueued.attachments ?? []
        );
      }
      if (thread.stoppedByBuilder || thread.turnFailure?.kind === 'usageLimit') {
        const resumedThread: ExtendedChatThread = {
          ...thread,
          stoppedByBuilder: false,
          turnFailure: undefined,
        };
        return handleSendPrompt(threadId, 'Continue', resumedThread, planAction, []);
      }
    }

    if (expandedPrompt.length > 120_000) return false;
    if (
      (!expandedPrompt && currentAttachments.length === 0) ||
      !thread ||
      (!preseededUserItem && isRunningRef.current[threadId])
    ) {
      return false;
    }

    if (overridePrompt === undefined) {
      setPromptMap((prev) => ({ ...prev, [threadId]: '' }));
    }
    if (overrideAttachments === undefined && !isBareCompactionPrompt) {
      writeAttachments(threadId, []);
    }

    const boundThread = threadWithResolvedBinding(thread);
    const sendBinding = readThreadSendBinding(boundThread);

    const protectedIds = getProtectedThreadIds ? getProtectedThreadIds(threadId) : [threadId];
    const sendSeq = (effectiveSendSeqRef.current[threadId] ?? 0) + 1;
    effectiveSendSeqRef.current[threadId] = sendSeq;
    effectiveInFlightSendsRef.current.set(threadId, {
      sendSeq,
      userItemId: resolvedUserItem.id,
    });

    if (threadsMapRef) {
      const currentSnapshot = threadsMapRef.current[threadId] || boundThread;
      const alreadyHasUserItemSync = currentSnapshot.items.some(
        (item) => item.id === resolvedUserItem.id
      );
      const nextItemsSync = alreadyHasUserItemSync
        ? currentSnapshot.items
        : [...currentSnapshot.items, resolvedUserItem];
      threadsMapRef.current = {
        ...threadsMapRef.current,
        [threadId]: {
          ...currentSnapshot,
          items: nextItemsSync,
          status: 'running',
          unread: false,
          stoppedByBuilder: false,
          turnFailure: undefined,
          ...sendBinding,
        },
      };
    }

    setThreadsMap((prev) => {
      const t = prev[threadId] || boundThread;
      const alreadyHasUserItem = t.items.some((item) => item.id === resolvedUserItem.id);
      const bindingPatch = readThreadSendBinding(boundThread);
      const bindingMatches = (Object.keys(bindingPatch) as Array<keyof typeof bindingPatch>).every(
        (key) => (t as unknown as Record<string, unknown>)[key] === bindingPatch[key]
      );
      if (
        prev[threadId] &&
        alreadyHasUserItem &&
        t.status === 'running' &&
        !t.unread &&
        !t.stoppedByBuilder &&
        !t.turnFailure &&
        bindingMatches
      ) {
        return prev;
      }
      const nextItems = alreadyHasUserItem ? t.items : [...t.items, resolvedUserItem];
      const { [threadId]: _reordered, ...rest } = prev;
      const updated = {
        ...rest,
        [threadId]: {
          ...t,
          items: nextItems,
          status: 'running' as const,
          unread: false,
          stoppedByBuilder: false,
          turnFailure: undefined,
          ...bindingPatch,
        },
      };
      return pruneThreadsMapLru(updated, protectedIds);
    });
    setIsRunning((prev) => (prev[threadId] ? prev : { ...prev, [threadId]: true }));

    try {
      let res: {
        schemaVersion: number;
        runId: string;
        thread: ExtendedChatThread;
        queuedBehindCompaction?: boolean;
        queuedRunId?: string;
        compactionAlreadyActive?: boolean;
      };

      const displayPromptField =
        promptText !== expandedPrompt ? { displayPrompt: expandedPrompt } : {};

      const sendTailOptions = resolveLoadTailOptions(threadsMapRef?.current[threadId], DEFAULT_TAIL_LIMIT);
      if (agentId) {
        res = await invokeCommand('start_agent_chat_turn', {
          agentId,
          threadId,
          prompt: promptText,
          ...displayPromptField,
          userItemId: resolvedUserItem.id,
          mode: thread.mode,
          provider: thread.provider,
          ...(thread.orchestrator ? { orchestrator: thread.orchestrator } : {}),
          attachments: currentAttachments,
          planAction,
          ...(sendTailOptions ?? {}),
          ...sendBinding,
        });
      } else {
        res = await invokeCommand('start_chat_turn', {
          threadId,
          prompt: promptText,
          ...displayPromptField,
          userItemId: resolvedUserItem.id,
          mode: thread.mode,
          provider: thread.provider,
          model: thread.model ?? null,
          effort: thread.effort ?? null,
          ...(thread.orchestrator ? { orchestrator: thread.orchestrator } : {}),
          attachments: currentAttachments,
          planAction,
          ...(sendTailOptions ?? {}),
          ...sendBinding,
        });
      }

      if (!isMountedRef.current) return true;
      if (!res || !res.thread || !res.thread.id) {
        const errMsg =
          (res as { error?: string } | null)?.error ||
          'Failed to start chat turn: missing thread response.';
        throw new Error(errMsg);
      }
      const queuedBehindCompaction = Boolean(
        res.queuedBehindCompaction || res.compactionAlreadyActive
      );
      if (queuedBehindCompaction && pendingQueuedRunsRef) {
        pendingQueuedRunsRef.current[threadId] = res.thread?.queuedRuns;
      }
      const mergeStartedThread = (existing: ExtendedChatThread | undefined): ExtendedChatThread => {
        if (queuedBehindCompaction) {
          return res.thread;
        }
        const preservedQueue =
          existing?.queuedRuns !== undefined ? existing.queuedRuns : res.thread?.queuedRuns;
        const baseNext =
          preservedQueue !== undefined
            ? { ...res.thread, queuedRuns: preservedQueue }
            : res.thread;
        if (
          existing &&
          activePollThreadsRef?.current.get(threadId) === res.runId &&
          existing.status === 'running' &&
          (existing.items?.length ?? 0) >= (baseNext.items?.length ?? 0)
        ) {
          const existingChars = (existing.items ?? []).reduce(
            (acc, it) => acc + (it.text?.length ?? 0) + (it.detail?.length ?? 0),
            0
          );
          const baseChars = (baseNext.items ?? []).reduce(
            (acc, it) => acc + (it.text?.length ?? 0) + (it.detail?.length ?? 0),
            0
          );
          if (
            (existing.items?.length ?? 0) > (baseNext.items?.length ?? 0) ||
            existingChars > baseChars
          ) {
            return {
              ...baseNext,
              items: existing.items,
              loadedFromIndex: existing.loadedFromIndex,
              hasEarlierItems: existing.hasEarlierItems,
              totalItemsCount: existing.totalItemsCount,
              earlierTurnIndex: existing.earlierTurnIndex,
              earlierChangedFilesSummary: existing.earlierChangedFilesSummary,
            };
          }
        }
        return baseNext;
      };
      if (threadsMapRef) {
        threadsMapRef.current = {
          ...threadsMapRef.current,
          [threadId]: mergeStartedThread(threadsMapRef.current[threadId]),
        };
      }
      setThreadsMap((prev) => {
        const nextThread = mergeStartedThread(prev[threadId]);
        const { [threadId]: _reordered, ...rest } = prev;
        const updated = {
          ...rest,
          [threadId]: nextThread,
        };
        return pruneThreadsMapLru(updated, protectedIds);
      });
      if (res.thread?.status === 'idle') {
        setIsRunning((prev) => ({ ...prev, [threadId]: false }));
      }
      attachPollRun(threadId, res.runId, 0, res.thread?.status !== 'idle');
      if (effectiveInFlightSendsRef.current.get(threadId)?.sendSeq === sendSeq) {
        effectiveInFlightSendsRef.current.delete(threadId);
      }
      notifyThreadsChanged();
      return true;
    } catch (err: any) {
      if (effectiveInFlightSendsRef.current.get(threadId)?.sendSeq === sendSeq) {
        effectiveInFlightSendsRef.current.delete(threadId);
      }
      for (const item of currentAttachments) {
        void invokeCommand('release_chat_attachment', { threadId, resourceId: item.resourceId });
      }
      console.error('[ChatView] start turn error:', err);
      if (!isMountedRef.current) return false;
      setIsRunning((prev) => ({ ...prev, [threadId]: false }));
      const errItem: ChatItem = {
        id: `err-${Date.now()}`,
        kind: 'error',
        text: err?.message || 'Failed to start chat turn. Ensure provider CLI is installed.',
        title: 'Execution Error',
        detail: null,
        status: 'failed',
        streaming: false,
        exitCode: 1,
        createdAtUnixMs: Date.now(),
        attachments: [],
      };
      setThreadsMap((prev) => {
        const t = prev[threadId];
        return t ? { ...prev, [threadId]: { ...t, items: [...t.items, errItem], status: 'error' } } : prev;
      });
      return false;
    } finally {
      if (effectiveInFlightSendsRef.current.get(threadId)?.sendSeq === sendSeq) {
        effectiveInFlightSendsRef.current.delete(threadId);
      }
    }
  };

  const handleUserInputResponse = async (
    threadId: string,
    answers: Record<string, string | string[]>
  ) => {
    try {
      await invokeCommand('respond_chat_user_input', {
        threadId,
        answers,
      });
      if (isMountedRef.current) {
        setThreadsMap((prev) => {
          const existing = prev[threadId];
          if (!existing) return prev;
          const nextStatus = existing.pendingApproval ? 'waiting' : 'running';
          return {
            ...prev,
            [threadId]: {
              ...existing,
              pendingUserInput: null,
              status: nextStatus,
            },
          };
        });
      }
      notifyThreadsChanged();
    } catch (err) {
      console.error('[ChatView] respond_chat_user_input error:', err);
    }
  };

  return {
    isRunning,
    isRunningRef,
    setIsRunning,
    liveRuns,
    hasCheckedLiveRuns,
    checkLiveRuns,
    attachPollRun,
    handleApproval,
    handleCancelTurn,
    handleSendPrompt,
    handleUserInputResponse,
  };
}
