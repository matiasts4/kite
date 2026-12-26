import { getAppLocale, translate, type AppLocale } from '../../lib/i18n/core';
import { sidebarNavigationMessages } from '../../lib/i18n/messages/sidebarNavigation';
import { effectiveSidebarThreadStatus, type ChatThreadSummary } from './types';

export const TRIAGE_INBOX_STORAGE_KEY = 'kite.triageInboxState.v1';

export type TriageSectionId = 'needsYou' | 'running' | 'snoozed' | 'settled';
export type SnoozePreset = '1h' | 'tonight' | 'tomorrow';

export interface TriageThreadInput extends ChatThreadSummary {
  sideChat?: boolean;
  snoozedUntil?: number | null;
  diffstat?: { added?: number; removed?: number; files?: number } | null;
}

export interface TriageThreadRecord {
  settledAt?: number;
  snoozedUntil?: number;
  snoozedAtStatus?: string;
  snoozedAtUpdatedMs?: number;
}

export interface TriageInboxPersistedState {
  version: 1;
  records: Record<string, TriageThreadRecord>;
  snoozedExpanded: boolean;
  settledExpanded: boolean;
}

export interface TriageInboxSections<T extends TriageThreadInput = TriageThreadInput> {
  needsYou: T[];
  running: T[];
  snoozed: T[];
  settled: T[];
}

export type AutoWakeResult =
  | { wake: false }
  | { wake: true; reason: 'expired' | 'needs-you' | 'done' };

const ONE_HOUR_MS = 60 * 60 * 1000;

export function createEmptyTriageInboxState(): TriageInboxPersistedState {
  return { version: 1, records: {}, snoozedExpanded: false, settledExpanded: false };
}

export function loadTriageInboxState(): TriageInboxPersistedState {
  if (typeof window === 'undefined') return createEmptyTriageInboxState();
  try {
    const raw = window.localStorage.getItem(TRIAGE_INBOX_STORAGE_KEY);
    if (!raw) return createEmptyTriageInboxState();
    const parsed = JSON.parse(raw) as Partial<TriageInboxPersistedState> | null;
    if (!parsed || typeof parsed !== 'object') return createEmptyTriageInboxState();
    const cleanRecords: Record<string, TriageThreadRecord> = {};
    if (parsed.records && typeof parsed.records === 'object' && !Array.isArray(parsed.records)) {
      for (const [id, rec] of Object.entries(parsed.records)) {
        if (!id || !rec || typeof rec !== 'object') continue;
        const entry: TriageThreadRecord = {};
        if (typeof rec.settledAt === 'number' && Number.isFinite(rec.settledAt)) {
          entry.settledAt = rec.settledAt;
        }
        if (typeof rec.snoozedUntil === 'number' && Number.isFinite(rec.snoozedUntil)) {
          entry.snoozedUntil = rec.snoozedUntil;
        }
        if (typeof rec.snoozedAtStatus === 'string') {
          entry.snoozedAtStatus = rec.snoozedAtStatus;
        }
        if (typeof rec.snoozedAtUpdatedMs === 'number' && Number.isFinite(rec.snoozedAtUpdatedMs)) {
          entry.snoozedAtUpdatedMs = rec.snoozedAtUpdatedMs;
        }
        if (Object.keys(entry).length > 0) cleanRecords[id] = entry;
      }
    }
    return {
      version: 1,
      records: cleanRecords,
      snoozedExpanded: Boolean(parsed.snoozedExpanded),
      settledExpanded: Boolean(parsed.settledExpanded),
    };
  } catch (err) {
    console.warn('[triageInboxModel] Ignoring corrupt persisted triage state:', err);
    return createEmptyTriageInboxState();
  }
}

export function saveTriageInboxState(state: TriageInboxPersistedState): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(TRIAGE_INBOX_STORAGE_KEY, JSON.stringify(state));
  } catch (err) {
    console.warn('[triageInboxModel] Failed saving triage inbox state:', err);
  }
}

