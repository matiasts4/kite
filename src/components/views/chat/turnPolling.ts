import type React from 'react';
import type { ChatItem, ContextUsageFacts, SubagentRun } from '../../../types';
import { invokeCommand } from '../../../lib/ipc';
import { ExtendedChatThread, type QueuedRunItem, ReflectionCandidate } from './types';
import { isInternalDispatchItem } from './chatItemHelpers';
import { withTimeout } from './chatSessionUtils';

export interface PollTurnOptions {
  runId: string;
  threadId: string;
  afterSeq: number;
  agentId?: string | null;
  isMountedRef: React.MutableRefObject<boolean>;
  activePollRunsRef: React.MutableRefObject<Set<string>>;
  activePollThreadsRef?: React.MutableRefObject<Map<string, string>>;
  setThreadsMap: React.Dispatch<React.SetStateAction<Record<string, ExtendedChatThread>>>;
  setIsRunning: React.Dispatch<React.SetStateAction<Record<string, boolean>>>;
  pendingQueuedRunsRef?: React.MutableRefObject<Record<string, QueuedRunItem[] | undefined>>;
  backendDrainingCompactionQueueRef?: React.MutableRefObject<Set<string>>;
  compactionSettledFallbackRef?: React.MutableRefObject<Set<string>>;
  notifyThreadsChanged: () => void;
  reconcileThread?: (threadId: string) => Promise<void> | void;
  consecutiveErrors?: number;
  isThreadVisible?: (threadId: string) => boolean;
}

export interface TurnPollTiming {
  waitMs: number;
  delayMs: number;
}

export function resolveTurnPollTiming(
  threadId: string,
  isThreadVisible?: (threadId: string) => boolean
): TurnPollTiming {
  if (
    typeof document !== 'undefined' &&
    (document.hidden ||
      document.documentElement?.getAttribute('data-window-state') === 'minimized')
  ) {
    return { waitMs: 1200, delayMs: 1000 };
  }
  if (isThreadVisible && !isThreadVisible(threadId)) {
    return { waitMs: 1000, delayMs: 350 };
  }
  return { waitMs: 350, delayMs: 16 };
}

const IN_FLIGHT_ITEM_STATUSES = new Set([
  'inProgress',
  'running',
  'pending',
  'in_progress',
  'started',
]);

const MAX_TRANSIENT_POLL_RETRIES = 5;

type PendingApprovalEntry = NonNullable<ExtendedChatThread['pendingApproval']>;

function approvalRequestKey(approval: PendingApprovalEntry | null | undefined): string | null {
  if (!approval || typeof approval !== 'object') return null;
  const raw =
    (typeof approval.id === 'string' && approval.id.trim()) ||
    (typeof (approval as { requestId?: unknown }).requestId === 'string' &&
      ((approval as { requestId?: string }).requestId ?? '').trim()) ||
    '';
  return raw || null;
}

function seedPendingApprovals(target: ExtendedChatThread): PendingApprovalEntry[] {
  const queue: PendingApprovalEntry[] = [];
  const seen = new Set<string>();
  if (Array.isArray(target.pendingApprovals)) {
    for (const entry of target.pendingApprovals) {
      if (!entry) continue;
      const key = approvalRequestKey(entry);
      if (key && seen.has(key)) continue;
      if (key) seen.add(key);
      queue.push(entry);
    }
  }
  if (target.pendingApproval) {
    const key = approvalRequestKey(target.pendingApproval);
    if (!key || !seen.has(key)) {
      queue.unshift(target.pendingApproval);
    }
  }
  return queue;
}

function enqueuePendingApproval(
  queue: PendingApprovalEntry[],
  approval: PendingApprovalEntry
): void {
  const key = approvalRequestKey(approval);
  if (key) {
    const existingIdx = queue.findIndex((item) => approvalRequestKey(item) === key);
    if (existingIdx >= 0) {
      queue[existingIdx] = approval;
      return;
    }
  }
  queue.push(approval);
}

function resolvePendingApproval(
  queue: PendingApprovalEntry[],
  requestId?: string,
  decision?: string
): void {
  if (decision === 'denyAndStop') {
    queue.length = 0;
    return;
  }
  const trimmed = typeof requestId === 'string' ? requestId.trim() : '';
  if (!trimmed) {
    queue.shift();
    return;
  }
  const idx = queue.findIndex((item) => approvalRequestKey(item) === trimmed);
  if (idx >= 0) {
    queue.splice(idx, 1);
  }
}

