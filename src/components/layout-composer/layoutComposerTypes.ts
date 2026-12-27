import type { AgentProfile, Workspace } from '../../types';
import type { ChatThreadSummary } from '../sidebar/types';
import type { ModAgentItem, ModAskItem, ModThreadItem } from '../../lib/mods/modTypes';
import type { WorkMode } from '../Sidebar';
import { openMarketplace } from '../../lib/marketplaceNav';

export const OPEN_LAYOUT_FILE_EVENT = 'kite:open-layout-file';
export const SELECT_LAYOUT_SPEC_EVENT = 'kite:select-layout-spec';

export interface OpenLayoutFileDetail {
  relativePath: string;
  workspaceId?: string | null;
  preferDiff?: boolean;
}

let pendingLayoutFileOpen: OpenLayoutFileDetail | null = null;

export function queuePendingLayoutFileOpen(detail: OpenLayoutFileDetail): void {
  pendingLayoutFileOpen = detail;
}

export function consumePendingLayoutFileOpen(): OpenLayoutFileDetail | null {
  const next = pendingLayoutFileOpen;
  pendingLayoutFileOpen = null;
  return next;
}

export interface SelectLayoutSpecDetail {
  id: string;
  title: string;
  path?: string | null;
  threadId?: string | null;
  source: 'spec' | 'ticket';
  completedChecks?: number;
  totalChecks?: number;
}

export type LiveCardLane = 'needs-you' | 'working' | 'done' | 'idle';

export interface LiveAgentCard {
  id: string;
  threadId: string;
  title: string;
  workspaceId: string | null;
  workspaceName: string;
  lane: LiveCardLane;
  agentLabel: string;
  statusLabel: string;
  ageLabel: string;
  updatedAtMs: number;
  changedFiles: number;
  contextPct: number | null;
  pendingAsks: Array<{ id: string; title: string; summary: string; kind: string }>;
}

export interface LayoutBandBaseProps {
  workspaces: Workspace[];
  threads: ChatThreadSummary[];
  agents: AgentProfile[];
  selectedWorkspaceId: string | null;
  selectedThreadId: string | null;
  workMode: WorkMode;
  onSelectThread: (threadId: string) => void;
  onSelectWorkspace?: (workspaceId: string) => void;
  onNewChat?: () => void;
}

export function formatShortAge(unixMs: number | undefined): string {
  if (!unixMs || !Number.isFinite(unixMs) || unixMs <= 0) return 'now';
  const diffSec = Math.max(0, Math.floor((Date.now() - unixMs) / 1000));
  if (diffSec < 60) return '<1m';
  const mins = Math.floor(diffSec / 60);
  if (mins < 60) return `${mins}m`;
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return `${hrs}h`;
  return `${Math.floor(hrs / 24)}d`;
}

