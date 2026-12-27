import type {
  ExtendedChatThread,
  LiveChatRun,
} from '../../components/views/chat/types';
import type { ChatThreadSummary } from '../../components/sidebar/types';
import type { RoutineCollection, NotificationsSnapshot, Workspace } from '../../types';
import { invokeCommand, invokeFlatCommand } from './core';

export async function loadChatThread(threadId: string): Promise<ExtendedChatThread> {
  return invokeCommand<ExtendedChatThread>('load_chat_thread', { supportedSchemaVersion: 1, threadId });
}

export interface ThreadOrchestrationSnapshot {
  threadId: string;
  status: ExtendedChatThread['status'];
  pendingApproval?: ExtendedChatThread['pendingApproval'];
  subagentRuns: NonNullable<ExtendedChatThread['subagentRuns']>;
  swarmState?: ExtendedChatThread['swarmState'];
}

export async function getThreadOrchestrationSnapshot(
  threadId: string,
): Promise<ThreadOrchestrationSnapshot | null> {
  const res = await invokeCommand<ThreadOrchestrationSnapshot | null>(
    'get_thread_orchestration_snapshot',
    { supportedSchemaVersion: 1, threadId },
  );
  if (!res || typeof res !== 'object') return null;
  return {
    threadId: res.threadId || threadId,
    status: res.status || 'idle',
    pendingApproval: res.pendingApproval ?? null,
    subagentRuns: Array.isArray(res.subagentRuns) ? res.subagentRuns : [],
    swarmState: res.swarmState ?? null,
  };
}

export interface CompactThreadInspectionTurn {
  id?: string;
  role: string;
  text: string;
  timestamp?: number | string;
}

export interface CompactThreadInspectionFailedTool {
  name: string;
  summary: string;
  error: string;
}

export interface CompactThreadInspectionActiveTool {
  name: string;
  status: string;
  summary: string;
}

export interface CompactThreadInspectionSubagentRun {
  id: string;
  role: string;
  status: string;
  summary: string;
  changedFilesCount?: number;
}

export interface CompactThreadInspection {
  ok: boolean;
  threadId?: string;
  title?: string;
  status?: string;
  provider?: string;
  model?: string | null;
  workspaceId?: string | null;
  pendingApproval?: Record<string, unknown> | null;
  pendingUserInput?: Record<string, unknown> | null;
  needsYou?: boolean;
  totalItems?: number;
  lastAssistantItemId?: string | null;
  recentTurns?: CompactThreadInspectionTurn[];
  failedTools?: CompactThreadInspectionFailedTool[];
  activeTools?: CompactThreadInspectionActiveTool[];
  subagentRuns?: CompactThreadInspectionSubagentRun[];
  fullDigest?: string;
  error?: string;
}

export async function inspectChatThreadCompact(params: {
  threadId: string;
  maxTurns?: number;
  maxTurnChars?: number;
  includeTools?: boolean;
  includeSubagents?: boolean;
}): Promise<CompactThreadInspection> {
  return invokeCommand<CompactThreadInspection>('inspect_chat_thread_compact', {
    supportedSchemaVersion: 1,
    ...params,
  });
}

export async function markChatThreadRead(
  threadId: string,
): Promise<{ ok: boolean; threadId?: string; changed?: boolean }> {
  return invokeCommand<{ ok: boolean; threadId?: string; changed?: boolean }>(
    'mark_chat_thread_read',
    { supportedSchemaVersion: 1, threadId },
  );
}

export async function createGeneralChat(
  provider = 'claude',
  workspaceId?: string | null,
  mode = 'readOnly'
): Promise<ExtendedChatThread> {
  return invokeCommand<ExtendedChatThread>('create_general_chat', {
    supportedSchemaVersion: 1,
    provider,
    workspaceId: workspaceId ?? null,
    mode,
  });
}

export async function updateChatConfiguration(
  threadId: string,
  provider: string,
  mode: string,
  model?: string | null
): Promise<ExtendedChatThread> {
  return invokeCommand<ExtendedChatThread>('update_chat_configuration', {
    supportedSchemaVersion: 1,
    threadId,
    provider,
    mode,
    model,
  });
}

export async function startChatTurn(
  threadId: string,
  prompt: string,
  mode = 'readOnly',
  provider = 'claude',
  attachments: unknown[] = []
): Promise<{ schemaVersion: number; runId: string; thread: ExtendedChatThread }> {
  return invokeCommand('start_chat_turn', {
    supportedSchemaVersion: 1,
    threadId,
    prompt,
    mode,
    provider,
    attachments,
  });
}

export async function startAgentChatTurn(
  agentId: string,
  threadId: string,
  prompt: string,
  mode = 'readOnly',
  provider = 'claude',
  attachments: unknown[] = []
): Promise<{ schemaVersion: number; runId: string; thread: ExtendedChatThread }> {
  return invokeCommand('start_agent_chat_turn', {
    agentId,
    threadId,
    prompt,
    mode,
    provider,
    attachments,
  });
}

// Routines
export async function listRoutines(): Promise<RoutineCollection> {
  return invokeCommand<RoutineCollection>('list_routines', { supportedSchemaVersion: 1 });
}

export async function runRoutineNow(routineId: string): Promise<{ ok: boolean; threadId?: string }> {
  return invokeCommand<{ ok: boolean; threadId?: string }>('run_routine_now', { supportedSchemaVersion: 1, routineId });
}

export async function setRoutineEnabled(routineId: string, enabled: boolean): Promise<{ ok: boolean; enabled: boolean }> {
  return invokeCommand<{ ok: boolean; enabled: boolean }>('set_routine_enabled', { supportedSchemaVersion: 1, routineId, enabled });
}

