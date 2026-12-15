import { invokeCommand, loadChatThread } from '../../../ipc';
import type { SubagentSettings } from '../../../ipc/chat';
import { ctxClient } from '../../context/ctxClient';
import {
  DEFAULT_HYDRATE_MAX_TURNS,
  DEFAULT_HYDRATE_MAX_TURN_CHARS,
  inspectThreadRecentContext,
  isDeicticThreadAlias,
  resolveActiveScreenThreadId,
} from '../../context/threadContextHydrator';
import type {
  ActionReceipt,
  ConfiguredTierModel,
  ThreadRecentContextSnapshot,
  TurnContext,
} from '../../contract';
import { trackDelegatedThread } from '../../delegatedThreadWatcher';
import { voiceSessionStore } from '../../voice/voiceSessionStore';
import { createDispatchRequestId } from './dispatchId';
import { formatDelegatedTask } from './oddBrief';
import { resolveTargetWorkspace } from './resolveWorkspace';

export interface LaunchThreadActionPayload {
  type: 'launch_thread';
  threadId?: string;
  provider?: string;
  model?: string;
  effort?: string;
  tier?: 'orchestrator' | 'worker';
  handoffKey?: string;
  workspaceId?: string;
  workspaceQuery?: string;
  title?: string;
  body?: string;
  oddMode?: boolean;
  focusThread?: boolean;
}

const MAX_PROVISIONAL_TITLE_CHARS = 60;

/**
 * Derives a concise provisional thread title from the first clean prompt line
 * so Argos-launched threads never remain stuck as "New Chat" when no title is given.
 */
