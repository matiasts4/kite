import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  NOTIFICATION_FOCUS_EVENT,
  focusFromNotification,
  normalizeNotificationFocusTarget,
  subscribeNotificationFocus,
  type NotificationFocusTarget,
} from './notificationsFocus';

describe('notificationsFocus', () => {
  afterEach(() => {
    delete (window as unknown as Record<string, unknown>).__TAURI_INTERNALS__;
    vi.restoreAllMocks();
  });

  it('normalizes valid targets and rejects empty payloads', () => {
    expect(normalizeNotificationFocusTarget({})).toBeNull();
    expect(normalizeNotificationFocusTarget({ threadId: '   ' })).toBeNull();
    expect(
      normalizeNotificationFocusTarget({
        threadId: ' thread-7 ',
        workspaceId: 'ws-1',
        mode: 'code',
      })
    ).toEqual({
      threadId: 'thread-7',
      workspaceId: 'ws-1',
      mode: 'code',
    });
  });

  it('dispatches and receives DOM CustomEvent focus targets outside Tauri', async () => {
    const received: NotificationFocusTarget[] = [];
    const unsubscribe = subscribeNotificationFocus((target) => {
      received.push(target);
    });

    await focusFromNotification({
      threadId: 'thread-99',
      workspaceId: 'ws-kite',
      agentId: 'agent-1',
      mode: 'chat',
    });

    expect(received).toEqual([
      {
        threadId: 'thread-99',
        workspaceId: 'ws-kite',
        agentId: 'agent-1',
        mode: 'chat',
      },
    ]);

    unsubscribe();

    window.dispatchEvent(
      new CustomEvent(NOTIFICATION_FOCUS_EVENT, {
        detail: { threadId: 'ignored-after-unsub' },
      })
    );
    expect(received).toHaveLength(1);
  });

  it('throws when focusFromNotification is called with an empty target', async () => {
    await expect(focusFromNotification({})).rejects.toThrow(/at least one non-empty/i);
  });
});
