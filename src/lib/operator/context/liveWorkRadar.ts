// Kite Code — Live Work Radar (Authoritative Real-Time Agents, Subagents, Threads & Terminals Aggregator)
// Merges Rust `list_live_chat_runs`, `list_chat_summaries`, per-agent `list_agent_chat_summaries`,
// `list_agent_profiles`, `list_all_subagent_runs`, `list_agent_work_items`, active PTY terminals,
// and bounded final assistant summaries into one voice-ready snapshot shared across Cascaded & Realtime Argos.

import * as ipc from '../../ipc';
import type { ChatThreadSummary } from '../../../components/sidebar/types';
import type { LiveChatRun } from '../../../components/views/chat/types';
import type { AgentProfile } from '../../../types';
import { getActiveAgentTerminals } from '../../terminalRegistry';
import { cleanAgentTitle } from '../../agentNames';
import {
  readThreadFinalOutput,
  summarizeSubagentFindingsForVoice,
} from '../subagentReturnWatcher';

export type LiveWorkItemStatus =
  | 'running'
  | 'needs_you'
  | 'waiting'
  | 'completed'
  | 'error'
  | 'idle';

export type LiveWorkEntityKind = 'agent' | 'thread' | 'subagent' | 'terminal';

export interface LiveWorkEntry {
  id: string;
  kind: LiveWorkEntityKind;
  name: string;
  provider: string;
  status: LiveWorkItemStatus;
  needsYou: boolean;
  pendingQuestion?: string;
  liveLine?: string;
  lastReplyPreview?: string;
  threadId?: string;
  parentThreadId?: string;
  workspaceId?: string | null;
  activeWorkItemTitle?: string;
  workingCount?: number;
  updatedAtUnixMs: number;
}

export interface ProactiveSuggestionEntry {
  id: string;
  agentId: string;
  agentName: string;
  title: string;
  why: string;
  ask: string;
  workspaceId?: string | null;
  createdAtUnixMs: number;
}

export interface CampaignProposalEntry {
  sliceId: string;
  campaignId: string;
  title: string;
  summary: string;
  status: 'awaiting_approval' | 'ready_for_review' | string;
  agentId?: string;
  agentName?: string;
  oddPath?: string | null;
  updatedAtUnixMs: number;
}

export interface LiveWorkRadarSnapshot {
  workspaceId?: string;
  fetchedAt: number;
  runningCount: number;
  needsYouCount: number;
  completedRecentCount: number;
  agents: LiveWorkEntry[];
  threads: LiveWorkEntry[];
  subagents: LiveWorkEntry[];
  terminals: LiveWorkEntry[];
  all: LiveWorkEntry[];
  suggestions?: ProactiveSuggestionEntry[];
  campaignProposals?: CampaignProposalEntry[];
}

export interface BuildLiveWorkRadarOptions {
  workspaceId?: string | null;
  allWorkspaces?: boolean;
  includeReplies?: boolean;
  maxReplyReads?: number;
  timeoutMs?: number;
  readReply?: (threadId: string) => Promise<string>;
  skipIdleProfileDetails?: boolean;
  trackedProfileIds?: ReadonlySet<string>;
}

const DEFAULT_IPC_TIMEOUT_MS = 450;
const DEFAULT_REPLY_TIMEOUT_MS = 500;
const DEFAULT_MAX_REPLY_READS = 5;
const RECENT_COMPLETED_WINDOW_MS = 2 * 60 * 60 * 1000;

function hasTauriRuntime(): boolean {
  try {
    return typeof ipc.isTauriEnvironment === 'function' && ipc.isTauriEnvironment();
  } catch {
    return false;
  }
}

function getOptionalIpcFn<K extends keyof typeof ipc>(name: K): (typeof ipc)[K] | null {
  try {
    const fn = ipc[name];
    return typeof fn === 'function' ? fn : null;
  } catch {
    return null;
  }
}

async function withBoundedTimeout<T>(promise: Promise<T>, timeoutMs: number, fallback: T): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    return await Promise.race([
      promise.catch(() => fallback),
      new Promise<T>((resolve) => {
        timer = setTimeout(() => resolve(fallback), timeoutMs);
      }),
    ]);
  } catch {
    return fallback;
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
}

/**
 * Unwraps both `{ summaries: ChatThreadSummary[] }` (canonical Rust IPC response) and raw arrays.
 */
