// Kite Code — Operator UI Bus (Typed Request/Ack)
// Replaces loose DOM events with guaranteed acknowledgements between Operator executor and React views.

import { emitTrace } from '../trace/trace';

export type UiRequestKind =
  | 'navigate'
  | 'navigate-view'
  | 'control-dock'
  | 'control-thread-layout'
  | 'spawn-terminal'
  | 'close-terminal'
  | 'inject-prompt'
  | 'query-status';

export interface NavigateViewPayload {
  view:
    | 'threads'
    | 'code'
    | 'agents'
    | 'diffs'
    | 'tasks'
    | 'routines'
    | 'campaigns'
    | 'settings'
    | 'marketplace';
  threadId?: string;
  agentId?: string;
  agentQuery?: string;
  filePath?: string;
  taskId?: string;
}

export interface ControlDockPayload {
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

export interface ControlThreadLayoutPayload {
  operation:
    | 'open'
    | 'split_open'
    | 'split_picker'
    | 'equalize'
    | 'close_split'
    | 'remove_from_split'
    | 'keep_only';
  threadId?: string;
  threadIds?: string[];
  axis?: 'vertical' | 'horizontal';
}

export interface UiBusRequestPayload {
  reqId: string;
  kind: UiRequestKind;
  turnId?: string;
  payload: Record<string, unknown>;
}

export interface UiBusAckPayload {
  reqId: string;
  ok: boolean;
  sessionId?: string;
  reason?: string;
  data?: unknown;
}

export interface UiRequestOptions {
  timeoutMs?: number;
  turnId?: string;
}

const DEFAULT_TIMEOUT_MS = 4000;

/**
 * Sends a typed request to the UI components (App or CodeWorkspace) and awaits a guaranteed ACK.
 */
export function sendUiRequest<T = unknown>(
  kind: UiRequestKind,
  payload: Record<string, unknown> = {},
  options: UiRequestOptions = {}
): Promise<UiBusAckPayload & { data?: T }> {
  if (typeof window === 'undefined') {
    return Promise.resolve({
      reqId: 'ssr',
      ok: false,
      reason: 'sin-entorno-dom',
    });
  }

  const reqId = `req-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const turnId = options.turnId || `turn-${Date.now()}`;
  const startMs = Date.now();

  emitTrace({
    turnId,
    ev: 'ui.request',
    reqId,
    kind,
    payload,
  });

  return new Promise((resolve) => {
    let timer: number | null = null;

    const onAck = (event: Event) => {
      const custom = event as CustomEvent<UiBusAckPayload>;
      if (!custom.detail || custom.detail.reqId !== reqId) return;

      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
      window.removeEventListener('kite:op-ack', onAck);

      const elapsedMs = Date.now() - startMs;
      emitTrace({
        turnId,
        ev: 'ui.ack',
        reqId,
        ok: custom.detail.ok,
        sessionId: custom.detail.sessionId,
        reason: custom.detail.reason,
        ms: elapsedMs,
      });

      resolve(custom.detail as UiBusAckPayload & { data?: T });
    };

    window.addEventListener('kite:op-ack', onAck);

    timer = window.setTimeout(() => {
      window.removeEventListener('kite:op-ack', onAck);
      const elapsedMs = Date.now() - startMs;
      const failAck: UiBusAckPayload = {
        reqId,
        ok: false,
        reason: 'sin-receptor (timeout agotado)',
      };

      emitTrace({
        turnId,
        ev: 'ui.ack',
        reqId,
        ok: false,
        reason: failAck.reason,
        ms: elapsedMs,
      });

      resolve(failAck as any);
    }, timeoutMs);

    window.dispatchEvent(
      new CustomEvent<UiBusRequestPayload>('kite:op-request', {
        detail: {
          reqId,
          kind,
          turnId,
          payload,
        },
      })
    );
  });
}

/**
 * Responds to a received UI request with an ACK.
 */
export function sendUiAck(ack: UiBusAckPayload): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(
    new CustomEvent<UiBusAckPayload>('kite:op-ack', {
      detail: ack,
    })
  );
}

/**
 * Waits until CodeWorkspace broadcasts that it is mounted and ready to receive spawn requests.
 */
export function waitForCodeWorkspaceReady(timeoutMs: number = 3000): Promise<boolean> {
  if (typeof window === 'undefined') return Promise.resolve(false);

  const w = window as unknown as {
    __kiteCodeWorkspaceMounted?: boolean;
    __kiteHasActiveWorkspace?: boolean;
  };
  if (w.__kiteHasActiveWorkspace === false) {
    return Promise.resolve(false);
  }
  // If already signaled ready on window global
  if (w.__kiteCodeWorkspaceMounted) {
    return Promise.resolve(true);
  }

  return new Promise((resolve) => {
    let timer: number | null = null;

    const cleanup = () => {
      if (timer !== null) {
        window.clearTimeout(timer);
        timer = null;
      }
      window.removeEventListener('kite:code-workspace-ready', onReady);
      window.removeEventListener('kite:code-workspace-no-workspace', onNoWorkspace);
    };

    const onReady = () => {
      cleanup();
      resolve(true);
    };

    const onNoWorkspace = () => {
      cleanup();
      resolve(false);
    };

    window.addEventListener('kite:code-workspace-ready', onReady);
    window.addEventListener('kite:code-workspace-no-workspace', onNoWorkspace);

    timer = window.setTimeout(() => {
      cleanup();
      resolve(false);
    }, timeoutMs);
  });
}
