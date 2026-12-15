// Kite Code — Consultative Argos Actions: Fast Read-Only `peek_*` & Proposal Lifecycle
// Implements `<= 450ms` read-only workspace inspection (`peek_changes`, `peek_runs`,
// `peek_agents`, `peek_files`, `recall_conversations`) and the consultative multi-turn
// `DraftTaskProposal` lifecycle (`propose_task`, `refine_proposal`, `confirm_proposal`,
// `cancel_proposal`, `stay_silent`).

import * as ipc from '../../../ipc';
import type { WorkspaceChanges, WorkspaceFileDiff } from '../../../ipc';

function hasTauriRuntime(): boolean {
  try {
    return typeof ipc.isTauriEnvironment === 'function' && ipc.isTauriEnvironment();
  } catch {
    return false;
  }
}
import { consultChats, fetchLiveChatCatalog, liveChatReader } from '../../chatIndex';
import { ctxClient } from '../../context/ctxClient';
import { createDispatchRequestId } from './dispatchId';
import {
  buildLiveWorkRadar,
  formatLiveWorkBriefingEs,
} from '../../context/liveWorkRadar';
import { searchWorkspaceThreads } from '../../context/threadSearch';
import {
  DEFAULT_HYDRATE_MAX_TURN_CHARS,
} from '../../context/threadContextHydrator';
import {
  findSubagentFindingInWorkingContext,
  getSessionWorkingContext,
} from '../../context/workingContext';
import {
  ActionSchema,
  type ActionReceipt,
  type CancelProposalAction,
  type ConfirmProposalAction,
  type DraftStepInput,
  type Engine,
  type InspectThreadAction,
  type OperatorContractAction,
  type PeekAgentsAction,
  type PeekChangesAction,
  type PeekFilesAction,
  type PeekRunsAction,
  type PeekSearchAction,
  type PeekWorkStatusAction,
  type ProposeTaskAction,
  type ReadFindingAction,
  type RecallConversationsAction,
  type RefineProposalAction,
  type SearchThreadsAction,
  type StaySilentAction,
  type SubagentDelegationMode,
  type TurnContext,
} from '../../contract';
import { runLedger } from '../../runLedger';
import {
  voiceSessionStore,
  type DeferredProposalAction,
  type DraftExecutionStep,
  type DraftTaskProposal,
} from '../../voice/voiceSessionStore';
import { executeLaunchAgentAction } from './launchAgent';
import { executeLaunchThreadAction } from './launchThread';
import { executeManageRoutinesAction } from './manageRoutines';
import { executeManageTasksAction } from './manageTasks';
import { executeOpenTerminalsAction } from './openTerminals';
import { resolveTargetWorkspace } from './resolveWorkspace';
import { executeSpawnSubagentAction } from './spawnSubagent';

export const PEEK_TIMEOUT_MS = 450;
export const HANDS_FREE_REPLY_WINDOW_MS = 12_000;

export const PEEK_ACTION_TYPES = new Set([
  'peek_changes',
  'peek_runs',
  'peek_agents',
  'peek_work_status',
  'search_threads',
  'inspect_thread',
  'peek_files',
  'peek_search',
  'read_finding',
  'recall_conversations',
  'inspect_capability',
]);

export function isPeekActionType(type: string): boolean {
  return PEEK_ACTION_TYPES.has(type);
}

export async function withPeekTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number = PEEK_TIMEOUT_MS,
  fallbackValue: T
): Promise<{ value: T; timedOut: boolean }> {
  let timer: ReturnType<typeof setTimeout> | null = null;
  try {
    const raced = await Promise.race([
      promise.then((value) => ({ value, timedOut: false })),
      new Promise<{ value: T; timedOut: boolean }>((resolve) => {
        timer = setTimeout(() => resolve({ value: fallbackValue, timedOut: true }), timeoutMs);
      }),
    ]);
    return raced;
  } catch {
    return { value: fallbackValue, timedOut: false };
  } finally {
    if (timer !== null) {
      clearTimeout(timer);
    }
  }
}

function resolveProposalScope(context?: TurnContext): string {
  return context?.boundThreadId || context?.workspaceId || '__default__';
}

function basenameOf(rawPath: string): string {
  const parts = rawPath.replace(/\\/g, '/').split('/').filter(Boolean);
  return parts[parts.length - 1] || rawPath;
}

export async function executePeekChangesAction(
  action: PeekChangesAction,
  actionIdx: number = 0,
  context?: TurnContext
): Promise<ActionReceipt> {
  const targetWs = await resolveTargetWorkspace(action, context);
  if (!targetWs.ok) {
    return {
      actionIdx,
      type: 'peek_changes',
      ok: false,
      summaryEs: targetWs.summaryEs,
      spokenSummaryEs: targetWs.summaryEs,
      error: targetWs.error,
      data: { availableWorkspaces: targetWs.availableWorkspaces },
    };
  }
  const workspaceId = targetWs.workspaceId;

  if (!workspaceId || !hasTauriRuntime()) {
    const branchLabel = context?.gitBranch ? ` en la rama ${context.gitBranch}` : '';
    const summaryEs = workspaceId
      ? `Sin cambios locales disponibles para inspeccionar${branchLabel}.`
      : 'No hay un workspace activo para consultar cambios de git.';
    return {
      actionIdx,
      type: 'peek_changes',
      ok: true,
      summaryEs,
      spokenSummaryEs: summaryEs,
      data: {
        isRepo: Boolean(context?.gitBranch),
        branch: context?.gitBranch || null,
        files: [],
        timedOut: false,
      },
    };
  }

  const { value: changes, timedOut } = await withPeekTimeout<WorkspaceChanges | null>(
    ipc.readWorkspaceChanges(workspaceId),
    PEEK_TIMEOUT_MS,
    null
  );

  if (timedOut || !changes) {
    const summaryEs = timedOut
      ? 'La consulta rápida de cambios superó el tiempo límite; sigo con el contexto actual.'
      : 'No pude leer cambios de git en este momento.';
    return {
      actionIdx,
      type: 'peek_changes',
      ok: true,
      summaryEs,
      spokenSummaryEs: summaryEs,
      data: { timedOut, files: [] },
    };
  }

  const files = changes.files || [];
  const branchText = changes.branch ? ` en la rama ${changes.branch}` : '';
  const sampleNames = files
    .slice(0, 4)
    .map((f) => basenameOf(f.path))
    .join(', ');

  let diffs: Array<{
    path: string;
    added: number;
    removed: number;
    hunks: string[];
    preview: string;
    truncated?: boolean;
  }> = [];

  if (action.includeDiff && files.length > 0) {
    const pathFilter = (action.path || '').trim().toLowerCase();
    const candidates = pathFilter
      ? files.filter(
          (f) =>
            f.path.toLowerCase() === pathFilter ||
            f.path.toLowerCase().endsWith(pathFilter) ||
            basenameOf(f.path).toLowerCase() === pathFilter
        )
      : files;
    const targets = (candidates.length > 0 ? candidates : files).slice(0, 2);

    const diffResults = await Promise.all(
      targets.map(async (f) => {
        const { value: diffRes, timedOut: diffTimedOut } =
          await withPeekTimeout<WorkspaceFileDiff | null>(
            ipc.readWorkspaceFileDiff(workspaceId, f.path, f.status === 'untracked'),
            PEEK_TIMEOUT_MS,
            null
          );
        if (diffTimedOut || !diffRes) return null;
        const lines = diffRes.lines || [];
        let added = 0;
        let removed = 0;
        const hunks: string[] = [];
        const previewLines: string[] = [];
        for (const l of lines) {
          if (l.kind === 'added') {
            added += 1;
            if (previewLines.length < 18) previewLines.push(`+ ${l.text}`);
          } else if (l.kind === 'removed') {
            removed += 1;
            if (previewLines.length < 18) previewLines.push(`- ${l.text}`);
          } else if (l.kind === 'hunk') {
            if (hunks.length < 4) hunks.push(l.text);
            if (previewLines.length < 18) previewLines.push(l.text);
          }
        }
        return {
          path: f.path,
          added,
          removed,
          hunks,
          preview: previewLines.join('\n').slice(0, 700),
          ...(diffRes.truncated ? { truncated: true } : {}),
        };
      })
    );
    diffs = diffResults.filter((d): d is NonNullable<typeof d> => d !== null);
  }

  const diffTail =
    diffs.length > 0
      ? ` Diff inspeccionado en ${diffs.map((d) => `${basenameOf(d.path)} (+${d.added}/-${d.removed})`).join(', ')}.`
      : '';

  const summaryEs =
    files.length === 0
      ? `El repositorio${branchText} está limpio, sin archivos modificados.`
      : `Hay ${files.length} archivo${files.length === 1 ? '' : 's'} modificado${files.length === 1 ? '' : 's'}${branchText}${sampleNames ? `: ${sampleNames}` : ''}.${diffTail}`;

  return {
    actionIdx,
    type: 'peek_changes',
    ok: true,
    summaryEs,
    spokenSummaryEs: summaryEs,
    data: {
      isRepo: changes.isRepo,
      branch: changes.branch,
      count: files.length,
      files: files.slice(0, 12).map((f) => ({ path: f.path, status: f.status, staged: f.staged })),
      ...(diffs.length > 0 ? { diffs } : {}),
    },
  };
}

