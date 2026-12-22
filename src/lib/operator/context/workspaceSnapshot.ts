// Kite Code — Authoritative Workspace Snapshot Provider
// Aggregates strictly workspace-scoped terminals, threads, subagents, and autonomous agents
// with event-driven cache invalidation and hard token budgeting.

import {
  getAgentVoiceContext,
  invokeCommand,
  isTauriEnvironment,
  listChatSummaries,
  listLiveChatRuns,
} from '../../ipc';
import type { AgentVoiceContextResponse } from '../../ipc/voiceContext';
import { getActiveAgentTerminals } from '../../terminalRegistry';
import { cleanAgentTitle } from '../../agentNames';
import { isSpecialistBoundAgent, loadArgosMindContext } from '../argosIdentity';
import type { AgentProfile } from '../../../types';
import type { LiveChatRun } from '../../../components/views/chat/types';
import {
  extractPendingQuestionFromSummary,
  fetchAgentChatsByProfile,
  sortThreadsRunningFirst,
  unwrapChatSummaries,
} from './liveWorkRadar';
import {
  DEFAULT_HYDRATE_MAX_TURNS,
  DEFAULT_HYDRATE_MAX_TURN_CHARS,
  inspectThreadRecentContext,
  resolveActiveScreenThreadId,
} from './threadContextHydrator';

type ChatThreadSummary = Awaited<ReturnType<typeof listChatSummaries>>[number];
import type {
  ConfiguredTierModel,
  RegisteredWorkspaceSummary,
  TurnContext,
  TurnContextAgentVoiceSummary,
  WorkspaceAutonomousAgentSnapshot,
  WorkspaceSubagentSnapshot,
  WorkspaceThreadSnapshot,
} from '../contract';
import {
  readCachedWorkspaceCandidates,
  toRegisteredWorkspaceSummary,
  type WorkspaceCandidate,
} from '../executor/actions/resolveWorkspace';
import type { SubagentSettings } from '../../ipc/chat';
import { ARGOS_DIRECTOR_SESSION_KEY, voiceSessionStore } from '../voice/voiceSessionStore';
import type { VoiceAuthorityTier } from '../capabilities/authority';
import { ctxClient } from './ctxClient';
import { getCachedWorkspaceEpisodicMemory } from './episodicMemory';
import { getSessionWorkingContext } from './workingContext';
import { getLiveStageSnapshot } from './stageSnapshot';

export interface WorkspaceSnapshot {
  workspaceId?: string;
  workspaceName?: string;
  workspacePath?: string;
  registeredWorkspaces?: RegisteredWorkspaceSummary[];
  gitBranch?: string;
  configuredOrchestrator?: ConfiguredTierModel | null;
  configuredWorker?: ConfiguredTierModel | null;
  projectPulse?: string;
  activeTerminals: NonNullable<TurnContext['activeTerminals']>;
  activeThreads: WorkspaceThreadSnapshot[];
  activeSubagents: WorkspaceSubagentSnapshot[];
  autonomousAgents: WorkspaceAutonomousAgentSnapshot[];
  fetchedAt: number;
}

const SNAPSHOT_TTL_MS = 3000;
const MAX_TERMINALS = 8;
const MAX_THREADS = 8;
const MAX_SUBAGENTS = 6;
const MAX_AGENTS = 8;
const MAX_REGISTERED_WORKSPACES = 20;
const VOICE_CONTEXT_FETCH_TIMEOUT_MS = 650;
const MAX_BOUND_RECENT_MESSAGES = 6;
const MAX_BOUND_MESSAGE_CHARS = 320;

interface CachedWorkspaceEntry {
  key: string;
  snapshot: WorkspaceSnapshot;
}

let cachedEntry: CachedWorkspaceEntry | null = null;
let listenersWired = false;

function invalidateSnapshotCache(): void {
  cachedEntry = null;
}

function ensureInvalidationListeners(): void {
  if (listenersWired || typeof window === 'undefined') return;
  listenersWired = true;
  const events = [
    'kite:workspace-changed',
    'kite:threads-changed',
    'kite:terminal-agent-update',
    'kite:agents-changed',
    'kite:subagent-settings-changed',
  ];
  for (const ev of events) {
    window.addEventListener(ev, invalidateSnapshotCache);
  }
}

export function resetWorkspaceSnapshotCacheForTests(): void {
  cachedEntry = null;
}