// Notifications
export async function getNotificationsSnapshot(): Promise<NotificationsSnapshot> {
  return invokeCommand<NotificationsSnapshot>('notifications_snapshot', { supportedSchemaVersion: 1 });
}

export async function markNotificationRead(recordId: string): Promise<NotificationsSnapshot> {
  return invokeCommand<NotificationsSnapshot>('notifications_mark_read', { recordId });
}

export async function markAllNotificationsRead(): Promise<NotificationsSnapshot> {
  return invokeCommand<NotificationsSnapshot>('notifications_mark_all_read');
}

// Live Chat & Grid Helpers
export async function listLiveChatRuns(): Promise<LiveChatRun[]> {
  return invokeCommand<LiveChatRun[]>('list_live_chat_runs');
}

export async function saveThreadGrid(grid: {
  schemaVersion: number;
  threadIds: string[];
  focusedThreadId: string;
}): Promise<void> {
  return invokeCommand<void>('save_thread_grid', { grid });
}

export async function loadThreadGrid(): Promise<{ schemaVersion: number; threadIds: string[]; focusedThreadId: string } | null> {
  return invokeCommand('load_thread_grid');
}

export async function respondChatApproval(
  threadId: string,
  decision:
    | 'allowOnce'
    | 'allowForSession'
    | 'allowRiskyCommandsForSession'
    | 'alwaysAllow'
    | 'deny'
    | 'denyAndStop',
  requestId: string
): Promise<ExtendedChatThread> {
  return invokeCommand<ExtendedChatThread>('respond_chat_approval', { threadId, decision, requestId });
}

export async function cancelChatTurn(
  threadId: string,
  options?: { preserveChildren?: boolean }
): Promise<void> {
  return invokeCommand<void>(
    'cancel_chat_turn',
    options?.preserveChildren ? { threadId, preserveChildren: true } : { threadId }
  );
}

export interface ChatTurnUpdatesResponse {
  schemaVersion: number;
  runId: string;
  nextSequence: number;
  events: Array<{
    sequence: number;
    kind: 'status' | 'upsert' | 'delta' | 'remove' | 'finished' | 'approvalOpened' | 'approvalResolved';
    status?: 'idle' | 'running' | 'waiting' | 'error';
    item?: any;
    itemId?: string;
    text?: string;
    ok?: boolean;
    stoppedByBuilder?: boolean;
    approval?: any;
    requestId?: string;
  }>;
}

export async function readChatTurnUpdates(
  runId: string,
  threadId: string,
  afterSequence = 0,
  waitMs = 350
): Promise<ChatTurnUpdatesResponse> {
  return invokeCommand<ChatTurnUpdatesResponse>('read_chat_turn_updates', {
    runId,
    threadId,
    afterSequence,
    waitMs,
  });
}

export async function archiveChatThread(threadId: string): Promise<{ deleted: boolean }> {
  return invokeCommand<{ deleted: boolean }>('archive_chat_thread', { threadId });
}

export interface ArchivedChatSummary {
  schemaVersion?: number;
  id: string;
  profileId: string | null;
  agentName?: string | null;
  title: string;
  revision: number | string;
  archivedAtUnixMs: number;
  expiresAtUnixMs: number;
  provider?: string | null;
  model?: string | null;
}

export async function listArchivedChats(profileId?: string | null, options?: { includeAll?: boolean }): Promise<ArchivedChatSummary[]> {
  const payload = profileId ? { profileId } : options?.includeAll ? { includeAll: true } : {};
  const res = await invokeCommand<ArchivedChatSummary[]>('list_archived_chats', payload);
  return Array.isArray(res) ? res : [];
}

export async function restoreArchivedChat(threadId: string, profileId?: string | null): Promise<void> {
  return invokeCommand<void>('restore_archived_chat', { threadId, profileId: profileId ?? null });
}

export async function purgeArchivedChat(threadId: string, profileId?: string | null): Promise<void> {
  return invokeCommand<void>('purge_archived_chat', { threadId, profileId: profileId ?? null });
}

export async function listChatSummaries(): Promise<ChatThreadSummary[]> {
  try {
    const res = await invokeCommand<{ summaries?: ChatThreadSummary[] }>('list_chat_summaries');
    return res?.summaries ?? [];
  } catch (err) {
    console.warn('[chat] Failed to list chat summaries:', err);
    return [];
  }
}

export async function listAgentChatSummaries(agentId: string): Promise<ChatThreadSummary[]> {
  if (!agentId.trim()) return [];
  try {
    const res = await invokeCommand<{ summaries?: ChatThreadSummary[] }>(
      'list_agent_chat_summaries',
      { agentId }
    );
    return res?.summaries ?? [];
  } catch (err) {
    console.warn(`[chat] Failed to list agent chat summaries for ${agentId}:`, err);
    return [];
  }
}

export async function listAllAgentChatSummaries(): Promise<ChatThreadSummary[]> {
  try {
    const res = await invokeCommand<{ summaries?: ChatThreadSummary[] }>(
      'list_agent_chat_summaries',
      { allAgents: true }
    );
    return res?.summaries ?? [];
  } catch (err) {
    console.warn('[chat] Failed to list all agent chat summaries:', err);
    return [];
  }
}

export async function renameChatThread(
  threadId: string,
  title: string,
  origin?: 'user' | 'provisional',
): Promise<void> {
  return invokeCommand<void>('rename_chat_thread', {
    supportedSchemaVersion: 1,
    threadId,
    title,
    ...(origin ? { origin } : {}),
  });
}

export async function regenerateChatThreadTitle(
  threadId: string,
  profileId?: string | null
): Promise<ExtendedChatThread | null> {
  return invokeCommand<ExtendedChatThread | null>('regenerate_chat_thread_title', {
    supportedSchemaVersion: 1,
    threadId,
    ...(profileId ? { profileId } : {}),
  });
}

