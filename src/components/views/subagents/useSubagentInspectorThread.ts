import { useEffect, useMemo, useRef, useState } from 'react';
import {
  getThreadOrchestrationSnapshot,
  getThreadSubagentDetail,
  getThreadSwarmState,
} from '../../../lib/ipc/chat';
import {
  setActiveSubagentInspection,
  type OpenRightDockSubagentDetail,
} from '../../../lib/subagentNav';
import { isEphemeralDraftId } from '../../../lib/ephemeralDraft';
import { groupTranscriptRows } from '../chat/ChatItemRow';
import { dedupeSubagentRuns } from '../chat/SubagentActivityCard';
import {
  applySubagentEvent,
  countRunningSubagents,
  type ChatSubagentEventPayload,
} from '../chat/hooks/useSubagentEvents';
import type { ApprovalRequest, ExtendedChatThread, SubagentRun } from '../chat/types';
import {
  filterInspectorSteps,
  isRunBlocked,
  type InspectorMode,
} from './subagentInspectorHelpers';

interface UseSubagentInspectorThreadArgs {
  workspaceId: string | null;
  activeThreadId: string | null;
  selectedThreadId?: string | null;
  isInspectingThread?: boolean;
  enabled?: boolean;
  requestedTarget: OpenRightDockSubagentDetail | null;
  mode: InspectorMode;
  selectedSubagentId: string | null;
  onAutoSwarmMode: () => void;
}

