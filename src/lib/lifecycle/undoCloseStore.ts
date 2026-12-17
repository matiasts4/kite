import { useSyncExternalStore } from 'react';

export type ClosedEntryKind = 'thread' | 'terminal' | 'remote_session' | 'tab';

export interface ClosedEntry {
  id: string;
  kind: ClosedEntryKind;
  title: string;
  workspaceId?: string;
  sessionId?: string;
  nodeId?: string;
  closedAtMs: number;
  undoExpiresAtMs: number;
}

export type PushClosedEntryInput = Omit<ClosedEntry, 'closedAtMs' | 'undoExpiresAtMs'> & {
  closedAtMs?: number;
  undoExpiresAtMs?: number;
};

export interface ReopenedEntryResult {
  entry: ClosedEntry;
  canReattachDaemon: boolean;
}

export interface UndoCloseState {
  stack: ClosedEntry[];
  latestToast: ClosedEntry | null;
}

export const MAX_CLOSED_ENTRIES = 20;
export const DEFAULT_UNDO_TTL_MS = 300_000;

type Listener = () => void;

let currentState: UndoCloseState = {
  stack: [],
  latestToast: null,
};

const listeners = new Set<Listener>();

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function getUndoCloseState(): UndoCloseState {
  return currentState;
}

export function subscribeUndoClose(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function pushClosedEntry(input: PushClosedEntryInput): ClosedEntry {
  const closedAtMs = input.closedAtMs ?? Date.now();
  const undoExpiresAtMs = input.undoExpiresAtMs ?? closedAtMs + DEFAULT_UNDO_TTL_MS;
  const entry: ClosedEntry = {
    ...input,
    closedAtMs,
    undoExpiresAtMs,
  };
  const nextStack = [entry, ...currentState.stack].slice(0, MAX_CLOSED_ENTRIES);
  currentState = {
    stack: nextStack,
    latestToast: entry,
  };
  emit();
  return entry;
}

export function popReopenEntry(nowMs: number = Date.now()): ReopenedEntryResult | null {
  if (currentState.stack.length === 0) return null;
  const [entry, ...rest] = currentState.stack;
  currentState = {
    stack: rest,
    latestToast: null,
  };
  emit();
  return {
    entry,
    canReattachDaemon: nowMs < entry.undoExpiresAtMs,
  };
}

export function dismissUndoToast(): void {
  if (currentState.latestToast === null) return;
  currentState = {
    ...currentState,
    latestToast: null,
  };
  emit();
}

export function resetUndoCloseStore(): void {
  currentState = {
    stack: [],
    latestToast: null,
  };
  emit();
}

export function useUndoCloseStore(): UndoCloseState {
  return useSyncExternalStore(subscribeUndoClose, getUndoCloseState, getUndoCloseState);
}
