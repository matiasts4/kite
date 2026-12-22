import type { FilesEntry } from '../../../types';
import { normalizeWorkbenchFilePath } from '../../../lib/filePreviewNav';

export interface FilesExplorerSnapshot {
  resourceId: string;
  rootEntry: FilesEntry;
  folderChildren: Map<string, FilesEntry[]>;
  expandedFolders: Set<string>;
  selectedPath: string | null;
  lastOpenedFilePath: string | null;
  lastOpenedFolderPath: string | null;
  updatedAt: number;
}

export function getParentRelPath(relPath: string | null | undefined): string | null {
  if (!relPath) return null;
  const normalized = normalizeWorkbenchFilePath(relPath);
  const idx = normalized.lastIndexOf('/');
  return idx > 0 ? normalized.slice(0, idx) : null;
}

export function getAncestorPaths(relPath: string | null | undefined): Set<string> {
  const ancestors = new Set<string>();
  if (!relPath) return ancestors;
  const normalized = normalizeWorkbenchFilePath(relPath);
  if (!normalized) return ancestors;
  const segments = normalized.split('/');
  let prefix = '';
  for (let i = 0; i < segments.length - 1; i += 1) {
    const seg = segments[i];
    if (!seg) continue;
    prefix = prefix ? `${prefix}/${seg}` : seg;
    ancestors.add(prefix);
  }
  return ancestors;
}

const MAX_CACHED_WORKSPACES = 12;
export const EXPLORER_STALE_AFTER_MS = 15_000;

const snapshotCache = new Map<string, FilesExplorerSnapshot>();

export function getFilesExplorerSnapshot(workspaceId: string | null): FilesExplorerSnapshot | null {
  if (!workspaceId) return null;
  const hit = snapshotCache.get(workspaceId);
  if (!hit) return null;
  snapshotCache.delete(workspaceId);
  snapshotCache.set(workspaceId, hit);
  return {
    resourceId: hit.resourceId,
    rootEntry: hit.rootEntry,
    folderChildren: new Map(hit.folderChildren),
    expandedFolders: new Set(hit.expandedFolders),
    selectedPath: hit.selectedPath ?? null,
    lastOpenedFilePath: hit.lastOpenedFilePath ?? null,
    lastOpenedFolderPath: hit.lastOpenedFolderPath ?? null,
    updatedAt: hit.updatedAt,
  };
}

export function setFilesExplorerSnapshot(
  workspaceId: string | null,
  snapshot: FilesExplorerSnapshot
): void {
  if (!workspaceId) return;
  snapshotCache.delete(workspaceId);
  snapshotCache.set(workspaceId, {
    resourceId: snapshot.resourceId,
    rootEntry: snapshot.rootEntry,
    folderChildren: new Map(snapshot.folderChildren),
    expandedFolders: new Set(snapshot.expandedFolders),
    selectedPath: snapshot.selectedPath ?? null,
    lastOpenedFilePath: snapshot.lastOpenedFilePath ?? null,
    lastOpenedFolderPath: snapshot.lastOpenedFolderPath ?? null,
    updatedAt: snapshot.updatedAt,
  });
  while (snapshotCache.size > MAX_CACHED_WORKSPACES) {
    const oldestKey = snapshotCache.keys().next().value;
    if (oldestKey === undefined) break;
    snapshotCache.delete(oldestKey);
  }
}

export function resetFilesExplorerCacheForTest(): void {
  snapshotCache.clear();
}

export function extractFilesErrorCode(err: unknown): string | null {
  if (!err || typeof err !== 'object') return null;
  const code = (err as { code?: unknown }).code;
  return typeof code === 'string' && code.trim().length > 0 ? code.trim() : null;
}

export function formatFilesError(err: unknown, fallback = 'Could not load workspace files.'): string {
  if (typeof err === 'string' && err.trim().length > 0) {
    return err.trim();
  }
  if (err instanceof Error && err.message.trim().length > 0) {
    return err.message.trim();
  }
  if (err && typeof err === 'object') {
    const record = err as { message?: unknown; error?: unknown; code?: unknown };
    if (typeof record.message === 'string' && record.message.trim().length > 0) {
      return record.message.trim();
    }
    if (typeof record.error === 'string' && record.error.trim().length > 0) {
      return record.error.trim();
    }
    if (typeof record.code === 'string' && record.code.trim().length > 0) {
      return record.code.trim();
    }
  }
  return fallback;
}