/**
 * Synchronously returns the event-consistent cached workspace snapshot (if warm)
 * without triggering any Tauri IPC reads. Used by the pre-context L0 fast router.
 */
export function getCachedWorkspaceSnapshot(
  explicitWorkspaceId?: string | null
): WorkspaceSnapshot | null {
  ensureInvalidationListeners();
  if (!cachedEntry) return null;
  const resolved = resolveAuthoritativeWorkspace(explicitWorkspaceId);
  const cacheKey = resolved.workspaceId || '__unscoped__';
  if (cachedEntry.key !== cacheKey) return null;
  return cachedEntry.snapshot;
}

export function resolveAuthoritativeWorkspace(explicitWorkspaceId?: string | null): {
  workspaceId?: string;
  workspaceName?: string;
  workspacePath?: string;
  gitBranch?: string;
} {
  const legacyPrefix = ['bm', 'one'].join('');
  let workspaceId = explicitWorkspaceId?.trim() || undefined;

  if (!workspaceId && typeof window !== 'undefined') {
    const winState = (window as any).__kiteActiveWorkspace as
      | { id?: string; name?: string; path?: string; branch?: string }
      | undefined;
    if (winState?.id) {
      workspaceId = winState.id;
    }
    if (!workspaceId) {
      try {
        workspaceId =
          localStorage.getItem('kite.selectedWorkspaceId') ||
          localStorage.getItem(`${legacyPrefix}.selectedWorkspaceId`) ||
          undefined;
      } catch {}
    }
  }

  let workspaceName: string | undefined;
  let workspacePath: string | undefined;
  let gitBranch: string | undefined;

  if (typeof window !== 'undefined') {
    const winState = (window as any).__kiteActiveWorkspace as
      | { id?: string; name?: string; path?: string; branch?: string }
      | undefined;
    if (winState && (!workspaceId || winState.id === workspaceId)) {
      workspaceName = winState.name || workspaceName;
      workspacePath = winState.path || workspacePath;
      gitBranch = winState.branch || gitBranch;
    }

    try {
      const raw =
        localStorage.getItem('kite.cached_workspaces') ||
        localStorage.getItem(`${legacyPrefix}.cached_workspaces`);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          const ws = parsed.find((w: any) => w && w.id === workspaceId);
          if (ws) {
            workspaceName = workspaceName || ws.displayName || ws.name;
            workspacePath = workspacePath || ws.path || ws.rootPath;
            gitBranch = gitBranch || ws.gitBranch || ws.branch;
          }
        }
      }
    } catch {}
  }

  return { workspaceId, workspaceName, workspacePath, gitBranch };
}

/**
 * Strictly filters terminal sessions to the active workspace.
 * When `workspaceId` is known, orphan terminals without a matching `workspaceId`
 * are excluded to eliminate cross-workspace leakage (S5).
 */
export function filterTerminalsForWorkspace<
  T extends { workspaceId?: string | null }
>(terminals: T[], workspaceId?: string): T[] {
  if (!workspaceId) return terminals;
  return terminals.filter((t) => Boolean(t.workspaceId) && t.workspaceId === workspaceId);
}

/**
 * Strictly filters chat/thread summaries to the active workspace.
 */
export function filterThreadsForWorkspace(
  chats: ChatThreadSummary[],
  workspaceId?: string
): ChatThreadSummary[] {
  if (!workspaceId) return chats;
  return chats.filter((c) => Boolean(c.workspaceId) && c.workspaceId === workspaceId);
}

function summarizeThreadTitle(title?: string | null): string {
  const clean = (title || 'Sin título').replace(/\s+/g, ' ').trim();
  return clean.length > 64 ? `${clean.slice(0, 61)}…` : clean;
}