export async function executePeekRunsAction(
  action: PeekRunsAction,
  actionIdx: number = 0,
  context?: TurnContext
): Promise<ActionReceipt> {
  const limit = action.limit ?? 5;
  const filterStatus = action.filterStatus ?? 'all';
  const allRuns = runLedger.getRecentRunSummaries(limit * 2);
  const filteredRuns = allRuns
    .filter((r) => {
      if (filterStatus === 'all') return true;
      if (filterStatus === 'running') return !r.outcome;
      if (filterStatus === 'completed') return r.outcome === 'success';
      if (filterStatus === 'failed') return r.outcome === 'failure' || r.outcome === 'timeout';
      return true;
    })
    .slice(0, limit);

  const activeTerminals = context?.activeTerminals || [];
  const activeSubagents = context?.activeSubagents || [];

  const summaryEs = `Hay ${filteredRuns.length} ejecuciones recientes en el registro, ${activeTerminals.length} terminales y ${activeSubagents.length} subagentes en contexto.`;
  return {
    actionIdx,
    type: 'peek_runs',
    ok: true,
    summaryEs,
    spokenSummaryEs: summaryEs,
    data: {
      runs: filteredRuns,
      activeTerminalsCount: activeTerminals.length,
      activeSubagentsCount: activeSubagents.length,
    },
  };
}

export async function executePeekAgentsAction(
  action: PeekAgentsAction,
  actionIdx: number = 0,
  context?: TurnContext
): Promise<ActionReceipt> {
  const scope = action.scope ?? 'all';
  let subagents = context?.activeSubagents || [];
  let terminals = context?.activeTerminals || [];
  let threads = context?.activeThreads || [];
  let autonomous = context?.autonomousAgents || [];
  let routines: Array<{ id: string; name: string; enabled: boolean; agentId?: string }> = [];
  let swarmTitle: string | undefined;
  let swarmMembersCount = 0;
  let liveRefreshed = false;

  if (hasTauriRuntime()) {
    const [radar, routinesRes, swarmRes] = await Promise.all([
      buildLiveWorkRadar({
        workspaceId: context?.workspaceId,
        includeReplies: false,
        timeoutMs: PEEK_TIMEOUT_MS,
      }).catch(() => null),
      scope === 'all' || scope === 'autonomous'
        ? withPeekTimeout(ipc.listRoutines(), PEEK_TIMEOUT_MS, null)
        : Promise.resolve({ value: null, timedOut: false }),
      (scope === 'all' || scope === 'subagents') && context?.boundThreadId
        ? withPeekTimeout(ipc.getThreadSwarmState(context.boundThreadId), PEEK_TIMEOUT_MS, null)
        : Promise.resolve({ value: null, timedOut: false }),
    ]);

    if (radar) {
      if (radar.subagents.length > 0) {
        liveRefreshed = true;
        subagents = radar.subagents.map((entry) => ({
          id: entry.id,
          role: entry.name,
          provider: entry.provider,
          status: entry.status,
          parentThreadId: entry.parentThreadId,
          title: entry.name,
          latestActivity: entry.liveLine,
          updatedAtUnixMs: entry.updatedAtUnixMs,
        }));
      }
      if (radar.agents.length > 0) {
        liveRefreshed = true;
        autonomous = radar.agents.map((ag) => ({
          id: ag.id,
          name: ag.name,
          engine: ag.provider,
          status: ag.status,
          ...(ag.needsYou ? { needsYou: true } : {}),
          ...(ag.pendingQuestion ? { needsYouQuestion: ag.pendingQuestion } : {}),
          ...(ag.liveLine ? { liveLine: ag.liveLine } : {}),
          ...(ag.lastReplyPreview ? { lastReplyPreview: ag.lastReplyPreview } : {}),
          ...(ag.activeWorkItemTitle ? { activeWorkItemTitle: ag.activeWorkItemTitle } : {}),
          ...(ag.workingCount ? { workingCount: ag.workingCount } : {}),
          ...(ag.threadId ? { activeThreadId: ag.threadId } : {}),
          ...(ag.updatedAtUnixMs ? { updatedAtUnixMs: ag.updatedAtUnixMs } : {}),
        }));
      }
      if (radar.threads.length > 0) {
        liveRefreshed = true;
        threads = radar.threads.slice(0, 12).map((th) => ({
          id: th.id,
          title: th.name,
          provider: th.provider,
          status: th.status,
          ...(th.needsYou ? { needsYou: true } : {}),
          ...(th.pendingQuestion ? { pendingQuestion: th.pendingQuestion } : {}),
          ...(th.liveLine ? { liveLine: th.liveLine } : {}),
          ...(th.lastReplyPreview ? { lastReplyPreview: th.lastReplyPreview } : {}),
          workspaceId: th.workspaceId ?? null,
          updatedAtUnixMs: th.updatedAtUnixMs,
        }));
      }
      if (radar.terminals.length > 0 && terminals.length === 0) {
        terminals = radar.terminals.map((t, idx) => ({
          sessionId: t.id,
          who: t.name,
          engine: t.provider,
          title: t.name,
          state: t.status,
          latestLine: t.liveLine,
          idx: idx + 1,
          workspaceId: t.workspaceId ?? undefined,
        }));
      }
    }

    if (!routinesRes.timedOut && routinesRes.value && Array.isArray((routinesRes.value as any).routines)) {
      liveRefreshed = true;
      routines = (routinesRes.value as any).routines.map((r: any) => ({
        id: String(r.id),
        name: String(r.name || r.id),
        enabled: Boolean(r.enabled),
        agentId: typeof r.agentId === 'string' ? r.agentId : undefined,
      }));
    }

    if (!swarmRes.timedOut && swarmRes.value && typeof swarmRes.value === 'object') {
      liveRefreshed = true;
      const sv = swarmRes.value as any;
      if (typeof sv.title === 'string' && sv.title.trim()) {
        swarmTitle = sv.title.trim();
      }
      if (Array.isArray(sv.members)) {
        swarmMembersCount = sv.members.length;
      }
    }
  }

  const wc = context?.boundThreadId ? getSessionWorkingContext(context.boundThreadId) : null;

  const parts: string[] = [];
  if (scope === 'all' || scope === 'subagents') {
    parts.push(`${subagents.length} subagentes`);
  }
  if (scope === 'all' || scope === 'terminals') {
    parts.push(`${terminals.length} terminales`);
  }
  if (scope === 'all' || scope === 'threads') {
    parts.push(`${threads.length} hilos`);
  }
  if (scope === 'all' || scope === 'autonomous') {
    parts.push(`${autonomous.length} agentes autónomos`);
    if (routines.length > 0) {
      parts.push(`${routines.length} rutinas`);
    }
  }
  if (swarmTitle) {
    parts.push(`swarm "${swarmTitle}" (${swarmMembersCount} miembros)`);
  }

  const summaryEs = `Estado actual del workspace: ${parts.join(', ')}.`;
  return {
    actionIdx,
    type: 'peek_agents',
    ok: true,
    summaryEs,
    spokenSummaryEs: summaryEs,
    data: {
      scope,
      liveRefreshed,
      subagents,
      terminals,
      threads,
      autonomousAgents: autonomous,
      routinesCount: routines.length,
      routines: routines.slice(0, 8),
      ...(swarmTitle ? { swarmTitle, swarmMembersCount } : {}),
      findingsCount: wc?.findings.length ?? 0,
    },
  };
}