export interface ChatThreadTitleUpdatedPayload {
  threadId: string;
  title: string;
  titleOrigin?: string;
  updatedAtUnixMs?: number;
}

export interface ThreadContentSearchMatch {
  threadId: string;
  title: string;
  matchSource: 'title' | 'content';
  snippet?: string | null;
  matchedItemId?: string | null;
  matchedItemRole?: 'user' | 'assistant' | string | null;
  rank: number;
}

export interface ThreadContentSearchResponse {
  query: string;
  matches: ThreadContentSearchMatch[];
}

export interface SearchChatThreadsParams {
  query: string;
  workspaceId?: string | null;
  profileId?: string | null;
  includeArchived?: boolean;
  limit?: number;
}

export async function searchChatThreads(
  params: SearchChatThreadsParams
): Promise<ThreadContentSearchResponse> {
  return invokeCommand<ThreadContentSearchResponse>('search_chat_threads', {
    query: params.query,
    ...(params.workspaceId !== undefined ? { workspaceId: params.workspaceId } : {}),
    ...(params.profileId !== undefined ? { profileId: params.profileId } : {}),
    ...(params.includeArchived !== undefined ? { includeArchived: params.includeArchived } : {}),
    ...(params.limit !== undefined ? { limit: params.limit } : {}),
  });
}

export const SCROLL_TO_THREAD_ITEM_EVENT = 'kite:scroll-to-thread-item';

export interface ScrollToThreadItemDetail {
  threadId: string;
  itemId: string;
  query?: string;
}

let pendingScrollToThreadItem: (ScrollToThreadItemDetail & { createdAtMs: number }) | null = null;

export function requestScrollToThreadItem(detail: ScrollToThreadItemDetail): void {
  pendingScrollToThreadItem = { ...detail, createdAtMs: Date.now() };
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent<ScrollToThreadItemDetail>(SCROLL_TO_THREAD_ITEM_EVENT, { detail })
    );
  }
}

export function consumePendingScrollToThreadItem(threadId: string): ScrollToThreadItemDetail | null {
  if (!pendingScrollToThreadItem) return null;
  if (Date.now() - pendingScrollToThreadItem.createdAtMs > 15_000) {
    pendingScrollToThreadItem = null;
    return null;
  }
  if (pendingScrollToThreadItem.threadId !== threadId) return null;
  const matched: ScrollToThreadItemDetail = {
    threadId: pendingScrollToThreadItem.threadId,
    itemId: pendingScrollToThreadItem.itemId,
    query: pendingScrollToThreadItem.query,
  };
  pendingScrollToThreadItem = null;
  return matched;
}

export function normalizeThreadSearchText(value: string): string {
  return value
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
}

export function matchesThreadSearch(
  thread: { title?: string | null; provider?: string | null; model?: string | null },
  query: string
): boolean {
  const normalizedQuery = normalizeThreadSearchText(query.trim());
  if (!normalizedQuery) return true;
  return (
    normalizeThreadSearchText(thread.title ?? '').includes(normalizedQuery) ||
    normalizeThreadSearchText(thread.provider ?? '').includes(normalizedQuery) ||
    normalizeThreadSearchText(thread.model ?? '').includes(normalizedQuery)
  );
}

export interface SearchSnippetSegment {
  text: string;
  highlighted: boolean;
}

export function splitSearchSnippetSegments(
  snippet: string,
  query: string,
  maxLeadChars = 10
): SearchSnippetSegment[] {
  if (!snippet) return [];
  const tokens = Array.from(
    new Set(
      normalizeThreadSearchText(query)
        .split(/\s+/)
        .map((token) => token.trim())
        .filter(Boolean)
    )
  );
  if (tokens.length === 0) {
    return [{ text: snippet, highlighted: false }];
  }

  let normalized = '';
  const normToOrigStart: number[] = [];
  const normToOrigEnd: number[] = [];
  for (let i = 0; i < snippet.length; ) {
    const codePoint = snippet.codePointAt(i);
    const step = codePoint !== undefined && codePoint > 0xffff ? 2 : 1;
    const rawChar = snippet.slice(i, i + step);
    const normChar = normalizeThreadSearchText(rawChar);
    for (let j = 0; j < normChar.length; j += 1) {
      normalized += normChar[j];
      normToOrigStart.push(i);
      normToOrigEnd.push(i + step);
    }
    i += step;
  }

  const ranges: Array<[number, number]> = [];
  for (const token of tokens) {
    let fromIndex = 0;
    while (fromIndex < normalized.length) {
      const idx = normalized.indexOf(token, fromIndex);
      if (idx < 0) break;
      const startOrig = normToOrigStart[idx];
      const endOrig = normToOrigEnd[idx + token.length - 1];
      if (startOrig !== undefined && endOrig !== undefined && endOrig > startOrig) {
        ranges.push([startOrig, endOrig]);
      }
      fromIndex = idx + token.length;
    }
  }

  if (ranges.length === 0) {
    return [{ text: snippet, highlighted: false }];
  }

  ranges.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const merged: Array<[number, number]> = [];
  for (const range of ranges) {
    const last = merged[merged.length - 1];
    if (last && range[0] <= last[1]) {
      last[1] = Math.max(last[1], range[1]);
    } else {
      merged.push([range[0], range[1]]);
    }
  }

  const segments: SearchSnippetSegment[] = [];
  let cursor = 0;
  const firstMatchStart = merged[0]?.[0] ?? 0;
  if (maxLeadChars > 0 && firstMatchStart > maxLeadChars) {
    let leadStart = firstMatchStart - maxLeadChars;
    const rawLead = snippet.slice(leadStart, firstMatchStart);
    const spaceOffset = rawLead.indexOf(' ');
    if (spaceOffset >= 0 && spaceOffset < rawLead.length - 1) {
      leadStart += spaceOffset + 1;
    }
    const trimmedLead = snippet.slice(leadStart, firstMatchStart).replace(/^…+/, '');
    segments.push({
      text: `…${trimmedLead}`,
      highlighted: false,
    });
    cursor = firstMatchStart;
  }
  for (const [start, end] of merged) {
    if (start > cursor) {
      segments.push({ text: snippet.slice(cursor, start), highlighted: false });
    }
    segments.push({ text: snippet.slice(start, end), highlighted: true });
    cursor = end;
  }
  if (cursor < snippet.length) {
    segments.push({ text: snippet.slice(cursor), highlighted: false });
  }
  return segments;
}

