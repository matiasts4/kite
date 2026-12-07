import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { isTauriEnvironment } from '../ipc/core';
import {
  replyRemoteArgosTurn,
  type RemoteArgosTurnReplyPayload,
} from '../ipc/remote';
import type {
  OperatorTurnResult,
  RunOperatorTurnOptions,
} from '../operator/index';
import type { ProviderMessage } from '../operator/providers/types';
import {
  voiceSessionStore,
  type DraftTaskProposal,
  type VoiceSessionState,
} from '../operator/voice/voiceSessionStore';

export const REMOTE_ARGOS_TURN_REQUEST_EVENT = 'remote:argos-turn-request';
export const DEFAULT_ARGOS_BRIDGE_TIMEOUT_MS = 42_000;

export interface ArgosRemoteTurnRequestEvent {
  requestId: string;
  turnId?: string;
  transcript?: string;
  workspaceId?: string | null;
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
  timeoutMs?: number;
  now?: () => number;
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
 * Subscribes to `remote:argos-turn-request` Tauri backend events and returns an unsubscribe cleanup.
 */
export function initArgosRemoteBridge(deps: ArgosRemoteBridgeDeps = {}): () => void {
  if (!isTauriEnvironment()) {
    return () => {};
  }

  let disposed = false;
  let unlisten: UnlistenFn | null = null;
  const inFlightRequests = new Set<string>();

  void listen<ArgosRemoteTurnRequestEvent>(REMOTE_ARGOS_TURN_REQUEST_EVENT, (event) => {
    if (disposed || !event?.payload) return;
    const requestId =
      typeof event.payload.requestId === 'string' ? event.payload.requestId.trim() : '';
    if (requestId && inFlightRequests.has(requestId)) {
      return;
    }
    if (requestId) {
      inFlightRequests.add(requestId);
    }
    void handleArgosRemoteTurnRequest(event.payload, deps).finally(() => {
      if (requestId) {
        inFlightRequests.delete(requestId);
      }
    });
  })
    .then((fn) => {
      if (disposed) {
        fn();
      } else {
        unlisten = fn;
      }
    })
    .catch((err) => {
      console.warn('[ArgosRemoteBridge] Failed to attach remote Argos listener:', err);
    });

  return () => {
    disposed = true;
    inFlightRequests.clear();
    if (unlisten) {
      const fn = unlisten;
      unlisten = null;
      fn();
    }
  };
}