export function unwrapChatSummaries(raw: unknown): ChatThreadSummary[] {
  if (Array.isArray(raw)) {
    return raw.filter((item): item is ChatThreadSummary => Boolean(item && typeof item === 'object'));
  }
  if (raw && typeof raw === 'object' && Array.isArray((raw as { summaries?: unknown }).summaries)) {
    return (raw as { summaries: unknown[] }).summaries.filter(
      (item): item is ChatThreadSummary => Boolean(item && typeof item === 'object')
    );
  }
  return [];
}

function cleanSingleLine(raw?: string | null, maxChars: number = 140): string | undefined {
  if (!raw) return undefined;
  return summarizeSubagentFindingsForVoice(String(raw), maxChars) || undefined;
}

function normalizeTitle(title?: string | null, fallback: string = 'Sin título'): string {
  const clean = (title || fallback).replace(/\s+/g, ' ').trim();
  return clean.length > 72 ? `${clean.slice(0, 69)}…` : clean;
}

export function extractPendingQuestionFromSummary(summary?: ChatThreadSummary | null): string | undefined {
  if (!summary) return undefined;
  const approval = summary.pendingApproval;
  if (approval && typeof approval === 'object') {
    const reason = typeof approval.reason === 'string' ? approval.reason.trim() : '';
    const toolName = typeof approval.toolName === 'string' ? approval.toolName.trim() : '';
    const cmd = typeof approval.command === 'string' ? approval.command.trim() : '';
    if (reason) return cleanSingleLine(reason, 120);
    if (toolName && cmd) return cleanSingleLine(`aprobar ${toolName}: ${cmd}`, 120);
    if (toolName) return cleanSingleLine(`aprobar la herramienta ${toolName}`, 120);
    return 'aprobar una acción pendiente';
  }
  const userInput = summary.pendingUserInput;
  if (userInput && typeof userInput === 'object' && Array.isArray(userInput.questions) && userInput.questions.length > 0) {
    const header = typeof userInput.questions[0]?.header === 'string' ? userInput.questions[0].header.trim() : '';
    return header ? cleanSingleLine(header, 120) : 'responder una pregunta pendiente';
  }
  return undefined;
}

function normalizeStatus(
  rawStatus?: string | null,
  hasLiveRun?: boolean,
  needsYou?: boolean
): LiveWorkItemStatus {
  if (needsYou) return 'needs_you';
  if (hasLiveRun) return 'running';
  const s = (rawStatus || '').trim().toLowerCase();
  if (s === 'running' || s === 'working' || s === 'active' || s === 'streaming' || s === 'in_progress') return 'running';
  if (s === 'needs_you' || s === 'pendingapproval' || s === 'pending_approval') return 'needs_you';
  if (s === 'waiting' || s === 'waitingforyou' || s === 'paused') return 'waiting';
  if (s === 'error' || s === 'failed') return 'error';
  if (s === 'completed' || s === 'done' || s === 'settled' || s === 'finished') return 'completed';
  return 'idle';
}

const STATUS_PRIORITY: Record<LiveWorkItemStatus, number> = {
  needs_you: 0,
  running: 1,
  waiting: 2,
  error: 3,
  completed: 4,
  idle: 5,
};

export function compareLiveWorkEntries(a: LiveWorkEntry, b: LiveWorkEntry): number {
  const prioDiff = STATUS_PRIORITY[a.status] - STATUS_PRIORITY[b.status];
  if (prioDiff !== 0) return prioDiff;
  return (b.updatedAtUnixMs || 0) - (a.updatedAtUnixMs || 0);
}

export function sortThreadsRunningFirst(
  threads: ChatThreadSummary[],
  liveRunByThread?: ReadonlyMap<string, LiveChatRun>
): ChatThreadSummary[] {
  return [...threads].sort((a, b) => {
    const aLive = liveRunByThread?.get(a.id);
    const bLive = liveRunByThread?.get(b.id);
    const aStat = normalizeStatus(a.status, Boolean(aLive), Boolean(aLive?.needsYou || a.pendingApproval || a.pendingUserInput));
    const bStat = normalizeStatus(b.status, Boolean(bLive), Boolean(bLive?.needsYou || b.pendingApproval || b.pendingUserInput));
    const prioDiff = STATUS_PRIORITY[aStat] - STATUS_PRIORITY[bStat];
    if (prioDiff !== 0) return prioDiff;
    const aTime = Math.max(aLive?.startedAtUnixMs || 0, a.updatedAtUnixMs || 0);
    const bTime = Math.max(bLive?.startedAtUnixMs || 0, b.updatedAtUnixMs || 0);
    return bTime - aTime;
  });
}

