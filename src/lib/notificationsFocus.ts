import { invokeFlatCommand, isTauriEnvironment } from './ipc/core';

export const NOTIFICATION_FOCUS_EVENT = 'kite:notification-focus';

export type NotificationFocusMode = 'chat' | 'code' | 'agent' | 'thread';

export interface NotificationFocusTarget {
  threadId?: string | null;
  workspaceId?: string | null;
  agentId?: string | null;
  mode?: NotificationFocusMode | null;
}

function normalizeOptionalField(value: string | null | undefined): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

export function normalizeNotificationFocusTarget(
  target: NotificationFocusTarget | null | undefined
): NotificationFocusTarget | null {
  if (!target || typeof target !== 'object') return null;

  const threadId = normalizeOptionalField(target.threadId);
  const workspaceId = normalizeOptionalField(target.workspaceId);
  const agentId = normalizeOptionalField(target.agentId);
  const rawMode = normalizeOptionalField(target.mode)?.toLowerCase();
  const mode: NotificationFocusMode | undefined =
    rawMode === 'chat' || rawMode === 'code' || rawMode === 'agent' || rawMode === 'thread'
      ? rawMode
      : undefined;

  if (!threadId && !workspaceId && !agentId && !mode) {
    return null;
  }

  return {
    ...(threadId ? { threadId } : {}),
    ...(workspaceId ? { workspaceId } : {}),
    ...(agentId ? { agentId } : {}),
    ...(mode ? { mode } : {}),
  };
}

/**
 * Unminimizes/focuses the main Kite window and routes focus to the target thread/workspace/agent.
 * Falls back to a DOM CustomEvent when running outside Tauri (web preview / unit tests).
 */
export async function focusFromNotification(target: NotificationFocusTarget): Promise<void> {
  const normalized = normalizeNotificationFocusTarget(target);
  if (!normalized) {
    throw new Error('NotificationFocusTarget requires at least one non-empty target field.');
  }

  if (isTauriEnvironment()) {
    await invokeFlatCommand<void>('notification_focus_target', { target: normalized });
    return;
  }

  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent<NotificationFocusTarget>(NOTIFICATION_FOCUS_EVENT, {
        detail: normalized,
      })
    );
  }
}

/**
 * Subscribes to click-to-focus notification routing from both Tauri backend events
 * (`kite:notification-focus`) and DOM `CustomEvent('kite:notification-focus')`.
 */
export function subscribeNotificationFocus(
  handler: (target: NotificationFocusTarget) => void
): () => void {
  let disposed = false;

  const deliver = (raw: NotificationFocusTarget | null | undefined) => {
    if (disposed) return;
    const normalized = normalizeNotificationFocusTarget(raw);
    if (normalized) {
      handler(normalized);
    }
  };

  const domListener = (event: Event) => {
    const customEvent = event as CustomEvent<NotificationFocusTarget>;
    deliver(customEvent.detail);
  };

  if (typeof window !== 'undefined') {
    window.addEventListener(NOTIFICATION_FOCUS_EVENT, domListener);
  }

  let unlistenTauri: (() => void) | null = null;
  if (isTauriEnvironment()) {
    import('@tauri-apps/api/event')
      .then(({ listen }) =>
        listen<NotificationFocusTarget>(NOTIFICATION_FOCUS_EVENT, (evt) => {
          deliver(evt.payload);
        })
      )
      .then((unlisten) => {
        if (disposed) {
          unlisten();
        } else {
          unlistenTauri = unlisten;
        }
      })
      .catch((err) => {
        console.warn('[notificationsFocus] Failed to subscribe to Tauri event:', err);
      });
  }

  return () => {
    disposed = true;
    if (typeof window !== 'undefined') {
      window.removeEventListener(NOTIFICATION_FOCUS_EVENT, domListener);
    }
    if (unlistenTauri) {
      unlistenTauri();
      unlistenTauri = null;
    }
  };
}