export function deriveProvisionalThreadTitle(body?: string): string | undefined {
  const raw = body?.trim();
  if (!raw) return undefined;

  const firstLine = raw
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*(?:[#>*\-•+]|\d+[.)])\s*/, '').trim())
    .find(Boolean);
  if (!firstLine) return undefined;

  const normalized = firstLine.replace(/\s+/g, ' ').trim();
  if (normalized.length <= MAX_PROVISIONAL_TITLE_CHARS) {
    return normalized;
  }

  const slice = normalized.slice(0, MAX_PROVISIONAL_TITLE_CHARS);
  const lastSpace = slice.lastIndexOf(' ');
  const clipped = lastSpace > 24 ? slice.slice(0, lastSpace).trimEnd() : slice.trimEnd();
  return `${clipped}…`;
}

function normalizeProvider(raw?: string): string | undefined {
  if (!raw) return undefined;
  const lower = raw.trim().toLowerCase();
  if (!lower || lower === 'powershell') return undefined;
  if (lower === 'open-code') return 'opencode';
  return lower;
}

export async function executeLaunchThreadAction(
  action: LaunchThreadActionPayload,
  actionIdx: number,
  context?: TurnContext
): Promise<ActionReceipt> {
  let targetThreadId = action.threadId?.trim() || undefined;
  let provider = normalizeProvider(action.provider);
  let model = action.model?.trim() || undefined;
  let effort = action.effort?.trim() || undefined;
  let createdNewThread = false;

  if (targetThreadId && isDeicticThreadAlias(targetThreadId)) {
    const resolvedActive =
      resolveActiveScreenThreadId(context?.boundThreadId, context?.stage)?.threadId ||
      context?.activeThreads?.[0]?.id;
    if (!resolvedActive) {
      const msg = 'No hay ningún hilo activo abierto en este momento para enviarle la instrucción.';
      return {
        actionIdx,
        type: 'launch_thread',
        ok: false,
        summaryEs: msg,
        spokenSummaryEs: 'No veo ningún hilo activo abierto ahora mismo; decime a cuál querés que le escriba.',
        error: 'no_active_thread',
      };
    }
    targetThreadId = resolvedActive;
  }

  const targetWs = await resolveTargetWorkspace(action, context);
  if (!targetWs.ok) {
    return {
      actionIdx,
      type: 'launch_thread',
      ok: false,
      summaryEs: targetWs.summaryEs,
      spokenSummaryEs: targetWs.summaryEs,
      error: targetWs.error,
      data: { availableWorkspaces: targetWs.availableWorkspaces },
    };
  }
  const targetWorkspaceId = targetWs.workspaceId;

  // Infer provider from body if not explicitly set
  if (!provider && action.body) {
    const lowerBody = action.body.toLowerCase();
    if (lowerBody.includes('grok')) provider = 'grok';
    else if (lowerBody.includes('claude')) provider = 'claude';
    else if (lowerBody.includes('codex')) provider = 'codex';
    else if (lowerBody.includes('antigravity') || lowerBody.includes('agy')) provider = 'antigravity';
    else if (lowerBody.includes('opencode')) provider = 'opencode';
  }

  // If no threadId was given, create a general chat thread (resolving configured orchestrator tier cleanly)
  if (!targetThreadId) {
    let resolvedOrchestrator: ConfiguredTierModel | null | undefined = targetWs.isCrossProject
      ? undefined
      : context?.configuredOrchestrator;
    const hasTauriBridge =
      typeof window !== 'undefined' && Boolean((window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__);
    if (resolvedOrchestrator === undefined && (!provider || !model) && hasTauriBridge) {
      try {
        const snap = await invokeCommand<{ settings?: SubagentSettings }>('get_subagent_settings', {
          workspaceId: targetWorkspaceId ?? null,
        });
        resolvedOrchestrator = snap?.settings?.defaultOrchestrator ?? null;
      } catch (err) {
        console.warn('[launchThread] Could not read subagent settings:', err);
      }
    }

    if (resolvedOrchestrator && (action.tier === 'orchestrator' || action.oddMode !== false || !provider)) {
      const orchProvider = normalizeProvider(resolvedOrchestrator.provider);
      if (!provider && orchProvider) {
        provider = orchProvider;
      }
      if (!model && orchProvider && provider === orchProvider) {
        model = resolvedOrchestrator.model;
        if (!effort && resolvedOrchestrator.effort) {
          effort = resolvedOrchestrator.effort;
        }
      }
    }

    try {
      const createPayload: Record<string, unknown> = {
        workspaceId: targetWorkspaceId,
      };
      if (provider) {
        createPayload.provider = provider;
      }
      if (model) {
        createPayload.model = model;
      }
      if (effort) {
        createPayload.effort = effort;
      }
      const created = await invokeCommand<{ id?: string }>('create_general_chat', createPayload);
      if (!created || !created.id) {
        return {
          actionIdx,
          type: 'launch_thread',
          ok: false,
          summaryEs: 'No pude abrir el hilo: respuesta inválida al crear chat.',
          error: 'create_failed',
        };
      }
      targetThreadId = created.id;
      createdNewThread = true;
    } catch (err: any) {
      return {
        actionIdx,
        type: 'launch_thread',
        ok: false,
        summaryEs: `No pude abrir el hilo: ${err?.message || String(err)}`,
        error: err?.message || String(err),
      };
    }
  }

  // Resolve an explicit or derived title so new Argos-launched threads never remain "New Chat"
  const explicitTitle = action.title?.trim() || undefined;
  const cleanTitle =
    explicitTitle ?? (createdNewThread ? deriveProvisionalThreadTitle(action.body) : undefined);
  if (createdNewThread && cleanTitle) {
    try {
      await invokeCommand('rename_chat_thread', {
        supportedSchemaVersion: 1,
        threadId: targetThreadId,
        title: cleanTitle,
        origin: 'provisional',
      });
    } catch (err) {
      // Non-fatal: thread is already created and usable.
      console.warn('[launchThread] Provisional rename failed:', err);
    }
  }

  // If sending to an already-existing thread, ensure its recent turns and prior state are inspected
  // (reusing pre-hydrated context when available) and capture its latest assistant item ID before dispatch
  // so the voice return watcher only summarizes the newly produced reply.
  let baselineAssistantItemId: string | null = null;
  let preInspectionSnap: ThreadRecentContextSnapshot | null = null;
  if (!createdNewThread && action.body && targetThreadId) {
    preInspectionSnap =
      context?.inspectedThreads?.[targetThreadId] ??
      (context?.activeThreadContext?.threadId === targetThreadId
        ? context.activeThreadContext
        : null);

    if (!preInspectionSnap) {
      try {
        preInspectionSnap = await inspectThreadRecentContext(targetThreadId, {
          source: 'pre_injection',
          maxTurns: DEFAULT_HYDRATE_MAX_TURNS,
          maxTurnChars: DEFAULT_HYDRATE_MAX_TURN_CHARS,
          includeTools: true,
          includeSubagents: true,
        });
      } catch {
        preInspectionSnap = null;
      }
    }

    if (preInspectionSnap?.lastAssistantItemId) {
      baselineAssistantItemId = preInspectionSnap.lastAssistantItemId;
    } else if (!preInspectionSnap) {
      try {
        const existingDoc = await loadChatThread(targetThreadId);
        const items = Array.isArray(existingDoc?.items) ? existingDoc.items : [];
        for (let i = items.length - 1; i >= 0; i -= 1) {
          const it = items[i] as { id?: string; kind?: string; text?: string };
          if (it?.kind === 'assistant' && typeof it.text === 'string' && it.text.trim()) {
            baselineAssistantItemId = typeof it.id === 'string' ? it.id : null;
            break;
          }
        }
      } catch {
        // Non-fatal: fallback timestamp comparison still guards against stale replies.
      }
    }
  }

  // If there is a body to send, send it via dispatch_send (with optional ODD-first framing + project handoff)
  const resolvedHandoffKey =
    targetWorkspaceId
      ? action.handoffKey?.trim() || `handoff:thread:${targetThreadId}`
      : action.handoffKey?.trim() || undefined;

  const lastAssistantTurnText = preInspectionSnap
    ? [...preInspectionSnap.recentTurns]
        .reverse()
        .find((t) => t.role === 'assistant')?.text
    : undefined;

  if (resolvedHandoffKey && targetWorkspaceId) {
    const basePayload = action.body?.trim() || cleanTitle || `Thread ${targetThreadId}`;
    let handoffPayload = basePayload;
    if (!createdNewThread && preInspectionSnap) {
      const priorParts: string[] = [
        `Hilo previo: ${preInspectionSnap.title} (${preInspectionSnap.status})`,
      ];
      if (preInspectionSnap.pendingApprovalSummary) {
        priorParts.push(`Aprobación pendiente: ${preInspectionSnap.pendingApprovalSummary}`);
      }
      if (preInspectionSnap.pendingUserInputSummary) {
        priorParts.push(`Pregunta pendiente: ${preInspectionSnap.pendingUserInputSummary}`);
      }
      if (lastAssistantTurnText) {
        priorParts.push(`Última respuesta previa: ${lastAssistantTurnText.slice(0, 600)}`);
      }
      handoffPayload = `${basePayload}\n\n[Continuidad inspeccionada]\n${priorParts.join('\n')}`;
    }
    try {
      await ctxClient.sharePut(resolvedHandoffKey, handoffPayload, {
        scope: 'project',
        scopeId: targetWorkspaceId,
        agent: 'Argos',
      });
    } catch (err) {
      console.warn('[launchThread] Failed to persist project handoff context:', err);
    }
  }

  if (action.body) {
    const preparedBody = formatDelegatedTask(action.body, {
      oddMode: action.oddMode,
      targetKind: 'thread',
      handoffKey: resolvedHandoffKey,
    });
    try {
      const sendRes = await invokeCommand<{ status?: string; error?: string }>('dispatch_send', {
        id: createDispatchRequestId('send'),
        address: `thread:${targetThreadId}`,
        body: preparedBody,
        caller: 'human',
      });

      const okDispatchStatuses = new Set(['submitted', 'queued', 'settled']);
      if (sendRes?.status && !okDispatchStatuses.has(sendRes.status)) {
        const errMsg = sendRes.error || sendRes.status;
        return {
          actionIdx,
          type: 'launch_thread',
          ok: false,
          summaryEs: `No pude enviar el mensaje al hilo: ${errMsg}`,
          error: errMsg,
        };
      }
    } catch (err: any) {
      return {
        actionIdx,
        type: 'launch_thread',
        ok: false,
        summaryEs: `No pude enviar el mensaje al hilo: ${err?.message || String(err)}`,
        error: err?.message || String(err),
      };
    }
  }

  // Determine whether to preserve the live Thread Voice Mode call or switch UI focus (S10 vs S11).
  const vs = voiceSessionStore.getSnapshot();
  const inActiveThreadVoiceCall =
    ((vs.phase === 'active' || vs.phase === 'starting') && vs.activeSurface === 'thread') ||
    Boolean(context?.voiceSessionActive && context?.mode === 'thread');
  const shouldFocusThread =
    action.focusThread === true || (!inActiveThreadVoiceCall && !targetWs.isCrossProject);

  // S5 / T8: Couple Voice-launched threads back to the originating voice session so Voice Mode
  // automatically reads and summarizes their findings when they settle (never detaching).
  const parentVoiceThreadId = (context?.boundThreadId || vs.boundThreadId || '').trim() || undefined;
  const shouldCoupleToVoice = Boolean(
    action.body &&
      targetThreadId &&
      targetThreadId !== parentVoiceThreadId &&
      (inActiveThreadVoiceCall || vs.phase === 'active' || vs.phase === 'starting' || context?.voiceSessionActive)
  );
  if (shouldCoupleToVoice && targetThreadId) {
    trackDelegatedThread({
      threadId: targetThreadId,
      parentThreadId: parentVoiceThreadId,
      kind: 'thread',
      title: cleanTitle,
      provider,
      oddMode: Boolean(action.oddMode),
      task: action.body,
      workspaceId: targetWorkspaceId,
      baselineAssistantItemId,
    });
  }

  if (typeof window !== 'undefined') {
    try {
      window.dispatchEvent(new CustomEvent('kite:threads-changed'));
      if (shouldFocusThread) {
        window.dispatchEvent(
          new CustomEvent('kite:select-thread', {
            detail: { threadId: targetThreadId, mode: 'chat' },
          })
        );
      }
    } catch {}
  }

  const providerLabel = provider ? provider.charAt(0).toUpperCase() + provider.slice(1) : '';
  const titleLabel = cleanTitle ? ` «${cleanTitle}»` : '';
  const oddLabel = action.oddMode ? ' con enfoque ODD' : '';

  const summaryEs = createdNewThread
    ? providerLabel
      ? `Nuevo hilo${titleLabel} con ${providerLabel}${oddLabel} iniciado correctamente.`
      : `Nuevo hilo${titleLabel}${oddLabel} iniciado correctamente.`
    : `Mensaje enviado al hilo${titleLabel}${oddLabel}.`;

  const spokenSummaryEs =
    inActiveThreadVoiceCall && !shouldFocusThread
      ? createdNewThread
        ? `Abrí el hilo${titleLabel}${providerLabel ? ` con ${providerLabel}` : ''}${oddLabel} en segundo plano; apenas termine te hago un resumen acá.`
        : `Envié las instrucciones al hilo${oddLabel}; apenas responda te cuento el resumen.`
      : summaryEs;

  return {
    actionIdx,
    type: 'launch_thread',
    ok: true,
    summaryEs,
    spokenSummaryEs,
    data: {
      threadId: targetThreadId,
      ...(targetWorkspaceId ? { workspaceId: targetWorkspaceId } : {}),
      ...(targetWs.workspaceName ? { workspaceName: targetWs.workspaceName } : {}),
      ...(provider ? { provider } : {}),
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
      ...(action.tier ? { tier: action.tier } : {}),
      ...(resolvedHandoffKey ? { handoffKey: resolvedHandoffKey } : {}),
      ...(cleanTitle ? { title: cleanTitle } : {}),
      ...(action.oddMode ? { oddMode: true } : {}),
      ...(!createdNewThread && preInspectionSnap
        ? {
            preInspected: true,
            preInspection: {
              threadId: preInspectionSnap.threadId,
              title: preInspectionSnap.title,
              status: preInspectionSnap.status,
              needsYou: preInspectionSnap.needsYou,
              recentTurnsCount: preInspectionSnap.recentTurns.length,
              ...(lastAssistantTurnText
                ? { lastAssistantPreview: lastAssistantTurnText.slice(0, 240) }
                : {}),
            },
          }
        : {}),
      focused: shouldFocusThread,
    },
  };
}
