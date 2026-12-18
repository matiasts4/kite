import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  listAgentChatSummaries,
  listAllAgentChatSummaries,
  listAllSubagentRuns,
  listChatSummaries,
  listLiveChatRuns,
  type GlobalSubagentEntry,
} from '../../../lib/ipc/chat';
import { listAgents } from '../../../lib/ipc/agents';
import {
  getActiveAgentTerminals,
  isPlainShellEngine,
  type ActiveAgentTerminal,
} from '../../../lib/terminalRegistry';
import type { AgentProfile, Workspace } from '../../../types';
import { engineDisplayNames, type ChatThreadSummary } from '../../sidebar/types';
import type { ChatSubagentEventPayload } from '../chat/hooks/useSubagentEvents';
import type { LiveChatRun } from '../chat/types';
import {
  isThreadActiveInCurrentSession,
  recordSessionThreadActivity,
  subscribeSessionThreadActivity,
} from '../../../lib/sessionThreadActivity';
import { formatInspectorModelName } from './swarmBoardHelpers';
import { isRunActive, isRunBlocked } from './subagentInspectorHelpers';

export type AllThreadsEntryKind = 'thread' | 'agent-chat' | 'terminal';
export type AllThreadsEntryStatus = 'running' | 'waiting' | 'unread' | 'error' | 'idle';
export type AllThreadsHistoryScope = 'session' | 'all';

export interface AllThreadsAgentEntry {
  id: string;
  kind: AllThreadsEntryKind;
  threadId?: string | null;
  agentId?: string | null;
  agentName?: string | null;
  sessionId?: string | null;
  title: string;
  provider: string | null;
  modelLabel: string | null;
  workspaceId: string | null;
  workspaceName: string | null;
  status: AllThreadsEntryStatus;
  unread: boolean;
  activityLine: string | null;
  startedAtUnixMs?: number | null;
  updatedAtUnixMs: number;
  subagents: GlobalSubagentEntry[];
  subagentCount: number;
  liveSubagentCount: number;
  waitingSubagentCount: number;
  subagentsLoaded: boolean;
  subagentsLoading: boolean;
}

export interface AllThreadsSummaryCounts {
  totalCount: number;
  liveCount: number;
  runningCount: number;
  waitingCount: number;
  unreadCount: number;
  subagentTotalCount: number;
  subagentLiveCount: number;
  subagentWaitingCount: number;
}

export interface UseAllThreadsAgentsOptions {
  enabled?: boolean;
  workspaces?: Workspace[];
}

interface AgentThreadRecord {
  agent: AgentProfile;
  summary: ChatThreadSummary;
}

function summarizeLoadedSubagents(entries: GlobalSubagentEntry[]) {
  let live = 0;
  let waiting = 0;
  for (const s of entries) {
    if (s.hasPendingApproval || isRunBlocked(s.run.status)) {
      waiting += 1;
      live += 1;
    } else if (isRunActive(s.run.status)) {
      live += 1;
    }
  }
  return { total: entries.length, live, waiting };
}

function summarizeFromThreadSummary(summary: ChatThreadSummary) {
  const activeArr = Array.isArray(summary.activeSubagents) ? summary.activeSubagents : [];
  let fallbackWaiting = 0;
  for (const s of activeArr) {
    if (isRunBlocked(s.status)) {
      fallbackWaiting += 1;
    }
  }
  const waiting =
    typeof summary.waitingSubagentCount === 'number'
      ? Math.max(0, summary.waitingSubagentCount)
      : fallbackWaiting;
  const live =
    typeof summary.liveSubagentCount === 'number'
      ? Math.max(waiting, summary.liveSubagentCount)
      : Math.max(waiting, activeArr.length);
  const total =
    typeof summary.subagentCount === 'number'
      ? Math.max(live, summary.subagentCount)
      : live;
  return { total, live, waiting };
}