export async function setChatThreadPinned(threadId: string, pinned: boolean): Promise<void> {
  return invokeCommand<void>('set_chat_thread_pinned', { supportedSchemaVersion: 1, threadId, pinned });
}

export async function deleteChatThread(threadId: string): Promise<void> {
  return invokeCommand<void>('delete_chat_thread', { supportedSchemaVersion: 1, threadId });
}

export async function rewindThreadTranscript(
  threadId: string,
  messageId: string
): Promise<{ text: string | null; thread: ExtendedChatThread | null; error: string | null }> {
  return invokeCommand('rewind_thread_transcript', { threadId, messageId });
}

export async function restoreThreadCheckpoint(
  threadId: string
): Promise<{ restored: boolean; error: string | null }> {
  return invokeCommand('restore_thread_checkpoint', { threadId });
}

export interface UndoAutonomousActionResult {
  restored: boolean;
  thread?: ExtendedChatThread | null;
  undoneEntryId?: string | null;
  checkpointRef?: string | null;
  error: string | null;
}

export async function undoAutonomousAction(
  threadId: string,
  entryId?: string | null,
  checkpointRef?: string | null
): Promise<UndoAutonomousActionResult> {
  return invokeCommand<UndoAutonomousActionResult>('undo_autonomous_action', {
    threadId,
    ...(entryId ? { entryId } : {}),
    ...(checkpointRef ? { checkpointRef } : {}),
  });
}

export async function getThreadSubagentDetail(
  threadId: string,
  subagentId: string
): Promise<import('../../types').SubagentRun | null> {
  return invokeCommand<import('../../types').SubagentRun | null>('get_thread_subagent_detail', {
    threadId,
    subagentId,
  });
}

export interface GlobalSubagentEntry {
  run: import('../../types').SubagentRun;
  threadId: string;
  threadTitle: string;
  workspaceId?: string | null;
  parentProvider?: string | null;
  parentModel?: string | null;
  swarmId?: string | null;
  hasPendingApproval?: boolean;
}

export interface GlobalSubagentRunsSnapshot {
  runs: GlobalSubagentEntry[];
  totalCount: number;
  activeCount: number;
  waitingCount: number;
  historyCount?: number;
  sessionStartedAtMs?: number;
}

export async function listAllSubagentRuns(params?: {
  workspaceId?: string | null;
  threadId?: string | null;
  limit?: number;
  includeHistory?: boolean;
  activeThreadIds?: string[];
}): Promise<GlobalSubagentRunsSnapshot> {
  try {
    const res = await invokeCommand<{
      ok?: boolean;
      runs?: GlobalSubagentEntry[];
      totalCount?: number;
      activeCount?: number;
      waitingCount?: number;
      historyCount?: number;
      sessionStartedAtMs?: number;
    }>('list_all_subagent_runs', {
      workspaceId: params?.workspaceId ?? null,
      ...(params?.threadId ? { threadId: params.threadId } : {}),
      limit: params?.limit ?? 120,
      includeHistory: Boolean(params?.includeHistory),
      ...(params?.activeThreadIds?.length ? { activeThreadIds: params.activeThreadIds } : {}),
    });
    const runs = Array.isArray(res?.runs) ? res.runs : [];
    return {
      runs,
      totalCount: typeof res?.totalCount === 'number' ? res.totalCount : runs.length,
      activeCount: typeof res?.activeCount === 'number' ? res.activeCount : 0,
      waitingCount: typeof res?.waitingCount === 'number' ? res.waitingCount : 0,
      historyCount: typeof res?.historyCount === 'number' ? res.historyCount : 0,
      ...(typeof res?.sessionStartedAtMs === 'number'
        ? { sessionStartedAtMs: res.sessionStartedAtMs }
        : {}),
    };
  } catch (err) {
    console.warn('[chat] Failed to list subagent runs:', err);
    return { runs: [], totalCount: 0, activeCount: 0, waitingCount: 0, historyCount: 0 };
  }
}

export async function getThreadSwarmState(
  threadId: string
): Promise<import('../../types').SwarmState | null> {
  return invokeCommand<import('../../types').SwarmState | null>('get_thread_swarm_state', {
    threadId,
  });
}

function unwrapSubagentCommandResult<T extends { ok?: boolean; error?: string }>(
  result: T | null | undefined,
  fallbackError: string
): T {
  if (result && result.error) {
    throw new Error(result.error);
  }
  if (!result) {
    throw new Error(fallbackError);
  }
  return result;
}

export async function sendSubagentMessage(
  threadId: string,
  subagentId: string,
  message: string
): Promise<{ ok: boolean; run?: import('../../types').SubagentRun | null; error?: string }> {
  const res = await invokeCommand<{
    ok?: boolean;
    run?: import('../../types').SubagentRun | null;
    error?: string;
  }>('send_subagent_message', {
    threadId,
    subagentId,
    message,
  });
  const unwrapped = unwrapSubagentCommandResult(res, 'Failed to send subagent message');
  return { ok: Boolean(unwrapped.ok ?? true), run: unwrapped.run ?? null };
}

