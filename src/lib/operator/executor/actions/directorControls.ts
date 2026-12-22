// Kite Code — Core App Director Controls (`control_dock`, `control_thread_layout`, Thread Resolution & Materialization)
// Shared execution primitives invoked by both native operator actions and progressive capability packs.

import * as ipc from '../../../ipc';
import { syncVoiceTurnToThread } from '../../../ipc/voiceContext';
import { isEphemeralDraftId } from '../../../ephemeralDraft';
import { searchWorkspaceThreads } from '../../context/threadSearch';
import { getLiveStageSnapshot, publishStageSnapshot } from '../../context/stageSnapshot';
import type { ActionReceipt, TurnContext, WorkspaceThreadSnapshot } from '../../contract';
import {
  ARGOS_PRIMARY_AGENT_ID,
  isSpecialistBoundAgent,
} from '../../argosIdentity';
import {
  ARGOS_DIRECTOR_SESSION_KEY,
  voiceSessionStore,
} from '../../voice/voiceSessionStore';
import {
  buildDirectorRestrictedReceipt,
  buildScopeRestrictedReceipt,
  buildThreadScopeRestrictedReceipt,
  isArgosDirectorAuthorized,
  isThreadLocalViewAuthorized,
  resolveVoiceAuthorityTier,
} from '../../capabilities/authority';
import { sendUiRequest } from '../ui-bus';
import { executeLaunchThreadAction } from './launchThread';
import { executeNavigateViewAction } from './workspaceOps';

export interface ControlDockInput {
  operation: 'open' | 'close' | 'focus' | 'toggle_dock';
  panel?: string;
  region?: 'right-dock' | 'bottom-drawer' | 'left-sidebar';
  visible?: boolean;
  url?: string;
  threadId?: string;
  subagentId?: string;
  childThreadId?: string;
  filePath?: string;
  taskId?: string;
}

export interface ControlThreadLayoutInput {
  operation:
    | 'open'
    | 'split_open'
    | 'split_new'
    | 'split_picker'
    | 'equalize'
    | 'close_split'
    | 'remove_from_split'
    | 'remove_thread'
    | 'keep_only'
    | 'materialize_voice';
  threadId?: string;
  threadIds?: string[];
  query?: string;
  queries?: string[];
  axis?: 'vertical' | 'horizontal';
  target?: 'thread' | 'split' | 'dock';
  title?: string;
  provider?: string;
  body?: string;
}

function hasTauriRuntime(): boolean {
  try {
    return typeof ipc.isTauriEnvironment === 'function' && ipc.isTauriEnvironment();
  } catch {
    return false;
  }
}

