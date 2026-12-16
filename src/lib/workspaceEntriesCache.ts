import { useEffect, useState } from 'react';
import { isTauriEnvironment } from './ipc/core';
import { listWorkspaceEntries, type WorkspaceEntriesResponse } from './ipc/files';

export interface WorkspaceEntriesSnapshot {
  topLevelFolders: readonly string[];
  topLevelFolderSet: ReadonlySet<string>;
  folders: readonly string[];
  folderSet: ReadonlySet<string>;
  files: readonly string[];
  truncated: boolean;
}

const EMPTY_SET: ReadonlySet<string> = new Set<string>();

export const EMPTY_WORKSPACE_ENTRIES: WorkspaceEntriesSnapshot = {
  topLevelFolders: [],
  topLevelFolderSet: EMPTY_SET,
  folders: [],
  folderSet: EMPTY_SET,
  files: [],
  truncated: false,
};

interface CacheRecord {
  snapshot: WorkspaceEntriesSnapshot;
  fetchedAt: number;
}

const CACHE_TTL_MS = 30_000;
const cache = new Map<string, CacheRecord>();
const inflight = new Map<string, Promise<WorkspaceEntriesSnapshot>>();
const listeners = new Map<string, Set<() => void>>();

function buildSnapshot(data: {
  topLevelFolders?: readonly string[];
  folders?: readonly string[];
  files?: readonly string[];
  truncated?: boolean;
}): WorkspaceEntriesSnapshot {
  const topLevelFolders = data.topLevelFolders ? [...data.topLevelFolders] : [];
  const folders = data.folders ? [...data.folders] : [];
  const files = data.files ? [...data.files] : [];

  const topLevelFolderSet = new Set<string>();
  for (const name of topLevelFolders) {
    const norm = name.trim().toLowerCase();
    if (norm) topLevelFolderSet.add(norm);
  }
  const folderSet = new Set<string>();
  for (const rel of folders) {
    const norm = rel.replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').toLowerCase();
    if (norm) {
      folderSet.add(norm);
      if (!norm.includes('/')) {
        topLevelFolderSet.add(norm);
      }
    }
  }

  return {
    topLevelFolders,
    topLevelFolderSet,
    folders,
    folderSet,
    files,
    truncated: Boolean(data.truncated),
  };
}

function notify(workspaceId: string) {
  const subs = listeners.get(workspaceId);
  if (!subs) return;
  for (const cb of subs) cb();
}

export function getCachedWorkspaceEntries(workspaceId?: string | null): WorkspaceEntriesSnapshot {
  if (!workspaceId || workspaceId === 'global-files') return EMPTY_WORKSPACE_ENTRIES;
  return cache.get(workspaceId)?.snapshot ?? EMPTY_WORKSPACE_ENTRIES;
}

export function seedWorkspaceEntriesCache(
  workspaceId: string,
  data: {
    topLevelFolders?: readonly string[];
    folders?: readonly string[];
    files?: readonly string[];
    truncated?: boolean;
  }
): WorkspaceEntriesSnapshot {
  const snapshot = buildSnapshot(data);
  cache.set(workspaceId, { snapshot, fetchedAt: Date.now() });
  notify(workspaceId);
  return snapshot;
}

export function invalidateWorkspaceEntriesCache(workspaceId?: string | null): void {
  if (!workspaceId) {
    const keys = [...cache.keys()];
    cache.clear();
    inflight.clear();
    for (const key of keys) notify(key);
    return;
  }
  cache.delete(workspaceId);
  inflight.delete(workspaceId);
  notify(workspaceId);
}

export async function ensureWorkspaceEntries(
  workspaceId?: string | null,
  options?: { force?: boolean }
): Promise<WorkspaceEntriesSnapshot> {
  if (!workspaceId || workspaceId === 'global-files') {
    return EMPTY_WORKSPACE_ENTRIES;
  }
  const existing = cache.get(workspaceId);
  if (existing && !options?.force && Date.now() - existing.fetchedAt < CACHE_TTL_MS) {
    return existing.snapshot;
  }
  if (!isTauriEnvironment()) {
    return existing?.snapshot ?? EMPTY_WORKSPACE_ENTRIES;
  }
  const pending = inflight.get(workspaceId);
  if (pending && !options?.force) {
    return pending;
  }

  const req = listWorkspaceEntries(workspaceId)
    .then((res: WorkspaceEntriesResponse) => {
      const snapshot = buildSnapshot(res);
      cache.set(workspaceId, { snapshot, fetchedAt: Date.now() });
      inflight.delete(workspaceId);
      notify(workspaceId);
      return snapshot;
    })
    .catch((err) => {
      inflight.delete(workspaceId);
      console.warn('[workspaceEntriesCache] Failed to list workspace entries:', err);
      return cache.get(workspaceId)?.snapshot ?? EMPTY_WORKSPACE_ENTRIES;
    });

  inflight.set(workspaceId, req);
  return req;
}

export function useWorkspaceEntries(workspaceId?: string | null): WorkspaceEntriesSnapshot {
  const wsId = workspaceId && workspaceId !== 'global-files' ? workspaceId : null;
  const [snapshot, setSnapshot] = useState<WorkspaceEntriesSnapshot>(() =>
    getCachedWorkspaceEntries(wsId)
  );

  useEffect(() => {
    if (!wsId) {
      setSnapshot(EMPTY_WORKSPACE_ENTRIES);
      return;
    }

    const sync = () => {
      setSnapshot(getCachedWorkspaceEntries(wsId));
    };

    let subs = listeners.get(wsId);
    if (!subs) {
      subs = new Set();
      listeners.set(wsId, subs);
    }
    subs.add(sync);
    sync();

    void ensureWorkspaceEntries(wsId);

    return () => {
      const currentSubs = listeners.get(wsId);
      if (!currentSubs) return;
      currentSubs.delete(sync);
      if (currentSubs.size === 0) {
        listeners.delete(wsId);
      }
    };
  }, [wsId]);

  return snapshot;
}