export async function stopSubagentRun(
  threadId: string,
  subagentId: string
): Promise<{ ok: boolean; run?: import('../../types').SubagentRun | null; error?: string }> {
  const res = await invokeCommand<{
    ok?: boolean;
    run?: import('../../types').SubagentRun | null;
    error?: string;
  }>('stop_subagent_run', {
    threadId,
    subagentId,
  });
  const unwrapped = unwrapSubagentCommandResult(res, 'Failed to stop subagent run');
  return { ok: Boolean(unwrapped.ok ?? true), run: unwrapped.run ?? null };
}

export async function swarmPostFromUi(
  threadId: string,
  message: string,
  channel?: string | null
): Promise<{ ok: boolean; swarmState?: import('../../types').SwarmState | null; error?: string }> {
  const res = await invokeCommand<{
    ok?: boolean;
    swarmState?: import('../../types').SwarmState | null;
    error?: string;
  }>('swarm_post_from_ui', {
    threadId,
    message,
    channel: channel ?? null,
  });
  const unwrapped = unwrapSubagentCommandResult(res, 'Failed to post swarm message');
  return { ok: Boolean(unwrapped.ok ?? true), swarmState: unwrapped.swarmState ?? null };
}

export async function swarmSwitchWorkerModel(
  threadId: string,
  params: {
    name: string;
    model: string;
    provider?: string | null;
    effort?: string | null;
    overrideStack?: boolean;
  }
): Promise<{ ok: boolean; swarmState?: import('../../types').SwarmState | null; error?: string }> {
  const res = await invokeCommand<{
    ok?: boolean;
    swarmState?: import('../../types').SwarmState | null;
    error?: string;
  }>('swarm_switch_worker_model', {
    threadId,
    name: params.name,
    model: params.model,
    provider: params.provider ?? null,
    effort: params.effort ?? null,
    overrideStack: params.overrideStack ?? false,
  });
  const unwrapped = unwrapSubagentCommandResult(res, 'Failed to switch worker model');
  return { ok: Boolean(unwrapped.ok ?? true), swarmState: unwrapped.swarmState ?? null };
}

export async function swarmKillWorkerFromUi(
  threadId: string,
  name: string
): Promise<{ ok: boolean; swarmState?: import('../../types').SwarmState | null; error?: string }> {
  const res = await invokeCommand<{
    ok?: boolean;
    swarmState?: import('../../types').SwarmState | null;
    error?: string;
  }>('swarm_kill_worker_from_ui', {
    threadId,
    name,
  });
  const unwrapped = unwrapSubagentCommandResult(res, 'Failed to kill swarm worker');
  return { ok: Boolean(unwrapped.ok ?? true), swarmState: unwrapped.swarmState ?? null };
}

export async function swarmMarkReadFromUi(
  threadId: string,
  seq?: number
): Promise<{ ok: boolean; swarmState?: import('../../types').SwarmState | null; error?: string }> {
  const res = await invokeCommand<{
    ok?: boolean;
    swarmState?: import('../../types').SwarmState | null;
    error?: string;
  }>('swarm_mark_read_from_ui', {
    threadId,
    ...(typeof seq === 'number' ? { seq } : {}),
  });
  const unwrapped = unwrapSubagentCommandResult(res, 'Failed to mark swarm board as read');
  return { ok: Boolean(unwrapped.ok ?? true), swarmState: unwrapped.swarmState ?? null };
}

export async function swarmChannelActionFromUi(
  threadId: string,
  params: {
    action: 'create' | 'archive' | 'subscribe' | 'unsubscribe' | 'list';
    channel?: string | null;
    topic?: string | null;
    member?: string | null;
  }
): Promise<{ ok: boolean; result?: string; swarmState?: import('../../types').SwarmState | null; error?: string }> {
  const res = await invokeCommand<{
    ok?: boolean;
    result?: string;
    swarmState?: import('../../types').SwarmState | null;
    error?: string;
  }>('swarm_channel_action_from_ui', {
    threadId,
    action: params.action,
    channel: params.channel ?? null,
    topic: params.topic ?? null,
    member: params.member ?? null,
  });
  const unwrapped = unwrapSubagentCommandResult(res, 'Failed to update swarm channel');
  return {
    ok: Boolean(unwrapped.ok ?? true),
    result: unwrapped.result,
    swarmState: unwrapped.swarmState ?? null,
  };
}

export async function swarmSaveOverviewFromUi(
  threadId: string,
  params: {
    viewJson?: import('../../types').SwarmOverviewView | string | null;
    viewHtml?: string | null;
  }
): Promise<{ ok: boolean; result?: string; swarmState?: import('../../types').SwarmState | null; error?: string }> {
  const res = await invokeCommand<{
    ok?: boolean;
    result?: string;
    swarmState?: import('../../types').SwarmState | null;
    error?: string;
  }>('swarm_save_overview_from_ui', {
    threadId,
    viewJson: params.viewJson ?? null,
    viewHtml: params.viewHtml ?? null,
  });
  const unwrapped = unwrapSubagentCommandResult(res, 'Failed to save swarm overview');
  return {
    ok: Boolean(unwrapped.ok ?? true),
    result: unwrapped.result,
    swarmState: unwrapped.swarmState ?? null,
  };
}

export type SubagentOverridePolicy = 'allow' | 'ask' | 'strict';

export interface SubagentStackEntry {
  provider: string;
  model: string;
  effort?: string | null;
  enabled: boolean;
}

export interface DefaultSubagentDelegation {
  provider: string;
  model: string;
  effort?: string | null;
}