export async function executePeekWorkStatusAction(
  action: PeekWorkStatusAction,
  actionIdx: number = 0,
  context?: TurnContext
): Promise<ActionReceipt> {
  const scope = action.scope ?? 'all';
  const onlyActive = Boolean(action.onlyActive);
  const includeReplies = action.includeReplies !== false;

  const radar = await buildLiveWorkRadar({
    workspaceId: context?.workspaceId,
    allWorkspaces: Boolean(action.allWorkspaces),
    includeReplies,
    timeoutMs: PEEK_TIMEOUT_MS,
  });

  // Merge context fallback entries when running outside Tauri or in unit tests with mock TurnContext
  if (!hasTauriRuntime()) {
    if (radar.agents.length === 0 && context?.autonomousAgents?.length) {
      radar.agents.push(
        ...context.autonomousAgents.map((a) => ({
          id: a.id,
          kind: 'agent' as const,
          name: a.name,
          provider: a.engine,
          status: (a.needsYou ? 'needs_you' : a.status === 'running' ? 'running' : 'idle') as any,
          needsYou: Boolean(a.needsYou),
          pendingQuestion: a.needsYouQuestion,
          liveLine: a.liveLine,
          lastReplyPreview: a.lastReplyPreview,
          threadId: a.activeThreadId,
          updatedAtUnixMs: a.updatedAtUnixMs || Date.now(),
        }))
      );
    }
    if (radar.threads.length === 0 && context?.activeThreads?.length) {
      radar.threads.push(
        ...context.activeThreads.map((th) => ({
          id: th.id,
          kind: 'thread' as const,
          name: th.title,
          provider: th.provider,
          status: (th.needsYou ? 'needs_you' : th.status === 'running' ? 'running' : 'idle') as any,
          needsYou: Boolean(th.needsYou),
          pendingQuestion: th.pendingQuestion,
          liveLine: th.liveLine,
          lastReplyPreview: th.lastReplyPreview,
          threadId: th.id,
          updatedAtUnixMs: th.updatedAtUnixMs || Date.now(),
        }))
      );
    }
    if (radar.subagents.length === 0 && context?.activeSubagents?.length) {
      radar.subagents.push(
        ...context.activeSubagents.map((s) => ({
          id: s.id,
          kind: 'subagent' as const,
          name: s.role,
          provider: s.provider,
          status: (s.status === 'running' ? 'running' : s.status === 'waiting' ? 'waiting' : 'completed') as any,
          needsYou: s.status === 'waiting',
          liveLine: s.latestActivity,
          lastReplyPreview: s.findingsSummary,
          threadId: s.id,
          parentThreadId: s.parentThreadId,
          updatedAtUnixMs: s.updatedAtUnixMs || Date.now(),
        }))
      );
    }
    radar.all = [...radar.agents, ...radar.subagents, ...radar.threads, ...radar.terminals];
    radar.runningCount = radar.all.filter((e) => e.status === 'running').length;
    radar.needsYouCount = radar.all.filter((e) => e.status === 'needs_you' || e.needsYou).length;
    radar.completedRecentCount = radar.all.filter((e) => e.status === 'completed').length;
  }

  const briefing = formatLiveWorkBriefingEs(radar, { scope, onlyActive, maxItems: 5 });

  return {
    actionIdx,
    type: 'peek_work_status',
    ok: true,
    summaryEs: briefing,
    spokenSummaryEs: briefing,
    data: {
      scope,
      onlyActive,
      runningCount: radar.runningCount,
      needsYouCount: radar.needsYouCount,
      completedRecentCount: radar.completedRecentCount,
      pendingSuggestionsCount: radar.suggestions?.length ?? 0,
      campaignProposalsCount: radar.campaignProposals?.length ?? 0,
      agents: radar.agents.slice(0, 8),
      subagents: radar.subagents.slice(0, 8),
      threads: radar.threads.slice(0, 8),
      terminals: radar.terminals.slice(0, 6),
      suggestions: (radar.suggestions ?? []).slice(0, 6),
      campaignProposals: (radar.campaignProposals ?? []).slice(0, 6),
    },
  };
}

export async function executeSearchThreadsAction(
  action: SearchThreadsAction,
  actionIdx: number = 0,
  context?: TurnContext
): Promise<ActionReceipt> {
  const targetWs = await resolveTargetWorkspace(action, context);
  if (!targetWs.ok) {
    return {
      actionIdx,
      type: 'search_threads',
      ok: false,
      summaryEs: targetWs.summaryEs,
      spokenSummaryEs: targetWs.summaryEs,
      error: targetWs.error,
      data: { availableWorkspaces: targetWs.availableWorkspaces },
    };
  }
  const result = await searchWorkspaceThreads({
    query: action.query,
    status: action.status ?? 'all',
    provider: action.provider,
    workspaceId: targetWs.workspaceId,
    allWorkspaces: Boolean(action.allWorkspaces),
    includePreview: action.includePreview !== false,
    limit: action.limit ?? 6,
  });

  return {
    actionIdx,
    type: 'search_threads',
    ok: true,
    summaryEs: result.spokenSummaryEs,
    spokenSummaryEs: result.spokenSummaryEs,
    data: {
      query: result.query,
      statusFilter: result.statusFilter,
      runningCount: result.runningCount,
      needsYouCount: result.needsYouCount,
      count: result.matches.length,
      matches: result.matches,
    },
  };
}

