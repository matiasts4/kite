import { invokeCommand, loadChatThread } from '../../../ipc';
import type { SubagentSettings } from '../../../ipc/chat';
import { ctxClient } from '../../context/ctxClient';
import type { ActionReceipt, ConfiguredTierModel, TurnContext } from '../../contract';
import { trackDelegatedThread } from '../../delegatedThreadWatcher';
import { voiceSessionStore } from '../../voice/voiceSessionStore';
import { createDispatchRequestId } from './dispatchId';
import { formatDelegatedTask } from './oddBrief';

export interface LaunchThreadActionPayload {
  type: 'launch_thread';
  threadId?: string;
  provider?: string;
  model?: string;
  effort?: string;
  tier?: 'orchestrator' | 'worker';
  handoffKey?: string;
  title?: string;
  body?: string;
  oddMode?: boolean;
  focusThread?: boolean;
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
  let targetThreadId = action.threadId;
  let provider = normalizeProvider(action.provider);
  let model = action.model?.trim() || undefined;
  let effort = action.effort?.trim() || undefined;
  let createdNewThread = false;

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
    let resolvedOrchestrator: ConfiguredTierModel | null | undefined = context?.configuredOrchestrator;
    const hasTauriBridge =
      typeof window !== 'undefined' && Boolean((window as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__);
    if (resolvedOrchestrator === undefined && (!provider || !model) && hasTauriBridge) {
      try {
        const snap = await invokeCommand<{ settings?: SubagentSettings }>('get_subagent_settings', {
          workspaceId: context?.workspaceId ?? null,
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
        workspaceId: context?.workspaceId,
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

  // Optionally set thread title when provided for a newly created thread
  const cleanTitle = action.title?.trim();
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

  // If sending to an already-existing thread, snapshot its latest assistant item ID before dispatch
  // so the voice return watcher only summarizes the newly produced reply.
  let baselineAssistantItemId: string | null = null;
  if (!createdNewThread && action.body && targetThreadId) {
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

  // If there is a body to send, send it via dispatch_send (with optional ODD-first framing + project handoff)
  const resolvedHandoffKey =
    action.body && context?.workspaceId
      ? action.handoffKey?.trim() ||
        (action.body.trim().length > 180 ? `brief:thread-${createDispatchRequestId('ctx')}` : undefined)
      : action.handoffKey?.trim() || undefined;

  if (action.body) {
    if (resolvedHandoffKey && context?.workspaceId) {
      try {
        await ctxClient.sharePut(resolvedHandoffKey, action.body, {
          scope: 'project',
          scopeId: context.workspaceId,
          agent: 'Argos',
        });
      } catch (err) {
        console.warn('[launchThread] Failed to persist project handoff context:', err);
      }
    }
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
        caller: 'agent',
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
  const shouldFocusThread = action.focusThread === true || !inActiveThreadVoiceCall;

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
      workspaceId: context?.workspaceId,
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
      ...(provider ? { provider } : {}),
      ...(model ? { model } : {}),
      ...(effort ? { effort } : {}),
      ...(action.tier ? { tier: action.tier } : {}),
      ...(resolvedHandoffKey ? { handoffKey: resolvedHandoffKey } : {}),
      ...(cleanTitle ? { title: cleanTitle } : {}),
      ...(action.oddMode ? { oddMode: true } : {}),
      focused: shouldFocusThread,
    },
  };
}