export type GlobalDefaultAccessMode = 'fullAccess' | 'acceptEdits' | 'readOnly';

export interface SubagentSettings {
  stack: SubagentStackEntry[];
  defaultDelegation?: DefaultSubagentDelegation | null;
  defaultOrchestrator?: DefaultSubagentDelegation | null;
  browserDelegation?: DefaultSubagentDelegation | null;
  overridePolicy: SubagentOverridePolicy;
  defaultAccessMode?: GlobalDefaultAccessMode | null;
}

export interface DiscoveredSubagentProvider {
  provider: string;
  state: 'ready' | 'missing-binary' | 'signed-out' | string;
  binaryPresent: boolean;
  signedIn: boolean;
  supportsModelDiscovery: boolean;
  modelCount: number;
  sampleModels: string[];
  inStack: boolean;
  stackModels: string[];
  isDefaultDelegation: boolean;
}

export interface SubagentRoleRecord {
  slug: string;
  scope: 'global' | 'workspace' | string;
  path: string;
  command: string;
  description?: string | null;
  provider?: string | null;
  model?: string | null;
  effort?: string | null;
  workspace?: 'inherit' | 'share' | 'branch' | string | null;
  body: string;
}

export interface SaveSubagentRoleInput {
  scope: 'global' | 'workspace';
  slug: string;
  command: string;
  description?: string | null;
  provider?: string | null;
  model?: string | null;
  effort?: string | null;
  workspace?: string | null;
  body: string;
}

export interface SubagentSettingsSnapshot {
  settings: SubagentSettings;
  providers: DiscoveredSubagentProvider[];
  roles: SubagentRoleRecord[];
  workspacePath?: string | null;
  appliedCounts?: {
    agentsUpdated: number;
    routinesUpdated: number;
    threadsUpdated: number;
  };
}

export interface ChatProviderModelOption {
  id: string;
  name?: string;
  label?: string;
  supportsEffort?: boolean;
  defaultEffort?: string | null;
  effortLevels?: string[];
}

export type ChatProviderStatus = 'ready' | 'missing-binary' | 'too-old' | 'signed-out';

export type ChatProviderTransportKind =
  | 'acp'
  | 'codex-app-server'
  | 'claude-stream-json'
  | 'pi-rpc'
  | 'opencode-http'
  | 'gemini-cli'
  | string;

export interface ChatProviderDescriptor {
  id: string;
  label: string;
  transportKind: ChatProviderTransportKind;
  status: ChatProviderStatus;
  vendor?: string | null;
  engineId?: string | null;
  minVersion?: string | null;
  detectedVersion?: string | null;
  accountHomeVariable?: string | null;
  supportsMultiplex?: boolean;
  supportsEffort?: boolean;
  models?: ChatProviderModelOption[];
}

function normalizeChatProviderStatus(raw: unknown): ChatProviderStatus {
  if (raw === 'ready' || raw === 'missing-binary' || raw === 'too-old' || raw === 'signed-out') {
    return raw;
  }
  return 'missing-binary';
}

function normalizeChatProviderDescriptor(raw: unknown): ChatProviderDescriptor | null {
  if (!raw || typeof raw !== 'object') return null;
  const entry = raw as Record<string, unknown>;
  const id = typeof entry.id === 'string' ? entry.id.trim() : '';
  if (!id) return null;

  const label =
    typeof entry.label === 'string' && entry.label.trim().length > 0
      ? entry.label.trim()
      : id;
  const rawTransport = entry.transportKind ?? entry.transport_kind;
  const transportKind =
    typeof rawTransport === 'string' && rawTransport.trim().length > 0
      ? rawTransport.trim()
      : 'acp';
  const rawVendor = entry.vendor;
  const rawEngineId = entry.engineId ?? entry.engine_id;
  const rawMinVersion = entry.minVersion ?? entry.min_version;
  const rawDetectedVersion = entry.detectedVersion ?? entry.detected_version;
  const rawAccountHome = entry.accountHomeVariable ?? entry.account_home_variable;
  const rawMultiplex = entry.supportsMultiplex ?? entry.supports_multiplex;
  const rawEffort = entry.supportsEffort ?? entry.supports_effort;

  const models = Array.isArray(entry.models)
    ? (entry.models as ChatProviderModelOption[]).filter(
        (m) => m && typeof m.id === 'string' && m.id.trim().length > 0
      )
    : undefined;

  return {
    id,
    label,
    transportKind,
    status: normalizeChatProviderStatus(entry.status),
    ...(typeof rawVendor === 'string' ? { vendor: rawVendor } : rawVendor === null ? { vendor: null } : {}),
    ...(typeof rawEngineId === 'string' ? { engineId: rawEngineId } : rawEngineId === null ? { engineId: null } : {}),
    ...(typeof rawMinVersion === 'string'
      ? { minVersion: rawMinVersion }
      : rawMinVersion === null
        ? { minVersion: null }
        : {}),
    ...(typeof rawDetectedVersion === 'string'
      ? { detectedVersion: rawDetectedVersion }
      : rawDetectedVersion === null
        ? { detectedVersion: null }
        : {}),
    ...(typeof rawAccountHome === 'string'
      ? { accountHomeVariable: rawAccountHome }
      : rawAccountHome === null
        ? { accountHomeVariable: null }
        : {}),
    ...(typeof rawMultiplex === 'boolean' ? { supportsMultiplex: rawMultiplex } : {}),
    ...(typeof rawEffort === 'boolean' ? { supportsEffort: rawEffort } : {}),
    ...(models ? { models } : {}),
  };
}