export async function executeInspectThreadAction(
  action: InspectThreadAction,
  actionIdx: number = 0,
  context?: TurnContext
): Promise<ActionReceipt> {
  const targetWs = await resolveTargetWorkspace(action, context);
  if (!targetWs.ok) {
    return {
      actionIdx,
      type: 'inspect_thread',
      ok: false,
      summaryEs: targetWs.summaryEs,
      spokenSummaryEs: targetWs.summaryEs,
      error: targetWs.error,
      data: { availableWorkspaces: targetWs.availableWorkspaces },
    };
  }
  let targetThreadId = action.threadId?.trim() || '';
  const query = action.query?.trim() || '';

  if (!targetThreadId && query) {
    const searchRes = await searchWorkspaceThreads({
      query,
      workspaceId: targetWs.workspaceId,
      allWorkspaces: Boolean(action.allWorkspaces),
      includePreview: true,
      limit: 5,
    });
    if (searchRes.matches.length === 0) {
      const msg = `No encontré ningún hilo que coincida con "${query}".`;
      return {
        actionIdx,
        type: 'inspect_thread',
        ok: false,
        summaryEs: msg,
        spokenSummaryEs: msg,
        data: { query, matches: [] },
      };
    }
    const exactMatch = searchRes.matches.find(
      (m) => m.title.trim().toLowerCase() === query.toLowerCase()
    );
    if (searchRes.matches.length > 1 && !exactMatch) {
      const candidateTitles = searchRes.matches
        .slice(0, 3)
        .map((m) => m.title)
        .join(', ');
      const msg = `Encontré varios hilos posibles: ${candidateTitles}. Decime cuál querés que revise.`;
      return {
        actionIdx,
        type: 'inspect_thread',
        ok: true,
        summaryEs: msg,
        spokenSummaryEs: msg,
        data: {
          query,
          ambiguous: true,
          candidates: searchRes.matches.map((m) => ({
            title: m.title,
            status: m.status,
            provider: m.provider,
          })),
        },
      };
    }
    targetThreadId = (exactMatch ?? searchRes.matches[0]).id;
  }

  if (!targetThreadId) {
    const msg = 'Decime qué hilo querés que revise.';
    return {
      actionIdx,
      type: 'inspect_thread',
      ok: false,
      summaryEs: 'Falta threadId o query para inspeccionar el hilo.',
      spokenSummaryEs: msg,
    };
  }

  const maxTurns = Math.max(1, Math.min(12, action.maxTurns ?? 4));
  const includeTools = action.includeTools !== false;
  const includeSubagents = action.includeSubagents !== false;

  let compact: ipc.CompactThreadInspection | null = null;
  if (hasTauriRuntime() && typeof ipc.inspectChatThreadCompact === 'function') {
    const { value, timedOut } = await withPeekTimeout<ipc.CompactThreadInspection | null>(
      ipc.inspectChatThreadCompact({
        threadId: targetThreadId,
        maxTurns,
        maxTurnChars: DEFAULT_HYDRATE_MAX_TURN_CHARS,
        includeTools,
        includeSubagents,
      }),
      PEEK_TIMEOUT_MS,
      null
    );
    if (timedOut) {
      const msg = 'La inspección profunda del hilo excedió el tiempo de espera.';
      return {
        actionIdx,
        type: 'inspect_thread',
        ok: true,
        summaryEs: msg,
        spokenSummaryEs: msg,
        data: { threadId: targetThreadId, timedOut: true },
      };
    }
    if (value && value.ok) {
      compact = value;
    }
  }

  if (!compact) {
    // Fallback for Vitest / non-Tauri or when compact IPC is unavailable
    let loadedThread: Awaited<ReturnType<typeof ipc.loadChatThread>> | null = null;
    if (typeof ipc.loadChatThread === 'function') {
      loadedThread = await ipc.loadChatThread(targetThreadId).catch(() => null);
    }
    const catalogEntry = !loadedThread
      ? ((await fetchLiveChatCatalog().catch(() => ({ entries: [] }))).entries || []).find(
          (t) => t.id === targetThreadId
        ) ?? null
      : null;
    const contextThread = !loadedThread && !catalogEntry
      ? context?.activeThreads?.find((t) => t.id === targetThreadId) ?? null
      : null;
    const source = (loadedThread ?? catalogEntry ?? contextThread) as Record<string, unknown> | null;
    if (source) {
      const items = Array.isArray(source.items) ? (source.items as Array<Record<string, unknown>>) : [];
      const recentTurns = items
        .filter((it) => {
          const role = String(it.kind ?? it.role ?? '');
          return (role === 'user' || role === 'assistant') && !it.internalDispatch && typeof it.text === 'string' && it.text.trim();
        })
        .slice(-maxTurns)
        .map((it) => ({
          role: String(it.kind ?? it.role ?? 'assistant'),
          text: String(it.text ?? '').slice(0, 600),
        }));
      const failedTools = includeTools
        ? items
            .filter((it) => {
              const kind = String(it.kind ?? '');
              const st = String(it.status ?? '');
              return kind === 'error' || st === 'failed' || st === 'error' || Boolean(it.error);
            })
            .slice(-8)
            .map((it) => ({
              name: String(it.toolName ?? it.name ?? it.title ?? 'tool'),
              summary: String(it.summary ?? it.title ?? it.text ?? '').slice(0, 240),
              error: String(it.error ?? it.errorMessage ?? it.text ?? '').slice(0, 320),
            }))
        : [];
      const activeTools = includeTools
        ? items
            .filter((it) => {
              const st = String(it.status ?? '');
              return st === 'running' || st === 'pending' || st === 'waiting' || st === 'streaming';
            })
            .slice(-8)
            .map((it) => ({
              name: String(it.toolName ?? it.name ?? it.title ?? 'tool'),
              status: String(it.status ?? 'running'),
              summary: String(it.summary ?? it.title ?? it.text ?? '').slice(0, 240),
            }))
        : [];
      const rawRuns = Array.isArray(source.subagentRuns) ? (source.subagentRuns as Array<Record<string, unknown>>) : [];
      const subagentRuns = includeSubagents
        ? rawRuns.slice(-12).map((r) => ({
            id: String(r.subagentId ?? r.id ?? ''),
            role: String(r.role ?? 'subagent'),
            status: String(r.status ?? 'unknown'),
            summary: String(r.summary ?? r.findingsSummary ?? r.prompt ?? '').slice(0, 240),
            ...(typeof r.changedFilesCount === 'number' ? { changedFilesCount: r.changedFilesCount } : {}),
          }))
        : [];
      const title = String(source.title ?? 'Chat');
      const status = String(source.status ?? 'idle');
      const pendingApproval = (source.pendingApproval as Record<string, unknown> | null) ?? null;
      const pendingUserInput = (source.pendingUserInput as Record<string, unknown> | null) ?? null;
      const needsYou = Boolean(pendingApproval || pendingUserInput || status === 'pendingApproval' || status === 'waiting');
      compact = {
        ok: true,
        threadId: targetThreadId,
        title,
        status,
        provider: String(source.provider ?? 'antigravity'),
        model: typeof source.model === 'string' ? source.model : null,
        workspaceId: typeof source.workspaceId === 'string' ? source.workspaceId : (context?.workspaceId ?? null),
        pendingApproval,
        pendingUserInput,
        needsYou,
        totalItems: items.length,
        recentTurns,
        failedTools,
        activeTools,
        subagentRuns,
        fullDigest: `Thread: ${title} (status: ${status})\nRecent turns: ${recentTurns.map((t) => `[${t.role}] ${t.text}`).join('\n')}`,
      };
    }
  }

  if (!compact || !compact.ok) {
    const msg = 'No pude cargar el detalle de ese hilo.';
    return {
      actionIdx,
      type: 'inspect_thread',
      ok: false,
      summaryEs: compact?.error || msg,
      spokenSummaryEs: msg,
      data: { threadId: targetThreadId },
    };
  }

  const title = compact.title || 'este hilo';
  const status = compact.status || 'idle';
  const digestText =
    compact.fullDigest ||
    `Thread: ${title} (${status})`;
  const ccrHash = await ctxClient.ccrStoreLocal(digestText);
  const shareKey = `finding:${targetThreadId}`;
  const effectiveWorkspaceId = compact.workspaceId || context?.workspaceId;
  if (effectiveWorkspaceId) {
    await ctxClient.sharePut(shareKey, digestText, {
      scope: 'project',
      scopeId: effectiveWorkspaceId,
    });
  }
  await ctxClient.sharePut(shareKey, digestText, { scope: 'session' });

  const failedCount = compact.failedTools?.length ?? 0;
  const activeCount = compact.activeTools?.length ?? 0;
  const statusParts: string[] = [`El hilo "${title}" está en estado ${status}`];
  if (compact.needsYou || compact.pendingApproval) {
    statusParts.push('esperando tu aprobación o respuesta');
  } else if (failedCount > 0) {
    statusParts.push(`con falla en ${compact.failedTools![0].name}`);
  } else if (activeCount > 0) {
    statusParts.push(`con ${activeCount} ${activeCount === 1 ? 'herramienta activa' : 'herramientas activas'}`);
  }
  const spokenSummaryEs = `${statusParts.join(', ')}.`;

  return {
    actionIdx,
    type: 'inspect_thread',
    ok: true,
    summaryEs: spokenSummaryEs,
    spokenSummaryEs,
    data: {
      ...compact,
      threadId: targetThreadId,
      ccrHash,
      shareKey,
    },
  };
}

export async function executePeekFilesAction(
  action: PeekFilesAction,
  actionIdx: number = 0,
  context?: TurnContext
): Promise<ActionReceipt> {
  const targetWs = await resolveTargetWorkspace(action, context);
  if (!targetWs.ok) {
    return {
      actionIdx,
      type: 'peek_files',
      ok: false,
      summaryEs: targetWs.summaryEs,
      spokenSummaryEs: targetWs.summaryEs,
      error: targetWs.error,
      data: { availableWorkspaces: targetWs.availableWorkspaces },
    };
  }
  const targetWorkspaceId = targetWs.workspaceId;
  const mode = action.mode || 'signatures';
  const rawPaths = [
    ...(action.paths ?? []),
    ...(action.path ? [action.path] : []),
  ]
    .map((p) => p.trim())
    .filter(Boolean);
  const uniquePaths = Array.from(new Set(rawPaths));
  const ranges = (action.ranges ?? []).map((r) => r.trim()).filter(Boolean);

  if (uniquePaths.length === 0 && ranges.length === 0) {
    const msg = 'Falta la ruta del archivo para inspeccionar.';
    return {
      actionIdx,
      type: 'peek_files',
      ok: false,
      summaryEs: msg,
      spokenSummaryEs: msg,
    };
  }

  const primaryPath = uniquePaths[0] ?? ranges[0].split(':')[0] ?? 'archivo';
  const fileLabel = uniquePaths.length > 1
    ? `${uniquePaths.length} archivos`
    : basenameOf(primaryPath);

  const useSingleFull =
    mode === 'full' && uniquePaths.length === 1 && ranges.length === 0 && !action.startLine;

  if (useSingleFull) {
    const { value: compact, timedOut } = await withPeekTimeout(
      ctxClient.readCompact(primaryPath, {
        mode: 'full',
        startLine: action.startLine,
        endLine: action.endLine,
        workspaceId: targetWorkspaceId,
      }),
      PEEK_TIMEOUT_MS,
      { path: primaryPath, mode: 'full', content: '', source: 'fallback' as const }
    );

    if (timedOut) {
      const msg = `La lectura rápida de ${fileLabel} excedió el presupuesto de tiempo.`;
      return {
        actionIdx,
        type: 'peek_files',
        ok: true,
        summaryEs: msg,
        spokenSummaryEs: msg,
        data: { path: primaryPath, mode, content: '', timedOut: true },
      };
    }

    const hasContent = Boolean(compact.content && compact.content.trim().length > 0);
    const summaryEs = hasContent
      ? `Inspeccioné ${fileLabel} en modo ${mode} (${compact.content.length} caracteres).`
      : `No encontré contenido compacto disponible para ${fileLabel}.`;
    const spokenSummaryEs = hasContent
      ? `Ya revisé ${fileLabel} en modo ${mode}.`
      : `No pude leer detalles de ${fileLabel} en este entorno.`;

    return {
      actionIdx,
      type: 'peek_files',
      ok: true,
      summaryEs,
      spokenSummaryEs,
      data: compact,
    };
  }

  const slices =
    mode === 'lines' && uniquePaths.length > 0 && action.startLine
      ? uniquePaths.map((p) => ({
          path: p,
          ranges: [[action.startLine!, action.endLine ?? action.startLine! + 60] as [number, number]],
        }))
      : undefined;

  const { value: batched, timedOut } = await withPeekTimeout(
    ctxClient.outlineSlices({
      paths: slices ? undefined : uniquePaths,
      slices,
      lineRanges: ranges.length > 0 ? ranges : undefined,
      workspaceId: targetWorkspaceId,
    }),
    PEEK_TIMEOUT_MS,
    {
      text: '',
      filesProcessed: 0,
      cacheHits: 0,
      diffDeltas: 0,
      rawBytes: 0,
      deliveredBytes: 0,
      elapsedMs: 0,
      source: 'fallback' as const,
    }
  );

  if (timedOut) {
    const msg = `La lectura rápida de ${fileLabel} excedió el presupuesto de tiempo.`;
    return {
      actionIdx,
      type: 'peek_files',
      ok: true,
      summaryEs: msg,
      spokenSummaryEs: msg,
      data: { path: primaryPath, paths: uniquePaths, mode, content: '', timedOut: true },
    };
  }

  const hasContent = Boolean(batched.text && batched.text.trim().length > 0);
  const summaryEs = hasContent
    ? `Inspeccioné ${fileLabel} en modo ${mode} (${batched.text.length} caracteres).`
    : `No encontré contenido compacto disponible para ${fileLabel}.`;
  const spokenSummaryEs = hasContent
    ? `Ya revisé ${fileLabel} en modo ${mode}.`
    : `No pude leer detalles de ${fileLabel} en este entorno.`;

  return {
    actionIdx,
    type: 'peek_files',
    ok: true,
    summaryEs,
    spokenSummaryEs,
    data: {
      path: primaryPath,
      paths: uniquePaths,
      mode,
      content: batched.text,
      filesProcessed: batched.filesProcessed,
      cacheHits: batched.cacheHits,
      diffDeltas: batched.diffDeltas,
      source: batched.source,
    },
  };
}