export function normalizeBrowserUrl(rawUrl?: string): string {
  const trimmed = (rawUrl || '').trim();
  if (!trimmed) return 'https://google.com';
  if (/^https?:\/\//i.test(trimmed)) return trimmed;
  if (/^\d{2,5}(\/.*)?$/.test(trimmed)) {
    return `http://localhost:${trimmed}`;
  }
  if (/^(localhost|127\.0\.0\.1|0\.0\.0\.0)(:\d+)?(\/.*)?$/i.test(trimmed)) {
    return `http://${trimmed}`;
  }
  return `https://${trimmed}`;
}

export async function resolveThreadTargetByQuery(
  query: string,
  context?: TurnContext
): Promise<{
  thread?: WorkspaceThreadSnapshot;
  candidates?: WorkspaceThreadSnapshot[];
}> {
  const clean = (query || '').trim();
  if (!clean) return {};
  const norm = clean.toLowerCase();

  const snapshotThreads = context?.activeThreads || [];
  const exactInSnap = snapshotThreads.find(
    (t) => t.id.toLowerCase() === norm || t.title.trim().toLowerCase() === norm
  );
  if (exactInSnap) {
    return { thread: exactInSnap };
  }

  const partialInSnap = snapshotThreads.filter((t) =>
    t.title.toLowerCase().includes(norm)
  );
  if (partialInSnap.length === 1) {
    return { thread: partialInSnap[0] };
  }

  try {
    const searchRes = await searchWorkspaceThreads({
      query: clean,
      workspaceId: context?.workspaceId ?? null,
      limit: 5,
    });
    const matches: WorkspaceThreadSnapshot[] = searchRes.matches.map((m) => ({
      id: m.id,
      title: m.title,
      provider: m.provider,
      status: m.status,
      needsYou: m.needsYou,
      pendingQuestion: m.pendingQuestion,
      liveLine: m.liveLine,
      lastReplyPreview: m.lastReplyPreview,
      workspaceId: m.workspaceId,
      updatedAtUnixMs: m.updatedAtUnixMs,
    }));
    if (matches.length === 0) {
      return partialInSnap.length > 0 ? { candidates: partialInSnap } : {};
    }
    const exactMatch = matches.find(
      (m) => m.id.toLowerCase() === norm || m.title.trim().toLowerCase() === norm
    );
    if (exactMatch) return { thread: exactMatch };
    if (matches.length === 1) return { thread: matches[0] };
    // Clear top-score winner vs tie
    const first = searchRes.matches[0];
    const second = searchRes.matches[1];
    if (first && second && first.score >= second.score + 20) {
      return { thread: matches[0] };
    }
    return { candidates: matches };
  } catch {
    return partialInSnap.length > 0 ? { candidates: partialInSnap } : {};
  }
}

function resolveOpenSplitCandidates(context?: TurnContext): WorkspaceThreadSnapshot[] {
  const stage = context?.stage ?? getLiveStageSnapshot();
  const openIds = stage?.openThreadIds?.filter(Boolean) || [];
  const openSet = new Set(openIds);
  const titleMap = new Map<string, string>();
  for (const entry of stage?.openThreads || []) {
    if (entry.id && entry.title) {
      titleMap.set(entry.id, entry.title);
    }
  }
  const activeById = new Map<string, WorkspaceThreadSnapshot>();
  for (const th of context?.activeThreads || []) {
    activeById.set(th.id, th);
  }
  if (stage?.selectedThreadId && stage.selectedThreadTitle && !titleMap.has(stage.selectedThreadId)) {
    titleMap.set(stage.selectedThreadId, stage.selectedThreadTitle);
  }

  return openIds.map((id) => {
    const active = activeById.get(id);
    if (active) return active;
    return {
      id,
      title: titleMap.get(id) || id,
      provider: 'claude',
      status: 'idle',
      updatedAtUnixMs: 0,
    };
  }).filter((item) => openSet.has(item.id));
}

function resolveOpenSplitThreadByQuery(
  query: string,
  context?: TurnContext
): {
  thread?: WorkspaceThreadSnapshot;
  candidates?: WorkspaceThreadSnapshot[];
  notOpen?: boolean;
} {
  const clean = (query || '').trim();
  if (!clean) return {};
  const openCandidates = resolveOpenSplitCandidates(context);
  if (openCandidates.length === 0) {
    return { notOpen: true };
  }
  const norm = clean.toLowerCase();
  const exact = openCandidates.find(
    (t) => t.id.toLowerCase() === norm || t.title.trim().toLowerCase() === norm
  );
  if (exact) return { thread: exact };

  const partial = openCandidates.filter((t) =>
    t.title.toLowerCase().includes(norm)
  );
  if (partial.length === 1) return { thread: partial[0] };
  if (partial.length > 1) return { candidates: partial };

  // Also match positional references in splits when query mentions "tercer", "primero", etc.
  const ordinalMap: Array<[RegExp, number]> = [
    [/\b(?:primer|primero|1|izquierd[ao])\b/i, 0],
    [/\b(?:segund[oa]|2)\b/i, 1],
    [/\b(?:tercer[oa]?|3)\b/i, 2],
    [/\b(?:cuart[oa]|4|derech[ao])\b/i, openCandidates.length - 1],
  ];
  for (const [pattern, idx] of ordinalMap) {
    if (pattern.test(clean) && idx >= 0 && idx < openCandidates.length) {
      return { thread: openCandidates[idx] };
    }
  }

  return { notOpen: true };
}

const THREAD_LOCAL_DOCK_PANELS = new Set<string>([
  'browser',
  'files',
  'diffs',
  'terminal',
  'voice-transcript',
  'show',
  'odd-tracker',
  'agents',
]);

export async function executeControlDockAction(
  args: ControlDockInput,
  actionIdx: number = 0,
  context?: TurnContext,
  options?: { timeoutMs?: number }
): Promise<ActionReceipt> {
  if (!isThreadLocalViewAuthorized(context)) {
    return buildDirectorRestrictedReceipt('control_dock', actionIdx);
  }

  const normalizedRegion =
    args.region === 'left-sidebar' ||
    args.panel === 'sidebar' ||
    args.panel === 'left-sidebar'
      ? 'left-sidebar'
      : args.region;

  if (resolveVoiceAuthorityTier(context) === 'thread_local') {
    if (normalizedRegion === 'left-sidebar') {
      return buildThreadScopeRestrictedReceipt('control_dock', actionIdx, 'left-sidebar');
    }
    if (args.panel && !THREAD_LOCAL_DOCK_PANELS.has(args.panel)) {
      return buildThreadScopeRestrictedReceipt('control_dock', actionIdx, args.panel);
    }
  }

  const normalizedUrl = args.url ? normalizeBrowserUrl(args.url) : undefined;
  const payload: Record<string, unknown> = {
    operation: args.operation,
    ...(args.panel ? { panel: args.panel } : {}),
    ...(normalizedRegion ? { region: normalizedRegion } : {}),
    ...(args.visible !== undefined ? { visible: args.visible } : {}),
    ...(normalizedUrl ? { url: normalizedUrl } : {}),
    ...(args.threadId ? { threadId: args.threadId } : {}),
    ...(args.subagentId ? { subagentId: args.subagentId } : {}),
    ...(args.childThreadId ? { childThreadId: args.childThreadId } : {}),
    ...(args.filePath ? { filePath: args.filePath } : {}),
    ...(args.taskId ? { taskId: args.taskId } : {}),
  };

  const ack = await sendUiRequest('control-dock', payload, {
    timeoutMs: options?.timeoutMs ?? 2500,
  });

  if (!ack.ok) {
    const msg = `No pude controlar el panel ${args.panel || normalizedRegion || 'dock'}: ${ack.reason || 'sin respuesta de UI'}.`;
    return {
      actionIdx,
      type: 'control_dock',
      ok: false,
      summaryEs: msg,
      spokenSummaryEs: msg,
      error: ack.reason || 'control_dock_failed',
    };
  }

  const ackObj =
    ack.data && typeof ack.data === 'object'
      ? (ack.data as Record<string, unknown>)
      : undefined;
  const effectiveVisible =
    typeof ackObj?.visible === 'boolean' ? ackObj.visible : args.visible;
  const collapsedPinnedPanel = Boolean(ackObj?.collapsedPinnedPanel);

  const targetName =
    normalizedRegion === 'left-sidebar'
      ? 'barra lateral izquierda'
      : args.panel || 'panel lateral derecho';
  let spoken = `Actualicé ${targetName}.`;
  if (normalizedRegion === 'left-sidebar') {
    spoken =
      effectiveVisible === false || args.operation === 'close'
        ? 'Oculté la barra lateral izquierda.'
        : effectiveVisible === true || args.operation === 'open'
          ? 'Abrí la barra lateral izquierda.'
          : 'Alterné la barra lateral izquierda.';
  } else if (args.operation === 'toggle_dock' || collapsedPinnedPanel) {
    spoken =
      effectiveVisible === false || args.operation === 'close'
        ? 'Oculté el panel lateral.'
        : effectiveVisible === true
          ? 'Abrí el panel lateral.'
          : 'Alterné la visibilidad del panel lateral.';
  } else if (args.operation === 'open') {
    spoken = `Abrí ${targetName} en el dock.`;
  } else if (args.operation === 'close') {
    spoken = `Cerré ${targetName} del dock.`;
  } else if (args.operation === 'focus') {
    spoken = `Enfoqué ${targetName}.`;
  }

  if (normalizedRegion === 'left-sidebar') {
    const resolvedSidebarVisible =
      effectiveVisible ??
      (args.operation === 'close' ? false : args.operation === 'open' ? true : undefined);
    if (typeof resolvedSidebarVisible === 'boolean') {
      publishStageSnapshot({ sidebarVisible: resolvedSidebarVisible });
    }
  } else if (collapsedPinnedPanel || (args.operation === 'toggle_dock' && effectiveVisible === false)) {
    publishStageSnapshot({ rightDockVisible: false });
  } else if (args.operation === 'open' || args.operation === 'focus') {
    publishStageSnapshot({
      rightDockVisible: normalizedRegion !== 'bottom-drawer',
      ...(args.panel ? { rightDockActiveTab: args.panel } : {}),
      ...(normalizedUrl ? { browserUrl: normalizedUrl } : {}),
    });
  } else if (args.operation === 'toggle_dock' && effectiveVisible === true) {
    publishStageSnapshot({ rightDockVisible: normalizedRegion !== 'bottom-drawer' });
  }

  voiceSessionStore.setLastDirectorAction({
    label:
      normalizedRegion === 'left-sidebar'
        ? 'Sidebar izq'
        : args.panel
          ? `Dock: ${args.panel}`
          : 'Dock',
    kind: 'control_dock',
    ok: true,
  });

  return {
    actionIdx,
    type: 'control_dock',
    ok: true,
    summaryEs: spoken,
    spokenSummaryEs: spoken,
    data: { ...payload, ackData: ack.data },
  };
}

let inFlightDirectorPromotion: Promise<string | null> | null = null;

function deriveDirectorSessionTitle(
  turns: ReturnType<typeof voiceSessionStore.getDirectorTurns>,
  explicitTitle?: string
): string {
  const firstUserTurn = turns.find((t) => Boolean(t.userPrompt?.trim()))?.userPrompt?.trim();
  if (explicitTitle?.trim()) return explicitTitle.trim();
  if (firstUserTurn) {
    return firstUserTurn.length > 56
      ? `${firstUserTurn.slice(0, 55).trimEnd()}…`
      : firstUserTurn;
  }
  return 'Conversación con Argos';
}

/**
 * Silently promotes an unbound Argos Director voice session into a persistent
 * Argos agent conversation in the background without stealing focus or navigating views.
 * Guarded by an in-flight singleton promise so concurrent turns never create duplicate threads.
 */
export async function promoteDirectorVoiceSessionInBackground(opts?: {
  workspaceId?: string | null;
  title?: string;
}): Promise<string | null> {
  if (inFlightDirectorPromotion) {
    return inFlightDirectorPromotion;
  }

  const run = async (): Promise<string | null> => {
    const snap = voiceSessionStore.getSnapshot();
    const currentBoundId = snap.boundThreadId?.trim() || null;
    const isUnboundOrEphemeral =
      !currentBoundId ||
      currentBoundId === ARGOS_DIRECTOR_SESSION_KEY ||
      isEphemeralDraftId(currentBoundId);

    if (!isUnboundOrEphemeral) {
      return currentBoundId;
    }
    if (!snap.directorMode || isSpecialistBoundAgent(snap.boundAgentId)) {
      return null;
    }

    const turns = voiceSessionStore.getDirectorTurns();
    const derivedTitle = deriveDirectorSessionTitle(turns, opts?.title);
    let targetThreadId: string | null = null;

    if (hasTauriRuntime()) {
      try {
        const created = await ipc.invokeCommand<{ id?: string }>('create_agent_chat', {
          agentId: ARGOS_PRIMARY_AGENT_ID,
          workspaceId: opts?.workspaceId ?? undefined,
        });
        if (!created?.id) {
          return null;
        }
        targetThreadId = created.id;
      } catch (err) {
        console.warn('[directorControls] background create_agent_chat failed:', err);
        return null;
      }

      try {
        await ipc.invokeCommand('rename_chat_thread', {
          supportedSchemaVersion: 1,
          threadId: targetThreadId,
          title: derivedTitle,
          origin: 'provisional',
        });
      } catch (err) {
        console.warn('[directorControls] background rename_chat_thread failed:', err);
      }
    } else {
      targetThreadId = `thread-argos-${Date.now()}`;
    }

    const prevKey = currentBoundId || ARGOS_DIRECTOR_SESSION_KEY;
    voiceSessionStore.rebindThread(prevKey, targetThreadId, {
      preserveDirectorMode: true,
      boundAgentId: ARGOS_PRIMARY_AGENT_ID,
      boundAgentName: 'Argos',
    });

    if (hasTauriRuntime()) {
      for (const turn of turns) {
        try {
          await syncVoiceTurnToThread({
            threadId: targetThreadId,
            voiceTurnId: turn.turnId,
            userPrompt: turn.userPrompt,
            assistantReply: turn.reply,
            source: turn.source,
            strategy: turn.strategy,
            createdAtUnixMs: turn.createdAt,
            completedAtUnixMs: turn.completedAt,
          });
        } catch (err) {
          console.warn('[directorControls] background syncVoiceTurnToThread failed:', err);
        }
      }
    }

    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('kite:threads-changed'));
    }

    return targetThreadId;
  };

  inFlightDirectorPromotion = run().finally(() => {
    inFlightDirectorPromotion = null;
  });
  return inFlightDirectorPromotion;
}