function matchesWorkspace(
  itemWorkspaceId: string | null | undefined,
  workspaceId: string | undefined,
  allWorkspaces: boolean
): boolean {
  if (allWorkspaces || !workspaceId) return true;
  return Boolean(itemWorkspaceId) && itemWorkspaceId === workspaceId;
}

/**
 * Fetches real autonomous agent chats per profile (`list_agent_chat_summaries` with `{ agentId }`),
 * since Rust's `history(None)` excludes profile-owned chats.
 */
export async function fetchAgentChatsByProfile(
  profiles: AgentProfile[],
  timeoutMs: number = DEFAULT_IPC_TIMEOUT_MS
): Promise<Map<string, ChatThreadSummary[]>> {
  const byProfile = new Map<string, ChatThreadSummary[]>();
  const invokeCmdFn = getOptionalIpcFn('invokeCommand');
  if (!hasTauriRuntime() || !invokeCmdFn || profiles.length === 0) {
    return byProfile;
  }

  const results = await Promise.all(
    profiles.map((profile) =>
      withBoundedTimeout(
        invokeCmdFn<unknown>('list_agent_chat_summaries', { agentId: profile.id }),
        timeoutMs,
        []
      )
    )
  );

  for (let i = 0; i < profiles.length; i++) {
    const profile = profiles[i];
    const summaries = unwrapChatSummaries(results[i]).filter((c) => {
      const ownerId = (c as unknown as { profileId?: string; agentId?: string }).profileId
        ?? (c as unknown as { profileId?: string; agentId?: string }).agentId;
      // Only bind chats owned by this profile (or unowned test fixtures returned for this profile call)
      return !ownerId || ownerId === profile.id;
    });
    byProfile.set(profile.id, summaries);
  }
  return byProfile;
}