export async function executePeekSearchAction(
  action: PeekSearchAction,
  actionIdx: number = 0,
  context?: TurnContext
): Promise<ActionReceipt> {
  const targetWs = await resolveTargetWorkspace(action, context);
  if (!targetWs.ok) {
    return {
      actionIdx,
      type: 'peek_search',
      ok: false,
      summaryEs: targetWs.summaryEs,
      spokenSummaryEs: targetWs.summaryEs,
      error: targetWs.error,
      data: { availableWorkspaces: targetWs.availableWorkspaces },
    };
  }
  const targetWorkspaceId = targetWs.workspaceId;
  const query = (action.query || '').trim();
  const kind = action.kind || 'text';
  const limit = Math.max(1, Math.min(30, action.limit ?? 10));

  if (!query) {
    return {
      actionIdx,
      type: 'peek_search',
      ok: false,
      summaryEs: 'Necesito un texto o símbolo para buscar.',
      spokenSummaryEs: 'Decime qué texto o símbolo querés que busque.',
      error: 'missing_query',
    };
  }

  let matches: Array<{ path: string; line?: number; snippet?: string }> = [];
  let source: 'tauri' | 'fallback' = 'fallback';
  let timedOut = false;

  if (hasTauriRuntime()) {
    const invokeFlatSearch =
      typeof ipc.invokeFlatCommand === 'function' ? ipc.invokeFlatCommand : ipc.invokeCommand;
    const res = await withPeekTimeout<{
      matches?: Array<{ path?: string; file?: string; line?: number; snippet?: string; text?: string }>;
      results?: Array<{ path?: string; file?: string; line?: number; snippet?: string; text?: string }>;
    } | null>(
      invokeFlatSearch('ctx_search', {
        query,
        ...(action.path ? { path: action.path } : {}),
        kind,
        limit,
        ...(targetWorkspaceId ? { workspaceId: targetWorkspaceId } : {}),
      }),
      PEEK_TIMEOUT_MS,
      null
    );
    timedOut = res.timedOut;
    const rawList = res.value?.matches ?? res.value?.results;
    if (Array.isArray(rawList)) {
      source = 'tauri';
      matches = rawList.slice(0, limit).map((item) => ({
        path: String(item.path || item.file || ''),
        ...(typeof item.line === 'number' ? { line: item.line } : {}),
        ...(typeof (item.snippet ?? item.text) === 'string'
          ? { snippet: String(item.snippet ?? item.text).trim().slice(0, 180) }
          : {}),
      }));
    }
  }

  if (matches.length === 0 && !timedOut) {
    const fallbackStore = (ctxClient as unknown as { compactFileFallbackStore?: Map<string, string> })
      .compactFileFallbackStore;
    if (fallbackStore && fallbackStore instanceof Map) {
      const needle = query.toLowerCase();
      for (const [filePath, body] of fallbackStore.entries()) {
        if (action.path && !filePath.toLowerCase().includes(action.path.toLowerCase())) {
          continue;
        }
        const lines = body.split(/\r?\n/);
        for (let idx = 0; idx < lines.length; idx++) {
          if (lines[idx].toLowerCase().includes(needle)) {
            matches.push({
              path: filePath,
              line: idx + 1,
              snippet: lines[idx].trim().slice(0, 180),
            });
            if (matches.length >= limit) break;
          }
        }
        if (matches.length >= limit) break;
      }
    }
    if (matches.length === 0 && action.path) {
      const compact = await ctxClient.readCompact(action.path, {
        mode: 'full',
        workspaceId: targetWorkspaceId,
      });
      if (compact.content) {
        const needle = query.toLowerCase();
        const lines = compact.content.split(/\r?\n/);
        for (let idx = 0; idx < lines.length; idx++) {
          if (lines[idx].toLowerCase().includes(needle)) {
            matches.push({
              path: action.path,
              line: idx + 1,
              snippet: lines[idx].trim().slice(0, 180),
            });
            if (matches.length >= limit) break;
          }
        }
      }
    }
  }

  const summaryEs = timedOut
    ? `La búsqueda rápida de "${query}" superó el tiempo límite.`
    : matches.length > 0
      ? `Encontré ${matches.length} coincidencia${matches.length === 1 ? '' : 's'} para "${query}".`
      : `No encontré coincidencias para "${query}".`;

  return {
    actionIdx,
    type: 'peek_search',
    ok: true,
    summaryEs,
    spokenSummaryEs: summaryEs,
    data: {
      query,
      kind,
      source,
      timedOut,
      count: matches.length,
      matches,
    },
  };
}

export async function executeReadFindingAction(
  action: ReadFindingAction,
  actionIdx: number = 0,
  context?: TurnContext
): Promise<ActionReceipt> {
  const rawRef = (action.hashOrThreadId || '').trim();
  if (!rawRef) {
    return {
      actionIdx,
      type: 'read_finding',
      ok: false,
      summaryEs: 'Falta el identificador o hash CCR del hallazgo.',
      spokenSummaryEs: 'Decime qué hallazgo o subagente querés que lea.',
      error: 'missing_reference',
    };
  }

  const normalizedHash = rawRef.replace(/^<<ccr:/i, '').replace(/>>$/, '');
  const looksLikeCcr = /^<<ccr:/i.test(rawRef) || /^[a-f0-9]{6,64}$/i.test(normalizedHash);

  let content: string | null = null;
  let source: 'ccr' | 'share' | 'working_context' | 'dispatch' | 'none' = 'none';

  if (looksLikeCcr) {
    content = await ctxClient.ccrRetrieve(normalizedHash, {
      ...(action.lines ? { lines: action.lines } : {}),
      ...(action.search ? { search: action.search } : {}),
    });
    if (content) source = 'ccr';
  }

  if (!content) {
    const shareCandidates = [
      rawRef.startsWith('finding:') ? rawRef : `finding:${rawRef}`,
      rawRef,
    ];
    for (const key of shareCandidates) {
      const found = context?.workspaceId
        ? (await ctxClient.shareGet(key, { scope: 'project', scopeId: context.workspaceId })) ??
          (await ctxClient.shareGet(key, { scope: 'session' }))
        : await ctxClient.shareGet(key);
      if (found) {
        content = found;
        source = 'share';
        break;
      }
    }
  }

  if (!content && context?.boundThreadId) {
    const wcMatch = findSubagentFindingInWorkingContext(context.boundThreadId, rawRef);
    if (wcMatch?.findingsSummary || wcMatch?.taskSummary) {
      content = wcMatch.findingsSummary || wcMatch.taskSummary;
      source = 'working_context';
    }
  }

  if (!content && hasTauriRuntime()) {
    const res = await withPeekTimeout<{
      content?: string;
      text?: string;
      output?: string;
      messages?: Array<{ content?: string }>;
    } | null>(
      ipc.invokeCommand('dispatch_read', {
        id: createDispatchRequestId('read'),
        address: rawRef.startsWith('thread:') ? rawRef : `thread:${rawRef}`,
        ...(action.lines ? { lines: action.lines } : {}),
      }),
      PEEK_TIMEOUT_MS,
      null
    );
    const val = res.value;
    if (val) {
      const text =
        val.content ??
        val.text ??
        val.output ??
        (Array.isArray(val.messages)
          ? val.messages
              .map((m) => m.content || '')
              .filter(Boolean)
              .join('\n')
          : '');
      if (text && text.trim()) {
        content = text.trim();
        source = 'dispatch';
      }
    }
  }

  if (!content) {
    const msg = `No encontré hallazgos almacenados para "${rawRef}".`;
    return {
      actionIdx,
      type: 'read_finding',
      ok: false,
      summaryEs: msg,
      spokenSummaryEs: msg,
      error: 'finding_not_found',
      data: { hashOrThreadId: rawRef, source: 'none' },
    };
  }

  const ccrHash = source === 'ccr' ? normalizedHash : ctxClient.ccrStoreLocal(content);
  const summaryEs = `Recuperé el hallazgo de "${rawRef}" (${content.length} caracteres).`;
  const spokenSummaryEs = `Leí el hallazgo completo de ${rawRef}.`;

  return {
    actionIdx,
    type: 'read_finding',
    ok: true,
    summaryEs,
    spokenSummaryEs,
    data: {
      hashOrThreadId: rawRef,
      source,
      ccrHash,
      content,
    },
  };
}