export async function materializeVoiceSessionToThread(
  opts: {
    target?: 'thread' | 'split' | 'dock';
    axis?: 'vertical' | 'horizontal';
    title?: string;
  },
  actionIdx: number = 0,
  context?: TurnContext
): Promise<ActionReceipt> {
  if (!isArgosDirectorAuthorized(context)) {
    return buildScopeRestrictedReceipt('control_thread_layout', context, actionIdx);
  }

  const snap = voiceSessionStore.getSnapshot();
  const targetSurface = opts.target || 'thread';

  if (targetSurface === 'dock') {
    const dockRes = await executeControlDockAction(
      {
        operation: 'open',
        panel: 'voice-transcript',
        region: 'right-dock',
        threadId: snap.boundThreadId ?? context?.boundThreadId,
      },
      actionIdx,
      context
    );
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('kite:open-voice-transcript', {
          detail: { threadId: snap.boundThreadId ?? null },
        })
      );
    }
    return dockRes;
  }

  const turns = voiceSessionStore.getDirectorTurns();
  let targetThreadId =
    snap.boundThreadId && !isEphemeralDraftId(snap.boundThreadId)
      ? snap.boundThreadId
      : null;

  let createdNew = false;
  if (!targetThreadId) {
    const derivedTitle = deriveDirectorSessionTitle(turns, opts.title);

    if (hasTauriRuntime()) {
      try {
        const created = await ipc.invokeCommand<{ id?: string }>('create_agent_chat', {
          agentId: ARGOS_PRIMARY_AGENT_ID,
          workspaceId: context?.workspaceId ?? undefined,
        });
        if (!created?.id) {
          const msg = 'No pude crear el hilo para mostrar la conversación de Argos.';
          return {
            actionIdx,
            type: 'control_thread_layout',
            ok: false,
            summaryEs: msg,
            spokenSummaryEs: msg,
            error: 'create_agent_chat_failed',
          };
        }
        targetThreadId = created.id;
        createdNew = true;
      } catch (err: any) {
        const msg = `No pude crear el hilo de conversación: ${err?.message || String(err)}`;
        return {
          actionIdx,
          type: 'control_thread_layout',
          ok: false,
          summaryEs: msg,
          spokenSummaryEs: msg,
          error: err?.message || 'create_agent_chat_error',
        };
      }

      try {
        await ipc.invokeCommand('rename_chat_thread', {
          supportedSchemaVersion: 1,
          threadId: targetThreadId,
          title: derivedTitle,
          origin: 'provisional',
        });
      } catch (err) {
        console.warn('[directorControls] rename_chat_thread failed:', err);
      }
    } else {
      targetThreadId = `thread-argos-${Date.now()}`;
      createdNew = true;
    }

    const prevKey = snap.boundThreadId || ARGOS_DIRECTOR_SESSION_KEY;
    voiceSessionStore.rebindThread(prevKey, targetThreadId, {
      preserveDirectorMode: true,
      boundAgentId: ARGOS_PRIMARY_AGENT_ID,
      boundAgentName: 'Argos',
    });

    if (hasTauriRuntime()) {
      for (const turn of turns) {
        try {
          await syncVoiceTurnToThread({
            threadId: targetThreadId,
            voiceTurnId: turn.turnId,
            userPrompt: turn.userPrompt,
            assistantReply: turn.reply,
            source: turn.source,
            strategy: turn.strategy,
            createdAtUnixMs: turn.createdAt,
            completedAtUnixMs: turn.completedAt,
          });
        } catch (err) {
          console.warn('[directorControls] syncVoiceTurnToThread failed:', err);
        }
      }
    }

    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('kite:threads-changed'));
    }
  }

  if (targetSurface === 'split') {
    const splitRes = await executeControlThreadLayoutAction(
      {
        operation: 'split_open',
        threadId: targetThreadId,
        axis: opts.axis || 'vertical',
      },
      actionIdx,
      context
    );
    return {
      ...splitRes,
      data: {
        ...(typeof splitRes.data === 'object' && splitRes.data ? splitRes.data : {}),
        threadId: targetThreadId,
        createdNew,
        syncedTurns: turns.length,
      },
    };
  }

  const navRes = await executeNavigateViewAction(
    {
      type: 'navigate_view',
      view: 'threads',
      threadId: targetThreadId,
    },
    actionIdx,
    context
  );

  const spoken = navRes.ok
    ? createdNew
      ? 'Pasé esta conversación de Argos a un hilo nuevo y la abrí en pantalla.'
      : 'Abrí el hilo de esta conversación en pantalla.'
    : navRes.summaryEs;

  voiceSessionStore.setLastDirectorAction({
    label: 'Hilo de Argos',
    kind: 'materialize_voice',
    ok: navRes.ok,
  });

  return {
    ...navRes,
    type: 'control_thread_layout',
    summaryEs: spoken,
    spokenSummaryEs: spoken,
    data: {
      threadId: targetThreadId,
      createdNew,
      syncedTurns: turns.length,
    },
  };
}