const lastAppliedSeqByPoller = new WeakMap<Set<string>, Map<string, number>>();

function getLastAppliedSeq(activePollRuns: Set<string>, runId: string): number {
  return lastAppliedSeqByPoller.get(activePollRuns)?.get(runId) ?? 0;
}

function setLastAppliedSeq(activePollRuns: Set<string>, runId: string, seq: number): void {
  let map = lastAppliedSeqByPoller.get(activePollRuns);
  if (!map) {
    map = new Map<string, number>();
    lastAppliedSeqByPoller.set(activePollRuns, map);
  }
  const prev = map.get(runId) ?? 0;
  if (seq > prev) {
    map.set(runId, seq);
  }
}

/**
 * Applies a streaming assistant text delta idempotently using the backend's
 * authoritative UTF-16 code-unit `offset` when present. Prevents mid-stream
 * `reconcileThread` / `switchToThread` snapshots or replayed batches from
 * duplicating or triplicating streamed lines.
 */
export function applyDeltaTextIdempotent(
  currentText: string,
  deltaText: string,
  offset?: number
): string {
  if (!deltaText) return currentText;
  if (typeof offset === 'number' && Number.isFinite(offset) && offset >= 0) {
    const safeOffset = Math.floor(offset);
    const end = safeOffset + deltaText.length;
    if (currentText.length >= end && currentText.slice(safeOffset, end) === deltaText) {
      return currentText;
    }
    if (safeOffset === currentText.length) {
      return currentText + deltaText;
    }
    if (safeOffset < currentText.length) {
      if (currentText.length >= end) {
        return currentText;
      }
      return currentText.slice(0, safeOffset) + deltaText;
    }
    return currentText + deltaText;
  }
  return currentText + deltaText;
}

const TERMINAL_SUBAGENT_STATUSES = new Set([
  'completed',
  'failed',
  'killed',
  'cancelled',
  'canceled',
  'stopped',
  'interrupted',
]);

function isActiveAsyncSubagentItem(
  it: ChatItem,
  subagentRuns?: SubagentRun[] | null
): boolean {
  const isSubagent = it.toolKind === 'subagent' || Boolean(it.subagentMeta);
  if (!isSubagent) return false;
  const meta = it.subagentMeta;
  const childThreadId = meta?.childThreadId?.trim();
  const subagentId = meta?.subagentId?.trim();
  if (!childThreadId && !subagentId) return false;
  const matchedRun = (subagentRuns ?? []).find(
    (run) =>
      (childThreadId && run.childThreadId === childThreadId) ||
      (subagentId && (run.subagentId === subagentId || run.parentToolCallId === it.id))
  );
  if (matchedRun) {
    const runStatus = String(matchedRun.status ?? '').toLowerCase();
    return (
      Boolean(matchedRun.childThreadId?.trim() || childThreadId) &&
      !TERMINAL_SUBAGENT_STATUSES.has(runStatus)
    );
  }
  if (!childThreadId) return false;
  const metaStatus = String(meta?.status ?? it.status ?? '').toLowerCase();
  return !TERMINAL_SUBAGENT_STATUSES.has(metaStatus);
}

function settleInFlightItems(
  items: ChatItem[],
  finalItemStatus: 'completed' | 'failed',
  subagentRuns?: SubagentRun[] | null,
  preserveAsyncSubagents = true
): ChatItem[] {
  let changed = false;
  const next = items.map((it) => {
    if (preserveAsyncSubagents && isActiveAsyncSubagentItem(it, subagentRuns)) {
      return it;
    }
    const isStreaming = Boolean(it.streaming);
    const isInFlightStatus = IN_FLIGHT_ITEM_STATUSES.has(String(it.status ?? ''));
    if (!isStreaming && !isInFlightStatus) {
      return it;
    }
    changed = true;
    return {
      ...it,
      streaming: false,
      status: isInFlightStatus ? finalItemStatus : it.status,
    };
  });
  return changed ? next : items;
}

function stopPollingRun(
  runId: string,
  threadId: string,
  activePollRunsRef: React.MutableRefObject<Set<string>>,
  activePollThreadsRef: React.MutableRefObject<Map<string, string>> | undefined,
  setIsRunning: React.Dispatch<React.SetStateAction<Record<string, boolean>>>
): void {
  activePollRunsRef.current.delete(runId);
  lastAppliedSeqByPoller.get(activePollRunsRef.current)?.delete(runId);
  const currentThreadRunId = activePollThreadsRef?.current.get(threadId);
  if (currentThreadRunId && currentThreadRunId !== runId) {
    return;
  }
  if (currentThreadRunId === runId) {
    activePollThreadsRef?.current.delete(threadId);
  }
  setIsRunning((prev) => ({ ...prev, [threadId]: false }));
}