export async function executeRecallConversationsAction(
  action: RecallConversationsAction,
  actionIdx: number = 0,
  context?: TurnContext
): Promise<ActionReceipt> {
  const limit = action.limit ?? 5;
  const query = (action.query || '').trim();

  const { value: catalog, timedOut } = await withPeekTimeout(
    fetchLiveChatCatalog(context?.workspaceId),
    PEEK_TIMEOUT_MS,
    { entries: [] }
  );

  if (timedOut || catalog.entries.length === 0) {
    const summaryEs = timedOut
      ? 'La búsqueda de conversaciones previas superó el tiempo límite.'
      : 'No hay conversaciones previas registradas en este proyecto.';
    return {
      actionIdx,
      type: 'recall_conversations',
      ok: true,
      summaryEs,
      spokenSummaryEs: summaryEs,
      data: { entries: [], timedOut },
    };
  }

  const boundedCatalog = { entries: catalog.entries.slice(0, limit) };
  const result = await withPeekTimeout(
    consultChats(query || 'conversaciones recientes', boundedCatalog, liveChatReader),
    PEEK_TIMEOUT_MS,
    { kind: 'index' as const, entries: boundedCatalog.entries, text: '' }
  );

  const chatResult = result.value;
  let summaryEs = 'Revisé las conversaciones recientes del proyecto.';
  if (chatResult.kind === 'read') {
    summaryEs = `Encontré la conversación "${chatResult.entry.title}" (${chatResult.entry.cli}).`;
  } else if (chatResult.kind === 'index') {
    summaryEs = `Encontré ${chatResult.entries.length} conversaciones recientes en este proyecto.`;
  } else if (chatResult.kind === 'miss') {
    summaryEs = `No encontré ninguna conversación que coincida con "${chatResult.named}".`;
  }

  return {
    actionIdx,
    type: 'recall_conversations',
    ok: true,
    summaryEs,
    spokenSummaryEs: summaryEs,
    data: chatResult,
  };
}

export type ProposalStepRunner = (
  action: OperatorContractAction,
  idx: number,
  context?: TurnContext,
  turnId?: string
) => Promise<ActionReceipt>;

let registeredStepRunner: ProposalStepRunner | null = null;

export function registerProposalStepExecutor(runner: ProposalStepRunner): void {
  registeredStepRunner = runner;
}

function normalizeDraftSteps(rawSteps?: DraftStepInput[]): DraftExecutionStep[] | undefined {
  if (!rawSteps || rawSteps.length === 0) return undefined;
  return rawSteps.slice(0, 5).map((s, idx) => ({
    stepId: s.stepId?.trim() || `step-${idx + 1}`,
    title: s.title.trim(),
    action: s.action,
    ...(Array.isArray(s.dependsOn) && s.dependsOn.length > 0 ? { dependsOn: s.dependsOn } : {}),
    enabled: s.enabled !== false,
    status: 'pending',
  }));
}

function normalizeDeferredAction(raw: unknown): DeferredProposalAction | undefined {
  if (!raw || typeof raw !== 'object') return undefined;
  const candidate = raw as { kind?: unknown; action?: unknown };
  if (
    (candidate.kind === 'manage_routines' || candidate.kind === 'manage_tasks') &&
    candidate.action &&
    typeof candidate.action === 'object' &&
    !Array.isArray(candidate.action)
  ) {
    return {
      kind: candidate.kind,
      action: { ...(candidate.action as Record<string, unknown>) },
    };
  }
  return undefined;
}

export type ProposeTaskActionWithDeferred = ProposeTaskAction & {
  deferredAction?: DeferredProposalAction;
};

export async function executeProposeTaskAction(
  action: ProposeTaskActionWithDeferred,
  actionIdx: number = 0,
  context?: TurnContext,
  options?: { deferredAction?: DeferredProposalAction }
): Promise<ActionReceipt> {
  const scopeKey = resolveProposalScope(context);
  const now = Date.now();
  const normalizedSteps = normalizeDraftSteps(action.steps);
  const deferredAction = normalizeDeferredAction(
    options?.deferredAction ?? action.deferredAction
  );
  const proposal: DraftTaskProposal = {
    proposalId: `prop-${now}-${Math.random().toString(36).slice(2, 6)}`,
    status: 'awaiting_confirmation',
    targetKind: action.targetKind || 'subagent',
    title: action.title.trim(),
    taskBrief: action.taskBrief.trim(),
    ...(action.role ? { role: action.role } : {}),
    ...(action.provider ? { provider: action.provider } : {}),
    ...(action.model ? { model: action.model } : {}),
    ...(action.effort ? { effort: action.effort } : {}),
    ...(action.tier ? { tier: action.tier } : {}),
    ...(action.mode ? { mode: action.mode } : {}),
    ...(action.oddMode !== undefined ? { oddMode: action.oddMode } : {}),
    ...(action.workspaceMode ? { workspaceMode: action.workspaceMode } : {}),
    ...(action.questionForUser ? { questionForUser: action.questionForUser } : {}),
    ...(action.contextRefs ? { contextRefs: action.contextRefs } : {}),
    ...(normalizedSteps ? { steps: normalizedSteps } : {}),
    ...(deferredAction ? { deferredAction } : {}),
    revision: 1,
    createdAt: now,
    updatedAt: now,
  };

  voiceSessionStore.setDraftProposal(scopeKey, proposal);
  voiceSessionStore.setHandsFreeReplyWindow(HANDS_FREE_REPLY_WINDOW_MS, now);
  void ctxClient
    .sharePut(
      `proposal:${proposal.proposalId}`,
      JSON.stringify(proposal),
      context?.workspaceId
        ? { scope: 'project', scopeId: context.workspaceId, agent: 'Argos' }
        : undefined
    )
    .catch((err) => {
      console.warn('[peekWorkspace] Failed to store draft proposal in kite-ctx:', err);
    });

  const stepsTail = normalizedSteps
    ? ` (${normalizedSteps.length} pasos)`
    : '';
  const questionTail = action.questionForUser?.trim()
    ? action.questionForUser.trim()
    : '¿Confirmás que lo lance así o querés ajustar algo?';
  const spokenSummaryEs = `Propongo ${proposal.title}${stepsTail}. ${questionTail}`;

  return {
    actionIdx,
    type: 'propose_task',
    ok: true,
    summaryEs: `Propuesta creada (${proposal.proposalId}): ${proposal.title}`,
    spokenSummaryEs,
    data: proposal,
  };
}

