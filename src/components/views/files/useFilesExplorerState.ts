import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { FilesEntry } from '../../../types';
import {
  createFilesEntry,
  deleteFilesEntry,
  ensureFilesResource,
  listFilesDirectory,
  listWorkspaceEntries,
  openFileDefault,
  renameFilesEntry,
  revealFile,
} from '../../../lib/ipc/files';
import {
  OPEN_RIGHT_DOCK_FILE_EVENT,
  WORKBENCH_ACTIVE_FILE_EVENT,
  consumePendingFilePreview,
  getActiveWorkbenchFile,
  normalizeWorkbenchFilePath,
  openFileInCenterWorkbench,
  type FilePreviewRequest,
  type WorkbenchActiveFileInfo,
} from '../../../lib/filePreviewNav';
import { invokeCommand, isTauriEnvironment } from '../../../lib/ipc';
import { parseFileTarget } from '../../../lib/fileTarget';
import type { ResolvedFileLink } from './filesResolution';
import { invalidateWorkspaceEntriesCache } from '../../../lib/workspaceEntriesCache';
import type { ContextMenuState } from '../../sidebar/types';
import {
  EXPLORER_STALE_AFTER_MS,
  extractFilesErrorCode,
  formatFilesError,
  getAncestorPaths,
  getFilesExplorerSnapshot,
  getParentRelPath,
  setFilesExplorerSnapshot,
} from './filesExplorerCache';
import { resolveAndExpandExplorerPath } from './filesExplorerActions';
import { sortFilesEntries, type FlatTreeItem } from './FilesTreePanel';

const DOTFILES_STORAGE_KEY = 'kite.filesExplorer.showDotfiles.v1';
const FLASH_DURATION_MS = 1200;

export interface PendingCreate {
  parentEntryId: string;
  parentPath: string;
  kind: 'file' | 'directory';
  depth: number;
}

export interface PendingRename {
  entry: FilesEntry;
  relativePath: string;
}

export interface PendingDelete {
  entry: FilesEntry;
  relativePath: string;
}

function loadShowDotfiles(): boolean {
  try {
    const raw = localStorage.getItem(DOTFILES_STORAGE_KEY);
    return raw === null ? true : raw === 'true';
  } catch {
    return true;
  }
}

export function splitRelativeDir(relPath: string): { name: string; dir: string } {
  const idx = relPath.lastIndexOf('/');
  if (idx < 0) return { name: relPath, dir: '' };
  return { name: relPath.slice(idx + 1), dir: relPath.slice(0, idx) };
}

function readWorkbenchPathForWorkspace(workspaceId: string | null): string | null {
  if (!workspaceId) return null;
  const info = getActiveWorkbenchFile();
  if (!info.path) return null;
  if (info.workspaceId && info.workspaceId !== workspaceId) return null;
  return info.path;
}