export function formatElapsedClock(startedAtMs: number, nowMs: number = Date.now()): string {
  const totalSec = Math.max(0, Math.floor((nowMs - startedAtMs) / 1000));
  const hrs = Math.floor(totalSec / 3600);
  const mins = Math.floor((totalSec % 3600) / 60);
  const secs = totalSec % 60;
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${pad(hrs)}:${pad(mins)}:${pad(secs)}`;
}

const LANE_PRIORITY: Record<LiveCardLane, number> = {
  'needs-you': 0,
  done: 1,
  working: 2,
  idle: 3,
};

export function buildLiveAgentCards(params: {
  workspaces: Workspace[];
  threads: ChatThreadSummary[];
  agents: AgentProfile[];
  selectedWorkspaceId: string | null;
  liveAsks: readonly ModAskItem[];
  liveAgents: readonly ModAgentItem[];
  liveThreads: readonly ModThreadItem[];
  gitWorkspaceId: string | null;
  gitChangedCount: number;
}): LiveAgentCard[] {
  const {
    workspaces,
    threads,
    agents,
    selectedWorkspaceId,
    liveAsks,
    liveAgents,
    liveThreads,
    gitWorkspaceId,
    gitChangedCount,
  } = params;

  const wsNameById = new Map(workspaces.map((ws) => [ws.id, ws.displayName || ws.id]));
  const liveThreadById = new Map(liveThreads.map((item) => [item.id, item]));

  const asksByThreadId = new Map<
    string,
    Array<{ id: string; title: string; summary: string; kind: string }>
  >();
  for (const ask of liveAsks) {
    const tid = ask.threadId || '__global__';
    const arr = asksByThreadId.get(tid) ?? [];
    arr.push({ id: ask.id, title: ask.title, summary: ask.summary ?? '', kind: ask.kind });
    asksByThreadId.set(tid, arr);
  }

  const liveAgentByThreadId = new Map<
    string,
    { name: string; status: string; tool?: string | null }
  >();
  for (const a of liveAgents) {
    if (a.threadId) {
      liveAgentByThreadId.set(a.threadId, { name: a.name, status: a.status, tool: a.tool });
    }
  }

  const seen = new Set<string>();
  const built: LiveAgentCard[] = [];
  const fallbackAgent = agents[0]?.name ?? 'Agent';

  for (const thread of threads) {
    seen.add(thread.id);
    const live = liveThreadById.get(thread.id);
    const liveAgent = liveAgentByThreadId.get(thread.id);
    const pendingAsks = asksByThreadId.get(thread.id) ?? [];
    const wsId = thread.workspaceId ?? null;
    const wsName =
      (wsId && wsNameById.get(wsId)) ||
      (selectedWorkspaceId && wsNameById.get(selectedWorkspaceId)) ||
      'Workspace';
    const changedFiles = live?.isActive && wsId === gitWorkspaceId ? gitChangedCount : 0;

    const isNeedsYou =
      pendingAsks.length > 0 ||
      Boolean(live?.needsYou) ||
      thread.status === 'waiting' ||
      thread.status === 'error' ||
      Boolean(thread.pendingApproval || thread.pendingUserInput) ||
      (thread.waitingSubagentCount ?? 0) > 0 ||
      liveAgent?.status === 'needs-you' ||
      liveAgent?.status === 'error';

    const isWorking =
      thread.status === 'running' ||
      (thread.liveSubagentCount ?? 0) > 0 ||
      live?.status === 'running' ||
      liveAgent?.status === 'running';

    const isDone =
      !isNeedsYou &&
      !isWorking &&
      (Boolean(thread.unread) ||
        changedFiles > 0 ||
        live?.status === 'completed' ||
        liveAgent?.status === 'completed');

    let lane: LiveCardLane = 'idle';
    if (isNeedsYou) lane = 'needs-you';
    else if (isWorking) lane = 'working';
    else if (isDone) lane = 'done';

    const statusLabel = liveAgent?.tool
      ? liveAgent.tool
      : isNeedsYou
        ? pendingAsks.length > 0
          ? `${pendingAsks.length} pending`
          : 'Needs you'
        : isWorking
          ? 'Working'
          : isDone
            ? changedFiles > 0
              ? `${changedFiles} changed`
              : 'Ready'
            : 'Idle';

    built.push({
      id: thread.id,
      threadId: thread.id,
      title: thread.title?.trim() || 'Untitled thread',
      workspaceId: wsId,
      workspaceName: wsName,
      lane,
      agentLabel: liveAgent?.name || thread.subagentRole || thread.provider || fallbackAgent,
      statusLabel,
      ageLabel: formatShortAge(thread.updatedAtUnixMs),
      updatedAtMs: thread.updatedAtUnixMs ?? thread.createdAtUnixMs ?? 0,
      changedFiles,
      contextPct: typeof live?.contextPct === 'number' ? Math.round(live.contextPct) : null,
      pendingAsks,
    });
  }

  for (const lt of liveThreads) {
    if (seen.has(lt.id)) continue;
    const pendingAsks = asksByThreadId.get(lt.id) ?? [];
    const liveAgent = liveAgentByThreadId.get(lt.id);
    const lane: LiveCardLane =
      pendingAsks.length > 0 || lt.needsYou
        ? 'needs-you'
        : liveAgent?.status === 'running' || lt.isActive
          ? 'working'
          : 'idle';
    built.push({
      id: lt.id,
      threadId: lt.id,
      title: lt.title,
      workspaceId: selectedWorkspaceId,
      workspaceName:
        (selectedWorkspaceId && wsNameById.get(selectedWorkspaceId)) || 'Workspace',
      lane,
      agentLabel: liveAgent?.name || fallbackAgent,
      statusLabel:
        lane === 'needs-you' ? 'Needs you' : lane === 'working' ? 'Working' : 'Idle',
      ageLabel: 'now',
      updatedAtMs: Date.now(),
      changedFiles: 0,
      contextPct: typeof lt.contextPct === 'number' ? Math.round(lt.contextPct) : null,
      pendingAsks,
    });
  }

  return built;
}

export function sortCardsForPriorityCycle(cards: readonly LiveAgentCard[]): LiveAgentCard[] {
  return [...cards].sort((a, b) => {
    const laneDiff = LANE_PRIORITY[a.lane] - LANE_PRIORITY[b.lane];
    if (laneDiff !== 0) return laneDiff;
    const timeDiff = b.updatedAtMs - a.updatedAtMs;
    return timeDiff !== 0 ? timeDiff : a.id.localeCompare(b.id);
  });
}

export function openLayoutsSettings(): void {
  openMarketplace({ pillar: 'layouts', subTab: 'gallery' });
}
