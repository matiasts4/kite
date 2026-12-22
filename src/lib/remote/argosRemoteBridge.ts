import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { applyAppLocaleFromRemote, isAppLocale } from '../i18n/core';
import { isTauriEnvironment } from '../ipc/core';
import { writeStoredPackPixelPreset } from '../pack/packPixelPack';
import { writeStoredPixelFxBudget } from '../pixelfx/pixelFxPrefs';
import {
  applyThemeCustomizationsToDocument,
  readThemeCustomizations,
  sanitizeThemeCustomizations,
  writeThemeCustomizations,
} from '../themeCustomizations';
import {
  publishRemoteProactiveEvent,
  replyRemoteArgosTurn,
  replyRemoteProactiveResolve,
  type RemoteArgosTurnReplyPayload,
} from '../ipc/remote';
import type { ActionReceipt, ResolveProactiveItemAction } from '../operator/contract';
import type {
  OperatorTurnResult,
  RunOperatorTurnOptions,
} from '../operator/index';
import type { ProviderMessage } from '../operator/providers/types';
import {
  voiceSessionStore,
  type DraftTaskProposal,
  type VoiceSessionState,
  type VoiceTurnRecord,
} from '../operator/voice/voiceSessionStore';

export const REMOTE_ARGOS_TURN_REQUEST_EVENT = 'remote:argos-turn-request';
export const REMOTE_LOCALE_CHANGED_EVENT = 'remote:locale-changed';
export const REMOTE_APPEARANCE_CHANGED_EVENT = 'remote:appearance-changed';
export const REMOTE_PROACTIVE_RESOLVE_REQUEST_EVENT = 'remote:proactive-resolve-request';
export const DEFAULT_ARGOS_BRIDGE_TIMEOUT_MS = 42_000;

export interface ArgosRemoteTurnRequestEvent {
  requestId: string;
  turnId?: string;
  transcript?: string;
  workspaceId?: string | null;
  agentId?: string | null;
  threadId?: string | null;
  history?: ProviderMessage[];
  mode?: string;
  language?: string;
  requestTts?: boolean;
  sttMs?: number;
  timeoutMs?: number;
}

export type VoiceSnapshotWithProposal = VoiceSessionState & {
  activeProposal?: DraftTaskProposal | null;
};

export interface ArgosRemoteTurnTelemetry {
  sttMs?: number;
  argosMs?: number;
  totalMs?: number;
  errorCode?: string;
  retryable?: boolean;
  fallbackUsed?: boolean;
}

export type ArgosRemoteTurnReplyPayload = RemoteArgosTurnReplyPayload & ArgosRemoteTurnTelemetry;

export interface ArgosRemoteBridgeDeps {
  runOperatorTurn?: (
    input: string,
    options?: RunOperatorTurnOptions
  ) => Promise<OperatorTurnResult>;
  getSnapshot?: () => VoiceSnapshotWithProposal;
  getDraftProposal?: (scopeKey?: string | null) => DraftTaskProposal | null;
  replyRemoteArgosTurn?: (
    requestId: string,
    payload: ArgosRemoteTurnReplyPayload
  ) => Promise<void>;
  executeResolveProactiveAction?: (
    action: ResolveProactiveItemAction,
    actionIdx?: number
  ) => Promise<ActionReceipt>;
  replyRemoteProactiveResolve?: (
    requestId: string,
    payload: Record<string, unknown>
  ) => Promise<boolean>;
  publishRemoteProactiveEvent?: (payload: Record<string, unknown>) => Promise<boolean>;
  subscribeVoiceStore?: (listener: () => void) => () => void;
  getThreadVoiceTurns?: (threadId: string) => VoiceTurnRecord[];
  timeoutMs?: number;
  now?: () => number;
}

export interface RemoteLocaleChangedEvent {
  locale?: unknown;
}

export interface RemoteAppearanceChangedEvent {
  appearanceMode?: unknown;
  darkThemeId?: unknown;
  lightThemeId?: unknown;
  wallpaperId?: unknown;
  translucentGlass?: unknown;
  pixelPreset?: unknown;
  pixelFxBudget?: unknown;
}