export async function buildLiveWorkRadar(
  options: BuildLiveWorkRadarOptions = {}
): Promise<LiveWorkRadarSnapshot> {
  const fetchedAt = Date.now();
  const workspaceId = options.workspaceId?.trim() || undefined;
  const allWorkspaces = Boolean(options.allWorkspaces);
  const includeReplies = options.includeReplies !== false;
  const timeoutMs = options.timeoutMs ?? DEFAULT_IPC_TIMEOUT_MS;
  const maxReplyReads = options.maxReplyReads ?? DEFAULT_MAX_REPLY_READS;
  const readReplyFn = options.readReply ?? readThreadFinalOutput;

  const tauri = hasTauriRuntime();
  const proactiveTimeoutMs = Math.min(timeoutMs, 600);
  const invokeCmdFn = getOptionalIpcFn('invokeCommand');
  const listLiveRunsFn = getOptionalIpcFn('listLiveChatRuns');
  const listSummariesFn = getOptionalIpcFn('listChatSummaries');
  const listProfilesFn = getOptionalIpcFn('listAgentProfiles');
  const listSubagentsFn = getOptionalIpcFn('listAllSubagentRuns');
  const listWorkItemsFn = getOptionalIpcFn('listAgentWorkItems');
  const listSuggestionsFn = getOptionalIpcFn('listAgentSuggestions');
  const getCampaignDigestFn = getOptionalIpcFn('getCampaignReviewDigest');

  const [liveRunsRes, chatSummariesRes, profilesRes, subagentsRes, railActivityRes, campaignDigestRes] =
    await Promise.all([
      tauri && listLiveRunsFn
        ? withBoundedTimeout(listLiveRunsFn(), timeoutMs, [] as LiveChatRun[])
        : Promise.resolve([] as LiveChatRun[]),
      listSummariesFn
        ? withBoundedTimeout(listSummariesFn(), timeoutMs, [] as ChatThreadSummary[])
        : Promise.resolve([] as ChatThreadSummary[]),
      tauri && listProfilesFn
        ? withBoundedTimeout(listProfilesFn(), timeoutMs, [] as AgentProfile[])
        : Promise.resolve([] as AgentProfile[]),
      tauri && listSubagentsFn
        ? withBoundedTimeout(
            listSubagentsFn({ workspaceId: allWorkspaces ? null : (workspaceId ?? null), limit: 24 }),
            timeoutMs,
            { runs: [], totalCount: 0, activeCount: 0, waitingCount: 0 }
          )
        : Promise.resolve({ runs: [], totalCount: 0, activeCount: 0, waitingCount: 0 }),
      tauri && invokeCmdFn
        ? withBoundedTimeout(
            invokeCmdFn<unknown>('list_agent_rail_activity', { supportedSchemaVersion: 1 }),
            proactiveTimeoutMs,
            [] as unknown[]
          )
        : Promise.resolve([] as unknown[]),
      tauri && getCampaignDigestFn
        ? withBoundedTimeout(getCampaignDigestFn(), proactiveTimeoutMs, null)
        : Promise.resolve(null),
    ]);

  const liveRuns = Array.isArray(liveRunsRes) ? liveRunsRes : [];
  const allChatSummaries = unwrapChatSummaries(chatSummariesRes);
  const profiles = Array.isArray(profilesRes) ? profilesRes : [];
  const subagentEntries = Array.isArray(subagentsRes?.runs) ? subagentsRes.runs : [];

  const liveRunByThread = new Map<string, LiveChatRun>();
  const liveRunByProfile = new Map<string, LiveChatRun>();
  for (const run of liveRuns) {
    if (!run) continue;
    if (run.threadId) liveRunByThread.set(run.threadId, run);
    if (run.profileId) {
      const existing = liveRunByProfile.get(run.profileId);
      if (!existing || (run.startedAtUnixMs || 0) >= (existing.startedAtUnixMs || 0)) {
        liveRunByProfile.set(run.profileId, run);
      }
    }
  }

  // Prioritize profiles with active live runs BEFORE capping per-profile IPC lookups
  const prioritizedProfiles = [...profiles]
    .sort((a, b) => {
      const aRun = liveRunByProfile.get(a.id);
      const bRun = liveRunByProfile.get(b.id);
      const aScore = aRun?.needsYou ? 2 : aRun ? 1 : 0;
      const bScore = bRun?.needsYou ? 2 : bRun ? 1 : 0;
      return bScore - aScore;
    })
    .slice(0, 12);

  const detailProfiles = options.skipIdleProfileDetails
    ? prioritizedProfiles
        .filter((p) => liveRunByProfile.has(p.id) || Boolean(options.trackedProfileIds?.has(p.id)))
        .slice(0, 8)
    : prioritizedProfiles.slice(0, 8);

  // Fetch per-profile agent chats, work items, and pending suggestions (only when pendingSuggestionsCount > 0) in parallel
  const profileNameById = new Map<string, string>(profiles.map((p) => [p.id, p.name]));
  const railRows = Array.isArray(railActivityRes)
    ? (railActivityRes as Array<{ agentId?: string; pendingSuggestionsCount?: number }>)
    : [];
  const suggestionTargetAgentIds = railRows
    .filter((r) => typeof r?.agentId === 'string' && r.agentId.length > 0 && (r.pendingSuggestionsCount ?? 0) > 0)
    .slice(0, 6)
    .map((r) => r.agentId as string);

  const workItemTargets = detailProfiles;
  const [agentChatsByProfile, workItemResults, suggestionResults] = await Promise.all([
    fetchAgentChatsByProfile(detailProfiles, timeoutMs),
    tauri && listWorkItemsFn && workItemTargets.length > 0
      ? Promise.all(workItemTargets.map((p) => withBoundedTimeout(listWorkItemsFn(p.id), timeoutMs, null)))
      : Promise.resolve([]),
    tauri && listSuggestionsFn && suggestionTargetAgentIds.length > 0
      ? Promise.all(
          suggestionTargetAgentIds.map((agentId) =>
            withBoundedTimeout(listSuggestionsFn(agentId, 'pending'), proactiveTimeoutMs, null)
          )
        )
      : Promise.resolve([]),
  ]);

  const suggestions: ProactiveSuggestionEntry[] = [];
  for (let i = 0; i < suggestionResults.length; i++) {
    const res = suggestionResults[i];
    const targetAgentId = suggestionTargetAgentIds[i];
    if (!res || !Array.isArray(res.suggestions)) continue;
    for (const s of res.suggestions) {
      if (!s || (s.status && s.status !== 'pending')) continue;
      if (s.workspaceId && !matchesWorkspace(s.workspaceId, workspaceId, allWorkspaces)) continue;
      suggestions.push({
        id: s.id,
        agentId: s.agentId || targetAgentId,
        agentName: profileNameById.get(s.agentId || targetAgentId) || 'Agente',
        title: normalizeTitle(s.title, 'Sugerencia pendiente'),
        why: cleanSingleLine(s.why, 120) || '',
        ask: cleanSingleLine(s.ask, 140) || normalizeTitle(s.title, 'Sugerencia pendiente'),
        workspaceId: s.workspaceId ?? null,
        createdAtUnixMs: s.createdAtUnixMs || fetchedAt,
      });
    }
  }
  suggestions.sort((a, b) => b.createdAtUnixMs - a.createdAtUnixMs);

  const campaignProposals: CampaignProposalEntry[] = [];
  if (campaignDigestRes && typeof campaignDigestRes === 'object') {
    const awaiting = Array.isArray(campaignDigestRes.awaitingApprovalSlices)
      ? campaignDigestRes.awaitingApprovalSlices
      : [];
    const ready = Array.isArray(campaignDigestRes.readySlices) ? campaignDigestRes.readySlices : [];
    const seenSliceIds = new Set<string>();
    for (const slice of [...awaiting, ...ready]) {
      if (!slice || !slice.id || seenSliceIds.has(slice.id)) continue;
      seenSliceIds.add(slice.id);
      const rawAgentId = (slice as unknown as { agentId?: string }).agentId;
      campaignProposals.push({
        sliceId: slice.id,
        campaignId: slice.campaignId,
        title: normalizeTitle(slice.title, 'Propuesta de campaña'),
        summary: cleanSingleLine(slice.summary, 140) || '',
        status: slice.status,
        ...(rawAgentId ? { agentId: rawAgentId, agentName: profileNameById.get(rawAgentId) } : {}),
        oddPath: slice.oddPath ?? null,
        updatedAtUnixMs: slice.updatedAtUnixMs || fetchedAt,
      });
    }
  }
  campaignProposals.sort((a, b) => b.updatedAtUnixMs - a.updatedAtUnixMs);

  const workItemSummaries = new Map<
    string,
    { needsYouCount: number; workingCount: number; needsYouQuestion?: string; activeWorkItemTitle?: string; linkedThreadId?: string }
  >();
  for (let i = 0; i < workItemResults.length; i++) {
    const profile = workItemTargets[i];
    const res = workItemResults[i];
    if (!res || !Array.isArray(res.items)) continue;
    const needsItem = res.items.find((it) => it.status === 'needs_you');
    const workingItem = res.items.find((it) => it.status === 'working');
    const focusItem = needsItem || workingItem || res.items.find((it) => it.status === 'waiting');
    workItemSummaries.set(profile.id, {
      needsYouCount: res.summary?.needsYouCount ?? (needsItem ? 1 : 0),
      workingCount: res.summary?.workingCount ?? (workingItem ? 1 : 0),
      needsYouQuestion: needsItem?.question
        ? cleanSingleLine(needsItem.question, 120)
        : needsItem?.title
          ? cleanSingleLine(needsItem.title, 120)
          : undefined,
      activeWorkItemTitle: focusItem?.title ? normalizeTitle(focusItem.title, '') : undefined,
      linkedThreadId: focusItem?.linkedThreadId || undefined,
    });
  }

  // 1. Autonomous Agents
  const agents: LiveWorkEntry[] = prioritizedProfiles.map((profile) => {
    const liveRun = liveRunByProfile.get(profile.id);
    const profileChats = (agentChatsByProfile.get(profile.id) || []).filter((c) =>
      matchesWorkspace(c.workspaceId, workspaceId, allWorkspaces)
    );
    const prioritizedChat = sortThreadsRunningFirst(profileChats, liveRunByThread)[0];
    const workInfo = workItemSummaries.get(profile.id);

    const chatPendingQuestion = extractPendingQuestionFromSummary(prioritizedChat);
    const needsYou = Boolean(
      liveRun?.needsYou ||
        prioritizedChat?.pendingApproval ||
        prioritizedChat?.pendingUserInput ||
        (workInfo && workInfo.needsYouCount > 0)
    );
    const hasRunning = Boolean(liveRun) || (workInfo?.workingCount ?? 0) > 0;
    const rawStatus = liveRun
      ? 'running'
      : prioritizedChat?.status === 'idle' &&
          prioritizedChat?.hasContent &&
          fetchedAt - (prioritizedChat.updatedAtUnixMs || 0) <= RECENT_COMPLETED_WINDOW_MS
        ? 'completed'
        : prioritizedChat?.status || (workInfo?.workingCount ? 'running' : 'idle');

    const status = normalizeStatus(rawStatus, hasRunning, needsYou);
    const pendingQuestion = workInfo?.needsYouQuestion || chatPendingQuestion;
    const liveLine = cleanSingleLine(liveRun?.line, 140) || workInfo?.activeWorkItemTitle;
    const threadId = liveRun?.threadId || workInfo?.linkedThreadId || prioritizedChat?.id;

    return {
      id: profile.id,
      kind: 'agent',
      name: profile.name,
      provider: liveRun?.provider || prioritizedChat?.provider || profile.engine || 'claude',
      status,
      needsYou,
      ...(pendingQuestion ? { pendingQuestion } : {}),
      ...(liveLine ? { liveLine } : {}),
      ...(threadId ? { threadId } : {}),
      workspaceId: liveRun?.workspaceId ?? prioritizedChat?.workspaceId ?? workspaceId ?? null,
      ...(workInfo?.activeWorkItemTitle ? { activeWorkItemTitle: workInfo.activeWorkItemTitle } : {}),
      ...(workInfo?.workingCount ? { workingCount: workInfo.workingCount } : {}),
      updatedAtUnixMs: Math.max(liveRun?.startedAtUnixMs || 0, prioritizedChat?.updatedAtUnixMs || 0),
    };
  });
  agents.sort(compareLiveWorkEntries);

  // 2. Top-level Threads (excluding subagents & agent-started child threads to prevent duplication)
  const scopedThreadsRaw = allChatSummaries.filter(
    (c) =>
      !c.parentThreadId &&
      !c.subagentRole &&
      !c.startedByAgent &&
      matchesWorkspace(c.workspaceId, workspaceId, allWorkspaces)
  );
  const seenThreadIds = new Set(scopedThreadsRaw.map((c) => c.id));
  const threads: LiveWorkEntry[] = scopedThreadsRaw.map((summary) => {
    const liveRun = liveRunByThread.get(summary.id);
    const pendingQuestion = extractPendingQuestionFromSummary(summary);
    const needsYou = Boolean(liveRun?.needsYou || summary.pendingApproval || summary.pendingUserInput);
    const rawStatus = liveRun
      ? 'running'
      : summary.status === 'idle' &&
          (summary.isSettled || summary.hasContent) &&
          fetchedAt - (summary.updatedAtUnixMs || 0) <= RECENT_COMPLETED_WINDOW_MS
        ? 'completed'
        : summary.status || 'idle';
    const status = normalizeStatus(rawStatus, Boolean(liveRun), needsYou);
    const liveLine = cleanSingleLine(liveRun?.line, 140);

    return {
      id: summary.id,
      kind: 'thread',
      name: normalizeTitle(summary.title, 'Hilo sin título'),
      provider: liveRun?.provider || summary.provider || 'antigravity',
      status,
      needsYou,
      ...(pendingQuestion ? { pendingQuestion } : {}),
      ...(liveLine ? { liveLine } : {}),
      threadId: summary.id,
      workspaceId: summary.workspaceId ?? liveRun?.workspaceId ?? null,
      updatedAtUnixMs: Math.max(liveRun?.startedAtUnixMs || 0, summary.updatedAtUnixMs || 0),
    };
  });

  for (const run of liveRuns) {
    if (!run.threadId || seenThreadIds.has(run.threadId) || run.profileId || !matchesWorkspace(run.workspaceId, workspaceId, allWorkspaces)) {
      continue;
    }
    const needsYou = Boolean(run.needsYou);
    threads.push({
      id: run.threadId,
      kind: 'thread',
      name: normalizeTitle(run.title, 'Hilo activo'),
      provider: run.provider || 'antigravity',
      status: needsYou ? 'needs_you' : 'running',
      needsYou,
      ...(run.line ? { liveLine: cleanSingleLine(run.line, 140) } : {}),
      threadId: run.threadId,
      workspaceId: run.workspaceId ?? null,
      updatedAtUnixMs: run.startedAtUnixMs || fetchedAt,
    });
  }
  threads.sort(compareLiveWorkEntries);

  // 3. Subagents
  const subagentMap = new Map<string, LiveWorkEntry>();
  for (const entry of subagentEntries) {
    const run = entry.run;
    const id = run.childThreadId || run.subagentId;
    if (!id) continue;
    const liveRun = liveRunByThread.get(id);
    const needsYou = Boolean(liveRun?.needsYou || run.status === 'waiting');
    const status = normalizeStatus(run.status, Boolean(liveRun), needsYou);
    const liveLine = cleanSingleLine(liveRun?.line || run.latestActivity || run.prompt, 140);
    subagentMap.set(id, {
      id,
      kind: 'subagent',
      name: normalizeTitle(run.role || entry.threadTitle, 'Subagente'),
      provider: run.provider || 'claude',
      status,
      needsYou,
      ...(liveLine ? { liveLine } : {}),
      threadId: id,
      parentThreadId: run.parentThreadId || entry.threadId,
      workspaceId: entry.workspaceId ?? workspaceId ?? null,
      updatedAtUnixMs: Math.max(liveRun?.startedAtUnixMs || 0, run.updatedAtUnixMs || 0),
    });
  }

  for (const c of allChatSummaries) {
    if (!(c.parentThreadId || c.subagentRole || c.startedByAgent) || !matchesWorkspace(c.workspaceId, workspaceId, allWorkspaces) || subagentMap.has(c.id)) {
      continue;
    }
    const liveRun = liveRunByThread.get(c.id);
    const pendingQuestion = extractPendingQuestionFromSummary(c);
    const needsYou = Boolean(liveRun?.needsYou || c.pendingApproval || c.pendingUserInput);
    subagentMap.set(c.id, {
      id: c.id,
      kind: 'subagent',
      name: normalizeTitle(c.subagentRole || c.title, 'Subagente'),
      provider: liveRun?.provider || c.provider || 'antigravity',
      status: normalizeStatus(c.status, Boolean(liveRun), needsYou),
      needsYou,
      ...(pendingQuestion ? { pendingQuestion } : {}),
      ...(liveRun?.line ? { liveLine: cleanSingleLine(liveRun.line, 140) } : {}),
      threadId: c.id,
      parentThreadId: c.parentThreadId ?? undefined,
      workspaceId: c.workspaceId ?? null,
      updatedAtUnixMs: Math.max(liveRun?.startedAtUnixMs || 0, c.updatedAtUnixMs || 0),
    });
  }
  const subagents = Array.from(subagentMap.values()).sort(compareLiveWorkEntries);

  // 4. PTY Terminals
  let rawTerminals: ReturnType<typeof getActiveAgentTerminals> = [];
  try {
    rawTerminals = getActiveAgentTerminals();
  } catch {
    rawTerminals = [];
  }
  const terminals: LiveWorkEntry[] = rawTerminals
    .filter((t) => matchesWorkspace(t.workspaceId, workspaceId, allWorkspaces))
    .slice(0, 10)
    .map((t) => {
      const stateStr = String(t.state || 'running').toLowerCase();
      const needsYou = stateStr.includes('wait') || stateStr.includes('input');
      return {
        id: t.sessionId,
        kind: 'terminal' as const,
        name: normalizeTitle(t.who || cleanAgentTitle(t.title) || t.title, 'Terminal'),
        provider: t.engine || 'powershell',
        status: normalizeStatus(t.state, stateStr === 'running' || stateStr === 'working', needsYou),
        needsYou,
        ...(t.latestLine ? { liveLine: cleanSingleLine(t.latestLine, 120) } : {}),
        workspaceId: t.workspaceId ?? null,
        updatedAtUnixMs: fetchedAt,
      };
    })
    .sort(compareLiveWorkEntries);

  // 5. Bounded reply summarization for top active / recently settled entries
  const all = [...agents, ...subagents, ...threads, ...terminals].sort(compareLiveWorkEntries);

  if (includeReplies && maxReplyReads > 0) {
    const replyCandidates: LiveWorkEntry[] = [];
    const seenReplyThreads = new Set<string>();
    for (const entry of all) {
      if (replyCandidates.length >= maxReplyReads) break;
      if (!entry.threadId || seenReplyThreads.has(entry.threadId)) continue;
      if (
        entry.status === 'completed' ||
        entry.status === 'needs_you' ||
        entry.status === 'waiting' ||
        entry.status === 'error' ||
        (entry.status === 'running' && !entry.liveLine)
      ) {
        seenReplyThreads.add(entry.threadId);
        replyCandidates.push(entry);
      }
    }

    if (replyCandidates.length > 0) {
      const replies = await Promise.all(
        replyCandidates.map((entry) => withBoundedTimeout(readReplyFn(entry.threadId!), DEFAULT_REPLY_TIMEOUT_MS, ''))
      );
      for (let i = 0; i < replyCandidates.length; i++) {
        const cleaned = cleanSingleLine(replies[i], 160);
        if (cleaned) replyCandidates[i].lastReplyPreview = cleaned;
      }
    }
  }

  return {
    workspaceId,
    fetchedAt,
    runningCount: all.filter((e) => e.status === 'running').length,
    needsYouCount: all.filter((e) => e.status === 'needs_you' || e.needsYou).length,
    completedRecentCount: all.filter((e) => e.status === 'completed').length,
    agents,
    threads,
    subagents,
    terminals,
    all,
    suggestions,
    campaignProposals,
  };
}

