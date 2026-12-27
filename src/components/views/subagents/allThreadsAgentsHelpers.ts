import type { GlobalSubagentEntry } from '../../../lib/ipc/chat';
import {
  getActiveAgentTerminals,
  isPlainShellEngine,
  type ActiveAgentTerminal,
} from '../../../lib/terminalRegistry';
import type { ChatThreadSummary } from '../../sidebar/types';
import type { ChatSubagentEventPayload } from '../chat/hooks/useSubagentEvents';
import type { LiveChatRun } from '../chat/types';
import { recordSessionThreadActivity } from '../../../lib/sessionThreadActivity';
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

export function summarizeLoadedSubagents(entries: GlobalSubagentEntry[]) {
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

export function summarizeFromThreadSummary(summary: ChatThreadSummary) {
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

export function patchThreadSubagentsList(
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

export function entryStatusPriority(entry: AllThreadsAgentEntry): number {
  if (entry.status === 'waiting' || entry.waitingSubagentCount > 0) return 0;
  if (entry.status === 'running' || entry.liveSubagentCount > 0) return 1;
  if (entry.status === 'unread' || entry.unread) return 2;
  if (entry.status === 'error') return 3;
  return 4;
}

export function isStandaloneArgosSubagent(item: {
  parentThreadId?: string | null;
  startedByAgent?: boolean;
  sideChat?: boolean;
  subagentRole?: string | null;
}): boolean {
  if (item.parentThreadId) return false;
  return Boolean(item.startedByAgent && (item.sideChat || item.subagentRole?.trim()));
}

export function classifyThreadStatus(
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

export function classifyTerminalStatus(term: ActiveAgentTerminal): AllThreadsEntryStatus {
  if (term.state === 'waitingForYou') return 'waiting';
  if (term.state === 'working') return 'running';
  if (term.state === 'done') return 'unread';
  return 'idle';
}

export function readAgentTerminalsSafe(): ActiveAgentTerminal[] {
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