export async function executeRefineProposalAction(
  action: RefineProposalAction,
  actionIdx: number = 0,
  context?: TurnContext
): Promise<ActionReceipt> {
  const scopeKey = resolveProposalScope(context);
  const existing = voiceSessionStore.getDraftProposal(scopeKey);
  if (!existing) {
    if (action.title && action.taskBrief) {
      return executeProposeTaskAction(
        {
          type: 'propose_task',
          targetKind: action.targetKind || 'subagent',
          title: action.title,
          taskBrief: action.taskBrief,
          role: action.role,
          provider: action.provider,
          model: action.model,
          effort: action.effort,
          tier: action.tier,
          mode: action.mode,
          oddMode: action.oddMode,
          workspaceMode: action.workspaceMode,
          questionForUser: action.questionForUser,
          contextRefs: action.contextRefs,
          ...(action.steps ? { steps: action.steps } : {}),
        },
        actionIdx,
        context
      );
    }
    return {
      actionIdx,
      type: 'refine_proposal',
      ok: false,
      summaryEs: 'No hay ninguna propuesta activa para refinar.',
      spokenSummaryEs: 'No tengo ninguna propuesta activa en este momento. ¿Qué tarea querés armar?',
      error: 'no_active_proposal',
    };
  }

  let nextSteps = existing.steps ? [...existing.steps] : undefined;
  if (action.steps) {
    nextSteps = normalizeDraftSteps(action.steps);
  } else if (
    nextSteps &&
    (action.stepIndex !== undefined ||
      action.stepId !== undefined ||
      action.stepEnabled !== undefined ||
      action.stepTitle !== undefined ||
      action.stepActionPatch !== undefined)
  ) {
    const targetIdx =
      action.stepId !== undefined
        ? nextSteps.findIndex((s) => s.stepId === action.stepId)
        : action.stepIndex !== undefined
          ? action.stepIndex - 1
          : -1;

    if (targetIdx < 0 || targetIdx >= nextSteps.length) {
      return {
        actionIdx,
        type: 'refine_proposal',
        ok: false,
        summaryEs: `No encontré ese paso en el plan actual (${nextSteps.length} pasos).`,
        spokenSummaryEs: `No encontré ese número de paso; el plan tiene ${nextSteps.length} pasos.`,
        error: 'step_not_found',
      };
    }

    const currentStep = nextSteps[targetIdx];
    nextSteps[targetIdx] = {
      ...currentStep,
      ...(action.stepEnabled !== undefined ? { enabled: action.stepEnabled } : {}),
      ...(action.stepTitle?.trim() ? { title: action.stepTitle.trim() } : {}),
      ...(action.stepActionPatch
        ? { action: { ...currentStep.action, ...action.stepActionPatch } }
        : {}),
    };
  }

  const patch: Partial<DraftTaskProposal> = {
    status: 'awaiting_confirmation',
    ...(action.targetKind ? { targetKind: action.targetKind } : {}),
    ...(action.title ? { title: action.title.trim() } : {}),
    ...(action.taskBrief ? { taskBrief: action.taskBrief.trim() } : {}),
    ...(action.role !== undefined ? { role: action.role } : {}),
    ...(action.provider !== undefined ? { provider: action.provider } : {}),
    ...(action.model !== undefined ? { model: action.model } : {}),
    ...(action.effort !== undefined ? { effort: action.effort } : {}),
    ...(action.tier !== undefined ? { tier: action.tier } : {}),
    ...(action.mode !== undefined ? { mode: action.mode } : {}),
    ...(action.oddMode !== undefined ? { oddMode: action.oddMode } : {}),
    ...(action.workspaceMode !== undefined ? { workspaceMode: action.workspaceMode } : {}),
    ...(action.questionForUser !== undefined ? { questionForUser: action.questionForUser } : {}),
    ...(action.contextRefs !== undefined ? { contextRefs: action.contextRefs } : {}),
    ...(nextSteps !== undefined ? { steps: nextSteps } : {}),
  };

  const updated = voiceSessionStore.updateDraftProposal(scopeKey, patch);
  voiceSessionStore.setHandsFreeReplyWindow(HANDS_FREE_REPLY_WINDOW_MS);

  if (!updated) {
    return {
      actionIdx,
      type: 'refine_proposal',
      ok: false,
      summaryEs: 'No pude actualizar la propuesta activa.',
      error: 'refine_failed',
    };
  }

  void ctxClient
    .sharePut(
      `proposal:${updated.proposalId}`,
      JSON.stringify(updated),
      context?.workspaceId
        ? { scope: 'project', scopeId: context.workspaceId, agent: 'Argos' }
        : undefined
    )
    .catch((err) => {
      console.warn('[peekWorkspace] Failed to update draft proposal in kite-ctx:', err);
    });

  const questionTail = updated.questionForUser?.trim() || '¿Lo confirmamos así?';
  const spokenSummaryEs = `Actualicé la propuesta para ${updated.title}. ${questionTail}`;

  return {
    actionIdx,
    type: 'refine_proposal',
    ok: true,
    summaryEs: `Propuesta actualizada (rev ${updated.revision}): ${updated.title}`,
    spokenSummaryEs,
    data: updated,
  };
}

async function executeMultiStepPlanProposal(
  proposal: DraftTaskProposal,
  scopeKey: string,
  actionIdx: number,
  context?: TurnContext
): Promise<ActionReceipt> {
  const runner = registeredStepRunner;
  if (!runner) {
    voiceSessionStore.clearDraftProposal(scopeKey);
    return {
      actionIdx,
      type: 'confirm_proposal',
      ok: false,
      summaryEs: 'El ejecutor de pasos del plan no está inicializado.',
      error: 'step_runner_unregistered',
    };
  }

  const initialSteps = (proposal.steps || []).map((s) => ({ ...s }));
  const enabledCount = initialSteps.filter((s) => s.enabled).length;
  if (enabledCount === 0) {
    return {
      actionIdx,
      type: 'confirm_proposal',
      ok: false,
      summaryEs: 'No hay ningún paso habilitado para ejecutar en el plan.',
      spokenSummaryEs: 'Todos los pasos del plan están desactivados; habilitá al menos uno o cancelalo.',
      error: 'no_enabled_steps',
    };
  }

  voiceSessionStore.updateDraftProposal(scopeKey, {
    status: 'executing',
    steps: initialSteps,
  });

  const stepMap = new Map<string, DraftExecutionStep>();
  for (const s of initialSteps) {
    if (!s.enabled) {
      s.status = 'skipped';
      voiceSessionStore.updateDraftProposalStep(scopeKey, s.stepId, { status: 'skipped' });
    }
    stepMap.set(s.stepId, s);
  }

  const turnId = `plan-${proposal.proposalId}`;
  const remaining = new Set(initialSteps.filter((s) => s.enabled).map((s) => s.stepId));
  let anyFailed = false;

  while (remaining.size > 0) {
    const ready: DraftExecutionStep[] = [];
    const blockedByFailure: DraftExecutionStep[] = [];

    for (const stepId of remaining) {
      const step = stepMap.get(stepId)!;
      const deps = step.dependsOn || [];
      let hasFailedDep = false;
      let allDepsSettled = true;

      for (const depId of deps) {
        const dep = stepMap.get(depId);
        if (!dep) continue;
        if (dep.status === 'failed') {
          hasFailedDep = true;
          break;
        }
        if (dep.status === 'pending' || dep.status === 'running') {
          allDepsSettled = false;
          break;
        }
      }

      if (hasFailedDep) {
        blockedByFailure.push(step);
      } else if (allDepsSettled) {
        ready.push(step);
      }
    }

    for (const skipped of blockedByFailure) {
      remaining.delete(skipped.stepId);
      skipped.status = 'skipped';
      skipped.error = 'dependency_failed';
      voiceSessionStore.updateDraftProposalStep(scopeKey, skipped.stepId, {
        status: 'skipped',
        error: 'dependency_failed',
      });
    }

    if (ready.length === 0) {
      if (remaining.size > 0) {
        anyFailed = true;
        for (const cyclicId of remaining) {
          const cyc = stepMap.get(cyclicId)!;
          cyc.status = 'failed';
          cyc.error = 'cyclic_dependency';
          voiceSessionStore.updateDraftProposalStep(scopeKey, cyc.stepId, {
            status: 'failed',
            error: 'cyclic_dependency',
          });
        }
        remaining.clear();
      }
      break;
    }

    for (const step of ready) {
      remaining.delete(step.stepId);
      step.status = 'running';
      voiceSessionStore.updateDraftProposalStep(scopeKey, step.stepId, { status: 'running' });
    }

    const waveResults = await Promise.allSettled(
      ready.map(async (step, waveIdx) => {
        const parsed = ActionSchema.safeParse(step.action);
        if (!parsed.success) {
          return {
            step,
            receipt: {
              actionIdx: waveIdx,
              type: String(step.action?.type || 'unknown'),
              ok: false,
              summaryEs: `Acción inválida en paso "${step.title}".`,
              error: 'invalid_step_action',
            } as ActionReceipt,
          };
        }
        const receipt = await runner(parsed.data, waveIdx, context, turnId);
        return { step, receipt };
      })
    );

    for (let i = 0; i < ready.length; i++) {
      const step = ready[i];
      const settled = waveResults[i];
      if (settled.status === 'fulfilled' && settled.value.receipt.ok) {
        step.status = 'done';
        step.summaryEs = settled.value.receipt.summaryEs;
        voiceSessionStore.updateDraftProposalStep(scopeKey, step.stepId, {
          status: 'done',
          summaryEs: step.summaryEs,
        });
      } else {
        anyFailed = true;
        const errMsg =
          settled.status === 'fulfilled'
            ? settled.value.receipt.error || settled.value.receipt.summaryEs
            : settled.reason instanceof Error
              ? settled.reason.message
              : String(settled.reason || 'step_error');
        step.status = 'failed';
        step.error = errMsg;
        voiceSessionStore.updateDraftProposalStep(scopeKey, step.stepId, {
          status: 'failed',
          error: errMsg,
        });
      }
    }
  }

  const finalSteps = initialSteps.map((s) => stepMap.get(s.stepId)!);
  const doneCount = finalSteps.filter((s) => s.status === 'done').length;
  const failedCount = finalSteps.filter((s) => s.status === 'failed').length;

  voiceSessionStore.updateDraftProposal(scopeKey, {
    status: 'confirmed',
    steps: finalSteps,
  });
  voiceSessionStore.clearDraftProposal(scopeKey);

  const ok = !anyFailed && failedCount === 0;
  const spokenSummaryEs = ok
    ? `Completé el plan "${proposal.title}": ${doneCount} de ${enabledCount} pasos ejecutados.`
    : `El plan "${proposal.title}" terminó con ${failedCount} error${failedCount === 1 ? '' : 'es'} (${doneCount} de ${enabledCount} pasos completados).`;

  return {
    actionIdx,
    type: 'confirm_proposal',
    ok,
    summaryEs: spokenSummaryEs,
    spokenSummaryEs,
    ...(ok ? {} : { error: 'multi_step_partial_failure' }),
    data: {
      proposalId: proposal.proposalId,
      targetKind: proposal.targetKind,
      multiStep: true,
      stepResults: finalSteps,
    },
  };
}