export async function fetchWorkspaceSnapshot(
  explicitWorkspaceId?: string | null,
  options?: { forceRefresh?: boolean }
): Promise<WorkspaceSnapshot> {
  ensureInvalidationListeners();

  const resolved = resolveAuthoritativeWorkspace(explicitWorkspaceId);
  const cacheKey = resolved.workspaceId || '__unscoped__';
  const now = Date.now();

  if (
    !options?.forceRefresh &&
    cachedEntry &&
    cachedEntry.key === cacheKey &&
    now - cachedEntry.snapshot.fetchedAt < SNAPSHOT_TTL_MS
  ) {
    return cachedEntry.snapshot;
  }

  // 1. Active terminals (strictly workspace-scoped)
  let rawTerminals: ReturnType<typeof getActiveAgentTerminals> = [];
  try {
    rawTerminals = getActiveAgentTerminals();
  } catch {
    rawTerminals = [];
  }
  const scopedTerminals = filterTerminalsForWorkspace(rawTerminals, resolved.workspaceId).slice(
    0,
    MAX_TERMINALS
  );

  const activeTerminals = scopedTerminals.map((t, idx) => ({
    sessionId: t.sessionId,
    engine: t.engine,
    title: t.title,
    who: t.who || cleanAgentTitle(t.title) || undefined,
    state: t.state,
    latestLine: t.latestLine ? t.latestLine.slice(0, 120) : undefined,
    idx: idx + 1,
    workspaceId: t.workspaceId ?? undefined,
  }));

  // 2. Fetch live runs, threads, agent profiles, subagent tiers, and compact project pulse in parallel
  const [liveRunsRes, chatsRes, profilesRes, subagentSettingsRes, projectPulseRes, bootstrapRes] = await Promise.all([
    isTauriEnvironment() && typeof listLiveChatRuns === 'function'
      ? listLiveChatRuns().catch(() => [] as LiveChatRun[])
      : Promise.resolve([] as LiveChatRun[]),
    listChatSummaries().catch(() => [] as ChatThreadSummary[]),
    isTauriEnvironment()
      ? invokeCommand<AgentProfile[]>('list_agent_profiles').catch(() => [] as AgentProfile[])
      : Promise.resolve([] as AgentProfile[]),
    isTauriEnvironment() && typeof invokeCommand === 'function'
      ? invokeCommand<{ settings?: SubagentSettings }>('get_subagent_settings', {
          workspaceId: resolved.workspaceId ?? null,
        }).catch((err) => {
          console.warn('[workspaceSnapshot] Failed to load subagent settings:', err);
          return null;
        })
      : Promise.resolve(null),
    ctxClient.getProjectPulse(resolved.workspaceId, 200),
    isTauriEnvironment() && typeof invokeCommand === 'function'
      ? invokeCommand<unknown>('bootstrap').catch(() => null)
      : Promise.resolve(null),
  ]);

  const rawSettings = subagentSettingsRes?.settings;
  const firstEnabledWorker = rawSettings?.stack?.find((entry) => entry.enabled);
  const configuredOrchestrator: ConfiguredTierModel | null | undefined = rawSettings
    ? rawSettings.defaultOrchestrator
      ? {
          provider: rawSettings.defaultOrchestrator.provider,
          model: rawSettings.defaultOrchestrator.model,
          effort: rawSettings.defaultOrchestrator.effort ?? null,
        }
      : null
    : undefined;
  const configuredWorker: ConfiguredTierModel | null | undefined = rawSettings
    ? rawSettings.defaultDelegation
      ? {
          provider: rawSettings.defaultDelegation.provider,
          model: rawSettings.defaultDelegation.model,
          effort: rawSettings.defaultDelegation.effort ?? null,
        }
      : firstEnabledWorker
        ? {
            provider: firstEnabledWorker.provider,
            model: firstEnabledWorker.model,
            effort: firstEnabledWorker.effort ?? null,
          }
        : null
    : undefined;
  const projectPulse = projectPulseRes?.summary?.trim() || undefined;

  const liveRuns = Array.isArray(liveRunsRes) ? liveRunsRes : [];
  const liveRunByThread = new Map<string, LiveChatRun>();
  const liveRunByProfile = new Map<string, LiveChatRun>();
  for (const run of liveRuns) {
    if (!run) continue;
    if (run.threadId) liveRunByThread.set(run.threadId, run);
    if (run.profileId) {
      const prev = liveRunByProfile.get(run.profileId);
      if (!prev || (run.startedAtUnixMs || 0) >= (prev.startedAtUnixMs || 0)) {
        liveRunByProfile.set(run.profileId, run);
      }
    }
  }

  const scopedChats = filterThreadsForWorkspace(
    unwrapChatSummaries(chatsRes),
    resolved.workspaceId
  );

  // Merge live runs BEFORE running-first sorting and slicing so running threads never drop off
  const subagentChats = sortThreadsRunningFirst(
    scopedChats.filter(
      (c) => Boolean(c.parentThreadId) || Boolean(c.subagentRole) || Boolean(c.startedByAgent)
    ),
    liveRunByThread
  );
  const topLevelChats = sortThreadsRunningFirst(
    scopedChats.filter((c) => !c.parentThreadId && !c.subagentRole && !c.startedByAgent),
    liveRunByThread
  );

  const activeThreads: WorkspaceThreadSnapshot[] = topLevelChats.slice(0, MAX_THREADS).map((c) => {
    const liveRun = liveRunByThread.get(c.id);
    const pendingQuestion = extractPendingQuestionFromSummary(c);
    const needsYou = Boolean(liveRun?.needsYou || c.pendingApproval || c.pendingUserInput);
    const status = needsYou
      ? 'needs_you'
      : liveRun
        ? 'running'
        : c.status || 'idle';
    const liveLine = liveRun?.line ? String(liveRun.line).replace(/\s+/g, ' ').trim().slice(0, 120) : undefined;
    return {
      id: c.id,
      title: summarizeThreadTitle(c.title),
      provider: liveRun?.provider || c.provider || 'antigravity',
      status,
      ...(needsYou ? { needsYou: true } : {}),
      ...(pendingQuestion ? { pendingQuestion } : {}),
      ...(liveLine ? { liveLine } : {}),
      workspaceId: c.workspaceId ?? null,
      updatedAtUnixMs: Math.max(liveRun?.startedAtUnixMs || 0, c.updatedAtUnixMs || 0),
    };
  });

  const voiceSnap = voiceSessionStore.getSnapshot();
  const workingCtx = voiceSnap.boundThreadId
    ? getSessionWorkingContext(voiceSnap.boundThreadId)
    : null;
  const episodicMem = resolved.workspaceId
    ? getCachedWorkspaceEpisodicMemory(resolved.workspaceId)
    : null;

  const activeSubagents: WorkspaceSubagentSnapshot[] = subagentChats
    .slice(0, MAX_SUBAGENTS)
    .map((c) => {
      const liveRun = liveRunByThread.get(c.id);
      const wcFinding = workingCtx?.findings.find((f) => f.subagentId === c.id);
      const ledgerMatch = episodicMem?.delegations.find((d) => d.resourceId === c.id);
      const findingsSummary = wcFinding?.findingsSummary || ledgerMatch?.outcomeSummary;
      const latestActivity = liveRun?.line
        ? String(liveRun.line).replace(/\s+/g, ' ').trim().slice(0, 120)
        : undefined;
      return {
        id: c.id,
        role: c.subagentRole || summarizeThreadTitle(c.title),
        provider: liveRun?.provider || c.provider || 'antigravity',
        status: liveRun?.needsYou ? 'waiting' : liveRun ? 'running' : c.status || 'idle',
        parentThreadId: c.parentThreadId ?? undefined,
        title: summarizeThreadTitle(c.title),
        ...(latestActivity ? { latestActivity } : {}),
        ...(findingsSummary ? { findingsSummary } : {}),
        updatedAtUnixMs: Math.max(liveRun?.startedAtUnixMs || 0, c.updatedAtUnixMs || 0),
      };
    });

  // Prioritize active/live profiles before per-profile `list_agent_chat_summaries({ agentId })` fetch
  const profiles = Array.isArray(profilesRes) ? profilesRes : [];
  const prioritizedProfiles = [...profiles]
    .sort((a, b) => {
      const aRun = liveRunByProfile.get(a.id);
      const bRun = liveRunByProfile.get(b.id);
      const aPrio = aRun?.needsYou ? 2 : aRun ? 1 : 0;
      const bPrio = bRun?.needsYou ? 2 : bRun ? 1 : 0;
      return bPrio - aPrio;
    })
    .slice(0, MAX_AGENTS);

  const agentChatsByProfile = await fetchAgentChatsByProfile(prioritizedProfiles);

  const autonomousAgents: WorkspaceAutonomousAgentSnapshot[] = prioritizedProfiles
    .map((profile) => {
      const liveRun = liveRunByProfile.get(profile.id);
      const scopedProfileChats = sortThreadsRunningFirst(
        filterThreadsForWorkspace(agentChatsByProfile.get(profile.id) || [], resolved.workspaceId),
        liveRunByThread
      );
      const latestChat = scopedProfileChats[0];
      const pendingQuestion = extractPendingQuestionFromSummary(latestChat);
      const needsYou = Boolean(
        liveRun?.needsYou || latestChat?.pendingApproval || latestChat?.pendingUserInput
      );
      const status = needsYou
        ? 'needs_you'
        : liveRun
          ? 'running'
          : latestChat?.status || 'idle';
      const liveLine = liveRun?.line
        ? String(liveRun.line).replace(/\s+/g, ' ').trim().slice(0, 120)
        : undefined;
      return {
        id: profile.id,
        name: profile.name,
        engine: liveRun?.provider || latestChat?.provider || profile.engine || 'claude',
        status,
        ...(needsYou ? { needsYou: true } : {}),
        ...(pendingQuestion ? { needsYouQuestion: pendingQuestion } : {}),
        ...(liveLine ? { liveLine } : {}),
        activeThreadId: liveRun?.threadId || latestChat?.id,
        updatedAtUnixMs: Math.max(liveRun?.startedAtUnixMs || 0, latestChat?.updatedAtUnixMs || 0) || undefined,
      };
    })
    .sort((a, b) => {
      const rank = (ag: WorkspaceAutonomousAgentSnapshot) =>
        ag.needsYou || ag.status === 'needs_you' ? 0 : ag.status === 'running' ? 1 : ag.status === 'waiting' ? 2 : 3;
      const diff = rank(a) - rank(b);
      if (diff !== 0) return diff;
      return (b.updatedAtUnixMs || 0) - (a.updatedAtUnixMs || 0);
    });

  const workspaceName =
    resolved.workspaceName ||
    (scopedTerminals.length > 0 ? scopedTerminals[0].workspaceName ?? undefined : undefined);

  const rawBootstrapWorkspaces = Array.isArray(bootstrapRes)
    ? bootstrapRes
    : Array.isArray((bootstrapRes as { workspaces?: unknown[] } | null)?.workspaces)
      ? (bootstrapRes as { workspaces: unknown[] }).workspaces
      : [];
  const mergedWorkspaces = new Map<string, WorkspaceCandidate>();
  for (const raw of rawBootstrapWorkspaces) {
    if (!raw || typeof raw !== 'object') continue;
    const obj = raw as Record<string, unknown>;
    const id = typeof obj.id === 'string' ? obj.id.trim() : '';
    if (!id) continue;
    const name =
      (typeof obj.name === 'string' && obj.name.trim()) ||
      (typeof obj.displayName === 'string' && obj.displayName.trim()) ||
      (typeof obj.title === 'string' && obj.title.trim()) ||
      id;
    const path =
      (typeof obj.path === 'string' && obj.path.trim()) ||
      (typeof obj.rootPath === 'string' && obj.rootPath.trim()) ||
      undefined;
    mergedWorkspaces.set(id, { id, name, ...(path ? { path } : {}) });
  }
  for (const cachedWs of readCachedWorkspaceCandidates()) {
    if (!mergedWorkspaces.has(cachedWs.id)) {
      mergedWorkspaces.set(cachedWs.id, cachedWs);
    }
  }
  if (resolved.workspaceId && !mergedWorkspaces.has(resolved.workspaceId)) {
    mergedWorkspaces.set(resolved.workspaceId, {
      id: resolved.workspaceId,
      name: workspaceName || resolved.workspaceId,
      ...(resolved.workspacePath ? { path: resolved.workspacePath } : {}),
    });
  }
  const registeredWorkspaces = Array.from(mergedWorkspaces.values())
    .slice(0, MAX_REGISTERED_WORKSPACES)
    .map((ws) => toRegisteredWorkspaceSummary(ws, resolved.workspaceId));

  const snapshot: WorkspaceSnapshot = {
    workspaceId: resolved.workspaceId,
    workspaceName,
    workspacePath: resolved.workspacePath,
    ...(registeredWorkspaces.length > 0 ? { registeredWorkspaces } : {}),
    gitBranch: resolved.gitBranch,
    ...(configuredOrchestrator !== undefined ? { configuredOrchestrator } : {}),
    ...(configuredWorker !== undefined ? { configuredWorker } : {}),
    ...(projectPulse ? { projectPulse } : {}),
    activeTerminals,
    activeThreads,
    activeSubagents,
    autonomousAgents,
    fetchedAt: now,
  };

  cachedEntry = { key: cacheKey, snapshot };
  return snapshot;
}