export function useFilesExplorerState(
  workspaceId: string | null,
  refreshGit: (wsId: string) => Promise<void> | void,
  onSelectWorkspace?: (workspaceId: string) => void,
) {
  const initialSnapshot = useMemo(
    () => getFilesExplorerSnapshot(workspaceId),
    // Seed initial state once per mount; workspace changes handled in effect below.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );
  const initialWbPath = useMemo(
    () => readWorkbenchPathForWorkspace(workspaceId),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [],
  );

  const [resourceId, setResourceId] = useState<string | null>(() => initialSnapshot?.resourceId ?? null);
  const [rootEntry, setRootEntry] = useState<FilesEntry | null>(() => initialSnapshot?.rootEntry ?? null);
  const [folderChildren, setFolderChildren] = useState<Map<string, FilesEntry[]>>(
    () => initialSnapshot?.folderChildren ?? new Map(),
  );
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(
    () => initialSnapshot?.expandedFolders ?? new Set(),
  );
  const [loadingFolders, setLoadingFolders] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [selectedPath, setSelectedPath] = useState<string | null>(
    () => initialWbPath ?? initialSnapshot?.selectedPath ?? null,
  );
  const [lastOpenedFilePath, setLastOpenedFilePath] = useState<string | null>(
    () => initialWbPath ?? initialSnapshot?.lastOpenedFilePath ?? null,
  );
  const [lastOpenedFolderPath, setLastOpenedFolderPath] = useState<string | null>(
    () => getParentRelPath(initialWbPath) ?? initialSnapshot?.lastOpenedFolderPath ?? null,
  );
  const [activeWorkbenchFilePath, setActiveWorkbenchFilePath] = useState<string | null>(initialWbPath);
  const [flashingPath, setFlashingPath] = useState<string | null>(null);
  const [pendingRevealRequest, setPendingRevealRequest] = useState<FilePreviewRequest | null>(null);

  const [searchOpen, setSearchOpen] = useState(false);
  const [searchQuery, setSearchQuery] = useState('');
  const [workspaceFilesIndex, setWorkspaceFilesIndex] = useState<string[] | null>(null);
  const [searchLoading, setSearchLoading] = useState(false);

  const [showDotfiles, setShowDotfiles] = useState<boolean>(loadShowDotfiles);
  const [moreMenuOpen, setMoreMenuOpen] = useState(false);
  const [contextMenu, setContextMenu] = useState<ContextMenuState | null>(null);

  const [pendingCreate, setPendingCreate] = useState<PendingCreate | null>(null);
  const [pendingRename, setPendingRename] = useState<PendingRename | null>(null);
  const [pendingDelete, setPendingDelete] = useState<PendingDelete | null>(null);
  const [inlineDraft, setInlineDraft] = useState('');
  const [mutating, setMutating] = useState(false);

  const treeButtonRefs = useRef<Map<string, HTMLButtonElement>>(new Map());
  const inlineInputRef = useRef<HTMLInputElement | null>(null);
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const searchInFlightRef = useRef(false);
  const initSeqRef = useRef(0);
  const lastSnapshotAtRef = useRef<number>(initialSnapshot?.updatedAt ?? 0);
  const flashTimerRef = useRef<number | null>(null);
  const pendingScrollPathRef = useRef<string | null>(null);

  const stateRef = useRef({
    expandedFolders,
    selectedPath,
    lastOpenedFilePath,
    lastOpenedFolderPath,
  });
  stateRef.current = { expandedFolders, selectedPath, lastOpenedFilePath, lastOpenedFolderPath };
  const folderChildrenRef = useRef(folderChildren);
  folderChildrenRef.current = folderChildren;
  const activeRevealRef = useRef<FilePreviewRequest | null>(null);

  const effectiveActiveFilePath = activeWorkbenchFilePath ?? lastOpenedFilePath;
  const activeAncestors = useMemo(
    () => getAncestorPaths(effectiveActiveFilePath),
    [effectiveActiveFilePath],
  );

  const triggerFlash = useCallback((relPath: string) => {
    if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
    setFlashingPath(relPath);
    pendingScrollPathRef.current = relPath;
    flashTimerRef.current = window.setTimeout(() => {
      flashTimerRef.current = null;
      setFlashingPath((prev) => (prev === relPath ? null : prev));
    }, FLASH_DURATION_MS);
  }, []);

  useEffect(() => () => {
    if (flashTimerRef.current !== null) window.clearTimeout(flashTimerRef.current);
  }, []);

  const initWorkspace = useCallback(async (wsId: string, opts?: { background?: boolean }) => {
    const seq = ++initSeqRef.current;
    if (!opts?.background) setLoading(true);
    setErrorMessage(null);
    try {
      const resource = await ensureFilesResource(wsId);
      if (initSeqRef.current !== seq) return;
      const dir = await listFilesDirectory(wsId, resource.resourceId, resource.root.entryId);
      if (initSeqRef.current !== seq) return;
      const nextChildren = new Map([[resource.root.entryId, dir.entries]]);
      const now = Date.now();
      lastSnapshotAtRef.current = now;
      setResourceId(resource.resourceId);
      setRootEntry(resource.root);
      setFolderChildren((prev) => {
        if (!opts?.background || prev.size === 0) return nextChildren;
        const merged = new Map(prev);
        merged.set(resource.root.entryId, dir.entries);
        return merged;
      });
      const cur = stateRef.current;
      setFilesExplorerSnapshot(wsId, {
        resourceId: resource.resourceId,
        rootEntry: resource.root,
        folderChildren: nextChildren,
        expandedFolders: opts?.background ? cur.expandedFolders : new Set(),
        selectedPath: cur.selectedPath,
        lastOpenedFilePath: cur.lastOpenedFilePath,
        lastOpenedFolderPath: cur.lastOpenedFolderPath,
        updatedAt: now,
      });
    } catch (err) {
      if (initSeqRef.current !== seq) return;
      setErrorMessage(formatFilesError(err));
    } finally {
      if (initSeqRef.current === seq) setLoading(false);
    }
  }, []);

  const loadDirectory = useCallback(
    async (wsId: string, resId: string, parentEntryId: string) => {
      const seq = initSeqRef.current;
      setLoadingFolders((prev) => new Set(prev).add(parentEntryId));
      try {
        const dir = await listFilesDirectory(wsId, resId, parentEntryId);
        if (initSeqRef.current !== seq) return;
        setErrorMessage(null);
        setFolderChildren((prev) => {
          const next = new Map(prev);
          next.set(parentEntryId, dir.entries);
          return next;
        });
      } catch (err) {
        if (initSeqRef.current !== seq) return;
        const code = extractFilesErrorCode(err);
        if (code === 'files_resource_not_found' || code === 'files_entry_not_found') {
          await initWorkspace(wsId);
          return;
        }
        setErrorMessage(formatFilesError(err));
      } finally {
        setLoadingFolders((prev) => {
          const next = new Set(prev);
          next.delete(parentEntryId);
          return next;
        });
      }
    },
    [initWorkspace],
  );

  useEffect(() => {
    setWorkspaceFilesIndex(null);
    setSearchQuery('');
    setPendingCreate(null);
    setPendingRename(null);
    setPendingDelete(null);
    setErrorMessage(null);
    setFlashingPath(null);

    if (!workspaceId) {
      initSeqRef.current += 1;
      setResourceId(null);
      setRootEntry(null);
      setFolderChildren(new Map());
      setExpandedFolders(new Set());
      setSelectedPath(null);
      setLastOpenedFilePath(null);
      setLastOpenedFolderPath(null);
      setActiveWorkbenchFilePath(null);
      setLoading(false);
      return;
    }

    const cached = getFilesExplorerSnapshot(workspaceId);
    const wbPath = readWorkbenchPathForWorkspace(workspaceId);
    setActiveWorkbenchFilePath(wbPath);
    setSelectedPath(wbPath ?? cached?.selectedPath ?? null);
    setLastOpenedFilePath(wbPath ?? cached?.lastOpenedFilePath ?? null);
    setLastOpenedFolderPath(getParentRelPath(wbPath) ?? cached?.lastOpenedFolderPath ?? null);

    if (cached) {
      setResourceId(cached.resourceId);
      setRootEntry(cached.rootEntry);
      setFolderChildren(cached.folderChildren);
      setExpandedFolders(cached.expandedFolders);
      lastSnapshotAtRef.current = cached.updatedAt;
      if (Date.now() - cached.updatedAt >= EXPLORER_STALE_AFTER_MS) {
        void initWorkspace(workspaceId, { background: true });
      }
    } else {
      setResourceId(null);
      setRootEntry(null);
      setFolderChildren(new Map());
      setExpandedFolders(new Set());
      void initWorkspace(workspaceId);
    }

    return () => {
      initSeqRef.current += 1;
    };
  }, [workspaceId, initWorkspace]);

  useEffect(() => {
    const queued = consumePendingFilePreview();
    if (queued?.candidate !== undefined) {
      setPendingRevealRequest(queued);
    }
    const onOpenRightDockFile = (event: Event) => {
      const detail = (event as CustomEvent<FilePreviewRequest | undefined>).detail;
      const consumed = consumePendingFilePreview();
      const next = detail ?? consumed;
      if (next && (typeof next.candidate === 'string' || typeof (next as { relativePath?: unknown }).relativePath === 'string')) {
        const candidate =
          typeof next.candidate === 'string'
            ? next.candidate
            : String((next as { relativePath?: string }).relativePath ?? '');
        setPendingRevealRequest({ ...next, candidate });
      }
    };
    window.addEventListener(OPEN_RIGHT_DOCK_FILE_EVENT, onOpenRightDockFile);
    return () => window.removeEventListener(OPEN_RIGHT_DOCK_FILE_EVENT, onOpenRightDockFile);
  }, []);

  useEffect(() => {
    if (!pendingRevealRequest || !workspaceId || !resourceId || !rootEntry) return;
    if (activeRevealRef.current === pendingRevealRequest) return;
    const req = pendingRevealRequest;
    activeRevealRef.current = req;
    let cancelled = false;
    const seq = initSeqRef.current;

    const run = async () => {
      const parsed = parseFileTarget(req.candidate || '');
      let relPath = normalizeWorkbenchFilePath(parsed.path);
      let isDirTarget = Boolean(req.isDirectory) || /[\\/]$/.test(parsed.path.trim());
      let resolvedWsId = req.workspaceId ?? workspaceId;

      if (isTauriEnvironment() && parsed.path.trim()) {
        try {
          const origin = resolvedWsId
            ? { kind: 'workspace' as const, workspaceId: resolvedWsId }
            : { kind: 'global' as const };
          const resolved = await invokeCommand<ResolvedFileLink>('resolve_file_link', {
            supportedSchemaVersion: 1,
            origin,
            candidate: parsed.path,
          });
          if (cancelled || initSeqRef.current !== seq) return;
          if (resolved) {
            if (resolved.workspaceId) resolvedWsId = resolved.workspaceId;
            if (typeof resolved.relativePath === 'string') {
              relPath = normalizeWorkbenchFilePath(resolved.relativePath);
            }
            if (resolved.kind === 'directory' || resolved.kind === 'file') {
              isDirTarget = resolved.kind === 'directory';
            }
          }
        } catch {
          // Fall back to direct relative path matching when backend link resolution is unavailable.
        }
      }

      if (cancelled || initSeqRef.current !== seq) return;

      if (resolvedWsId && resolvedWsId !== workspaceId && onSelectWorkspace) {
        activeRevealRef.current = null;
        setPendingRevealRequest({
          ...req,
          candidate: relPath,
          workspaceId: resolvedWsId,
          isDirectory: isDirTarget,
        });
        onSelectWorkspace(resolvedWsId);
        return;
      }

      setSearchOpen(false);
      setSearchQuery('');
      try {
        const result = await resolveAndExpandExplorerPath({
          workspaceId,
          resourceId,
          rootEntryId: rootEntry.entryId,
          relativePath: relPath,
          folderChildren: folderChildrenRef.current,
          expandTarget: isDirTarget,
          isStale: () => cancelled || initSeqRef.current !== seq,
        });
        if (cancelled || initSeqRef.current !== seq) return;
        if (result.loadedAny) setFolderChildren(result.updatedChildren);
        if (result.expandedIds.size > 0) {
          setExpandedFolders((prev) => {
            const next = new Set(prev);
            for (const id of result.expandedIds) next.add(id);
            return next;
          });
        }
        const finalPath = result.resolvedPath;
        if (finalPath) {
          setSelectedPath(finalPath);
          if (isDirTarget) {
            setLastOpenedFolderPath(finalPath);
          } else {
            setLastOpenedFilePath(finalPath);
            const parent = getParentRelPath(finalPath);
            if (parent) setLastOpenedFolderPath(parent);
          }
          if (result.found) triggerFlash(finalPath);
        }
      } catch (err) {
        if (!cancelled && initSeqRef.current === seq) {
          setErrorMessage(formatFilesError(err));
        }
      } finally {
        if (activeRevealRef.current === req) activeRevealRef.current = null;
        setPendingRevealRequest((cur) => (cur === req ? null : cur));
      }
    };

    void run();
    return () => {
      cancelled = true;
      if (activeRevealRef.current === req) activeRevealRef.current = null;
    };
  }, [pendingRevealRequest, workspaceId, resourceId, rootEntry, onSelectWorkspace, triggerFlash]);

  useEffect(() => {
    const onActiveFile = (event: Event) => {
      const detail = (event as CustomEvent<WorkbenchActiveFileInfo>).detail;
      if (!detail || !workspaceId) return;
      if (detail.workspaceId && detail.workspaceId !== workspaceId) return;
      setActiveWorkbenchFilePath(detail.path);
      if (detail.path) {
        setSelectedPath(detail.path);
        setLastOpenedFilePath(detail.path);
        const parent = getParentRelPath(detail.path);
        if (parent) setLastOpenedFolderPath(parent);
      }
    };
    window.addEventListener(WORKBENCH_ACTIVE_FILE_EVENT, onActiveFile);
    return () => window.removeEventListener(WORKBENCH_ACTIVE_FILE_EVENT, onActiveFile);
  }, [workspaceId]);

  useEffect(() => {
    if (!workspaceId || !resourceId || !rootEntry) return;
    setFilesExplorerSnapshot(workspaceId, {
      resourceId,
      rootEntry,
      folderChildren,
      expandedFolders,
      selectedPath,
      lastOpenedFilePath,
      lastOpenedFolderPath,
      updatedAt: lastSnapshotAtRef.current || Date.now(),
    });
  }, [
    workspaceId,
    resourceId,
    rootEntry,
    folderChildren,
    expandedFolders,
    selectedPath,
    lastOpenedFilePath,
    lastOpenedFolderPath,
  ]);

  useEffect(() => {
    if (!pendingScrollPathRef.current) return;
    const targetPath = pendingScrollPathRef.current;
    for (const btn of treeButtonRefs.current.values()) {
      if (btn.getAttribute('data-relative-path') === targetPath) {
        btn.scrollIntoView?.({ block: 'nearest' });
        pendingScrollPathRef.current = null;
        break;
      }
    }
  }, [expandedFolders, folderChildren, flashingPath, searchOpen]);

  useEffect(() => {
    if (pendingCreate || pendingRename) {
      inlineInputRef.current?.focus();
      inlineInputRef.current?.select();
    }
  }, [pendingCreate, pendingRename]);

  useEffect(() => {
    if (!searchOpen) return;
    searchInputRef.current?.focus();
    if (!workspaceId || workspaceFilesIndex !== null || searchInFlightRef.current) return;
    let cancelled = false;
    searchInFlightRef.current = true;
    setSearchLoading(true);
    listWorkspaceEntries(workspaceId, { maxFiles: 5000, maxFolders: 1500 })
      .then((res) => {
        if (!cancelled) setWorkspaceFilesIndex(res.files.map((p) => p.replace(/\\/g, '/')));
      })
      .catch(() => {
        if (!cancelled) setWorkspaceFilesIndex([]);
      })
      .finally(() => {
        searchInFlightRef.current = false;
        if (!cancelled) setSearchLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [searchOpen, workspaceId, workspaceFilesIndex]);

  useEffect(() => {
    if (!contextMenu) return;
    const onDown = (event: PointerEvent) => {
      if (!(event.target as HTMLElement | null)?.closest('.ui-menu')) setContextMenu(null);
    };
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setContextMenu(null);
    };
    window.addEventListener('pointerdown', onDown);
    window.addEventListener('keydown', onKey);
    return () => {
      window.removeEventListener('pointerdown', onDown);
      window.removeEventListener('keydown', onKey);
    };
  }, [contextMenu]);

  const toggleShowDotfiles = useCallback(() => {
    setShowDotfiles((prev) => {
      const next = !prev;
      try {
        localStorage.setItem(DOTFILES_STORAGE_KEY, String(next));
      } catch {}
      return next;
    });
  }, []);

  const handleRefresh = useCallback(() => {
    if (!workspaceId) return;
    setWorkspaceFilesIndex(null);
    invalidateWorkspaceEntriesCache(workspaceId);
    void refreshGit(workspaceId);
    if (resourceId && rootEntry) {
      void loadDirectory(workspaceId, resourceId, rootEntry.entryId);
      for (const folderId of expandedFolders) void loadDirectory(workspaceId, resourceId, folderId);
    } else {
      void initWorkspace(workspaceId);
    }
  }, [workspaceId, resourceId, rootEntry, expandedFolders, loadDirectory, initWorkspace, refreshGit]);

  const handleToggleFolder = useCallback(
    (folderId: string, relPath?: string) => {
      setExpandedFolders((prev) => {
        const next = new Set(prev);
        if (next.has(folderId)) {
          next.delete(folderId);
        } else {
          next.add(folderId);
          if (relPath) setLastOpenedFolderPath(relPath);
          if (workspaceId && resourceId && !folderChildren.has(folderId)) {
            void loadDirectory(workspaceId, resourceId, folderId);
          }
        }
        return next;
      });
    },
    [workspaceId, resourceId, folderChildren, loadDirectory],
  );

  const openFileInCenter = useCallback(
    (relPath: string) => {
      setSelectedPath(relPath);
      setLastOpenedFilePath(relPath);
      const parent = getParentRelPath(relPath);
      if (parent) setLastOpenedFolderPath(parent);
      openFileInCenterWorkbench({ path: relPath, workspaceId, preview: true });
    },
    [workspaceId],
  );

  const handleRevealActiveFile = useCallback(async () => {
    if (!workspaceId || !resourceId || !rootEntry || !effectiveActiveFilePath) return;
    setSearchOpen(false);
    setSearchQuery('');
    const seq = initSeqRef.current;
    try {
      const result = await resolveAndExpandExplorerPath({
        workspaceId,
        resourceId,
        rootEntryId: rootEntry.entryId,
        relativePath: effectiveActiveFilePath,
        folderChildren,
        isStale: () => initSeqRef.current !== seq,
      });
      if (initSeqRef.current !== seq) return;
      if (result.loadedAny) setFolderChildren(result.updatedChildren);
      if (result.expandedIds.size > 0) {
        setExpandedFolders((prev) => {
          const next = new Set(prev);
          for (const id of result.expandedIds) next.add(id);
          return next;
        });
      }
      setSelectedPath(effectiveActiveFilePath);
      setLastOpenedFilePath(effectiveActiveFilePath);
      const parent = getParentRelPath(effectiveActiveFilePath);
      if (parent) setLastOpenedFolderPath(parent);
      if (result.found) triggerFlash(effectiveActiveFilePath);
    } catch (err) {
      if (initSeqRef.current === seq) setErrorMessage(formatFilesError(err));
    }
  }, [workspaceId, resourceId, rootEntry, effectiveActiveFilePath, folderChildren, triggerFlash]);

  const handleReveal = useCallback(
    (relPath: string) => {
      if (!workspaceId) return;
      void revealFile({ workspaceId, relativePath: relPath }).catch((err: unknown) => {
        setErrorMessage(formatFilesError(err));
      });
    },
    [workspaceId],
  );

  const handleOpenDefault = useCallback(
    (relPath: string) => {
      if (!workspaceId) return;
      void openFileDefault({ workspaceId, relativePath: relPath }).catch((err: unknown) => {
        setErrorMessage(formatFilesError(err));
      });
    },
    [workspaceId],
  );

  const refreshExpandedDirs = useCallback(async () => {
    if (!workspaceId || !resourceId || !rootEntry) return;
    await loadDirectory(workspaceId, resourceId, rootEntry.entryId);
    for (const folderId of expandedFolders) await loadDirectory(workspaceId, resourceId, folderId);
  }, [workspaceId, resourceId, rootEntry, expandedFolders, loadDirectory]);

  const submitCreate = useCallback(async () => {
    if (!pendingCreate || !workspaceId || !resourceId) return;
    const trimmed = inlineDraft.trim();
    if (!trimmed) {
      setPendingCreate(null);
      return;
    }
    setMutating(true);
    setErrorMessage(null);
    try {
      const res = await createFilesEntry(workspaceId, resourceId, pendingCreate.parentEntryId, trimmed, pendingCreate.kind);
      setExpandedFolders((prev) => new Set(prev).add(pendingCreate.parentEntryId));
      if (pendingCreate.parentPath) setLastOpenedFolderPath(pendingCreate.parentPath);
      await loadDirectory(workspaceId, resourceId, pendingCreate.parentEntryId);
      invalidateWorkspaceEntriesCache(workspaceId);
      setWorkspaceFilesIndex(null);
      void refreshGit(workspaceId);
      setPendingCreate(null);
      setInlineDraft('');
      if (pendingCreate.kind === 'file') {
        const createdRel = pendingCreate.parentPath
          ? `${pendingCreate.parentPath}/${res.entry.displayName}`
          : res.entry.displayName;
        openFileInCenter(createdRel);
      }
    } catch (err) {
      setErrorMessage(formatFilesError(err));
    } finally {
      setMutating(false);
    }
  }, [pendingCreate, workspaceId, resourceId, inlineDraft, loadDirectory, refreshGit, openFileInCenter]);

  const submitRename = useCallback(async () => {
    if (!pendingRename || !workspaceId || !resourceId) return;
    const trimmed = inlineDraft.trim();
    if (!trimmed || trimmed === pendingRename.entry.displayName) {
      setPendingRename(null);
      return;
    }
    setMutating(true);
    setErrorMessage(null);
    try {
      await renameFilesEntry(workspaceId, resourceId, pendingRename.entry.entryId, trimmed);
      invalidateWorkspaceEntriesCache(workspaceId);
      setWorkspaceFilesIndex(null);
      void refreshGit(workspaceId);
      setPendingRename(null);
      setInlineDraft('');
      await refreshExpandedDirs();
    } catch (err) {
      setErrorMessage(formatFilesError(err));
    } finally {
      setMutating(false);
    }
  }, [pendingRename, workspaceId, resourceId, inlineDraft, refreshExpandedDirs, refreshGit]);

  const confirmDelete = useCallback(async () => {
    if (!pendingDelete || !workspaceId || !resourceId) return;
    setMutating(true);
    setErrorMessage(null);
    try {
      await deleteFilesEntry(workspaceId, resourceId, pendingDelete.entry.entryId);
      invalidateWorkspaceEntriesCache(workspaceId);
      setWorkspaceFilesIndex(null);
      void refreshGit(workspaceId);
      setPendingDelete(null);
      await refreshExpandedDirs();
    } catch (err) {
      setErrorMessage(formatFilesError(err));
    } finally {
      setMutating(false);
    }
  }, [pendingDelete, workspaceId, resourceId, refreshExpandedDirs, refreshGit]);

  const flatVisibleItems = useMemo<FlatTreeItem[]>(() => {
    if (!rootEntry) return [];
    const items: FlatTreeItem[] = [];
    const visited = new Set<string>();
    const traverse = (parentId: string, depth: number, currentPath: string) => {
      if (visited.has(parentId) || depth > 40) return;
      visited.add(parentId);
      const raw = folderChildren.get(parentId);
      if (!raw) return;
      const sorted = sortFilesEntries(raw).filter((entry) =>
        showDotfiles ? true : !entry.displayName.startsWith('.'),
      );
      for (const child of sorted) {
        if (child.entryId === parentId) continue;
        const isDir = child.kind === 'directory';
        const isExpanded = expandedFolders.has(child.entryId);
        const childPath = currentPath ? `${currentPath}/${child.displayName}` : child.displayName;
        items.push({ entry: child, depth, currentPath: childPath, parentId, isExpanded });
        if (isDir && isExpanded && !visited.has(child.entryId)) traverse(child.entryId, depth + 1, childPath);
      }
    };
    traverse(rootEntry.entryId, 0, '');
    return items;
  }, [rootEntry, folderChildren, expandedFolders, showDotfiles]);

  const normalizedQuery = searchQuery.trim().toLowerCase();
  const searchMatches = useMemo<string[]>(() => {
    if (!normalizedQuery) return [];
    const source = workspaceFilesIndex ?? [];
    return source
      .filter((relPath) => {
        const { name } = splitRelativeDir(relPath);
        if (!showDotfiles && relPath.split('/').some((seg) => seg.startsWith('.'))) return false;
        return relPath.toLowerCase().includes(normalizedQuery) || name.toLowerCase().includes(normalizedQuery);
      })
      .slice(0, 120);
  }, [normalizedQuery, workspaceFilesIndex, showDotfiles]);

  const handleTreeKeyDown = useCallback(
    (event: React.KeyboardEvent, item: FlatTreeItem) => {
      const idx = flatVisibleItems.findIndex((x) => x.entry.entryId === item.entry.entryId);
      if (idx === -1) return;
      if (event.key === 'ArrowDown') {
        event.preventDefault();
        const next = flatVisibleItems[idx + 1];
        if (next) treeButtonRefs.current.get(next.entry.entryId)?.focus();
      } else if (event.key === 'ArrowUp') {
        event.preventDefault();
        const prev = flatVisibleItems[idx - 1];
        if (prev) treeButtonRefs.current.get(prev.entry.entryId)?.focus();
      } else if (event.key === 'ArrowRight' && item.entry.kind === 'directory') {
        event.preventDefault();
        if (!item.isExpanded) handleToggleFolder(item.entry.entryId, item.currentPath);
      } else if (event.key === 'ArrowLeft') {
        event.preventDefault();
        if (item.entry.kind === 'directory' && item.isExpanded) {
          handleToggleFolder(item.entry.entryId, item.currentPath);
        } else if (item.parentId && item.parentId !== rootEntry?.entryId) {
          treeButtonRefs.current.get(item.parentId)?.focus();
        }
      } else if (event.key === 'F2') {
        event.preventDefault();
        setInlineDraft(item.entry.displayName);
        setPendingRename({ entry: item.entry, relativePath: item.currentPath });
      }
    },
    [flatVisibleItems, handleToggleFolder, rootEntry?.entryId],
  );

  return {
    resourceId,
    rootEntry,
    folderChildren,
    expandedFolders,
    setExpandedFolders,
    loadingFolders,
    loading,
    errorMessage,
    selectedPath,
    effectiveActiveFilePath,
    activeAncestors,
    lastOpenedFolderPath,
    flashingPath,
    searchOpen,
    setSearchOpen,
    searchQuery,
    setSearchQuery,
    normalizedQuery,
    searchMatches,
    searchLoading,
    showDotfiles,
    toggleShowDotfiles,
    moreMenuOpen,
    setMoreMenuOpen,
    contextMenu,
    setContextMenu,
    pendingCreate,
    setPendingCreate,
    pendingRename,
    setPendingRename,
    pendingDelete,
    setPendingDelete,
    inlineDraft,
    setInlineDraft,
    mutating,
    treeButtonRefs,
    inlineInputRef,
    searchInputRef,
    handleRefresh,
    handleToggleFolder,
    openFileInCenter,
    handleRevealActiveFile,
    handleReveal,
    handleOpenDefault,
    submitCreate,
    submitRename,
    confirmDelete,
    handleTreeKeyDown,
  };
}