export interface RemoteProactiveResolveRequestEvent {
  requestId: string;
  action?: ResolveProactiveItemAction & { operation?: string };
}

class ArgosBridgeError extends Error {
  readonly code: string;
  readonly retryable: boolean;

  constructor(code: string, message: string, retryable: boolean) {
    super(message);
    this.name = 'ArgosBridgeError';
    this.code = code;
    this.retryable = retryable;
  }
}

export function classifyArgosBridgeError(err: unknown): {
  message: string;
  errorCode: string;
  retryable: boolean;
} {
  if (err instanceof ArgosBridgeError) {
    return {
      message: err.message,
      errorCode: err.code,
      retryable: err.retryable,
    };
  }
  const message =
    err instanceof Error ? err.message : String(err || 'Error inesperado en Argos remoto.');
  const lower = message.toLowerCase();
  if (
    /timeout|timed out|etimedout|network|econnreset|econnrefused|fetch failed|503|429|rate.?limit|cuota|quota|temporar|unavailable/.test(
      lower
    )
  ) {
    return {
      message,
      errorCode: 'argos_transient_error',
      retryable: true,
    };
  }
  return {
    message,
    errorCode: 'argos_failed',
    retryable: false,
  };
}

function normalizeMs(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0
    ? Math.round(value)
    : undefined;
}

async function runWithTimeout<T>(promise: Promise<T>, timeoutMs: number): Promise<T> {
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0) {
    return promise;
  }
  let timerId: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timerId = setTimeout(() => {
          reject(
            new ArgosBridgeError(
              'argos_timeout',
              `Desktop Argos bridge timed out after ${Math.round(timeoutMs)}ms.`,
              true
            )
          );
        }, timeoutMs);
      }),
    ]);
  } finally {
    if (timerId !== undefined) {
      clearTimeout(timerId);
    }
  }
}

/**
 * Processes one `remote:argos-turn-request` event via the local Argos operator pipeline
 * and always dispatches a reply back to Rust so the mobile client never hangs on timeout.
 */