function truncateCleanText(value: unknown, maxChars: number): string {
  if (typeof value !== 'string') return '';
  const collapsed = value.replace(/\s+/g, ' ').trim();
  if (!collapsed) return '';
  if (collapsed.length <= maxChars) return collapsed;
  if (maxChars <= 1) return collapsed.slice(0, Math.max(0, maxChars));
  return `${collapsed.slice(0, maxChars - 1).trimEnd()}…`;
}

function withTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T | null> {
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (!settled) {
        settled = true;
        resolve(null);
      }
    }, timeoutMs);
    promise.then(
      (val) => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(val);
        }
      },
      () => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(null);
        }
      }
    );
  });
}

function boundAgentVoiceContext(raw: AgentVoiceContextResponse): TurnContextAgentVoiceSummary {
  const recentMessages = Array.isArray(raw.recentMessages)
    ? raw.recentMessages
        .filter(
          (m) =>
            m &&
            (m.role === 'user' || m.role === 'assistant') &&
            typeof m.text === 'string' &&
            m.text.trim().length > 0
        )
        .slice(-MAX_BOUND_RECENT_MESSAGES)
        .map((m) => ({
          role: m.role,
          text: truncateCleanText(m.text, MAX_BOUND_MESSAGE_CHARS),
        }))
    : undefined;

  return {
    agentId: raw.agentId,
    agentName: truncateCleanText(raw.agentName, 80) || raw.agentId,
    ...(raw.engine ? { engine: raw.engine } : {}),
    ...(raw.roleBrief ? { roleBrief: truncateCleanText(raw.roleBrief, 280) } : {}),
    ...(raw.soulSummary ? { soulSummary: truncateCleanText(raw.soulSummary, 600) } : {}),
    ...(raw.memorySummary ? { memorySummary: truncateCleanText(raw.memorySummary, 600) } : {}),
    ...(raw.learnedGuardrails
      ? { learnedGuardrails: truncateCleanText(raw.learnedGuardrails, 400) }
      : {}),
    ...(Array.isArray(raw.enabledSkills) && raw.enabledSkills.length > 0
      ? {
          enabledSkills: raw.enabledSkills.slice(0, 8).map((s) => ({
            id: s.id,
            name: truncateCleanText(s.name, 64),
            description: truncateCleanText(s.description, 120),
          })),
        }
      : {}),
    ...(Array.isArray(raw.pendingNeedsYou) && raw.pendingNeedsYou.length > 0
      ? {
          pendingNeedsYou: raw.pendingNeedsYou.slice(0, 5).map((n) => ({
            id: n.id,
            title: truncateCleanText(n.title, 80),
            question: truncateCleanText(n.question, 160),
          })),
        }
      : {}),
    ...(Array.isArray(raw.pendingSuggestions) && raw.pendingSuggestions.length > 0
      ? {
          pendingSuggestions: raw.pendingSuggestions.slice(0, 5).map((s) => ({
            id: s.id,
            title: truncateCleanText(s.title, 80),
            why: truncateCleanText(s.why, 140),
          })),
        }
      : {}),
    ...(recentMessages && recentMessages.length > 0 ? { recentMessages } : {}),
    compiledSummary: truncateCleanText(raw.compiledSummary, 1000),
  };
}