function patchThreadSubagentsList(
  entries: GlobalSubagentEntry[],
  payload: ChatSubagentEventPayload,
): { next: GlobalSubagentEntry[]; matched: boolean } {
  if (payload.kind === 'subagentRunRemoved') {
    const targetSid = payload.subagentId?.trim() || null;
    const targetCallId = payload.parentToolCallId?.trim() || null;
    if (!targetSid && !targetCallId) return { next: entries, matched: false };
    let matched = false;
    const filtered = entries.filter((entry) => {
      const hit =
        (targetSid && entry.run.subagentId === targetSid) ||
        (targetCallId && entry.run.parentToolCallId === targetCallId);
      if (hit) matched = true;
      return !hit;
    });
    return { next: matched ? filtered : entries, matched };
  }

  let matched = false;
  const updated = entries.map((entry) => {
    if (payload.kind === 'subagentRunUpdated' && payload.run) {
      const incoming = payload.run;
      if (
        entry.run.subagentId === incoming.subagentId ||
        (incoming.parentToolCallId &&
          entry.run.parentToolCallId === incoming.parentToolCallId) ||
        (incoming.childThreadId && entry.run.childThreadId === incoming.childThreadId)
      ) {
        matched = true;
        return {
          ...entry,
          run: {
            ...entry.run,
            ...incoming,
            stalled: Boolean(incoming.stalled),
            stalledSinceUnixMs: incoming.stalled ? (incoming.stalledSinceUnixMs ?? null) : null,
            stallReason: incoming.stalled ? (incoming.stallReason ?? null) : null,
            items: [],
          },
        };
      }
    }

    if (payload.kind === 'subagentStepsUpdated' && payload.subagentId) {
      if (
        entry.run.subagentId === payload.subagentId ||
        entry.run.parentToolCallId === payload.subagentId ||
        (payload.childThreadId && entry.run.childThreadId === payload.childThreadId)
      ) {
        matched = true;
        const progressed =
          (payload.stepCount ?? 0) > (entry.run.stepCount ?? 0) ||
          (payload.updatedAtUnixMs ?? 0) > (entry.run.updatedAtUnixMs ?? 0);
        return {
          ...entry,
          run: {
            ...entry.run,
            status: payload.status ?? entry.run.status,
            stepCount: Math.max(entry.run.stepCount ?? 0, payload.stepCount ?? 0),
            latestActivity:
              payload.latestActivity !== undefined
                ? payload.latestActivity
                : entry.run.latestActivity,
            model: payload.model ?? entry.run.model,
            provider: payload.provider ?? entry.run.provider,
            updatedAtUnixMs: payload.updatedAtUnixMs ?? entry.run.updatedAtUnixMs,
            ...(progressed
              ? { stalled: false, stalledSinceUnixMs: null, stallReason: null }
              : {}),
          },
        };
      }
    }

    return entry;
  });

  return { next: matched ? updated : entries, matched };
}

function entryStatusPriority(entry: AllThreadsAgentEntry): number {
  if (entry.status === 'waiting' || entry.waitingSubagentCount > 0) return 0;
  if (entry.status === 'running' || entry.liveSubagentCount > 0) return 1;
  if (entry.status === 'unread' || entry.unread) return 2;
  if (entry.status === 'error') return 3;
  return 4;
}

function isStandaloneArgosSubagent(item: {
  parentThreadId?: string | null;
  startedByAgent?: boolean;
  sideChat?: boolean;
  subagentRole?: string | null;
}): boolean {
  if (item.parentThreadId) return false;
  return Boolean(item.startedByAgent && (item.sideChat || item.subagentRole?.trim()));
}

function classifyThreadStatus(
  summary: ChatThreadSummary,
  liveRun?: LiveChatRun,
): AllThreadsEntryStatus {
  if (
    liveRun?.needsYou ||
    summary.status === 'waiting' ||
    Boolean(summary.pendingApproval) ||
    Boolean(summary.pendingUserInput)
  ) {
    return 'waiting';
  }
  if (liveRun || summary.status === 'running') {
    return 'running';
  }
  if (summary.status === 'error') {
    return 'error';
  }
  if (summary.unread) {
    return 'unread';
  }
  return 'idle';
}

function classifyTerminalStatus(term: ActiveAgentTerminal): AllThreadsEntryStatus {
  if (term.state === 'waitingForYou') return 'waiting';
  if (term.state === 'working') return 'running';
  if (term.state === 'done') return 'unread';
  return 'idle';
}

function readAgentTerminalsSafe(): ActiveAgentTerminal[] {
  if (typeof getActiveAgentTerminals !== 'function') return [];
  try {
    return getActiveAgentTerminals().filter(
      (t) => t.state !== 'exited' && !isPlainShellEngine(t.engine),
    );
  } catch (err) {
    console.warn('[useAllThreadsAgents] Failed to read terminal registry:', err);
    return [];
  }
}