export async function handleArgosRemoteTurnRequest(
  payload: ArgosRemoteTurnRequestEvent,
  deps: ArgosRemoteBridgeDeps = {}
): Promise<ArgosRemoteTurnReplyPayload | null> {
  const requestId = typeof payload?.requestId === 'string' ? payload.requestId.trim() : '';
  if (!requestId) {
    console.warn('[ArgosRemoteBridge] Received remote:argos-turn-request without requestId.');
    return null;
  }

  const now = deps.now ?? (() => Date.now());
  const bridgeStartedAt = now();
  const sttMs = normalizeMs(payload.sttMs);
  const sendReply = deps.replyRemoteArgosTurn ?? replyRemoteArgosTurn;
  const timeoutMs =
    normalizeMs(payload.timeoutMs) ?? normalizeMs(deps.timeoutMs) ?? DEFAULT_ARGOS_BRIDGE_TIMEOUT_MS;

  const transcript = typeof payload.transcript === 'string' ? payload.transcript.trim() : '';
  let argosMs: number | undefined;

  try {
    if (!transcript) {
      throw new ArgosBridgeError(
        'empty_transcript',
        'El turno remoto de Argos no recibió una transcripción válida.',
        false
      );
    }

    const executeTurn =
      deps.runOperatorTurn ?? (await import('../operator/index')).runOperatorTurn;

    const getSnapshot =
      deps.getSnapshot ?? (() => voiceSessionStore.getSnapshot() as VoiceSnapshotWithProposal);
    const getDraftProposal =
      deps.getDraftProposal ??
      ((scopeKey?: string | null) => voiceSessionStore.getDraftProposal(scopeKey));

    const explicitThreadId =
      typeof payload.threadId === 'string' && payload.threadId.trim()
        ? payload.threadId.trim()
        : undefined;
    const explicitAgentId =
      typeof payload.agentId === 'string' && payload.agentId.trim()
        ? payload.agentId.trim()
        : undefined;
    const targetContext =
      explicitThreadId || explicitAgentId
        ? {
            ...(explicitThreadId ? { boundThreadId: explicitThreadId } : {}),
            ...(explicitAgentId ? { boundAgentId: explicitAgentId } : {}),
          }
        : undefined;

    const argosStartedAt = now();
    let turnResult: OperatorTurnResult;
    try {
      turnResult = await runWithTimeout(
        executeTurn(transcript, {
          source: 'voz',
          ttsEnabled: false,
          workspaceId: payload.workspaceId ?? undefined,
          history: payload.history,
          turnId: payload.turnId,
          mode: payload.mode ?? (payload.language ? `remote:${payload.language}` : undefined),
          ...(targetContext ? { context: targetContext } : {}),
        }),
        timeoutMs
      );
    } finally {
      argosMs = Math.max(0, Math.round(now() - argosStartedAt));
    }

    const snapshot = getSnapshot();
    const proposal =
      snapshot.activeProposal ??
      snapshot.draftProposal ??
      getDraftProposal(payload.workspaceId ?? null) ??
      null;

    const totalMs = Math.max(0, Math.round(now() - bridgeStartedAt));
    const fallbackUsed = Boolean(turnResult.fallbackReason?.trim());

    const response: ArgosRemoteTurnReplyPayload = {
      ok: true,
      turnId: turnResult.turnId,
      transcript,
      reply: turnResult.reply,
      receipts: turnResult.receipts,
      proposal,
      strategy: turnResult.strategy,
      durationMs: turnResult.durationMs,
      overallSuccess: turnResult.overallSuccess,
      providerId: turnResult.providerId,
      model: turnResult.model,
      ...(sttMs !== undefined ? { sttMs } : {}),
      argosMs,
      totalMs,
      ...(fallbackUsed ? { fallbackUsed } : {}),
    };

    await sendReply(requestId, response);
    return response;
  } catch (err) {
    const classified = classifyArgosBridgeError(err);
    const totalMs = Math.max(0, Math.round(now() - bridgeStartedAt));
    console.warn('[ArgosRemoteBridge] Failed to process remote Argos turn:', err);

    const errorResponse: ArgosRemoteTurnReplyPayload = {
      ok: false,
      error: classified.message,
      errorCode: classified.errorCode,
      retryable: classified.retryable,
      turnId: payload.turnId,
      transcript,
      receipts: [],
      proposal: null,
      ...(sttMs !== undefined ? { sttMs } : {}),
      ...(argosMs !== undefined ? { argosMs } : {}),
      totalMs,
    };

    try {
      await sendReply(requestId, errorResponse);
    } catch (replyErr) {
      console.warn('[ArgosRemoteBridge] Failed to deliver error reply for request:', requestId, replyErr);
    }

    return errorResponse;
  }
}

/**
 * Applies a locale pushed from mobile (`remote:locale-changed`) without echoing back to Rust.
 */
export function handleRemoteLocaleChangedEvent(payload: RemoteLocaleChangedEvent): void {
  if (isAppLocale(payload?.locale)) {
    applyAppLocaleFromRemote(payload.locale);
  }
}

/**
 * Applies appearance preferences pushed from mobile (`remote:appearance-changed`)
 * locally on Desktop without echoing `save_theme_preferences` back to Rust.
 */