/**
 * Builds a complete `TurnContext` enriched with strictly workspace-scoped terminals,
 * threads, subagents, autonomous agents, and live voice session binding.
 */
export async function buildEnrichedTurnContext(
  mode?: string,
  workspaceId?: string | null
): Promise<TurnContext> {
  const voiceSnapshot = voiceSessionStore.getSnapshot();
  const isVoiceSessionActive =
    voiceSnapshot.phase === 'active' || voiceSnapshot.phase === 'starting';
  const boundThreadId = isVoiceSessionActive
    ? voiceSnapshot.boundThreadId?.trim() || undefined
    : undefined;
  const boundAgentId = isVoiceSessionActive
    ? voiceSnapshot.boundAgentId?.trim() || undefined
    : undefined;
  const boundAgentName = isVoiceSessionActive
    ? voiceSnapshot.boundAgentName?.trim() || undefined
    : undefined;

  const resolvedWsId =
    workspaceId?.trim() || resolveAuthoritativeWorkspace(workspaceId).workspaceId;

  const isSpecialist = isSpecialistBoundAgent(boundAgentId);
  const liveStage = getLiveStageSnapshot();
  const activeScreenThread = !isSpecialist
    ? resolveActiveScreenThreadId(boundThreadId, liveStage)
    : null;

  const [snapshot, rawAgentVoiceCtx, activeThreadContext] = await Promise.all([
    fetchWorkspaceSnapshot(workspaceId),
    isSpecialist && typeof getAgentVoiceContext === 'function'
      ? withTimeout(
          getAgentVoiceContext({
            agentId: boundAgentId!,
            threadId: boundThreadId ?? null,
            workspaceId: resolvedWsId ?? null,
          }).catch(() => null),
          VOICE_CONTEXT_FETCH_TIMEOUT_MS
        )
      : Promise.resolve(null),
    activeScreenThread
      ? inspectThreadRecentContext(activeScreenThread.threadId, {
          source: activeScreenThread.source,
          maxTurns: DEFAULT_HYDRATE_MAX_TURNS,
          maxTurnChars: DEFAULT_HYDRATE_MAX_TURN_CHARS,
          includeTools: true,
          includeSubagents: true,
          timeoutMs: VOICE_CONTEXT_FETCH_TIMEOUT_MS,
        }).catch(() => null)
      : Promise.resolve(null),
    !isSpecialist && typeof loadArgosMindContext === 'function'
      ? withTimeout(loadArgosMindContext().catch(() => null), VOICE_CONTEXT_FETCH_TIMEOUT_MS)
      : Promise.resolve(null),
  ]);

  const resolvedMode =
    mode ||
    (isVoiceSessionActive && voiceSnapshot.activeSurface === 'thread' ? 'thread' : 'code');

  const agentVoiceContext = rawAgentVoiceCtx ? boundAgentVoiceContext(rawAgentVoiceCtx) : undefined;
  let boundThreadRecentMessages: Array<{ role: 'user' | 'assistant'; content: string }> = [];

  if (agentVoiceContext?.recentMessages && agentVoiceContext.recentMessages.length > 0) {
    boundThreadRecentMessages = agentVoiceContext.recentMessages.map((m) => ({
      role: m.role,
      content: m.text,
    }));
  } else if (activeThreadContext && activeThreadContext.recentTurns.length > 0) {
    boundThreadRecentMessages = activeThreadContext.recentTurns
      .slice(-MAX_BOUND_RECENT_MESSAGES)
      .map((t) => ({
        role: t.role,
        content: truncateCleanText(t.text, MAX_BOUND_MESSAGE_CHARS),
      }))
      .filter((m) => m.content.length > 0);
  }

  if (boundThreadId && boundThreadRecentMessages.length > 0) {
    voiceSessionStore.seedThreadTextHistory(boundThreadId, boundThreadRecentMessages);
  }

  const resolvedAgentName = boundAgentName || agentVoiceContext?.agentName || undefined;
  const inspectedThreads = activeThreadContext
    ? { [activeThreadContext.threadId]: activeThreadContext }
    : undefined;
  const directorMode = Boolean(voiceSnapshot.directorMode);
  const voiceAuthorityTier: VoiceAuthorityTier =
    isSpecialist ||
    (agentVoiceContext && isSpecialistBoundAgent(agentVoiceContext.agentId ?? boundAgentId))
      ? 'specialist'
      : isVoiceSessionActive &&
          !directorMode &&
          Boolean(boundThreadId) &&
          boundThreadId !== ARGOS_DIRECTOR_SESSION_KEY
        ? 'thread_local'
        : 'argos_global';

  return {
    mode: resolvedMode,
    workspaceId: snapshot.workspaceId,
    workspaceName: snapshot.workspaceName,
    workspacePath: snapshot.workspacePath,
    ...(snapshot.registeredWorkspaces && snapshot.registeredWorkspaces.length > 0
      ? { registeredWorkspaces: snapshot.registeredWorkspaces }
      : {}),
    gitBranch: snapshot.gitBranch,
    ...(snapshot.configuredOrchestrator !== undefined
      ? { configuredOrchestrator: snapshot.configuredOrchestrator }
      : {}),
    ...(snapshot.configuredWorker !== undefined
      ? { configuredWorker: snapshot.configuredWorker }
      : {}),
    ...(snapshot.projectPulse ? { projectPulse: snapshot.projectPulse } : {}),
    boundThreadId,
    ...(boundAgentId ? { boundAgentId } : {}),
    ...(resolvedAgentName ? { boundAgentName: resolvedAgentName } : {}),
    ...(agentVoiceContext ? { agentVoiceContext } : {}),
    ...(boundThreadRecentMessages.length > 0 ? { boundThreadRecentMessages } : {}),
    ...(activeThreadContext ? { activeThreadContext } : {}),
    ...(inspectedThreads ? { inspectedThreads } : {}),
    voiceSessionActive: isVoiceSessionActive,
    stage: liveStage,
    directorMode,
    voiceAuthorityTier,
    directorAuthorized: voiceAuthorityTier === 'argos_global',
    activeTerminals: snapshot.activeTerminals,
    activeThreads: snapshot.activeThreads,
    activeSubagents: snapshot.activeSubagents,
    autonomousAgents: snapshot.autonomousAgents,
  };
}

