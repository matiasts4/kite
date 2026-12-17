import { useSyncExternalStore } from 'react';
import {
  createQuickNote,
  deleteQuickNote,
  dispatchQuickNote,
  listQuickNotes,
  updateQuickNote,
  type CreateQuickNoteParams,
  type DispatchQuickNoteResult,
  type QuickNoteItem,
  type QuickNotesCounts,
  type UpdateQuickNoteParams,
} from '../../../lib/ipc/quickNotes';

export interface QuickNotesStoreSnapshot {
  notes: QuickNoteItem[];
  counts: QuickNotesCounts;
  loading: boolean;
  hydrated: boolean;
  error: string | null;
  busyIds: ReadonlySet<string>;
}

const EMPTY_COUNTS: QuickNotesCounts = {
  open: 0,
  investigating: 0,
  suggested: 0,
  done: 0,
  archived: 0,
  total: 0,
};

let snapshot: QuickNotesStoreSnapshot = {
  notes: [],
  counts: EMPTY_COUNTS,
  loading: false,
  hydrated: false,
  error: null,
  busyIds: new Set<string>(),
};

const listeners = new Set<() => void>();
let inFlightRefresh: Promise<void> | null = null;
let tauriUnlisten: (() => void) | null = null;
let eventBridgeAttached = false;

function computeCounts(notes: readonly QuickNoteItem[]): QuickNotesCounts {
  const counts: QuickNotesCounts = {
    open: 0,
    investigating: 0,
    suggested: 0,
    done: 0,
    archived: 0,
    total: 0,
  };
  for (const note of notes) {
    counts.total += 1;
    if (note.status === 'open') counts.open += 1;
    else if (note.status === 'investigating') counts.investigating += 1;
    else if (note.status === 'suggested') counts.suggested += 1;
    else if (note.status === 'done') counts.done += 1;
    else if (note.status === 'archived') counts.archived += 1;
  }
  return counts;
}

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function setSnapshot(updater: (prev: QuickNotesStoreSnapshot) => QuickNotesStoreSnapshot): void {
  snapshot = updater(snapshot);
  emit();
}

function setBusy(id: string, busy: boolean): void {
  setSnapshot((prev) => {
    const next = new Set(prev.busyIds);
    if (busy) next.add(id);
    else next.delete(id);
    return { ...prev, busyIds: next };
  });
}

function attachEventBridge(): void {
  if (eventBridgeAttached || typeof window === 'undefined') return;
  eventBridgeAttached = true;

  const onDomEvent = () => {
    void refreshQuickNotes();
  };
  window.addEventListener('kite:quick-notes-changed', onDomEvent);

  if ('__TAURI_INTERNALS__' in window || '__TAURI__' in window) {
    void import('@tauri-apps/api/event')
      .then(({ listen }) =>
        listen('kite:quick-notes-changed', () => {
          void refreshQuickNotes();
        })
      )
      .then((unlisten) => {
        tauriUnlisten = unlisten;
      })
      .catch((err) => {
        console.warn('[QuickNotesStore] Tauri event listener unavailable:', err);
      });
  }
}

export async function refreshQuickNotes(): Promise<void> {
  if (inFlightRefresh) return inFlightRefresh;
  setSnapshot((prev) => ({ ...prev, loading: true, error: null }));

  const task = listQuickNotes({ includeGlobal: true, includeArchived: false })
    .then((res) => {
      const notes = Array.isArray(res?.notes) ? res.notes : [];
      const counts = res?.counts ?? computeCounts(notes);
      setSnapshot((prev) => ({
        ...prev,
        notes,
        counts,
        loading: false,
        hydrated: true,
        error: null,
      }));
    })
    .catch((err) => {
      const msg = err instanceof Error ? err.message : String(err);
      console.warn('[QuickNotesStore] Failed to load quick notes:', err);
      setSnapshot((prev) => ({
        ...prev,
        loading: false,
        hydrated: true,
        error: msg || 'Failed to load quick notes.',
      }));
    })
    .finally(() => {
      inFlightRefresh = null;
    });

  inFlightRefresh = task;
  return task;
}

export async function addQuickNoteItem(params: CreateQuickNoteParams): Promise<QuickNoteItem> {
  const res = await createQuickNote({ source: 'desktop', ...params });
  const created = res.note;
  setSnapshot((prev) => {
    const notes = [created, ...prev.notes.filter((n) => n.id !== created.id)];
    return { ...prev, notes, counts: computeCounts(notes), hydrated: true, error: null };
  });
  return created;
}

export async function patchQuickNoteItem(params: UpdateQuickNoteParams): Promise<QuickNoteItem> {
  setBusy(params.id, true);
  try {
    const res = await updateQuickNote(params);
    const updated = res.note;
    setSnapshot((prev) => {
      const notes = prev.notes.map((n) => (n.id === updated.id ? updated : n));
      return { ...prev, notes, counts: computeCounts(notes), error: null };
    });
    return updated;
  } finally {
    setBusy(params.id, false);
  }
}

export async function removeQuickNoteItem(id: string): Promise<boolean> {
  setBusy(id, true);
  try {
    const res = await deleteQuickNote(id);
    if (res.deleted) {
      setSnapshot((prev) => {
        const notes = prev.notes.filter((n) => n.id !== id);
        return { ...prev, notes, counts: computeCounts(notes), error: null };
      });
    }
    return res.deleted;
  } finally {
    setBusy(id, false);
  }
}

export async function dispatchQuickNoteItem(
  id: string,
  targetAgent?: string | null
): Promise<DispatchQuickNoteResult> {
  setBusy(id, true);
  try {
    const res = await dispatchQuickNote(id, targetAgent);
    const updated = res.note;
    setSnapshot((prev) => {
      const notes = prev.notes.map((n) => (n.id === updated.id ? updated : n));
      return { ...prev, notes, counts: computeCounts(notes), error: null };
    });
    return res;
  } finally {
    setBusy(id, false);
  }
}

function subscribe(listener: () => void): () => void {
  attachEventBridge();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): QuickNotesStoreSnapshot {
  return snapshot;
}

export function useQuickNotesStore(): QuickNotesStoreSnapshot {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function resetQuickNotesStoreForTests(): void {
  if (tauriUnlisten) {
    tauriUnlisten();
    tauriUnlisten = null;
  }
  eventBridgeAttached = false;
  inFlightRefresh = null;
  snapshot = {
    notes: [],
    counts: EMPTY_COUNTS,
    loading: false,
    hydrated: false,
    error: null,
    busyIds: new Set<string>(),
  };
  emit();
}