export function handleRemoteAppearanceChangedEvent(payload: RemoteAppearanceChangedEvent): void {
  if (!payload || typeof payload !== 'object') return;
  const current = readThemeCustomizations();
  const nextRaw = {
    ...current,
    ...(payload.appearanceMode === 'dark' ||
    payload.appearanceMode === 'light' ||
    payload.appearanceMode === 'system'
      ? { appearanceMode: payload.appearanceMode }
      : {}),
    ...(typeof payload.darkThemeId === 'string' && payload.darkThemeId.trim()
      ? { darkThemeId: payload.darkThemeId.trim() }
      : {}),
    ...(typeof payload.lightThemeId === 'string' && payload.lightThemeId.trim()
      ? { lightThemeId: payload.lightThemeId.trim() }
      : {}),
    backdrop: {
      ...current.backdrop,
      ...(typeof payload.wallpaperId === 'string' && payload.wallpaperId.trim()
        ? { preset: payload.wallpaperId.trim() }
        : {}),
    },
    surface: {
      ...current.surface,
      ...(typeof payload.translucentGlass === 'boolean'
        ? { translucent: payload.translucentGlass }
        : {}),
    },
  };
  const sanitized = sanitizeThemeCustomizations(nextRaw);
  writeThemeCustomizations(sanitized);
  const applied = applyThemeCustomizationsToDocument(sanitized);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent('kite:theme-changed', {
        detail: {
          theme: applied.resolvedMode,
          palette: applied.activePalette,
          appearanceMode: sanitized.appearanceMode,
          customizations: sanitized,
          source: 'remote',
        },
      })
    );
  }
  if (typeof payload.pixelPreset === 'string' && payload.pixelPreset.trim()) {
    writeStoredPackPixelPreset(payload.pixelPreset.trim());
  }
  if (typeof payload.pixelFxBudget === 'string' && payload.pixelFxBudget.trim()) {
    writeStoredPixelFxBudget(payload.pixelFxBudget.trim());
  }
}

/**
 * Processes one `remote:proactive-resolve-request` event via `executeResolveProactiveAction`
 * and sends the receipt back to Rust.
 */
export async function handleRemoteProactiveResolveRequest(
  payload: RemoteProactiveResolveRequestEvent,
  deps: ArgosRemoteBridgeDeps = {}
): Promise<Record<string, unknown> | null> {
  const requestId = typeof payload?.requestId === 'string' ? payload.requestId.trim() : '';
  if (!requestId) {
    console.warn('[ArgosRemoteBridge] Received remote:proactive-resolve-request without requestId.');
    return null;
  }

  const sendReply = deps.replyRemoteProactiveResolve ?? replyRemoteProactiveResolve;
  const action = payload?.action;
  if (!action || typeof action !== 'object') {
    const errPayload = {
      ok: false,
      error: 'Proactive resolve action payload is required.',
      errorCode: 'invalid_params',
    };
    await sendReply(requestId, errPayload).catch((err) => {
      console.warn('[ArgosRemoteBridge] Failed to reply proactive resolve error:', err);
    });
    return errPayload;
  }

  if ((action as { operation?: string }).operation === 'accept_campaign_slice') {
    const errPayload = {
      ok: false,
      error: 'accept_campaign_slice is not permitted via remote proactive resolve.',
      errorCode: 'forbidden_operation',
    };
    await sendReply(requestId, errPayload).catch((err) => {
      console.warn('[ArgosRemoteBridge] Failed to reply proactive resolve forbidden error:', err);
    });
    return errPayload;
  }

  try {
    const executeResolve =
      deps.executeResolveProactiveAction ??
      (await import('../operator/executor/actions/resolveProactive'))
        .executeResolveProactiveAction;
    const receipt = await executeResolve(
      { ...action, type: 'resolve_proactive_item' },
      0
    );
    const response: Record<string, unknown> = {
      ok: receipt.ok,
      receipt,
      ...(receipt.ok
        ? {}
        : {
            error: receipt.summaryEs,
            errorCode: receipt.errorCode ?? 'proactive_resolve_failed',
          }),
    };
    await sendReply(requestId, response);
    return response;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err || 'Proactive resolve failed.');
    const errPayload = {
      ok: false,
      error: message,
      errorCode: 'proactive_resolve_failed',
    };
    await sendReply(requestId, errPayload).catch((replyErr) => {
      console.warn('[ArgosRemoteBridge] Failed to send proactive resolve error reply:', replyErr);
    });
    return errPayload;
  }
}

/**
 * Subscribes to `remote:argos-turn-request`, `remote:locale-changed`, `remote:proactive-resolve-request`
 * Tauri backend events and bridges proactive voice reports, returning an unsubscribe cleanup.
 */