export function useSubagentInspectorThread({
  workspaceId,
  activeThreadId,
  selectedThreadId = null,
  isInspectingThread = true,
  enabled = true,
  requestedTarget,
  mode,
  selectedSubagentId,
  onAutoSwarmMode,
}: UseSubagentInspectorThreadArgs) {
  // Always probe the currently selected conversation when enabled so top-level Swarm
  // visibility stays accurate without waiting to open This Thread, while skipping
  // hidden inspector probes.
  const probedThreadId =
    !enabled && !isInspectingThread
      ? null
      : activeThreadId ??
        (selectedThreadId && !isEphemeralDraftId(selectedThreadId) ? selectedThreadId : null);
  const [thread, setThread] = useState<ExtendedChatThread | null>(null);
  const [fetching, setFetching] = useState(() => Boolean(probedThreadId));
  const [resolvedThreadId, setResolvedThreadId] = useState<string | null>(null);
  const [childApproval, setChildApproval] = useState<ApprovalRequest | null>(null);
  const hydratedKeyRef = useRef<string | null>(null);
  const loadedThreadIdRef = useRef<string | null>(null);

  const loading = Boolean(activeThreadId) && (fetching || resolvedThreadId !== activeThreadId);

  useEffect(() => {
    hydratedKeyRef.current = null;
    if (!probedThreadId) {
      loadedThreadIdRef.current = null;
      setThread(null);
      setChildApproval(null);
      setResolvedThreadId(null);
      setFetching(false);
      return;
    }
    if (loadedThreadIdRef.current === probedThreadId && !requestedTarget) {
      setResolvedThreadId(probedThreadId);
      setFetching(false);
      return;
    }
    if (loadedThreadIdRef.current !== probedThreadId) {
      loadedThreadIdRef.current = null;
    }
    setThread((prev) => (prev?.id === probedThreadId ? prev : null));
    setChildApproval(null);
    let cancelled = false;
    setFetching(true);
    void getThreadOrchestrationSnapshot(probedThreadId)
      .then((snap) => {
        if (cancelled || !snap) return;
        loadedThreadIdRef.current = probedThreadId;
        setThread((prev) => {
          const base: ExtendedChatThread =
            prev && prev.id === probedThreadId
              ? prev
              : {
                  schemaVersion: 1,
                  revision: '0',
                  id: probedThreadId,
                  profileId: null,
                  provider: snap.provider ?? ('' as ExtendedChatThread['provider']),
                  title: snap.title ?? '',
                  items: [],
                  subagentRuns: [],
                  swarmState: null,
                  mode: 'acceptEdits',
                  plan: false,
                  model: snap.model ?? null,
                  status: 'idle',
                  usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
                  workspaceId: snap.workspaceId ?? workspaceId ?? null,
                  pinned: false,
                  createdAtUnixMs: Date.now(),
                  updatedAtUnixMs: Date.now(),
                };
          return {
            ...base,
            title: snap.title || base.title,
            provider: snap.provider || base.provider,
            model: snap.model ?? base.model,
            workspaceId: snap.workspaceId ?? base.workspaceId,
            status: snap.status ?? base.status,
            pendingApproval: snap.pendingApproval ?? base.pendingApproval ?? null,
            subagentRuns:
              snap.subagentRuns.length > 0 ? snap.subagentRuns : base.subagentRuns ?? [],
            swarmState: snap.swarmState ?? base.swarmState ?? null,
          };
        });
        if (isInspectingThread && !requestedTarget && !snap.subagentRuns.length && snap.swarmState) {
          onAutoSwarmMode();
        }
      })
      .catch(() => {
        if (!cancelled) setThread(null);
      })
      .finally(() => {
        if (!cancelled) {
          setResolvedThreadId(probedThreadId);
          setFetching(false);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [probedThreadId, requestedTarget, isInspectingThread]);

  useEffect(() => {
    if (
      !probedThreadId ||
      typeof window === 'undefined' ||
      !('__TAURI_INTERNALS__' in window)
    ) {
      return;
    }
    let unlistenSub: (() => void) | undefined;
    let unlistenSwarm: (() => void) | undefined;
    let cancelled = false;
    const handleEvent = (payload: ChatSubagentEventPayload | undefined) => {
      if (!payload || payload.threadId !== probedThreadId) return;
      setThread((prev) => {
        if (prev && prev.id === probedThreadId) {
          return applySubagentEvent(prev, payload);
        }
        if (payload.kind === 'swarmStateUpdated' && payload.swarmState) {
          return {
            schemaVersion: 1,
            revision: '0',
            id: probedThreadId,
            profileId: null,
            provider: '' as ExtendedChatThread['provider'],
            title: '',
            items: [],
            subagentRuns: [],
            swarmState: payload.swarmState,
            mode: 'acceptEdits',
            plan: false,
            model: null,
            status: 'running',
            usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
            workspaceId: workspaceId ?? null,
            pinned: false,
            createdAtUnixMs: Date.now(),
            updatedAtUnixMs: Date.now(),
          };
        }
        return prev;
      });
    };
    void import('@tauri-apps/api/event')
      .then(async ({ listen }) => {
        const stopSub = await listen<ChatSubagentEventPayload>('chat-subagent-event', (event) => {
          handleEvent(event.payload);
        });
        if (cancelled) {
          stopSub();
          return;
        }
        unlistenSub = stopSub;
        const stopSwarm = await listen<ChatSubagentEventPayload>('chat-swarm-event', (event) => {
          handleEvent(event.payload);
        });
        if (cancelled) {
          stopSwarm();
          return;
        }
        unlistenSwarm = stopSwarm;
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
      unlistenSub?.();
      unlistenSwarm?.();
    };
  }, [probedThreadId, workspaceId]);

  // Live updates arrive through `chat-subagent-event` / `chat-swarm-event` above and step
  // transcripts hydrate lazily via `getThreadSubagentDetail`, so `kite:threads-changed`
  // never re-downloads the whole parent thread here.

  const runs = useMemo<SubagentRun[]>(() => {
    const existing = dedupeSubagentRuns(thread?.subagentRuns);
    if (existing.length > 0) return existing;
    if (
      thread &&
      !thread.parentThreadId &&
      thread.startedByAgent &&
      (thread.sideChat || Boolean(thread.subagentRole?.trim()))
    ) {
      const items = thread.items ?? [];
      const firstUserPrompt = items.find(
        (it) => it.kind === 'user' && !(it as { internalDispatch?: boolean }).internalDispatch && Boolean(it.text?.trim()),
      )?.text?.trim();
      const filteredSteps = filterInspectorSteps(items, firstUserPrompt || thread.title);
      const hasPending = Boolean(thread.pendingApproval || thread.pendingUserInput);
      const rawStatus = thread.status;
      const status = hasPending || rawStatus === 'waiting'
        ? 'waiting'
        : rawStatus === 'running'
          ? 'running'
          : rawStatus === 'error'
            ? 'failed'
            : 'completed';
      const createdAt = thread.createdAtUnixMs ?? thread.updatedAtUnixMs ?? 0;
      const updatedAt = thread.updatedAtUnixMs ?? createdAt;
      return [
        {
          subagentId: thread.id,
          parentThreadId: thread.id,
          parentToolCallId: thread.id,
          childThreadId: thread.id,
          role: thread.subagentRole?.trim() || thread.title?.trim() || 'Subagent',
          status,
          prompt: firstUserPrompt || thread.title || null,
          provider: thread.provider,
          model: thread.model ?? null,
          workspaceMode: 'inherit',
          stepCount: filteredSteps.length,
          items,
          startedAtUnixMs: createdAt,
          updatedAtUnixMs: updatedAt,
        },
      ];
    }
    return existing;
  }, [thread]);
  const swarmState = thread?.swarmState ?? null;

  useEffect(() => {
    if (!thread) return;
    window.dispatchEvent(
      new CustomEvent('kite:subagent-activity-count', {
        detail: { threadId: thread.id, count: countRunningSubagents(thread) },
      }),
    );
  }, [thread]);

  const activeRun = useMemo(() => {
    if (runs.length === 0) return null;
    if (selectedSubagentId) {
      const exact = runs.find(
        (r) =>
          r.subagentId === selectedSubagentId ||
          r.parentToolCallId === selectedSubagentId ||
          r.childThreadId === selectedSubagentId,
      );
      if (exact) return exact;
    }
    return runs.length === 1 ? runs[0] : null;
  }, [runs, selectedSubagentId]);

  const visibleSteps = useMemo(
    () => filterInspectorSteps(activeRun?.items, activeRun?.prompt),
    [activeRun?.items, activeRun?.prompt],
  );

  const groupedRows = useMemo(() => groupTranscriptRows(visibleSteps), [visibleSteps]);

  useEffect(() => {
    return () => {
      setActiveSubagentInspection(null);
    };
  }, []);

  useEffect(() => {
    if (!isInspectingThread || !activeThreadId) {
      setActiveSubagentInspection(null);
      return;
    }
    if (!thread) return;
    if (mode === 'swarm' && swarmState) {
      setActiveSubagentInspection({
        threadId: thread.id,
        swarmId: swarmState.swarmId,
        mode: 'swarm',
        workspaceId,
      });
    } else if (activeRun) {
      setActiveSubagentInspection({
        threadId: thread.id,
        subagentId: activeRun.subagentId,
        childThreadId: activeRun.childThreadId ?? null,
        mode: 'subagent',
        workspaceId,
      });
    } else if (!loading) {
      setActiveSubagentInspection(null);
    }
  }, [
    isInspectingThread,
    activeThreadId,
    loading,
    thread?.id,
    mode,
    swarmState?.swarmId,
    activeRun?.subagentId,
    activeRun?.childThreadId,
    workspaceId,
  ]);

  const hydratedItemCount = activeRun?.items?.length ?? 0;
  const reportedStepCount = activeRun?.stepCount ?? 0;
  useEffect(() => {
    if (!isInspectingThread || !thread || !activeRun) return;
    const needsHydration =
      visibleSteps.length === 0 || reportedStepCount > hydratedItemCount;
    if (!needsHydration) return;
    const hydrationKey = `${thread.id}:${activeRun.subagentId}:${activeRun.status ?? ''}:${reportedStepCount}:${hydratedItemCount}:${activeRun.updatedAtUnixMs ?? 0}`;
    if (hydratedKeyRef.current === hydrationKey) return;
    hydratedKeyRef.current = hydrationKey;
    let cancelled = false;
    void getThreadSubagentDetail(thread.id, activeRun.subagentId)
      .then((detail) => {
        if (cancelled || !detail) return;
        setThread((prev) =>
          prev
            ? applySubagentEvent(prev, {
                kind: 'subagentRunUpdated',
                threadId: prev.id,
                run: detail,
              })
            : prev,
        );
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [
    isInspectingThread,
    thread?.id,
    activeRun?.subagentId,
    activeRun?.status,
    activeRun?.updatedAtUnixMs,
    reportedStepCount,
    hydratedItemCount,
    visibleSteps.length,
  ]);

  useEffect(() => {
    const childTid = activeRun?.childThreadId;
    if (!isInspectingThread || !childTid || !isRunBlocked(activeRun?.status)) {
      setChildApproval(null);
      return;
    }
    let cancelled = false;
    void getThreadOrchestrationSnapshot(childTid)
      .then((snap) => {
        if (cancelled || !snap) return;
        setChildApproval(snap.pendingApproval ?? null);
      })
      .catch(() => {
        if (!cancelled) setChildApproval(null);
      });
    return () => {
      cancelled = true;
    };
  }, [isInspectingThread, activeRun?.childThreadId, activeRun?.status, activeRun?.updatedAtUnixMs]);

  useEffect(() => {
    if (!isInspectingThread || !thread || !swarmState || swarmState.posts.length > 0) return;
    let cancelled = false;
    void getThreadSwarmState(thread.id)
      .then((latest) => {
        if (cancelled || !latest) return;
        setThread((prev) =>
          prev
            ? applySubagentEvent(prev, {
                kind: 'swarmStateUpdated',
                threadId: prev.id,
                swarmState: latest,
              })
            : prev,
        );
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [isInspectingThread, thread?.id, swarmState?.swarmId]);

  return {
    thread,
    setThread,
    loading,
    runs,
    swarmState,
    activeRun,
    visibleSteps,
    groupedRows,
    childApproval,
    setChildApproval,
  };
}