export function computeSnoozeUntil(preset: SnoozePreset, nowMs: number = Date.now()): number {
  if (preset === '1h') return nowMs + ONE_HOUR_MS;
  const d = new Date(nowMs);
  if (preset === 'tonight') {
    d.setHours(20, 0, 0, 0);
    if (d.getTime() <= nowMs) d.setDate(d.getDate() + 1);
    return d.getTime();
  }
  d.setDate(d.getDate() + 1);
  d.setHours(9, 0, 0, 0);
  return d.getTime();
}

export function settleTriageThread(
  state: TriageInboxPersistedState,
  threadId: string,
  nowMs: number = Date.now()
): TriageInboxPersistedState {
  return { ...state, records: { ...state.records, [threadId]: { settledAt: nowMs } } };
}

export function snoozeTriageThread(
  state: TriageInboxPersistedState,
  thread: Pick<TriageThreadInput, 'id' | 'status' | 'updatedAtUnixMs'>,
  preset: SnoozePreset,
  nowMs: number = Date.now()
): TriageInboxPersistedState {
  return {
    ...state,
    records: {
      ...state.records,
      [thread.id]: {
        snoozedUntil: computeSnoozeUntil(preset, nowMs),
        snoozedAtStatus: thread.status,
        snoozedAtUpdatedMs: thread.updatedAtUnixMs ?? nowMs,
      },
    },
  };
}

export function restoreTriageThread(
  state: TriageInboxPersistedState,
  threadId: string
): TriageInboxPersistedState {
  if (!(threadId in state.records)) return state;
  const nextRecords = { ...state.records };
  delete nextRecords[threadId];
  return { ...state, records: nextRecords };
}

export function isThreadNeedsYou(thread: TriageThreadInput): boolean {
  return Boolean(
    thread.pendingApproval ||
      thread.pendingUserInput ||
      thread.status === 'waiting' ||
      thread.status === 'error' ||
      (thread.waitingSubagentCount ?? 0) > 0
  );
}

export function isThreadRunning(thread: TriageThreadInput): boolean {
  return effectiveSidebarThreadStatus(thread) === 'running' || (thread.liveSubagentCount ?? 0) > 0;
}

export function shouldAutoWakeSnoozedThread(
  thread: TriageThreadInput,
  record: TriageThreadRecord | undefined,
  nowMs: number = Date.now()
): AutoWakeResult {
  const effectiveUntil = Math.max(
    record?.snoozedUntil ?? 0,
    typeof thread.snoozedUntil === 'number' ? thread.snoozedUntil : 0
  );
  if (effectiveUntil <= nowMs) return { wake: true, reason: 'expired' };
  if (isThreadNeedsYou(thread)) return { wake: true, reason: 'needs-you' };
  const wasWorking = record?.snoozedAtStatus === 'running' || record?.snoozedAtStatus === 'waiting';
  if (wasWorking && !isThreadRunning(thread)) return { wake: true, reason: 'done' };
  const updatedMs = thread.updatedAtUnixMs ?? thread.lastCompletedAtUnixMs ?? 0;
  if (thread.unread && record?.snoozedAtUpdatedMs !== undefined && updatedMs > record.snoozedAtUpdatedMs) {
    return { wake: true, reason: 'done' };
  }
  return { wake: false };
}

function threadRecencyMs(thread: TriageThreadInput): number {
  return (
    thread.lastTurnAtUnixMs ??
    thread.lastCompletedAtUnixMs ??
    thread.updatedAtUnixMs ??
    thread.createdAtUnixMs ??
    0
  );
}

function needsYouRank(thread: TriageThreadInput): number {
  if (thread.pendingApproval || thread.pendingUserInput) return 0;
  if (thread.status === 'waiting' || (thread.waitingSubagentCount ?? 0) > 0) return 1;
  if (thread.status === 'error') return 2;
  return 3;
}