/**
 * Compact, token-budgeted workspace roster representation for the LLM system prompt (<= 700 tokens).
 */
export function formatWorkspaceRosterForPrompt(context?: TurnContext): string {
  const sections: string[] = [];

  if (context?.activeTerminals && context.activeTerminals.length > 0) {
    const lines = context.activeTerminals.slice(0, MAX_TERMINALS).map((t, i) => {
      const codename = t.who || cleanAgentTitle(t.title) || '';
      const latest = t.latestLine ? ` | Último: "${t.latestLine.slice(0, 70)}"` : '';
      return `- T${i + 1}: Agente="${codename}", Motor=${t.engine || 'shell'}, Estado=${t.state || 'activo'}${latest}`;
    });
    sections.push(`Terminales activas en este proyecto (${lines.length}):\n${lines.join('\n')}`);
  } else {
    sections.push('Terminales activas en este proyecto: ninguna.');
  }

  if (context?.activeThreads && context.activeThreads.length > 0) {
    const lines = context.activeThreads.slice(0, MAX_THREADS).map((th) => {
      const badge = th.needsYou
        ? 'ESPERA CONFIRMACIÓN'
        : th.status === 'running'
          ? 'EN EJECUCIÓN'
          : th.status;
      const extra = th.pendingQuestion
        ? ` | Pendiente: "${th.pendingQuestion.slice(0, 90)}"`
        : th.liveLine
          ? ` | Vivo: "${th.liveLine.slice(0, 90)}"`
          : th.lastReplyPreview
            ? ` | Último: "${th.lastReplyPreview.slice(0, 90)}"`
            : '';
      return `- Hilo "${th.title}" [ID=${th.id}, Motor=${th.provider}, Estado=${badge}]${extra}`;
    });
    sections.push(`Hilos recientes en este proyecto (${lines.length}):\n${lines.join('\n')}`);
  }

  if (context?.activeSubagents && context.activeSubagents.length > 0) {
    const lines = context.activeSubagents.slice(0, MAX_SUBAGENTS).map((sub) => {
      const detail = sub.findingsSummary
        ? ` | Hallazgo: "${sub.findingsSummary.slice(0, 140)}"`
        : sub.latestActivity
          ? ` | Vivo: "${sub.latestActivity.slice(0, 90)}"`
          : '';
      return `- Subagente "${sub.role}" [Motor=${sub.provider}, Estado=${sub.status}]${detail}`;
    });
    sections.push(`Subagentes en este proyecto (${lines.length}):\n${lines.join('\n')}`);
  }

  if (context?.autonomousAgents && context.autonomousAgents.length > 0) {
    const lines = context.autonomousAgents.slice(0, MAX_AGENTS).map((ag) => {
      const badge = ag.needsYou
        ? 'ESPERA CONFIRMACIÓN'
        : ag.status === 'running'
          ? 'EN EJECUCIÓN'
          : ag.status;
      const extra = ag.needsYouQuestion
        ? ` | Pregunta: "${ag.needsYouQuestion.slice(0, 90)}"`
        : ag.liveLine
          ? ` | Vivo: "${ag.liveLine.slice(0, 90)}"`
          : ag.lastReplyPreview
            ? ` | Respondió: "${ag.lastReplyPreview.slice(0, 90)}"`
            : '';
      return `- Agente autónomo "${ag.name}" [Motor=${ag.engine}, Estado=${badge}]${extra}`;
    });
    sections.push(`Agentes autónomos disponibles en este proyecto (${lines.length}):\n${lines.join('\n')}`);
  }

  return sections.join('\n');
}
