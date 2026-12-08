import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resetAppLocaleForTests } from '../../lib/i18n';
import {
  TRIAGE_INBOX_STORAGE_KEY,
  buildTriageInboxSections,
  computeSnoozeUntil,
  formatSnoozeWakeLabel,
  loadTriageInboxState,
  resolveNextTriageThreadId,
  restoreTriageThread,
  saveTriageInboxState,
  settleTriageThread,
  shouldAutoWakeSnoozedThread,
  snoozeTriageThread,
  type TriageInboxPersistedState,
} from './triageInboxModel';
import type { ChatThreadSummary } from './types';

function makeThread(
  partial: Partial<ChatThreadSummary> & Pick<ChatThreadSummary, 'id' | 'title'>
): ChatThreadSummary & { snoozedUntil?: number | null } {
  return {
    status: 'idle',
    updatedAtUnixMs: 1_700_000_000_000,
    ...partial,
  };
}

describe('triageInboxModel', () => {
  const BASE_NOW = new Date(2026, 5, 10, 14, 0, 0, 0).getTime();

  beforeEach(() => {
    resetAppLocaleForTests('en');
    window.localStorage.removeItem(TRIAGE_INBOX_STORAGE_KEY);
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });

  it('computes 1h, tonight, and tomorrow snooze timestamps deterministically', () => {
    expect(computeSnoozeUntil('1h', BASE_NOW)).toBe(BASE_NOW + 60 * 60 * 1000);

    const tonight = new Date(computeSnoozeUntil('tonight', BASE_NOW));
    expect(tonight.getFullYear()).toBe(2026);
    expect(tonight.getMonth()).toBe(5);
    expect(tonight.getDate()).toBe(10);
    expect(tonight.getHours()).toBe(20);
    expect(tonight.getMinutes()).toBe(0);

    // After 20:00 local time, "tonight" advances to next day 20:00
    const lateEvening = new Date(2026, 5, 10, 21, 30, 0, 0).getTime();
    const nextTonight = new Date(computeSnoozeUntil('tonight', lateEvening));
    expect(nextTonight.getDate()).toBe(11);
    expect(nextTonight.getHours()).toBe(20);

    const tomorrow = new Date(computeSnoozeUntil('tomorrow', BASE_NOW));
    expect(tomorrow.getDate()).toBe(11);
    expect(tomorrow.getHours()).toBe(9);
    expect(tomorrow.getMinutes()).toBe(0);
  });

  it('partitions cross-workspace threads into Needs You -> Running -> Snoozed -> Settled', () => {
    let state: TriageInboxPersistedState = loadTriageInboxState();
    const snoozedThread = makeThread({
      id: 't-snoozed',
      title: 'Snoozed thread',
      workspaceId: 'ws-a',
      status: 'idle',
      updatedAtUnixMs: BASE_NOW - 10_000,
    });
    state = snoozeTriageThread(state, snoozedThread, '1h', BASE_NOW);
    state = settleTriageThread(state, 't-settled-manual', BASE_NOW);

    const threads = [
      makeThread({
        id: 't-settled-default',
        title: 'Already read',
        workspaceId: 'ws-b',
        status: 'idle',
        isSettled: true,
        updatedAtUnixMs: BASE_NOW - 30_000,
      }),
      makeThread({
        id: 't-settled-manual',
        title: 'Manually settled unread',
        workspaceId: 'ws-a',
        status: 'idle',
        unread: true,
        updatedAtUnixMs: BASE_NOW - 5_000,
      }),
      snoozedThread,
      makeThread({
        id: 't-running',
        title: 'Running worker',
        workspaceId: 'ws-b',
        status: 'running',
        updatedAtUnixMs: BASE_NOW - 2_000,
      }),
      makeThread({
        id: 't-approval',
        title: 'Needs approval',
        workspaceId: 'ws-a',
        status: 'waiting',
        pendingApproval: { requestId: 'req-1', toolName: 'run_command' },
        updatedAtUnixMs: BASE_NOW - 1_000,
      }),
      makeThread({
        id: 't-unread',
        title: 'Unread reply',
        workspaceId: 'ws-b',
        status: 'idle',
        unread: true,
        updatedAtUnixMs: BASE_NOW - 4_000,
      }),
    ];

    const sections = buildTriageInboxSections(threads, state, { nowMs: BASE_NOW });
    expect(sections.needsYou.map((t) => t.id)).toEqual(['t-approval', 't-unread']);
    expect(sections.running.map((t) => t.id)).toEqual(['t-running']);
    expect(sections.snoozed.map((t) => t.id)).toEqual(['t-snoozed']);
    expect(sections.settled.map((t) => t.id)).toEqual(['t-settled-manual', 't-settled-default']);
  });

  it('auto-wakes snoozed threads when they need user input, finish a running turn, or expire', () => {
    const runningThread = makeThread({
      id: 't-wake-done',
      title: 'Background job',
      status: 'running',
      updatedAtUnixMs: BASE_NOW - 5_000,
    });
    const state = snoozeTriageThread(loadTriageInboxState(), runningThread, 'tomorrow', BASE_NOW);
    const record = state.records['t-wake-done'];

    // Still running before wake time -> stays snoozed
    expect(shouldAutoWakeSnoozedThread(runningThread, record, BASE_NOW + 10_000)).toEqual({
      wake: false,
    });

    // Needs approval while snoozed -> wakes immediately with needs-you
    const needsApproval = { ...runningThread, status: 'waiting' as const, pendingApproval: { requestId: 'r1' } };
    expect(shouldAutoWakeSnoozedThread(needsApproval, record, BASE_NOW + 10_000)).toEqual({
      wake: true,
      reason: 'needs-you',
    });

    // Finished running -> wakes immediately with done and surfaces in Needs You
    const finished = { ...runningThread, status: 'idle' as const, unread: true, updatedAtUnixMs: BASE_NOW + 15_000 };
    expect(shouldAutoWakeSnoozedThread(finished, record, BASE_NOW + 20_000)).toEqual({
      wake: true,
      reason: 'done',
    });
    const sections = buildTriageInboxSections([finished], state, { nowMs: BASE_NOW + 20_000 });
    expect(sections.needsYou.map((t) => t.id)).toEqual(['t-wake-done']);
    expect(sections.snoozed).toHaveLength(0);

    // Expired snooze -> wakes
    expect(
      shouldAutoWakeSnoozedThread(runningThread, record, (record.snoozedUntil ?? 0) + 1)
    ).toEqual({
      wake: true,
      reason: 'expired',
    });
  });

  it('persists and restores triage actions cleanly in localStorage (kite.triageInboxState.v1)', () => {
    let state = loadTriageInboxState();
    state = settleTriageThread(state, 'th-1', BASE_NOW);
    state = snoozeTriageThread(state, makeThread({ id: 'th-2', title: 'Later' }), '1h', BASE_NOW);
    state = { ...state, snoozedExpanded: true, settledExpanded: false };
    saveTriageInboxState(state);

    const raw = window.localStorage.getItem(TRIAGE_INBOX_STORAGE_KEY);
    expect(raw).toBeTruthy();

    const reloaded = loadTriageInboxState();
    expect(reloaded.records['th-1']?.settledAt).toBe(BASE_NOW);
    expect(reloaded.records['th-2']?.snoozedUntil).toBe(BASE_NOW + 3_600_000);
    expect(reloaded.snoozedExpanded).toBe(true);

    const restored = restoreTriageThread(reloaded, 'th-2');
    expect(restored.records['th-2']).toBeUndefined();
    expect(restored.records['th-1']).toBeDefined();
  });

  it('navigates visible triage order cleanly with ArrowUp, ArrowDown, Home, and End', () => {
    const visible = ['a', 'b', 'c', 'd'];
    expect(resolveNextTriageThreadId(visible, null, 'down')).toBe('a');
    expect(resolveNextTriageThreadId(visible, null, 'up')).toBe('d');
    expect(resolveNextTriageThreadId(visible, 'a', 'down')).toBe('b');
    expect(resolveNextTriageThreadId(visible, 'd', 'down')).toBe('d');
    expect(resolveNextTriageThreadId(visible, 'b', 'up')).toBe('a');
    expect(resolveNextTriageThreadId(visible, 'a', 'up')).toBe('a');
    expect(resolveNextTriageThreadId(visible, 'c', 'home')).toBe('a');
    expect(resolveNextTriageThreadId(visible, 'a', 'end')).toBe('d');
    expect(resolveNextTriageThreadId([], 'a', 'down')).toBeNull();
  });

  it('formats snooze wake labels in en and es', () => {
    const inTwoDays = BASE_NOW + 30 * 60 * 60 * 1000;
    expect(formatSnoozeWakeLabel(inTwoDays, BASE_NOW, 'en')).toBe('Tomorrow');
    expect(formatSnoozeWakeLabel(inTwoDays, BASE_NOW, 'es')).toBe('Mañana');
    expect(formatSnoozeWakeLabel(BASE_NOW + 30 * 60 * 1000, BASE_NOW, 'es')).toBe('30m');
  });
});
