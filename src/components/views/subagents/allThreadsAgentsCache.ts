import type { AgentProfile } from '../../../types';
import type { ChatThreadSummary } from '../../sidebar/types';
import type { LiveChatRun } from '../chat/types';

export interface CachedAgentThreadRecord {
  agent: AgentProfile;
  summary: ChatThreadSummary;
}

export interface AllThreadsAgentsSnapshot {
  chatSummaries: ChatThreadSummary[];
  agentThreads: CachedAgentThreadRecord[];
  liveRuns: LiveChatRun[];
  agents: AgentProfile[];
  updatedAtMs: number;
}

const SWR_TTL_MS = 120_000;

let swrSnapshot: AllThreadsAgentsSnapshot | null = null;
let shellCatalog: {
  threads: ChatThreadSummary[];
  agents: AgentProfile[];
  updatedAtMs: number;
} | null = null;

/**
 * Publishes the app shell's already-loaded thread summaries and agent profiles
 * without adding volatile props to memoized `<RightDock />`.
 */
export function publishShellCatalogCache(
  threads: ChatThreadSummary[],
  agents: AgentProfile[],
): void {
  shellCatalog = {
    threads: Array.isArray(threads) ? threads : [],
    agents: Array.isArray(agents) ? agents : [],
    updatedAtMs: Date.now(),
  };
}

export function updateAllThreadsAgentsCache(next: Omit<AllThreadsAgentsSnapshot, 'updatedAtMs'>): void {
  swrSnapshot = {
    chatSummaries: next.chatSummaries,
    agentThreads: next.agentThreads,
    liveRuns: next.liveRuns,
    agents: next.agents,
    updatedAtMs: Date.now(),
  };
}

export function getInitialAllThreadsAgentsSeed(): {
  chatSummaries: ChatThreadSummary[];
  agentThreads: CachedAgentThreadRecord[];
  liveRuns: LiveChatRun[];
  agents: AgentProfile[];
  hasCachedData: boolean;
} {
  const now = Date.now();
  if (swrSnapshot && now - swrSnapshot.updatedAtMs <= SWR_TTL_MS) {
    return {
      chatSummaries: swrSnapshot.chatSummaries,
      agentThreads: swrSnapshot.agentThreads,
      liveRuns: swrSnapshot.liveRuns,
      agents: swrSnapshot.agents,
      hasCachedData: true,
    };
  }
  if (shellCatalog && (shellCatalog.threads.length > 0 || shellCatalog.agents.length > 0)) {
    return {
      chatSummaries: shellCatalog.threads,
      agentThreads: [],
      liveRuns: [],
      agents: shellCatalog.agents,
      hasCachedData: true,
    };
  }
  return {
    chatSummaries: [],
    agentThreads: [],
    liveRuns: [],
    agents: [],
    hasCachedData: false,
  };
}

export function resetAllThreadsAgentsCacheForTest(): void {
  swrSnapshot = null;
  shellCatalog = null;
}

export function chatSummariesEqual(a: ChatThreadSummary[], b: ChatThreadSummary[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i];
    const y = b[i];
    if (
      x.id !== y.id ||
      x.title !== y.title ||
      x.status !== y.status ||
      x.unread !== y.unread ||
      x.updatedAtUnixMs !== y.updatedAtUnixMs ||
      x.lastTurnAtUnixMs !== y.lastTurnAtUnixMs ||
      x.provider !== y.provider ||
      x.workspaceId !== y.workspaceId ||
      x.subagentCount !== y.subagentCount ||
      x.liveSubagentCount !== y.liveSubagentCount ||
      x.waitingSubagentCount !== y.waitingSubagentCount ||
      Boolean(x.pendingApproval) !== Boolean(y.pendingApproval) ||
      Boolean(x.pendingUserInput) !== Boolean(y.pendingUserInput)
    ) {
      return false;
    }
  }
  return true;
}

export function liveRunsEqual(a: LiveChatRun[], b: LiveChatRun[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i];
    const y = b[i];
    if (
      x.threadId !== y.threadId ||
      x.title !== y.title ||
      x.line !== y.line ||
      x.needsYou !== y.needsYou ||
      x.provider !== y.provider ||
      x.workspaceId !== y.workspaceId ||
      x.startedAtUnixMs !== y.startedAtUnixMs
    ) {
      return false;
    }
  }
  return true;
}

export function agentsListEqual(a: AgentProfile[], b: AgentProfile[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i];
    const y = b[i];
    if (x.id !== y.id || x.name !== y.name || x.engine !== y.engine) {
      return false;
    }
  }
  return true;
}

export function agentThreadRecordsEqual(
  a: CachedAgentThreadRecord[],
  b: CachedAgentThreadRecord[],
): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    const x = a[i];
    const y = b[i];
    if (
      x.agent.id !== y.agent.id ||
      x.agent.name !== y.agent.name ||
      x.summary.id !== y.summary.id ||
      x.summary.title !== y.summary.title ||
      x.summary.status !== y.summary.status ||
      x.summary.unread !== y.summary.unread ||
      x.summary.updatedAtUnixMs !== y.summary.updatedAtUnixMs ||
      x.summary.lastTurnAtUnixMs !== y.summary.lastTurnAtUnixMs ||
      x.summary.liveSubagentCount !== y.summary.liveSubagentCount ||
      x.summary.waitingSubagentCount !== y.summary.waitingSubagentCount
    ) {
      return false;
    }
  }
  return true;
}
