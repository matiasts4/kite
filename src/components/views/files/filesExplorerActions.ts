import type { FilesEntry } from '../../../types';
import { listFilesDirectory } from '../../../lib/ipc/files';
import { normalizeWorkbenchFilePath } from '../../../lib/filePreviewNav';
import type { ContextMenuState, MenuItem } from '../../sidebar/types';
import { getRevealTitle } from './CodeEditorPane';

export interface RevealExplorerPathResult {
  found: boolean;
  resolvedPath: string;
  expandedIds: Set<string>;
  updatedChildren: Map<string, FilesEntry[]>;
  loadedAny: boolean;
}

function findEntryBySegment(
  entries: readonly FilesEntry[],
  segment: string,
  requireDirectory: boolean,
): FilesEntry | undefined {
  const exact = entries.find(
    (entry) => (!requireDirectory || entry.kind === 'directory') && entry.displayName === segment,
  );
  if (exact) return exact;
  const lower = segment.toLowerCase();
  return entries.find(
    (entry) =>
      (!requireDirectory || entry.kind === 'directory') &&
      entry.displayName.toLowerCase() === lower,
  );
}

export async function resolveAndExpandExplorerPath(params: {
  workspaceId: string;
  resourceId: string;
  rootEntryId: string;
  relativePath: string;
  folderChildren: Map<string, FilesEntry[]>;
  expandTarget?: boolean;
  isStale: () => boolean;
}): Promise<RevealExplorerPathResult> {
  const {
    workspaceId,
    resourceId,
    rootEntryId,
    relativePath,
    folderChildren,
    expandTarget = false,
    isStale,
  } = params;
  const normalized = normalizeWorkbenchFilePath(relativePath);
  const segments = normalized.split('/').filter(Boolean);
  const expandedIds = new Set<string>();
  const updatedChildren = new Map(folderChildren);
  let loadedAny = false;

  const ensureLoaded = async (parentId: string): Promise<FilesEntry[] | null> => {
    const cached = updatedChildren.get(parentId);
    if (cached) return cached;
    const dir = await listFilesDirectory(workspaceId, resourceId, parentId);
    if (isStale()) return null;
    updatedChildren.set(parentId, dir.entries);
    loadedAny = true;
    return dir.entries;
  };

  if (segments.length === 0) {
    await ensureLoaded(rootEntryId);
    return { found: true, resolvedPath: '', expandedIds, updatedChildren, loadedAny };
  }

  let currentParentId = rootEntryId;
  const canonicalSegments: string[] = [];
  for (let i = 0; i < segments.length - 1; i += 1) {
    const seg = segments[i];
    const entries = await ensureLoaded(currentParentId);
    if (!entries || isStale()) {
      return { found: false, resolvedPath: normalized, expandedIds, updatedChildren, loadedAny };
    }
    const dirEntry = findEntryBySegment(entries, seg, true);
    if (!dirEntry) {
      return { found: false, resolvedPath: normalized, expandedIds, updatedChildren, loadedAny };
    }
    canonicalSegments.push(dirEntry.displayName);
    expandedIds.add(dirEntry.entryId);
    currentParentId = dirEntry.entryId;
  }

  const parentEntries = await ensureLoaded(currentParentId);
  if (!parentEntries || isStale()) {
    return { found: false, resolvedPath: normalized, expandedIds, updatedChildren, loadedAny };
  }
  const targetName = segments[segments.length - 1];
  const targetEntry = targetName
    ? findEntryBySegment(parentEntries, targetName, false)
    : undefined;

  if (targetEntry) {
    canonicalSegments.push(targetEntry.displayName);
    if (expandTarget && targetEntry.kind === 'directory') {
      expandedIds.add(targetEntry.entryId);
      await ensureLoaded(targetEntry.entryId);
    }
  }

  return {
    found: Boolean(targetEntry),
    resolvedPath: targetEntry ? canonicalSegments.join('/') : normalized,
    expandedIds,
    updatedChildren,
    loadedAny,
  };
}

export interface BuildExplorerContextMenuArgs {
  x: number;
  y: number;
  entry: FilesEntry;
  relativePath: string;
  depth: number;
  rootEntryId?: string;
  locale: 'en' | 'es';
  newFileLabel: string;
  newFolderLabel: string;
  onOpenInCenter: (relPath: string) => void;
  onOpenDefault: (relPath: string) => void;
  onReveal: (relPath: string) => void;
  onStartCreate: (parentEntryId: string, parentPath: string, kind: 'file' | 'directory', depth: number) => void;
  onStartRename: (entry: FilesEntry, relPath: string) => void;
  onStartDelete: (entry: FilesEntry, relPath: string) => void;
}

export function buildExplorerContextMenu(args: BuildExplorerContextMenuArgs): ContextMenuState {
  const {
    x,
    y,
    entry,
    relativePath,
    depth,
    rootEntryId,
    locale,
    newFileLabel,
    newFolderLabel,
    onOpenInCenter,
    onOpenDefault,
    onReveal,
    onStartCreate,
    onStartRename,
    onStartDelete,
  } = args;

  const isDir = entry.kind === 'directory';
  const parentPath = relativePath.includes('/')
    ? relativePath.slice(0, relativePath.lastIndexOf('/'))
    : '';
  const parentId = rootEntryId ?? entry.entryId;

  const primaryActions: MenuItem[] = [];
  if (!isDir) {
    primaryActions.push({
      id: 'open-in-center',
      title: locale === 'es' ? 'Abrir en el centro' : 'Open in center',
      action: () => onOpenInCenter(relativePath),
    });
    primaryActions.push({
      id: 'open-default-app',
      title: locale === 'es' ? 'Abrir con app predeterminada' : 'Open with default app',
      action: () => onOpenDefault(relativePath),
    });
  }
  primaryActions.push({
    id: 'reveal-in-explorer',
    title: getRevealTitle(locale),
    action: () => onReveal(relativePath),
  });

  const editActions: MenuItem[] = [
    {
      id: 'new-file',
      title: newFileLabel,
      action: () => onStartCreate(isDir ? entry.entryId : parentId, isDir ? relativePath : parentPath, 'file', isDir ? depth + 1 : depth),
    },
    {
      id: 'new-folder',
      title: newFolderLabel,
      action: () => onStartCreate(isDir ? entry.entryId : parentId, isDir ? relativePath : parentPath, 'directory', isDir ? depth + 1 : depth),
    },
    {
      id: 'rename',
      title: locale === 'es' ? 'Renombrar' : 'Rename',
      action: () => onStartRename(entry, relativePath),
    },
    {
      id: 'delete',
      title: locale === 'es' ? 'Eliminar' : 'Delete',
      action: () => onStartDelete(entry, relativePath),
    },
  ];

  const secondaryActions: MenuItem[] = [
    {
      id: 'copy-relative-path',
      title: locale === 'es' ? 'Copiar ruta relativa' : 'Copy relative path',
      action: () => void navigator.clipboard?.writeText(relativePath).catch(() => {}),
    },
  ];

  return {
    x,
    y,
    header: { title: entry.displayName, subtitle: relativePath },
    sections: [primaryActions, editActions, secondaryActions],
    targetId: entry.entryId,
  };
}