export async function pollTurnUpdates({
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
  consecutiveErrors = 0,
  isThreadVisible,
}: PollTurnOptions): Promise<void> {
  if (!isMountedRef.current || !activePollRunsRef.current.has(runId)) return;
  const { waitMs, delayMs } = resolveTurnPollTiming(threadId, isThreadVisible);
  try {
    const pollPromise = invokeCommand<{
      schemaVersion: number;
      runId: string;
      nextSequence: number;
      finished?: boolean;
      hasMore?: boolean;
      resyncRequired?: boolean;
      error?: string;
      events: Array<{
        sequence: number;
        kind: 'status' | 'upsert' | 'delta' | 'remove' | 'finished' | 'approvalOpened' | 'approvalResolved' | 'reflectionCandidate' | 'contextUsage';
        status?: 'idle' | 'running' | 'waiting' | 'error';
        item?: ChatItem;
        itemId?: string;
        beforeItemId?: string;
        text?: string;
        offset?: number;
        ok?: boolean;
        stoppedByBuilder?: boolean;
        wasCompaction?: boolean;
        compactionDrainingQueue?: boolean;
        queuedRuns?: QueuedRunItem[];
        approval?: any;
        requestId?: string;
        decision?: string;
        candidate?: ReflectionCandidate;
        contextUsage?: ContextUsageFacts;
      }>;
    }>(
      agentId ? 'read_agent_chat_turn_updates' : 'read_chat_turn_updates',
      agentId
        ? {
            agentId,
            threadId,
            runId,
            afterSequence: afterSeq,
            waitMs,
          }
        : {
            runId,
            threadId,
            afterSequence: afterSeq,
            waitMs,
          }
    );

    const res = await withTimeout(pollPromise, 15000, `pollTurnUpdates(${runId})`);

    if (!isMountedRef.current || !activePollRunsRef.current.has(runId)) return;

    if (res && typeof res.error === 'string' && res.error.trim().length > 0) {
      throw new Error(res.error);
    }

    if (res && Array.isArray(res.events) && res.events.length > 0) {
      const priorAppliedSeq = getLastAppliedSeq(activePollRunsRef.current, runId);
      const events = res.events.filter(
        (ev) => typeof ev.sequence !== 'number' || ev.sequence <= 0 || ev.sequence > priorAppliedSeq
      );
      let maxBatchSeq = priorAppliedSeq;
      for (const ev of events) {
        if (typeof ev.sequence === 'number' && ev.sequence > maxBatchSeq) {
          maxBatchSeq = ev.sequence;
        }
      }
      if (maxBatchSeq > priorAppliedSeq) {
        setLastAppliedSeq(activePollRunsRef.current, runId, maxBatchSeq);
      }
      const hasMore = Boolean(res.hasMore);
      const hasFinishedEvent = events.some(
        (ev) =>
          ev.kind === 'finished' ||
          (ev.kind === 'status' && (ev.status === 'idle' || ev.status === 'error'))
      );
      const resyncRequired = Boolean(res.resyncRequired);
      const isTerminal = !hasMore && Boolean(res.finished || hasFinishedEvent);

      if (events.length > 0) {
        console.debug(
          `[ChatSession] Run ${runId} received ${events.length} events (nextSeq=${res.nextSequence}, finished=${Boolean(res.finished)}, resync=${resyncRequired})`
        );
      }

      if (events.length > 0 || isTerminal) {
        setThreadsMap((prevMap) => {
          const target = prevMap[threadId];
          if (!target) return prevMap;
          let items = [...target.items];
          let status = target.status;
          const pendingApprovals = seedPendingApprovals(target);
          let pendingApproval = pendingApprovals[0] ?? null;
          let reflectionCandidate = target.reflectionCandidate;
          let stoppedByBuilder = Boolean(target.stoppedByBuilder);
          let contextUsage = target.contextUsage;
          let queuedRuns = target.queuedRuns;

          for (const ev of events) {
            if (ev.kind === 'status' && ev.status) {
              status = ev.status;
              if (ev.status === 'running') {
                stoppedByBuilder = false;
                reflectionCandidate = null;
              }
              if (ev.status === 'idle' || ev.status === 'error') {
                items = settleInFlightItems(
                  items,
                  ev.status === 'error' ? 'failed' : 'completed',
                  target.subagentRuns,
                  !stoppedByBuilder
                );
              }
            } else if (ev.kind === 'upsert' && ev.item) {
              const idx = items.findIndex((it) => it.id === ev.item!.id);
              if (idx >= 0) {
                const prev = items[idx];
                const prevText = prev.text ?? '';
                const nextText = ev.item.text ?? '';
                const hasToolsAfter = items
                  .slice(idx + 1)
                  .some((later) => later.kind === 'tool' || later.kind === 'command');
                const isContentUpdate =
                  nextText.length > prevText.length ||
                  (hasToolsAfter &&
                    nextText.trim().length > 0 &&
                    (Boolean(ev.item.streaming) || nextText !== prevText));
                const moveToTail =
                  ev.item.kind === 'assistant' &&
                  isContentUpdate &&
                  idx + 1 < items.length &&
                  !items
                    .slice(idx + 1)
                    .some((later) => later.kind === 'user' && !isInternalDispatchItem(later));
                items[idx] =
                  prev.createdAtUnixMs && prev.createdAtUnixMs > 0
                    ? { ...ev.item, createdAtUnixMs: prev.createdAtUnixMs }
                    : ev.item;
                if (moveToTail) {
                  const [moved] = items.splice(idx, 1);
                  items.push(moved);
                }
              } else {
                const beforeIdx = ev.beforeItemId
                  ? items.findIndex((it) => it.id === ev.beforeItemId)
                  : -1;
                if (beforeIdx >= 0) items.splice(beforeIdx, 0, ev.item);
                else items.push(ev.item);
              }
            } else if (ev.kind === 'remove' && ev.itemId) {
              items = items.filter((it) => it.id !== ev.itemId);
            } else if (ev.kind === 'delta' && ev.itemId && ev.text) {
              const idx = items.findIndex((it) => it.id === ev.itemId);
              if (idx >= 0) {
                const moveToTail =
                  items[idx].kind === 'assistant' &&
                  idx + 1 < items.length &&
                  !items
                    .slice(idx + 1)
                    .some((later) => later.kind === 'user' && !isInternalDispatchItem(later));
                items[idx] = {
                  ...items[idx],
                  text: applyDeltaTextIdempotent(items[idx].text ?? '', ev.text, ev.offset),
                  streaming: true,
                };
                if (moveToTail) {
                  const [moved] = items.splice(idx, 1);
                  items.push(moved);
                }
              } else {
                items.push({
                  id: ev.itemId,
                  kind: 'assistant',
                  text: ev.text,
                  title: null,
                  detail: null,
                  status: 'inProgress',
                  streaming: true,
                  exitCode: null,
                  createdAtUnixMs: Date.now(),
                  attachments: [],
                });
              }
            } else if (ev.kind === 'approvalOpened' && ev.approval) {
              enqueuePendingApproval(pendingApprovals, ev.approval);
              pendingApproval = pendingApprovals[0] ?? null;
              status = 'waiting';
            } else if (ev.kind === 'approvalResolved') {
              resolvePendingApproval(pendingApprovals, ev.requestId, ev.decision);
              pendingApproval = pendingApprovals[0] ?? null;
              if (pendingApprovals.length > 0 && ev.decision !== 'denyAndStop') {
                status = 'waiting';
              }
            } else if (ev.kind === 'reflectionCandidate' && ev.candidate) {
              reflectionCandidate = ev.candidate;
            } else if (ev.kind === 'contextUsage' && ev.contextUsage) {
              contextUsage = ev.contextUsage;
            } else if (ev.kind === 'finished') {
              status = ev.ok === false ? 'error' : 'idle';
              stoppedByBuilder = Boolean(ev.stoppedByBuilder);
              if (Array.isArray(ev.queuedRuns)) {
                queuedRuns = ev.queuedRuns;
                if (pendingQueuedRunsRef) {
                  pendingQueuedRunsRef.current[threadId] = ev.queuedRuns;
                }
              }
              if (ev.compactionDrainingQueue === true) {
                backendDrainingCompactionQueueRef?.current.add(threadId);
                compactionSettledFallbackRef?.current.delete(threadId);
              } else if (ev.wasCompaction === true && !stoppedByBuilder) {
                backendDrainingCompactionQueueRef?.current.delete(threadId);
                compactionSettledFallbackRef?.current.add(threadId);
              }
              items = settleInFlightItems(
                items,
                ev.ok === false && !ev.stoppedByBuilder ? 'failed' : 'completed',
                target.subagentRuns,
                !stoppedByBuilder
              );
            }
          }

          if (isTerminal) {
            if (status === 'running') {
              status = 'idle';
            }
            if (status !== 'waiting') {
              items = settleInFlightItems(
                items,
                status === 'error' || stoppedByBuilder ? 'failed' : 'completed',
                target.subagentRuns,
                !stoppedByBuilder
              );
            }
          }

          return {
            ...prevMap,
            [threadId]: {
              ...target,
              items,
              status,
              pendingApproval,
              pendingApprovals: pendingApprovals.length > 0 ? pendingApprovals : undefined,
              reflectionCandidate,
              stoppedByBuilder,
              contextUsage,
              ...(queuedRuns !== undefined ? { queuedRuns } : {}),
            },
          };
        });

        const shouldRefreshNotifications = events.some(
          (ev) => (ev.kind === 'approvalOpened' && Boolean(ev.approval)) || ev.kind === 'finished'
        );
        if (shouldRefreshNotifications && typeof window !== 'undefined') {
          window.dispatchEvent(new CustomEvent('kite:notifications-refresh'));
        }
      }

      if (isTerminal) {
        console.log(`[ChatSession] Run ${runId} completed. Removing poller.`);
        stopPollingRun(
          runId,
          threadId,
          activePollRunsRef,
          activePollThreadsRef,
          setIsRunning
        );
        void reconcileThread?.(threadId);
        notifyThreadsChanged();
      } else {
        if (resyncRequired) {
          void reconcileThread?.(threadId);
        }
        setTimeout(() => {
          if (isMountedRef.current && activePollRunsRef.current.has(runId)) {
            void pollTurnUpdates({
              runId,
              threadId,
              afterSeq: res.nextSequence,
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
              consecutiveErrors: 0,
              isThreadVisible,
            });
          }
        }, hasMore ? 0 : events.length > 0 ? delayMs : Math.max(50, delayMs));
      }
    } else if (res?.finished) {
      console.log(`[ChatSession] Run ${runId} finished without events. Removing poller.`);
      stopPollingRun(
        runId,
        threadId,
        activePollRunsRef,
        activePollThreadsRef,
        setIsRunning
      );
      setThreadsMap((prev) => {
        const t = prev[threadId];
        if (!t) return prev;
        const settledStatus = t.status === 'running' ? 'idle' : t.status;
        return {
          ...prev,
          [threadId]: {
            ...t,
            items:
              settledStatus === 'waiting'
                ? t.items
                : settleInFlightItems(
                    t.items,
                    settledStatus === 'error' ? 'failed' : 'completed'
                  ),
            status: settledStatus,
          },
        };
      });
      void reconcileThread?.(threadId);
      notifyThreadsChanged();
    } else {
      if (res?.resyncRequired) {
        void reconcileThread?.(threadId);
      }
      setTimeout(() => {
        if (isMountedRef.current && activePollRunsRef.current.has(runId)) {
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
            notifyThreadsChanged,
            reconcileThread,
            consecutiveErrors: 0,
            isThreadVisible,
          });
        }
      }, Math.max(50, delayMs));
    }
  } catch (err) {
    if (!isMountedRef.current || !activePollRunsRef.current.has(runId)) return;
    const nextErrors = consecutiveErrors + 1;
    if (nextErrors <= MAX_TRANSIENT_POLL_RETRIES) {
      const backoffMs = Math.min(8000, 1000 * Math.pow(2, nextErrors - 1));
      console.warn(
        `[ChatView] Polling attempt ${nextErrors}/${MAX_TRANSIENT_POLL_RETRIES} failed for run ${runId}; retrying in ${backoffMs}ms:`,
        err
      );
      setTimeout(() => {
        if (isMountedRef.current && activePollRunsRef.current.has(runId)) {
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
            notifyThreadsChanged,
            reconcileThread,
            consecutiveErrors: nextErrors,
            isThreadVisible,
          });
        }
      }, backoffMs);
      return;
    }

    console.warn('[ChatView] Polling updates exhausted retries:', err);
    stopPollingRun(
      runId,
      threadId,
      activePollRunsRef,
      activePollThreadsRef,
      setIsRunning
    );
    setThreadsMap((prev) => {
      const t = prev[threadId];
      if (!t) return prev;
      const settledStatus = t.status === 'running' ? 'idle' : t.status;
      return {
        ...prev,
        [threadId]: {
          ...t,
          items: settleInFlightItems(t.items, 'failed'),
          status: settledStatus,
        },
      };
    });
    void reconcileThread?.(threadId);
    notifyThreadsChanged();
  }
}