export function focusAllThreadsEntry(entry: AllThreadsAgentEntry): void {
  if (entry.kind === 'terminal' && entry.sessionId) {
    if (entry.workspaceId) {
      window.dispatchEvent(
        new CustomEvent('kite:select-workspace', {
          detail: { workspaceId: entry.workspaceId },
        }),
      );
    }
    window.dispatchEvent(new CustomEvent('kite:navigate-mode', { detail: { mode: 'code' } }));
    window.dispatchEvent(
      new CustomEvent('kite:focus-terminal-session', {
        detail: { sessionId: entry.sessionId, workspaceId: entry.workspaceId },
      }),
    );
    return;
  }
  if (entry.kind === 'agent-chat' && entry.threadId) {
    recordSessionThreadActivity(entry.threadId);
    window.dispatchEvent(
      new CustomEvent('kite:select-thread', {
        detail: {
          threadId: entry.threadId,
          ...(entry.agentId ? { agentId: entry.agentId } : {}),
          mode: 'agent',
        },
      }),
    );
    return;
  }
  if (entry.threadId) {
    recordSessionThreadActivity(entry.threadId);
    window.dispatchEvent(
      new CustomEvent('kite:select-thread', {
        detail: { threadId: entry.threadId },
      }),
    );
  }
}

export function useAllThreadsAgents({
  enabled = true,
  workspaces = [],
}: UseAllThreadsAgentsOptions = {}) {
  const [chatSummaries, setChatSummaries] = useState<ChatThreadSummary[]>([]);
  const [agentThreads, setAgentThreads] = useState<AgentThreadRecord[]>([]);
  const [liveRuns, setLiveRuns] = useState<LiveChatRun[]>([]);
  const [agents, setAgents] = useState<AgentProfile[]>([]);
  const [terminals, setTerminals] = useState<ActiveAgentTerminal[]>(() => readAgentTerminalsSafe());
  const [subagentsByThread, setSubagentsByThread] = useState<
    Record<string, GlobalSubagentEntry[]>
  >({});
  const [loadingSubagentsByThread, setLoadingSubagentsByThread] = useState<
    Record<string, boolean>
  >({});
  const [loading, setLoading] = useState(false);
  const [historyScope, setHistoryScope] = useState<AllThreadsHistoryScope>('session');
  const [sessionActivityVersion, setSessionActivityVersion] = useState(0);

  useEffect(() => {
    return subscribeSessionThreadActivity(() => {
      setSessionActivityVersion((v) => v + 1);
    });
  }, []);

  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const mountedRef = useRef(true);
  const refreshTimerRef = useRef<number | null>(null);
  const staleWhileHiddenRef = useRef(false);
  const lastEmittedDockSummaryRef = useRef<string>('');
  const expandedThreadsRef = useRef<Set<string>>(new Set());
  const subagentsByThreadRef = useRef<Record<string, GlobalSubagentEntry[]>>(subagentsByThread);
  subagentsByThreadRef.current = subagentsByThread;
  const threadRefreshTimersRef = useRef<Map<string, number>>(new Map());

  const loadThreadSubagents = useCallback(async (threadId: string) => {
    const trimmed = threadId.trim();
    if (!trimmed || typeof listAllSubagentRuns !== 'function') return;
    setLoadingSubagentsByThread((prev) =>
      prev[trimmed] ? prev : { ...prev, [trimmed]: true },
    );
    try {
      const snap = await listAllSubagentRuns({
        threadId: trimmed,
        includeHistory: true,
        limit: 120,
      });
      if (!mountedRef.current) return;
      setSubagentsByThread((prev) => ({
        ...prev,
        [trimmed]: Array.isArray(snap?.runs) ? snap.runs : [],
      }));
    } catch (err) {
      console.warn(`[useAllThreadsAgents] Failed to load subagents for ${trimmed}:`, err);
    } finally {
      if (mountedRef.current) {
        setLoadingSubagentsByThread((prev) => {
          if (!prev[trimmed]) return prev;
          const next = { ...prev };
          delete next[trimmed];
          return next;
        });
      }
    }
  }, []);

  const scheduleThreadSubagentsRefresh = useCallback(
    (threadId: string) => {
      if (!enabledRef.current || threadRefreshTimersRef.current.has(threadId)) return;
      const timer = window.setTimeout(() => {
        threadRefreshTimersRef.current.delete(threadId);
        if (!enabledRef.current || !expandedThreadsRef.current.has(threadId)) return;
        void loadThreadSubagents(threadId);
      }, 200);
      threadRefreshTimersRef.current.set(threadId, timer);
    },
    [loadThreadSubagents],
  );

  const setThreadSubagentsExpanded = useCallback(
    (threadId: string, expanded: boolean) => {
      const trimmed = threadId.trim();
      if (!trimmed) return;
      if (expanded) {
        expandedThreadsRef.current.add(trimmed);
        void loadThreadSubagents(trimmed);
      } else {
        expandedThreadsRef.current.delete(trimmed);
      }
    },
    [loadThreadSubagents],
  );

  const refresh = useCallback(async () => {
    if (!enabledRef.current) return;
    const useBatchedAgentSummaries = typeof listAllAgentChatSummaries === 'function';
    const [nextSummaries, nextLiveRuns, nextAgents, batchedAgentSummaries] = await Promise.all([
      typeof listChatSummaries === 'function'
        ? listChatSummaries().catch((err) => {
            console.warn('[useAllThreadsAgents] Failed to load chat summaries:', err);
            return [] as ChatThreadSummary[];
          })
        : Promise.resolve([] as ChatThreadSummary[]),
      typeof listLiveChatRuns === 'function'
        ? listLiveChatRuns().catch((err) => {
            console.warn('[useAllThreadsAgents] Failed to load live chat runs:', err);
            return [] as LiveChatRun[];
          })
        : Promise.resolve([] as LiveChatRun[]),
      typeof listAgents === 'function'
        ? listAgents().catch((err) => {
            console.warn('[useAllThreadsAgents] Failed to load agent profiles:', err);
            return [] as AgentProfile[];
          })
        : Promise.resolve([] as AgentProfile[]),
      useBatchedAgentSummaries
        ? listAllAgentChatSummaries().catch((err) => {
            console.warn('[useAllThreadsAgents] Failed to load batched agent chat summaries:', err);
            return [] as ChatThreadSummary[];
          })
        : Promise.resolve(null),
    ]);

    const agentById = new Map<string, AgentProfile>();
    for (const ag of nextAgents) {
      if (ag?.id) agentById.set(ag.id, ag);
    }

    let nextAgentThreads: AgentThreadRecord[] = [];
    if (batchedAgentSummaries !== null) {
      nextAgentThreads = batchedAgentSummaries.map((summary) => {
        const matchedAgent =
          (summary.profileId ? agentById.get(summary.profileId) : undefined) ??
          (nextAgents.length === 1 ? nextAgents[0] : undefined);
        const agent: AgentProfile =
          matchedAgent ??
          ({
            id: summary.profileId || 'agent',
            name: 'Agent',
            engine: summary.provider || 'claude',
          } as AgentProfile);
        return { agent, summary };
      });
    } else if (typeof listAgentChatSummaries === 'function' && nextAgents.length > 0) {
      const boundedAgents = nextAgents.slice(0, 12);
      const perAgentLists = await Promise.all(
        boundedAgents.map(async (agent) => {
          const list = await listAgentChatSummaries(agent.id).catch((err) => {
            console.warn(`[useAllThreadsAgents] Failed to load summaries for agent ${agent.id}:`, err);
            return [] as ChatThreadSummary[];
          });
          return list.map((summary) => ({ agent, summary }));
        }),
      );
      nextAgentThreads = perAgentLists.flat();
    }

    if (!mountedRef.current) return;
    setChatSummaries(Array.isArray(nextSummaries) ? nextSummaries : []);
    setLiveRuns(Array.isArray(nextLiveRuns) ? nextLiveRuns : []);
    setAgents(Array.isArray(nextAgents) ? nextAgents : []);
    setAgentThreads(nextAgentThreads);
    setTerminals(readAgentTerminalsSafe());

    // Keep currently expanded threads fresh on explicit/lifecycle refresh
    for (const expandedTid of expandedThreadsRef.current) {
      void loadThreadSubagents(expandedTid);
    }
  }, [loadThreadSubagents]);

  const scheduleRefresh = useCallback(() => {
    if (!enabledRef.current || refreshTimerRef.current !== null) return;
    refreshTimerRef.current = window.setTimeout(() => {
      refreshTimerRef.current = null;
      if (!enabledRef.current) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') {
        staleWhileHiddenRef.current = true;
        return;
      }
      void refresh();
    }, 200);
  }, [refresh]);

  useEffect(() => {
    mountedRef.current = true;
    if (!enabled) {
      setLoading(false);
      return;
    }
    let cancelled = false;
    setLoading(true);
    void refresh().finally(() => {
      if (!cancelled && mountedRef.current) {
        setLoading(false);
      }
    });
    return () => {
      cancelled = true;
    };
  }, [enabled, refresh]);

  useEffect(() => {
    mountedRef.current = true;
    if (!enabled) {
      if (refreshTimerRef.current !== null) {
        window.clearTimeout(refreshTimerRef.current);
        refreshTimerRef.current = null;
      }
      return;
    }
    let cancelled = false;

    const onThreadsRefresh = () => scheduleRefresh();
    const onTerminalUpdate = () => {
      if (mountedRef.current && enabledRef.current) {
        setTerminals(readAgentTerminalsSafe());
      }
    };
    const onVisible = () => {
      if (document.visibilityState === 'visible' && staleWhileHiddenRef.current) {
        staleWhileHiddenRef.current = false;
        scheduleRefresh();
      }
    };

    const isTauri = typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;
    window.addEventListener('kite:threads-changed', onThreadsRefresh);
    if (!isTauri) {
      window.addEventListener('kite:thread-settled', onThreadsRefresh);
    }
    window.addEventListener('kite:agent-turn-settled', onThreadsRefresh);
    window.addEventListener('kite:terminal-agent-update', onTerminalUpdate);
    document.addEventListener('visibilitychange', onVisible);

    let unlistenSettled: (() => void) | undefined;
    let unlistenSub: (() => void) | undefined;
    if (isTauri) {
      void import('@tauri-apps/api/event')
        .then(async ({ listen }) => {
          const stopSettled = await listen('kite:thread-settled', () => {
            scheduleRefresh();
          });
          if (cancelled) {
            stopSettled();
            return;
          }
          unlistenSettled = stopSettled;

          const stopSub = await listen<ChatSubagentEventPayload>('chat-subagent-event', (ev) => {
            const payload = ev.payload;
            if (!payload?.threadId || !mountedRef.current || !enabledRef.current) return;
            const tid = payload.threadId;
            if (expandedThreadsRef.current.has(tid) && subagentsByThreadRef.current[tid]) {
              setSubagentsByThread((prev) => {
                const currentList = prev[tid];
                if (!currentList) return prev;
                const { next, matched } = patchThreadSubagentsList(currentList, payload);
                if (!matched) {
                  scheduleThreadSubagentsRefresh(tid);
                  return prev;
                }
                if (next === currentList) return prev;
                return { ...prev, [tid]: next };
              });
              return;
            }
            // Collapsed thread: ignore high-frequency step ticks; only refresh counts on run lifecycle changes.
            if (payload.kind === 'subagentRunUpdated' || payload.kind === 'subagentRunRemoved') {
              scheduleRefresh();
            }
          });
          if (cancelled) {
            stopSub();
            return;
          }
          unlistenSub = stopSub;
        })
        .catch((err) => {
          console.warn('[useAllThreadsAgents] Failed to subscribe to Tauri events:', err);
        });
    }

    return () => {
      cancelled = true;
      mountedRef.current = false;
      window.removeEventListener('kite:threads-changed', onThreadsRefresh);
      if (!isTauri) {
        window.removeEventListener('kite:thread-settled', onThreadsRefresh);
      }
      window.removeEventListener('kite:agent-turn-settled', onThreadsRefresh);
      window.removeEventListener('kite:terminal-agent-update', onTerminalUpdate);
      document.removeEventListener('visibilitychange', onVisible);
      if (refreshTimerRef.current !== null) {
        window.clearTimeout(refreshTimerRef.current);
        refreshTimerRef.current = null;
      }
      for (const timer of threadRefreshTimersRef.current.values()) {
        window.clearTimeout(timer);
      }
      threadRefreshTimersRef.current.clear();
      unlistenSettled?.();
      unlistenSub?.();
    };
  }, [enabled, scheduleRefresh, scheduleThreadSubagentsRefresh]);

  const workspaceNameById = useMemo(() => {
    const map = new Map<string, string>();
    for (const ws of workspaces) {
      if (ws?.id) {
        map.set(ws.id, ws.displayName || ws.id);
      }
    }
    return map;
  }, [workspaces]);

  const allEntries = useMemo<AllThreadsAgentEntry[]>(() => {
    const liveByThread = new Map<string, LiveChatRun>();
    for (const run of liveRuns) {
      if (run?.threadId) {
        liveByThread.set(run.threadId, run);
      }
    }

    const agentById = new Map<string, AgentProfile>();
    for (const ag of agents) {
      if (ag?.id) agentById.set(ag.id, ag);
    }

    const resultMap = new Map<string, AllThreadsAgentEntry>();
    const skippedChildThreadIds = new Set<string>();

    const resolveSubagentStats = (threadId: string, summary?: ChatThreadSummary) => {
      const loaded = Object.prototype.hasOwnProperty.call(subagentsByThread, threadId);
      const subagents = loaded ? subagentsByThread[threadId] : [];
      const subagentsLoading = Boolean(loadingSubagentsByThread[threadId]);
      if (loaded) {
        const stats = summarizeLoadedSubagents(subagents);
        return {
          subagents,
          subagentCount: stats.total,
          liveSubagentCount: stats.live,
          waitingSubagentCount: stats.waiting,
          subagentsLoaded: true,
          subagentsLoading,
        };
      }
      const stats = summary ? summarizeFromThreadSummary(summary) : { total: 0, live: 0, waiting: 0 };
      return {
        subagents: [],
        subagentCount: stats.total,
        liveSubagentCount: stats.live,
        waitingSubagentCount: stats.waiting,
        subagentsLoaded: false,
        subagentsLoading,
      };
    };

    // 1. General top-level chat threads (including standalone Argos subagents)
    for (const summary of chatSummaries) {
      if (!summary?.id) continue;
      const standaloneSubagent = isStandaloneArgosSubagent(summary);
      if (summary.parentThreadId || (summary.sideChat && !standaloneSubagent)) {
        skippedChildThreadIds.add(summary.id);
        continue;
      }
      const liveRun = liveByThread.get(summary.id);
      const subStats = standaloneSubagent
        ? {
            subagents: [],
            subagentCount: 0,
            liveSubagentCount: 0,
            waitingSubagentCount: 0,
            subagentsLoaded: true,
            subagentsLoading: false,
          }
        : resolveSubagentStats(summary.id, summary);
      if (
        summary.hasContent === false &&
        !liveRun &&
        !summary.unread &&
        subStats.subagentCount === 0 &&
        summary.status !== 'running' &&
        summary.status !== 'waiting' &&
        summary.status !== 'error'
      ) {
        continue;
      }
      const status = classifyThreadStatus(summary, liveRun);
      const wsId = summary.workspaceId ?? liveRun?.workspaceId ?? null;
      const provider = summary.provider ?? liveRun?.provider ?? null;
      const fallbackRoleTitle = summary.subagentRole?.trim()
        ? `${summary.subagentRole.trim()}: ${summary.title?.trim() || 'Argos Subagent'}`
        : summary.title?.trim() || liveRun?.title?.trim() || 'Argos Subagent';
      resultMap.set(summary.id, {
        id: standaloneSubagent ? `agent-chat:${summary.id}` : `thread:${summary.id}`,
        kind: standaloneSubagent ? 'agent-chat' : 'thread',
        threadId: summary.id,
        ...(standaloneSubagent
          ? {
              agentName: summary.subagentRole?.trim() || 'Argos Subagent',
              title: fallbackRoleTitle,
            }
          : {
              title: summary.title?.trim() || liveRun?.title?.trim() || 'Untitled Thread',
            }),
        provider,
        modelLabel: provider ? formatInspectorModelName(null, provider) : null,
        workspaceId: wsId,
        workspaceName: wsId ? (workspaceNameById.get(wsId) ?? null) : null,
        status,
        unread: Boolean(summary.unread && status === 'unread'),
        activityLine: liveRun?.line?.trim() || null,
        startedAtUnixMs: liveRun?.startedAtUnixMs ?? null,
        updatedAtUnixMs:
          summary.lastTurnAtUnixMs ??
          summary.updatedAtUnixMs ??
          summary.createdAtUnixMs ??
          liveRun?.startedAtUnixMs ??
          0,
        ...subStats,
      });
    }

    // 2. Agent Chat threads
    for (const { agent, summary } of agentThreads) {
      if (!summary?.id) continue;
      if (summary.parentThreadId || summary.sideChat) {
        skippedChildThreadIds.add(summary.id);
        continue;
      }
      const liveRun = liveByThread.get(summary.id);
      const subStats = resolveSubagentStats(summary.id, summary);
      if (
        summary.hasContent === false &&
        !liveRun &&
        !summary.unread &&
        subStats.subagentCount === 0 &&
        summary.status !== 'running' &&
        summary.status !== 'waiting' &&
        summary.status !== 'error'
      ) {
        continue;
      }
      const status = classifyThreadStatus(summary, liveRun);
      const wsId = summary.workspaceId ?? liveRun?.workspaceId ?? null;
      const provider = summary.provider ?? liveRun?.provider ?? agent.engine ?? null;
      resultMap.set(summary.id, {
        id: `agent-chat:${summary.id}`,
        kind: 'agent-chat',
        threadId: summary.id,
        agentId: agent.id,
        agentName: agent.name,
        title: summary.title?.trim() || agent.name || 'Agent Chat',
        provider,
        modelLabel: provider ? formatInspectorModelName(null, provider) : null,
        workspaceId: wsId,
        workspaceName: wsId ? (workspaceNameById.get(wsId) ?? null) : null,
        status,
        unread: Boolean(summary.unread && status === 'unread'),
        activityLine: liveRun?.line?.trim() || null,
        startedAtUnixMs: liveRun?.startedAtUnixMs ?? null,
        updatedAtUnixMs:
          summary.lastTurnAtUnixMs ??
          summary.updatedAtUnixMs ??
          summary.createdAtUnixMs ??
          liveRun?.startedAtUnixMs ??
          0,
        ...subStats,
      });
    }

    // 3. Any live top-level run whose summary was not yet returned (promote standalone Argos subagents, never parented children)
    for (const run of liveRuns) {
      if (
        !run?.threadId ||
        resultMap.has(run.threadId) ||
        run.parentThreadId ||
        (run.sideChat && !run.startedByAgent) ||
        skippedChildThreadIds.has(run.threadId)
      ) {
        continue;
      }
      const standaloneSubagent = isStandaloneArgosSubagent(run);
      const agent = run.profileId ? agentById.get(run.profileId) : undefined;
      const subStats = standaloneSubagent
        ? {
            subagents: [],
            subagentCount: 0,
            liveSubagentCount: 0,
            waitingSubagentCount: 0,
            subagentsLoaded: true,
            subagentsLoading: false,
          }
        : resolveSubagentStats(run.threadId);
      const wsId = run.workspaceId ?? null;
      const status: AllThreadsEntryStatus = run.needsYou ? 'waiting' : 'running';
      resultMap.set(run.threadId, {
        id: `${agent || standaloneSubagent ? 'agent-chat' : 'thread'}:${run.threadId}`,
        kind: agent || standaloneSubagent ? 'agent-chat' : 'thread',
        threadId: run.threadId,
        agentId: agent?.id ?? run.profileId ?? null,
        agentName: agent?.name ?? (standaloneSubagent ? 'Argos Subagent' : null),
        title: run.title?.trim() || agent?.name || (standaloneSubagent ? 'Argos Subagent' : 'Untitled Thread'),
        provider: run.provider || agent?.engine || null,
        modelLabel: run.provider ? formatInspectorModelName(null, run.provider) : null,
        workspaceId: wsId,
        workspaceName: wsId ? (workspaceNameById.get(wsId) ?? null) : null,
        status,
        unread: false,
        activityLine: run.line?.trim() || null,
        startedAtUnixMs: run.startedAtUnixMs ?? null,
        updatedAtUnixMs: run.startedAtUnixMs ?? Date.now(),
        ...subStats,
      });
    }

    // 4. Code Mode agent terminals (non-plain shells)
    for (const term of terminals) {
      const status = classifyTerminalStatus(term);
      const wsId = term.workspaceId ?? null;
      const engineKey = term.engine.trim().toLowerCase();
      const displayTitle =
        engineDisplayNames[engineKey] ||
        term.title?.trim() ||
        (term.engine.trim()
          ? term.engine.trim().charAt(0).toUpperCase() + term.engine.trim().slice(1)
          : 'Code Agent');
      resultMap.set(`terminal:${term.sessionId}`, {
        id: `terminal:${term.sessionId}`,
        kind: 'terminal',
        sessionId: term.sessionId,
        title: displayTitle,
        provider: engineKey,
        modelLabel: null,
        workspaceId: wsId,
        workspaceName:
          (wsId ? workspaceNameById.get(wsId) : null) ?? term.workspaceName ?? null,
        status,
        unread: status === 'unread',
        activityLine: term.latestLine?.trim() || null,
        startedAtUnixMs: status === 'running' ? term.updatedAt : null,
        updatedAtUnixMs: term.updatedAt || 0,
        subagents: [],
        subagentCount: 0,
        liveSubagentCount: 0,
        waitingSubagentCount: 0,
        subagentsLoaded: false,
        subagentsLoading: false,
      });
    }

    return Array.from(resultMap.values()).sort((a, b) => {
      const pDiff = entryStatusPriority(a) - entryStatusPriority(b);
      if (pDiff !== 0) return pDiff;
      const timeA = entryStatusPriority(a) < 2 ? (a.startedAtUnixMs || a.updatedAtUnixMs) : a.updatedAtUnixMs;
      const timeB = entryStatusPriority(b) < 2 ? (b.startedAtUnixMs || b.updatedAtUnixMs) : b.updatedAtUnixMs;
      if (timeB !== timeA) return timeB - timeA;
      return a.id.localeCompare(b.id);
    });
  }, [
    agents,
    agentThreads,
    chatSummaries,
    liveRuns,
    loadingSubagentsByThread,
    subagentsByThread,
    terminals,
    workspaceNameById,
  ]);

  // Any thread observed live during this app session must remain in `This session`
  // after it settles instead of vanishing when its status transitions to idle.
  useEffect(() => {
    for (const entry of allEntries) {
      if (
        entry.threadId &&
        (entry.status === 'running' ||
          entry.status === 'waiting' ||
          entry.liveSubagentCount > 0 ||
          entry.waitingSubagentCount > 0)
      ) {
        recordSessionThreadActivity(entry.threadId);
      }
    }
  }, [allEntries]);

  const sessionEntries = useMemo<AllThreadsAgentEntry[]>(() => {
    void sessionActivityVersion;
    return allEntries.filter((entry) => {
      if (entry.kind === 'terminal') return true;
      if (
        entry.status === 'running' ||
        entry.status === 'waiting' ||
        entry.liveSubagentCount > 0 ||
        entry.waitingSubagentCount > 0
      ) {
        return true;
      }
      return entry.threadId
        ? isThreadActiveInCurrentSession(entry.threadId, entry.updatedAtUnixMs)
        : false;
    });
  }, [allEntries, sessionActivityVersion]);

  const entries = historyScope === 'all' ? allEntries : sessionEntries;
  const historyCount = Math.max(0, allEntries.length - sessionEntries.length);

  const counts = useMemo<AllThreadsSummaryCounts>(() => {
    let runningCount = 0;
    let waitingCount = 0;
    let unreadCount = 0;
    let liveCount = 0;
    let subagentTotalCount = 0;
    let subagentLiveCount = 0;
    let subagentWaitingCount = 0;
    for (const entry of entries) {
      subagentTotalCount += entry.subagentCount;
      subagentLiveCount += entry.liveSubagentCount;
      subagentWaitingCount += entry.waitingSubagentCount;
      if (entry.status === 'waiting') {
        waitingCount += 1;
        liveCount += 1;
      } else if (entry.status === 'running') {
        runningCount += 1;
        liveCount += 1;
      } else if (entry.liveSubagentCount > 0 || entry.waitingSubagentCount > 0) {
        liveCount += 1;
      }
      if (entry.status === 'unread' || entry.unread) {
        unreadCount += 1;
      }
    }
    return {
      totalCount: entries.length,
      liveCount,
      runningCount,
      waitingCount,
      unreadCount,
      subagentTotalCount,
      subagentLiveCount,
      subagentWaitingCount,
    };
  }, [entries]);

  // Emit dock summary for the pinned Agents tab badge whenever counts change
  useEffect(() => {
    if (!enabled || typeof window === 'undefined') return;
    const totalRunning =
      counts.runningCount + Math.max(0, counts.subagentLiveCount - counts.subagentWaitingCount);
    const totalWaiting = counts.waitingCount + counts.subagentWaitingCount;
    const payload = {
      runningCount: totalRunning,
      waitingCount: totalWaiting,
      unreadCount: counts.unreadCount,
    };
    const key = `${payload.runningCount}:${payload.waitingCount}:${payload.unreadCount}`;
    if (key === lastEmittedDockSummaryRef.current) return;
    lastEmittedDockSummaryRef.current = key;
    window.dispatchEvent(new CustomEvent('kite:agents-dock-summary', { detail: payload }));
  }, [
    enabled,
    counts.runningCount,
    counts.waitingCount,
    counts.unreadCount,
    counts.subagentLiveCount,
    counts.subagentWaitingCount,
  ]);

  return {
    entries,
    counts,
    historyScope,
    setHistoryScope,
    historyCount,
    loading,
    refresh,
    setThreadSubagentsExpanded,
    loadThreadSubagents,
  };
}