export async function executeConfirmProposalAction(
  _action: ConfirmProposalAction,
  actionIdx: number = 0,
  context?: TurnContext
): Promise<ActionReceipt> {
  const scopeKey = resolveProposalScope(context);
  const proposal = voiceSessionStore.getDraftProposal(scopeKey);
  if (!proposal) {
    return {
      actionIdx,
      type: 'confirm_proposal',
      ok: false,
      summaryEs: 'No hay ninguna propuesta pendiente para confirmar.',
      spokenSummaryEs: 'No hay ninguna propuesta pendiente para confirmar.',
      error: 'no_active_proposal',
    };
  }

  if (proposal.steps && proposal.steps.length > 0) {
    return executeMultiStepPlanProposal(proposal, scopeKey, actionIdx, context);
  }

  if (proposal.deferredAction) {
    const deferred = proposal.deferredAction;
    voiceSessionStore.updateDraftProposal(scopeKey, { status: 'executing' });
    let delegatedReceipt: ActionReceipt;
    try {
      if (deferred.kind === 'manage_routines') {
        delegatedReceipt = await executeManageRoutinesAction(
          {
            ...(deferred.action as Record<string, unknown>),
            type: 'manage_routines',
            confirmed: true,
          } as Parameters<typeof executeManageRoutinesAction>[0],
          actionIdx,
          context
        );
      } else if (deferred.kind === 'manage_tasks') {
        delegatedReceipt = await executeManageTasksAction(
          {
            ...(deferred.action as Record<string, unknown>),
            type: 'manage_tasks',
            confirmed: true,
          } as Parameters<typeof executeManageTasksAction>[0],
          actionIdx,
          context
        );
      } else {
        delegatedReceipt = {
          actionIdx,
          type: 'confirm_proposal',
          ok: false,
          summaryEs: 'Tipo de acción diferida no soportado.',
          error: 'unsupported_deferred_action',
        };
      }
    } finally {
      voiceSessionStore.updateDraftProposal(scopeKey, { status: 'confirmed' });
      voiceSessionStore.clearDraftProposal(scopeKey);
    }

    if (!delegatedReceipt.ok) {
      return {
        actionIdx,
        type: 'confirm_proposal',
        ok: false,
        summaryEs: delegatedReceipt.summaryEs,
        spokenSummaryEs: delegatedReceipt.spokenSummaryEs ?? delegatedReceipt.summaryEs,
        error: delegatedReceipt.error,
        data: {
          proposalId: proposal.proposalId,
          targetKind: proposal.targetKind,
          deferredKind: deferred.kind,
          delegatedReceipt,
        },
      };
    }

    return {
      actionIdx,
      type: 'confirm_proposal',
      ok: true,
      summaryEs: `Propuesta confirmada (${proposal.proposalId}): ${delegatedReceipt.summaryEs}`,
      spokenSummaryEs: delegatedReceipt.spokenSummaryEs ?? delegatedReceipt.summaryEs,
      data: {
        proposalId: proposal.proposalId,
        targetKind: proposal.targetKind,
        deferredKind: deferred.kind,
        delegatedReceipt,
      },
    };
  }

  voiceSessionStore.updateDraftProposal(scopeKey, { status: 'confirmed' });
  voiceSessionStore.clearDraftProposal(scopeKey);

  let delegatedReceipt: ActionReceipt;
  if (proposal.targetKind === 'thread') {
    delegatedReceipt = await executeLaunchThreadAction(
      {
        type: 'launch_thread',
        provider: proposal.provider as Engine | undefined,
        model: proposal.model,
        effort: proposal.effort,
        tier: proposal.tier ?? 'orchestrator',
        title: proposal.title,
        body: proposal.taskBrief,
        oddMode: proposal.oddMode,
      },
      actionIdx,
      context
    );
  } else if (proposal.targetKind === 'agent') {
    delegatedReceipt = await executeLaunchAgentAction(
      {
        type: 'launch_agent',
        agentQuery: proposal.role || proposal.title,
        provider: proposal.provider as Engine | undefined,
        body: proposal.taskBrief,
        oddMode: proposal.oddMode,
      },
      actionIdx,
      context
    );
  } else if (proposal.targetKind === 'terminal') {
    delegatedReceipt = await executeOpenTerminalsAction(
      {
        count: 1,
        engine: (proposal.provider as Engine | undefined) || 'powershell',
        prompts: [proposal.taskBrief],
      },
      context,
      undefined,
      actionIdx
    );
  } else {
    delegatedReceipt = await executeSpawnSubagentAction(
      {
        type: 'spawn_subagent',
        provider: proposal.provider as Engine | undefined,
        model: proposal.model,
        effort: proposal.effort,
        tier: proposal.tier,
        role: proposal.role,
        workspace: proposal.workspaceMode,
        via: 'thread',
        mode:
          (proposal.mode as SubagentDelegationMode | undefined) ||
          (proposal.oddMode ? 'odd' : proposal.tier === 'worker' ? 'execute' : 'explore'),
        oddMode: proposal.oddMode,
        task: proposal.taskBrief,
        alreadyAnnounced: true,
      },
      actionIdx,
      context
    );
  }

  if (!delegatedReceipt.ok) {
    return {
      actionIdx,
      type: 'confirm_proposal',
      ok: false,
      summaryEs: delegatedReceipt.summaryEs,
      spokenSummaryEs: delegatedReceipt.spokenSummaryEs ?? delegatedReceipt.summaryEs,
      error: delegatedReceipt.error,
      data: {
        proposalId: proposal.proposalId,
        targetKind: proposal.targetKind,
        delegatedReceipt,
      },
    };
  }

  const spokenSummaryEs = `Confirmado, ya lancé ${proposal.title} en segundo plano.`;
  return {
    actionIdx,
    type: 'confirm_proposal',
    ok: true,
    summaryEs: `Propuesta confirmada (${proposal.proposalId}): ${delegatedReceipt.summaryEs}`,
    spokenSummaryEs,
    data: {
      proposalId: proposal.proposalId,
      targetKind: proposal.targetKind,
      delegatedReceipt,
    },
  };
}

export async function executeCancelProposalAction(
  action: CancelProposalAction,
  actionIdx: number = 0,
  context?: TurnContext
): Promise<ActionReceipt> {
  const scopeKey = resolveProposalScope(context);
  const existing = voiceSessionStore.getDraftProposal(scopeKey);
  voiceSessionStore.clearDraftProposal(scopeKey);

  return {
    actionIdx,
    type: 'cancel_proposal',
    ok: true,
    summaryEs: existing
      ? `Propuesta "${existing.title}" cancelada.`
      : 'Propuesta cancelada.',
    spokenSummaryEs: 'Entendido, dejo esa propuesta cancelada.',
    data: {
      proposalId: action.proposalId || existing?.proposalId,
      reason: action.reason,
    },
  };
}

export function executeStaySilentAction(
  action: StaySilentAction,
  actionIdx: number = 0
): ActionReceipt {
  return {
    actionIdx,
    type: 'stay_silent',
    ok: true,
    silent: true,
    summaryEs: '',
    spokenSummaryEs: '',
    data: {
      silent: true,
      ...(action.reason ? { reason: action.reason } : {}),
    },
  };
}