function kindLabelEs(kind: LiveWorkEntityKind): string {
  if (kind === 'agent') return 'el agente';
  if (kind === 'subagent') return 'el subagente';
  if (kind === 'thread') return 'el hilo';
  return 'la terminal';
}

export function formatLiveWorkBriefingEs(
  snapshot: LiveWorkRadarSnapshot,
  options: { scope?: 'all' | 'agents' | 'threads' | 'subagents' | 'terminals'; onlyActive?: boolean; maxItems?: number } = {}
): string {
  const scope = options.scope ?? 'all';
  const onlyActive = Boolean(options.onlyActive);
  const maxItems = options.maxItems ?? 5;

  const pool =
    scope === 'agents'
      ? [...snapshot.agents, ...snapshot.subagents].sort(compareLiveWorkEntries)
      : scope === 'threads'
        ? snapshot.threads
        : scope === 'subagents'
          ? snapshot.subagents
          : scope === 'terminals'
            ? snapshot.terminals
            : snapshot.all;

  const active = pool.filter((e) => e.status === 'running' || e.status === 'needs_you' || e.status === 'waiting');
  const completed = pool.filter((e) => e.status === 'completed' || e.status === 'error');
  const selected = onlyActive ? active.slice(0, maxItems) : [...active, ...completed].slice(0, maxItems);

  const includeProactive = scope === 'all' || scope === 'agents';
  const proactiveParts: string[] = [];
  if (includeProactive) {
    const pendingSuggestions = snapshot.suggestions ?? [];
    if (pendingSuggestions.length > 0) {
      const topSuggestions = pendingSuggestions
        .slice(0, 2)
        .map((s) => `${s.agentName} sugiere "${s.title}"`)
        .join('; ');
      proactiveParts.push(
        `Hay ${pendingSuggestions.length} sugerencia${pendingSuggestions.length === 1 ? '' : 's'} pendiente${pendingSuggestions.length === 1 ? '' : 's'} de Look-Around: ${topSuggestions}.`
      );
    }

    const proposals = snapshot.campaignProposals ?? [];
    const awaitingApproval = proposals.filter((p) => p.status === 'awaiting_approval');
    const readyForReview = proposals.filter((p) => p.status === 'ready_for_review');
    if (awaitingApproval.length > 0) {
      const topAwaiting = awaitingApproval
        .slice(0, 2)
        .map((p) => `"${p.title}"`)
        .join(', ');
      proactiveParts.push(
        `Hay ${awaitingApproval.length} propuesta${awaitingApproval.length === 1 ? '' : 's'} de campaña esperando aprobación: ${topAwaiting}.`
      );
    }
    if (readyForReview.length > 0) {
      const topReady = readyForReview
        .slice(0, 2)
        .map((p) => `"${p.title}"`)
        .join(', ');
      proactiveParts.push(
        `Hay ${readyForReview.length} slice${readyForReview.length === 1 ? '' : 's'} de campaña listo${readyForReview.length === 1 ? '' : 's'} para revisar: ${topReady}.`
      );
    }
  }

  if (selected.length === 0) {
    if (proactiveParts.length > 0) {
      return proactiveParts.join(' ');
    }
    if (scope === 'threads') return 'No hay hilos en ejecución ni respuestas recientes en este proyecto.';
    if (scope === 'agents' || scope === 'subagents') return 'No hay agentes trabajando ni con respuestas recientes en este proyecto.';
    return 'No hay agentes ni hilos en ejecución en este proyecto ahora mismo.';
  }

  const entrySummary = selected
    .map((item) => {
      const label = `${kindLabelEs(item.kind)} ${item.name}`;
      let sentence: string;
      if (item.status === 'needs_you') {
        const q = item.pendingQuestion || item.lastReplyPreview;
        sentence = q ? `${label} está esperando tu confirmación: ${q}.` : `${label} está esperando tu confirmación.`;
      } else if (item.status === 'running') {
        const detail = item.liveLine || item.activeWorkItemTitle;
        sentence = detail ? `${label} sigue trabajando en ${detail}.` : `${label} sigue trabajando.`;
      } else if (item.status === 'waiting') {
        const detail = item.pendingQuestion || item.lastReplyPreview;
        sentence = detail ? `${label} está en pausa esperando respuesta: ${detail}.` : `${label} está en espera.`;
      } else if (item.status === 'error') {
        const detail = item.lastReplyPreview || item.liveLine;
        sentence = detail ? `${label} terminó con error: ${detail}.` : `${label} se detuvo con un error.`;
      } else {
        const reply = item.lastReplyPreview || item.liveLine;
        sentence = reply ? `${label} ya respondió y comentó: ${reply}.` : `${label} ya terminó su turno.`;
      }
      return sentence.charAt(0).toUpperCase() + sentence.slice(1).replace(/\.\.+$/, '.');
    })
    .join(' ');

  return proactiveParts.length > 0 ? `${entrySummary} ${proactiveParts.join(' ')}` : entrySummary;
}