export async function executeControlThreadLayoutAction(
  args: ControlThreadLayoutInput,
  actionIdx: number = 0,
  context?: TurnContext
): Promise<ActionReceipt> {
  if (!isArgosDirectorAuthorized(context)) {
    return buildScopeRestrictedReceipt('control_thread_layout', context, actionIdx);
  }

  if (args.operation === 'materialize_voice') {
    return materializeVoiceSessionToThread(
      { target: args.target, axis: args.axis, title: args.title },
      actionIdx,
      context
    );
  }

  if (args.operation === 'split_new') {
    const launchRes = await executeLaunchThreadAction(
      {
        type: 'launch_thread',
        title: args.title,
        provider: args.provider,
        body: args.body,
        focusThread: false,
      },
      actionIdx,
      context
    );
    const createdId =
      typeof (launchRes.data as { threadId?: unknown } | undefined)?.threadId === 'string'
        ? ((launchRes.data as { threadId: string }).threadId)
        : undefined;
    if (!launchRes.ok || !createdId) {
      return {
        ...launchRes,
        type: 'control_thread_layout',
      };
    }
    const splitRes = await executeControlThreadLayoutAction(
      {
        operation: 'split_open',
        threadId: createdId,
        axis: args.axis || 'vertical',
      },
      actionIdx,
      context
    );
    const spoken = splitRes.ok
      ? `Creé un nuevo hilo${args.title ? ` (${args.title})` : ''} y lo abrí dividido en pantalla.`
      : splitRes.summaryEs;
    return {
      ...splitRes,
      summaryEs: spoken,
      spokenSummaryEs: spoken,
      data: {
        ...(typeof splitRes.data === 'object' && splitRes.data ? splitRes.data : {}),
        createdThreadId: createdId,
        launchData: launchRes.data,
      },
    };
  }

  const normalizedOperation =
    args.operation === 'remove_thread' ? 'remove_from_split' : args.operation;

  if (normalizedOperation === 'keep_only') {
    const resolvedIds: string[] = [];
    for (const rawId of args.threadIds || []) {
      const clean = rawId.trim();
      if (clean && !resolvedIds.includes(clean)) {
        resolvedIds.push(clean);
      }
    }
    for (const q of args.queries || []) {
      const openMatch = resolveOpenSplitThreadByQuery(q, context);
      if (openMatch.thread) {
        if (!resolvedIds.includes(openMatch.thread.id)) {
          resolvedIds.push(openMatch.thread.id);
        }
        continue;
      }
      const wsMatch = await resolveThreadTargetByQuery(q, context);
      if (wsMatch.thread && !resolvedIds.includes(wsMatch.thread.id)) {
        resolvedIds.push(wsMatch.thread.id);
      }
    }
    if (resolvedIds.length === 0) {
      const msg = 'Necesito saber qué hilos querés conservar abiertos en el split.';
      return {
        actionIdx,
        type: 'control_thread_layout',
        ok: false,
        summaryEs: msg,
        spokenSummaryEs: msg,
        error: 'missing_thread_id',
      };
    }
    const ack = await sendUiRequest(
      'control-thread-layout',
      {
        operation: 'keep_only',
        threadIds: resolvedIds,
      },
      { timeoutMs: 2500 }
    );
    if (!ack.ok) {
      const msg = `No pude dejar solo esos hilos en pantalla: ${ack.reason || 'sin respuesta de UI'}.`;
      return {
        actionIdx,
        type: 'control_thread_layout',
        ok: false,
        summaryEs: msg,
        spokenSummaryEs: msg,
        error: ack.reason || 'control_thread_layout_failed',
      };
    }
    const spoken = `Dejé abiertos en pantalla dividida los ${resolvedIds.length} hilos seleccionados y cerré el resto.`;
    voiceSessionStore.setLastDirectorAction({
      label: 'Enfocar split',
      kind: 'control_thread_layout',
      ok: true,
    });
    return {
      actionIdx,
      type: 'control_thread_layout',
      ok: true,
      summaryEs: spoken,
      spokenSummaryEs: spoken,
      data: {
        operation: 'keep_only',
        threadIds: resolvedIds,
        ackData: ack.data,
      },
    };
  }

  let resolvedThreadId = args.threadId?.trim() || undefined;
  let resolvedTitle: string | undefined;

  const needsThreadTarget =
    normalizedOperation === 'open' ||
    normalizedOperation === 'split_open' ||
    normalizedOperation === 'remove_from_split';

  if (needsThreadTarget && !resolvedThreadId && args.query?.trim()) {
    const resolved =
      normalizedOperation === 'remove_from_split'
        ? resolveOpenSplitThreadByQuery(args.query, context)
        : await resolveThreadTargetByQuery(args.query, context);
    if (resolved.thread) {
      resolvedThreadId = resolved.thread.id;
      resolvedTitle = resolved.thread.title;
    } else if (resolved.candidates && resolved.candidates.length > 1) {
      const names = resolved.candidates
        .slice(0, 3)
        .map((c) => `"${c.title}"`)
        .join(', ');
      const msg =
        normalizedOperation === 'remove_from_split'
          ? `Encontré varios paneles abiertos parecidos (${names}). ¿Cuál querés cerrar del split?`
          : `Encontré varios hilos parecidos (${names}). ¿Cuál querés que abra?`;
      return {
        actionIdx,
        type: 'control_thread_layout',
        ok: false,
        summaryEs: msg,
        spokenSummaryEs: msg,
        error: 'ambiguous_thread_target',
        errorCode: 'ambiguous_thread_target',
        data: { candidates: resolved.candidates.slice(0, 3) },
      };
    } else if (normalizedOperation === 'remove_from_split') {
      const msg = `No encontré "${args.query}" entre los paneles divididos abiertos actualmente.`;
      return {
        actionIdx,
        type: 'control_thread_layout',
        ok: false,
        summaryEs: msg,
        spokenSummaryEs: msg,
        error: 'thread_not_open_in_split',
      };
    } else {
      const msg = `No encontré ningún hilo que coincida con "${args.query}".`;
      return {
        actionIdx,
        type: 'control_thread_layout',
        ok: false,
        summaryEs: msg,
        spokenSummaryEs: msg,
        error: 'thread_not_found',
      };
    }
  }

  if (needsThreadTarget && !resolvedThreadId) {
    const msg = 'Necesito saber qué hilo querés abrir o mostrar en pantalla.';
    return {
      actionIdx,
      type: 'control_thread_layout',
      ok: false,
      summaryEs: msg,
      spokenSummaryEs: msg,
      error: 'missing_thread_id',
    };
  }

  const ack = await sendUiRequest(
    'control-thread-layout',
    {
      operation: normalizedOperation,
      ...(resolvedThreadId ? { threadId: resolvedThreadId } : {}),
      ...(args.axis ? { axis: args.axis } : {}),
    },
    { timeoutMs: 2500 }
  );

  if (!ack.ok) {
    const msg = `No pude ajustar el layout de hilos: ${ack.reason || 'sin respuesta de UI'}.`;
    return {
      actionIdx,
      type: 'control_thread_layout',
      ok: false,
      summaryEs: msg,
      spokenSummaryEs: msg,
      error: ack.reason || 'control_thread_layout_failed',
    };
  }

  const threadLabel = resolvedTitle ? `"${resolvedTitle}"` : 'el hilo';
  const summaryByOp: Record<string, string> = {
    open: `Abrí ${threadLabel} en la vista de hilos.`,
    split_open: `Mostré ${threadLabel} en panel dividido.`,
    split_picker: 'Abrí un nuevo espacio dividido en la vista de hilos.',
    equalize: 'Igualé el tamaño de los paneles de hilos.',
    close_split: 'Cerré el panel dividido enfocado.',
    remove_from_split: `Cerré el panel de ${threadLabel}.`,
  };
  const spoken = summaryByOp[normalizedOperation] || 'Actualicé la disposición de hilos.';

  voiceSessionStore.setLastDirectorAction({
    label: normalizedOperation === 'split_open' ? 'Split hilo' : 'Layout hilos',
    kind: 'control_thread_layout',
    ok: true,
  });

  return {
    actionIdx,
    type: 'control_thread_layout',
    ok: true,
    summaryEs: spoken,
    spokenSummaryEs: spoken,
    data: {
      operation: normalizedOperation,
      ...(resolvedThreadId ? { threadId: resolvedThreadId } : {}),
      ...(args.axis ? { axis: args.axis } : {}),
      ackData: ack.data,
    },
  };
}