export async function listChatProviders(): Promise<ChatProviderDescriptor[]> {
  try {
    const res = await invokeCommand<
      ChatProviderDescriptor[] | { providers?: ChatProviderDescriptor[] } | null
    >('list_chat_providers');
    const rawList = Array.isArray(res)
      ? res
      : res && typeof res === 'object' && Array.isArray(res.providers)
        ? res.providers
        : [];
    return rawList
      .map(normalizeChatProviderDescriptor)
      .filter((item): item is ChatProviderDescriptor => item !== null);
  } catch (err) {
    console.warn('[IPC] list_chat_providers unavailable; falling back to bundled provider catalog:', err);
    return [];
  }
}

export async function listChatProviderModels(
  provider: string,
  forceRefresh = false
): Promise<{
  provider?: string; catalogState?: string; cached?: boolean; stale?: boolean;
  models: ChatProviderModelOption[]; orchestratorConfig?: unknown;
}> {
  const res = await invokeCommand<{
    provider?: string; catalogState?: string; cached?: boolean; stale?: boolean;
    models?: ChatProviderModelOption[]; orchestratorConfig?: unknown;
  }>('list_chat_provider_models', { provider, forceRefresh });
  return {
    provider: res?.provider ?? provider, catalogState: res?.catalogState,
    ...(res?.cached !== undefined ? { cached: res.cached } : {}),
    ...(res?.stale !== undefined ? { stale: res.stale } : {}),
    models: Array.isArray(res?.models) ? res.models : [],
    ...(res?.orchestratorConfig !== undefined ? { orchestratorConfig: res.orchestratorConfig } : {}),
  };
}

export async function getSubagentSettings(params?: { workspacePath?: string | null; workspaceId?: string | null; cachedOnly?: boolean; refreshProviders?: boolean }): Promise<SubagentSettingsSnapshot> {
  const res = await invokeCommand<{
    ok?: boolean;
    error?: string;
    settings?: SubagentSettings;
    providers?: DiscoveredSubagentProvider[];
    roles?: SubagentRoleRecord[];
    workspacePath?: string | null;
  }>('get_subagent_settings', {
    workspacePath: params?.workspacePath ?? null, workspaceId: params?.workspaceId ?? null,
    ...(params?.cachedOnly !== undefined ? { cachedOnly: params.cachedOnly } : {}),
    ...(params?.refreshProviders !== undefined ? { refreshProviders: params.refreshProviders } : {}),
  });
  const unwrapped = unwrapSubagentCommandResult(res, 'Failed to load subagent settings');
  return {
    settings: unwrapped.settings ?? {
      stack: [],
      defaultDelegation: null,
      defaultOrchestrator: null,
      browserDelegation: null,
      overridePolicy: 'ask',
    },
    providers: Array.isArray(unwrapped.providers) ? unwrapped.providers : [],
    roles: Array.isArray(unwrapped.roles) ? unwrapped.roles : [],
    workspacePath: unwrapped.workspacePath ?? null,
  };
}

export async function saveSubagentSettings(
  settings: SubagentSettings,
  params?: {
    workspacePath?: string | null;
    workspaceId?: string | null;
    applyAccessModeToExisting?: boolean;
  }
): Promise<SubagentSettingsSnapshot> {
  const res = await invokeCommand<{
    ok?: boolean;
    error?: string;
    settings?: SubagentSettings;
    providers?: DiscoveredSubagentProvider[];
    roles?: SubagentRoleRecord[];
    workspacePath?: string | null;
    appliedCounts?: {
      agentsUpdated: number;
      routinesUpdated: number;
      threadsUpdated: number;
    };
  }>('save_subagent_settings', {
    settings,
    workspacePath: params?.workspacePath ?? null,
    workspaceId: params?.workspaceId ?? null,
    ...(params?.applyAccessModeToExisting ? { applyAccessModeToExisting: true } : {}),
  });
  const unwrapped = unwrapSubagentCommandResult(res, 'Failed to save subagent settings');
  return {
    settings: unwrapped.settings ?? settings,
    providers: Array.isArray(unwrapped.providers) ? unwrapped.providers : [],
    roles: Array.isArray(unwrapped.roles) ? unwrapped.roles : [],
    workspacePath: unwrapped.workspacePath ?? null,
    ...(unwrapped.appliedCounts ? { appliedCounts: unwrapped.appliedCounts } : {}),
  };
}

export async function listSubagentRoles(params?: {
  workspacePath?: string | null;
  workspaceId?: string | null;
}): Promise<{ roles: SubagentRoleRecord[]; workspacePath?: string | null }> {
  const res = await invokeCommand<{
    ok?: boolean;
    error?: string;
    roles?: SubagentRoleRecord[];
    workspacePath?: string | null;
  }>('list_subagent_roles', {
    workspacePath: params?.workspacePath ?? null,
    workspaceId: params?.workspaceId ?? null,
  });
  const unwrapped = unwrapSubagentCommandResult(res, 'Failed to list subagent roles');
  return {
    roles: Array.isArray(unwrapped.roles) ? unwrapped.roles : [],
    workspacePath: unwrapped.workspacePath ?? null,
  };
}

export async function saveSubagentRole(
  role: SaveSubagentRoleInput,
  params?: { workspacePath?: string | null; workspaceId?: string | null }
): Promise<{ role: SubagentRoleRecord | null; roles: SubagentRoleRecord[] }> {
  const res = await invokeCommand<{
    ok?: boolean;
    error?: string;
    role?: SubagentRoleRecord;
    roles?: SubagentRoleRecord[];
  }>('save_subagent_role', {
    role,
    workspacePath: params?.workspacePath ?? null,
    workspaceId: params?.workspaceId ?? null,
  });
  const unwrapped = unwrapSubagentCommandResult(res, 'Failed to save subagent role');
  return {
    role: unwrapped.role ?? null,
    roles: Array.isArray(unwrapped.roles) ? unwrapped.roles : [],
  };
}