function sortRecencyDesc<T extends TriageThreadInput>(a: T, b: T): number {
  const diff = threadRecencyMs(b) - threadRecencyMs(a);
  return diff !== 0 ? diff : a.id.localeCompare(b.id);
}

export function buildTriageInboxSections<T extends TriageThreadInput>(
  threads: readonly T[],
  state: TriageInboxPersistedState,
  options: { nowMs?: number } = {}
): TriageInboxSections<T> {
  const nowMs = options.nowMs ?? Date.now();
  const needsYou: T[] = [];
  const running: T[] = [];
  const snoozed: T[] = [];
  const settled: T[] = [];

  for (const thread of threads) {
    const rec = state.records[thread.id];
    const hasSnooze =
      (typeof rec?.snoozedUntil === 'number' && rec.snoozedUntil > 0) ||
      (typeof thread.snoozedUntil === 'number' && thread.snoozedUntil > nowMs);

    if (hasSnooze) {
      const wakeResult = shouldAutoWakeSnoozedThread(thread, rec, nowMs);
      if (!wakeResult.wake) {
        snoozed.push(thread);
        continue;
      }
      if (wakeResult.reason === 'needs-you' || wakeResult.reason === 'done') {
        needsYou.push(thread);
        continue;
      }
    }

    if (isThreadNeedsYou(thread)) {
      needsYou.push(thread);
    } else if (isThreadRunning(thread)) {
      running.push(thread);
    } else if (typeof rec?.settledAt === 'number' && (thread.updatedAtUnixMs ?? 0) <= rec.settledAt) {
      settled.push(thread);
    } else if (thread.unread || thread.isSettled === false) {
      needsYou.push(thread);
    } else {
      settled.push(thread);
    }
  }

  needsYou.sort((a, b) => {
    const rankDiff = needsYouRank(a) - needsYouRank(b);
    return rankDiff !== 0 ? rankDiff : sortRecencyDesc(a, b);
  });
  running.sort(sortRecencyDesc);
  snoozed.sort((a, b) => {
    const aUntil = Math.max(state.records[a.id]?.snoozedUntil ?? 0, a.snoozedUntil ?? 0);
    const bUntil = Math.max(state.records[b.id]?.snoozedUntil ?? 0, b.snoozedUntil ?? 0);
    return aUntil !== bUntil ? aUntil - bUntil : a.id.localeCompare(b.id);
  });
  settled.sort(sortRecencyDesc);

  return { needsYou, running, snoozed, settled };
}

export function resolveNextTriageThreadId(
  visibleIds: readonly string[],
  currentId: string | null | undefined,
  direction: 'up' | 'down' | 'home' | 'end'
): string | null {
  if (visibleIds.length === 0) return null;
  if (direction === 'home') return visibleIds[0];
  if (direction === 'end') return visibleIds[visibleIds.length - 1];
  const idx = currentId ? visibleIds.indexOf(currentId) : -1;
  if (direction === 'down') {
    return idx < 0 ? visibleIds[0] : visibleIds[Math.min(visibleIds.length - 1, idx + 1)];
  }
  return idx < 0 ? visibleIds[visibleIds.length - 1] : visibleIds[Math.max(0, idx - 1)];
}

export function formatSnoozeWakeLabel(
  snoozedUntil: number,
  nowMs: number = Date.now(),
  locale: AppLocale = getAppLocale()
): string {
  const diffMin = Math.max(1, Math.round((snoozedUntil - nowMs) / 60_000));
  if (diffMin < 60) {
    return translate(sidebarNavigationMessages, 'timeMinutes', { count: diffMin }, locale);
  }
  const hours = Math.round(diffMin / 60);
  return hours < 24
    ? translate(sidebarNavigationMessages, 'timeHours', { count: hours }, locale)
    : translate(sidebarNavigationMessages, 'tomorrow', undefined, locale);
}