export function initArgosRemoteBridge(deps: ArgosRemoteBridgeDeps = {}): () => void {
  if (!isTauriEnvironment()) {
    return () => {};
  }

  let disposed = false;
  const unlisteners: UnlistenFn[] = [];
  const inFlightRequests = new Set<string>();
  const forwardedProactiveTurns = new Set<string>();

  const attachListener = <T>(eventName: string, handler: (payload: T) => void): void => {
    void listen<T>(eventName, (event) => {
      if (disposed || !event?.payload) return;
      handler(event.payload);
    })
      .then((fn) => {
        if (disposed) {
          fn();
        } else {
          unlisteners.push(fn);
        }
      })
      .catch((err) => {
        console.warn(`[ArgosRemoteBridge] Failed to attach ${eventName} listener:`, err);
      });
  };

  attachListener<ArgosRemoteTurnRequestEvent>(REMOTE_ARGOS_TURN_REQUEST_EVENT, (payload) => {
    const requestId =
      typeof payload.requestId === 'string' ? payload.requestId.trim() : '';
    if (requestId && inFlightRequests.has(requestId)) {
      return;
    }
    if (requestId) {
      inFlightRequests.add(requestId);
    }
    void handleArgosRemoteTurnRequest(payload, deps).finally(() => {
      if (requestId) {
        inFlightRequests.delete(requestId);
      }
    });
  });

  attachListener<RemoteLocaleChangedEvent>(REMOTE_LOCALE_CHANGED_EVENT, (payload) => {
    handleRemoteLocaleChangedEvent(payload);
  });

  attachListener<RemoteAppearanceChangedEvent>(REMOTE_APPEARANCE_CHANGED_EVENT, (payload) => {
    handleRemoteAppearanceChangedEvent(payload);
  });

  attachListener<RemoteProactiveResolveRequestEvent>(
    REMOTE_PROACTIVE_RESOLVE_REQUEST_EVENT,
    (payload) => {
      const requestId =
        typeof payload.requestId === 'string' ? payload.requestId.trim() : '';
      if (requestId && inFlightRequests.has(requestId)) {
        return;
      }
      if (requestId) {
        inFlightRequests.add(requestId);
      }
      void handleRemoteProactiveResolveRequest(payload, deps).finally(() => {
        if (requestId) {
          inFlightRequests.delete(requestId);
        }
      });
    }
  );

  const getSnapshot =
    deps.getSnapshot ?? (() => voiceSessionStore.getSnapshot() as VoiceSnapshotWithProposal);
  const getTurns =
    deps.getThreadVoiceTurns ?? ((tid: string) => voiceSessionStore.getThreadVoiceTurns(tid));
  const publishProactive = deps.publishRemoteProactiveEvent ?? publishRemoteProactiveEvent;
  const subscribeStore = deps.subscribeVoiceStore ?? voiceSessionStore.subscribe;

  const unsubStore = subscribeStore(() => {
    if (disposed) return;
    const snap = getSnapshot();
    const threadId = snap.boundThreadId;
    if (!threadId) return;
    const turns = getTurns(threadId);
    for (const turn of turns) {
      if (!turn.isProactiveReport || !turn.turnId) continue;
      if (forwardedProactiveTurns.has(turn.turnId)) continue;
      if (forwardedProactiveTurns.size >= 200) {
        forwardedProactiveTurns.clear();
      }
      forwardedProactiveTurns.add(turn.turnId);
      void publishProactive({
        turnId: turn.turnId,
        threadId,
        reply: turn.reply ?? '',
        receipts: turn.receipts ?? [],
        strategy: turn.strategy,
        overallSuccess: turn.overallSuccess,
        createdAt: turn.createdAt,
        completedAt: turn.completedAt,
      }).catch((err) => {
        console.warn('[ArgosRemoteBridge] Failed to publish proactive voice event:', err);
      });
    }
  });

  return () => {
    disposed = true;
    inFlightRequests.clear();
    forwardedProactiveTurns.clear();
    unsubStore();
    while (unlisteners.length > 0) {
      const fn = unlisteners.pop();
      if (fn) fn();
    }
  };
}