export async function deleteSubagentRole(
  scope: 'global' | 'workspace' | string,
  slug: string,
  params?: { workspacePath?: string | null; workspaceId?: string | null }
): Promise<SubagentRoleRecord[]> {
  const res = await invokeCommand<{
    ok?: boolean;
    error?: string;
    roles?: SubagentRoleRecord[];
  }>('delete_subagent_role', {
    scope,
    slug,
    workspacePath: params?.workspacePath ?? null,
    workspaceId: params?.workspaceId ?? null,
  });
  const unwrapped = unwrapSubagentCommandResult(res, 'Failed to delete subagent role');
  return Array.isArray(unwrapped.roles) ? unwrapped.roles : [];
}

export interface RuntimeResourceSettings {
  fastLaneEnabled: boolean;
  mcpHttpHubEnabled: boolean;
  maxHeavyProcesses: number;
}

export interface RuntimeTransportMetrics {
  activeMuxDaemons: number;
  agyAcp: {
    daemons: number;
    sessions: number;
    fullDaemons?: number;
    slimDaemons?: number;
    drainingDaemons?: number;
    rssMb?: number;
  };
  opencode: { servers: number; leases: number };
  grok: { daemons: number; sessions: number };
  mcpHub: {
    httpRunning: boolean;
    port: number | null;
    requestCount: number;
    pooledStdioServers: number;
  };
  activeFastLaneSessions: number;
  governor: {
    heavyActive: number;
    heavyLimit: number;
    multiplexedActive: number;
    multiplexedLimit: number;
    heavyQueued: number;
  };
  settings: RuntimeResourceSettings;
}

export const DEFAULT_RUNTIME_RESOURCE_SETTINGS: RuntimeResourceSettings = {
  fastLaneEnabled: false,
  mcpHttpHubEnabled: true,
  maxHeavyProcesses: 4,
};

function isValidRuntimeTransportMetrics(value: unknown): value is RuntimeTransportMetrics {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<RuntimeTransportMetrics>;
  return (
    typeof candidate.activeMuxDaemons === 'number' &&
    Boolean(candidate.mcpHub && typeof candidate.mcpHub === 'object') &&
    Boolean(candidate.governor && typeof candidate.governor === 'object') &&
    Boolean(candidate.settings && typeof candidate.settings === 'object')
  );
}

export async function getRuntimeTransportMetrics(): Promise<RuntimeTransportMetrics | null> {
  try {
    const res = await invokeCommand<RuntimeTransportMetrics | null>('get_runtime_transport_metrics');
    return isValidRuntimeTransportMetrics(res) ? res : null;
  } catch (err) {
    console.warn('[IPC] Failed to load runtime transport metrics:', err);
    return null;
  }
}

export interface WorkspaceAutonomyPolicy {
  allowRoutineAutoLocalCommitMerge: boolean;
}

export interface WorkspaceAutonomyPolicyStore {
  workspaces: Record<string, WorkspaceAutonomyPolicy>;
}

export interface AutonomyGateDiagnostics {
  asksByLayer: Record<string, number>;
  deniesByLayer: Record<string, number>;
  allowsByLayer: Record<string, number>;
  providerClampsByProvider: Record<string, number>;
}

export async function listWorkspaces(): Promise<Workspace[]> {
  const res = await invokeCommand<{ workspaces?: Workspace[] } | null>('bootstrap');
  return Array.isArray(res?.workspaces) ? res.workspaces : [];
}

export async function getWorkspaceAutonomyPolicies(): Promise<WorkspaceAutonomyPolicyStore> {
  const res = await invokeCommand<WorkspaceAutonomyPolicyStore | null>(
    'get_workspace_autonomy_policies'
  );
  const workspaces =
    res && typeof res === 'object' && res.workspaces && typeof res.workspaces === 'object'
      ? res.workspaces
      : {};
  return { workspaces };
}

export async function setWorkspaceRoutineAutoCommit(
  workspaceId: string,
  enabled: boolean
): Promise<WorkspaceAutonomyPolicyStore> {
  const res = await invokeFlatCommand<WorkspaceAutonomyPolicyStore | null>(
    'set_workspace_routine_auto_commit',
    { workspaceId, enabled }
  );
  const workspaces =
    res && typeof res === 'object' && res.workspaces && typeof res.workspaces === 'object'
      ? res.workspaces
      : {};
  return { workspaces };
}

export async function getAutonomyGateDiagnostics(): Promise<AutonomyGateDiagnostics> {
  const res = await invokeCommand<Partial<AutonomyGateDiagnostics> | null>(
    'get_autonomy_gate_diagnostics'
  );
  return {
    asksByLayer: res?.asksByLayer && typeof res.asksByLayer === 'object' ? res.asksByLayer : {},
    deniesByLayer:
      res?.deniesByLayer && typeof res.deniesByLayer === 'object' ? res.deniesByLayer : {},
    allowsByLayer:
      res?.allowsByLayer && typeof res.allowsByLayer === 'object' ? res.allowsByLayer : {},
    providerClampsByProvider:
      res?.providerClampsByProvider && typeof res.providerClampsByProvider === 'object'
        ? res.providerClampsByProvider
        : {},
  };
}

export async function saveRuntimeResourceSettings(
  settings: RuntimeResourceSettings
): Promise<RuntimeResourceSettings> {
  const res = await invokeFlatCommand<RuntimeResourceSettings | undefined>(
    'save_runtime_resource_settings',
    { settings }
  );
  if (
    res &&
    typeof res === 'object' &&
    typeof res.fastLaneEnabled === 'boolean' &&
    typeof res.mcpHttpHubEnabled === 'boolean' &&
    typeof res.maxHeavyProcesses === 'number'
  ) {
    return res;
  }
  return settings;
}
