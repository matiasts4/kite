import { useSyncExternalStore } from 'react';
import {
  listWorkspaceSpaces,
  type WorkspaceSpacesSnapshot,
} from '../../../lib/ipc/workspaceBackend';

export interface KiteSpaceSpacesStoreSnapshot {
  data: WorkspaceSpacesSnapshot | null;
  updatedAtMs: number;
  error: string | null;
}

const INITIAL_SNAPSHOT: KiteSpaceSpacesStoreSnapshot = {
  data: null,
  updatedAtMs: 0,
  error: null,
};

let currentSnapshot: KiteSpaceSpacesStoreSnapshot = INITIAL_SNAPSHOT;
const listeners = new Set<() => void>();

function emit(next: KiteSpaceSpacesStoreSnapshot): void {
  currentSnapshot = next;
  for (const listener of listeners) {
    listener();
  }
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): KiteSpaceSpacesStoreSnapshot {
  return currentSnapshot;
}

export function useKiteSpaceSpacesSnapshot(): KiteSpaceSpacesStoreSnapshot {
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
}

export function setKiteSpaceSpacesSnapshot(next: Partial<KiteSpaceSpacesStoreSnapshot>): void {
  emit({
    data: next.data !== undefined ? next.data : currentSnapshot.data,
    updatedAtMs: next.updatedAtMs ?? Date.now(),
    error: next.error !== undefined ? next.error : currentSnapshot.error,
  });
}

export function resetKiteSpaceSpacesStoreForTests(): void {
  emit(INITIAL_SNAPSHOT);
}

export async function refreshKiteSpaceSpaces(
  workspacePath?: string | null,
): Promise<WorkspaceSpacesSnapshot | null> {
  try {
    const data = await listWorkspaceSpaces(workspacePath);
    emit({
      data,
      updatedAtMs: Date.now(),
      error: data?.probeError ?? null,
    });
    return data;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    console.warn('[KiteSpaceSpacesMod] Failed to refresh workspace spaces:', err);
    emit({
      ...currentSnapshot,
      updatedAtMs: Date.now(),
      error: message,
    });
    return null;
  }
}
