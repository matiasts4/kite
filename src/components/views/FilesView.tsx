import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import type {
  FilesEntry,
  FilesResourceResponse,
  FilesDirectoryResponse,
  FilesTextResponse,
  FilesPreviewResponse,
  BootstrapResponse,
} from '../../types';
import {
  invokeCommand,
  revealFile,
  openFileDefault,
  readFilesMediaInfo,
  buildMediaProtocolUrl,
  createFilesEntry,
  renameFilesEntry,
  deleteFilesEntry,
} from '../../lib/ipc';
import { toHex64String, isValidRevision64 } from './files/syntax';
import { CodeEditorPane, OpenFileTab } from './files/CodeEditorPane';
import { resolveMarkdownRelativeCandidate } from './files/MarkdownPreviewPane';
import {
  EMPTY_FILES_NAV_HISTORY,
  type FilesNavHistoryEntry,
  type FilesNavHistoryState,
  canGoBack as canGoBackHistory,
  canGoForward as canGoForwardHistory,
  peekBackTarget,
  peekForwardTarget,
  pruneDeletedFromNavHistory,
  pushNavHistory,
  rebindRenamedInNavHistory,
  stepNavHistory,
} from './files/filesNavHistory';
import { ChangesView } from './files/ChangesView';
import { createWorkspaceGitService, getWorkspaceChangesSignature } from './files/gitTypes';
import { FilesToolbar } from './files/FilesToolbar';
import { FilesTreePanel } from './files/FilesTreePanel';
import { useWorkspaceGit } from './files/useWorkspaceGit';
import { createDiffFileContentsLoader } from '../../lib/diffs/diffFileContents';
import { useFilesAutoSavePreference } from '../../lib/filesAutoSavePreference';
import {
  OPEN_RIGHT_DOCK_FILE_EVENT,
  consumePendingFilePreview,
  FilePreviewRequest,
} from '../../lib/filePreviewNav';
import { externalUrlFromToken, pathCandidateFromToken } from './files/filesLinkUtils';
import { useFilesTabsPersistence } from './files/useFilesTabsPersistence';
import {
  type DockScopeKey,
  getDockScopeState,
  getFilesRuntimeSnapshot,
  setFilesRuntimeSnapshot,
  updateDockScopeFiles,
} from '../dock/dockScopeStore';
import { FilesEmptyState } from './files/FilesEmptyState';
import { invalidateWorkspaceEntriesCache } from '../../lib/workspaceEntriesCache';
import { translate, useMessages } from '../../lib/i18n';
import { filesDiffsMessages } from '../../lib/i18n/messages/filesDiffs';
import './files.css';

interface ResolvedFileLink {
  workspaceId: string;
  resourceId: string;
  entryId: string;
  kind?: 'file' | 'directory';
  relativePath: string;
  displayName: string;
  byteSize?: number;
  line?: number | null;
  column?: number | null;
}

const STREAMABLE_MEDIA_RE =
  /\.(mp4|m4v|webm|mov|ogv|mkv|avi|mp3|wav|ogg|oga|opus|m4a|aac|flac|png|jpe?g|gif|webp|svg|ico|bmp|pdf|tiff?|avif)$/i;
const LEGACY_BASE64_PREVIEW_RE = /\.(png|jpe?g|gif|webp|svg|ico|bmp|pdf|tiff?|avif)$/i;
const UNSUPPORTED_BINARY_RE =
  /\.(flv|wmv|3gp|wma|zip|tar|gz|bz2|xz|7z|rar|iso|dmg|exe|dll|so|dylib|bin|wasm|docx?|xlsx?|pptx?)$/i;

export const MAX_OPEN_FILE_TABS = 12;
export const MAX_FOLDER_CHILDREN_CACHE = 120;
export const MAX_PATH_TO_ENTRY_CACHE = 2000;

export function pruneMapLru<K, V>(map: Map<K, V>, maxEntries: number, protectedKeys?: ReadonlySet<K>): Map<K, V> {
  if (map.size <= maxEntries) return map;
  const next = new Map(map);
  for (const key of next.keys()) {
    if (next.size <= maxEntries) break;
    if (protectedKeys?.has(key)) continue;
    next.delete(key);
  }
  // If still above limit because everything was protected, fall back to evicting oldest entries.
  while (next.size > maxEntries) {
    const oldest = next.keys().next().value;
    if (oldest === undefined) break;
    next.delete(oldest);
  }
  return next;
}

export function rebindOpenFileTabAfterRename(
  tab: OpenFileTab,
  resourceId: string,
  newEntryId: string,
  newName: string,
  newRelativePath: string
): OpenFileTab {
  return {
    ...tab,
    entryId: newEntryId,
    name: newName,
    relativePath: newRelativePath,
    mediaInfo: tab.mediaInfo
      ? {
          ...tab.mediaInfo,
          src: buildMediaProtocolUrl(`${resourceId}/${newEntryId}/${newName}`),
        }
      : tab.mediaInfo,
  };
}

export function appendOpenFileTabLru(
  tabs: OpenFileTab[],
  newTab: OpenFileTab,
  maxTabs: number = MAX_OPEN_FILE_TABS
): OpenFileTab[] {
  const deduped = tabs.filter((t) => t.entryId !== newTab.entryId);
  const combined = [...deduped, newTab];
  if (combined.length <= maxTabs) return combined;
  const next = [...combined];
  while (next.length > maxTabs) {
    // Prefer evicting the oldest clean (unmodified) non-newest tab so unsaved edits are preserved.
    const cleanIdx = next.findIndex(
      (t, idx) => idx < next.length - 1 && t.draftText === t.initialText
    );
    if (cleanIdx === -1) break;
    next.splice(cleanIdx, 1);
  }
  return next;
}

export interface FilesViewProps {
  workspaceId: string | null;
  scopeKey?: DockScopeKey;
  workspaceName?: string;
  workspaces?: Array<{ id: string; name?: string; displayName?: string }>;
  onSelectWorkspace?: (workspaceId: string) => void;
  initialMode?: 'files' | 'changes';
}

interface FilesRuntimeSnapshot {
  workspaceId: string | null;
  mode: 'files' | 'changes';
  openFiles: OpenFileTab[];
  activeFileId: string | null;
  showTree: boolean;
  treeWidth: number;
  resourceId?: string | null;
  rootEntry?: FilesEntry | null;
  folderChildren?: Map<string, FilesEntry[]>;
  expandedFolders?: Set<string>;
  pathToEntryId?: Map<string, string>;
  activeFolderPath?: string;
  navHistory?: FilesNavHistoryState;
}

export const FilesView: React.FC<FilesViewProps> = ({
  workspaceId,
  scopeKey,
  workspaceName,
  workspaces,
  onSelectWorkspace,
  initialMode = 'files',
}) => {
  const { t } = useMessages(filesDiffsMessages);
  const initialRuntime = useMemo(
    () => (scopeKey ? getFilesRuntimeSnapshot<FilesRuntimeSnapshot>(scopeKey) : null),
    // Computed once per mounted scope instance (RightDock keys FilesView by scopeKey)
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [scopeKey]
  );
  const initialPersisted = useMemo(
    () => (scopeKey ? getDockScopeState(scopeKey).files ?? null : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [scopeKey]
  );
  const resolvedInitialWsId =
    initialRuntime?.workspaceId ??
    initialPersisted?.workspaceId ??
    workspaceId ??
    (typeof window !== 'undefined' ? localStorage.getItem('kite.selectedWorkspaceId') : null);

  const [currentWsId, setCurrentWsId] = useState<string | null>(() => resolvedInitialWsId);
  const [mode, setMode] = useState<'files' | 'changes'>(
    () => initialRuntime?.mode ?? initialPersisted?.mode ?? initialMode
  );

  useEffect(() => {
    if (!workspaceId) return;
    if (scopeKey && scopeKey !== 'code') {
      setCurrentWsId((prev) => prev ?? workspaceId);
      return;
    }
    setCurrentWsId(workspaceId);
  }, [workspaceId, scopeKey]);

  const [workspacesList, setWorkspacesList] = useState<Array<{ id: string; name: string }>>(() =>
    (workspaces || []).map((w) => ({
      id: w.id,
      name: w.name ?? w.displayName ?? translate(filesDiffsMessages, 'workspaceFallback'),
    }))
  );

  useEffect(() => {
    if (workspaces && workspaces.length > 0) {
      setWorkspacesList(
        workspaces.map((w) => ({
          id: w.id,
          name: w.name ?? w.displayName ?? translate(filesDiffsMessages, 'workspaceFallback'),
        }))
      );
      return;
    }
    invokeCommand<BootstrapResponse>('bootstrap')
      .then((res) => {
        if (res?.workspaces) {
          setWorkspacesList(res.workspaces.map((w) => ({ id: w.id, name: w.displayName })));
        }
      })
      .catch(() => {});
  }, [workspaces]);

  // Auto-select workspace if none is selected
  useEffect(() => {
    if (!currentWsId && workspacesList.length > 0) {
      const saved = typeof window !== 'undefined' ? localStorage.getItem('kite.selectedWorkspaceId') : null;
      const target = (saved && workspacesList.some((w) => w.id === saved)) ? saved : workspacesList[0].id;
      setCurrentWsId(target);
      onSelectWorkspace?.(target);
    }
  }, [currentWsId, workspacesList, onSelectWorkspace]);

  // Persist global selected workspace only in Code/unscoped mode so thread Files stay isolated
  useEffect(() => {
    if (currentWsId && (!scopeKey || scopeKey === 'code')) {
      try {
        localStorage.setItem('kite.selectedWorkspaceId', currentWsId);
      } catch {}
    }
  }, [currentWsId, scopeKey]);

  const activeWorkspace = useMemo(() => {
    if (!currentWsId) return null;
    const found = workspacesList.find((w) => w.id === currentWsId);
    return found || { id: currentWsId, name: workspaceName || t('workspaceFallback') };
  }, [currentWsId, workspacesList, workspaceName, t]);

  // Tree & Editor State (hydrated immediately from per-scope runtime snapshot when returning to a thread)
  const runtimeMatchesInitialWs = Boolean(
    initialRuntime && initialRuntime.workspaceId === resolvedInitialWsId
  );
  const [resourceId, setResourceId] = useState<string | null>(() =>
    runtimeMatchesInitialWs ? (initialRuntime?.resourceId ?? null) : null
  );
  const [rootEntry, setRootEntry] = useState<FilesEntry | null>(() =>
    runtimeMatchesInitialWs ? (initialRuntime?.rootEntry ?? null) : null
  );
  const [folderChildren, setFolderChildren] = useState<Map<string, FilesEntry[]>>(() =>
    runtimeMatchesInitialWs && initialRuntime?.folderChildren
      ? new Map(initialRuntime.folderChildren)
      : new Map()
  );
  const [expandedFolders, setExpandedFolders] = useState<Set<string>>(() =>
    runtimeMatchesInitialWs && initialRuntime?.expandedFolders
      ? new Set(initialRuntime.expandedFolders)
      : new Set()
  );
  const [loadingFolders, setLoadingFolders] = useState<Set<string>>(new Set());
  const [loading, setLoading] = useState<boolean>(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);

  const [pathToEntryId, setPathToEntryId] = useState<Map<string, string>>(() =>
    runtimeMatchesInitialWs && initialRuntime?.pathToEntryId
      ? new Map(initialRuntime.pathToEntryId)
      : new Map()
  );
  const [activeFolderPath, setActiveFolderPath] = useState<string>(() =>
    runtimeMatchesInitialWs ? (initialRuntime?.activeFolderPath ?? '') : ''
  );
  const [folderRevealTarget, setFolderRevealTarget] = useState<{
    entryId: string;
    nonce: number;
  } | null>(null);
  const folderRevealNonceRef = useRef<number>(0);
  const initWorkspacePromiseRef = useRef<{ wsId: string; promise: Promise<void> } | null>(null);

  const [openFiles, setOpenFiles] = useState<OpenFileTab[]>(() =>
    initialRuntime && initialRuntime.workspaceId === resolvedInitialWsId
      ? initialRuntime.openFiles
      : []
  );
  const [activeFileId, setActiveFileId] = useState<string | null>(() =>
    initialRuntime && initialRuntime.workspaceId === resolvedInitialWsId
      ? initialRuntime.activeFileId
      : null
  );
  const [navHistory, setNavHistory] = useState<FilesNavHistoryState>(() =>
    runtimeMatchesInitialWs && initialRuntime?.navHistory
      ? initialRuntime.navHistory
      : EMPTY_FILES_NAV_HISTORY
  );
  const navHistoryRef = useRef<FilesNavHistoryState>(navHistory);
  navHistoryRef.current = navHistory;

  const recordNavEntry = useCallback((entry: FilesNavHistoryEntry) => {
    setNavHistory((prev) => {
      const next = pushNavHistory(prev, entry);
      navHistoryRef.current = next;
      return next;
    });
  }, []);
  const [targetLine, setTargetLine] = useState<number | null>(null);

  const [showTree, setShowTree] = useState<boolean>(
    () => initialRuntime?.showTree ?? initialPersisted?.showTree ?? true
  );
  const [treeWidth, setTreeWidth] = useState<number>(
    () => initialRuntime?.treeWidth ?? initialPersisted?.treeWidth ?? 210
  );
  const [isEditMode, setIsEditMode] = useState<boolean>(false);
  const [autoSave, setAutoSave] = useFilesAutoSavePreference();
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [loadingContent, setLoadingContent] = useState<boolean>(false);

  const isResizingRef = useRef<boolean>(false);
  const activeTab = openFiles.find((f) => f.entryId === activeFileId) || null;
  const isModified = activeTab ? activeTab.draftText !== activeTab.initialText : false;

  // Git Controller
  const [changesRefreshNonce, setChangesRefreshNonce] = useState<number>(0);
  const changesGitService = useMemo(() => createWorkspaceGitService(), []);
  const {
    gitChanges,
    gitLoading,
    gitError,
    selectedDiffPath,
    diffData,
    diffLoading,
    diffError,
    gitBusy,
    gitWriteError,
    commitDraft,
    setCommitDraft,
    setSelectedDiffPath,
    setGitWriteError,
    refreshGit,
    handleToggleStage,
    handleStageAll,
    handleUnstageAll,
    handleDiscardChanges,
    handleCommit,
    handlePull,
    handlePush,
  } = useWorkspaceGit(currentWsId, changesGitService);

  const gitChangesSignature = useMemo(() => getWorkspaceChangesSignature(gitChanges), [gitChanges]);
  const prevGitStateRef = useRef<{ sig: string; loading: boolean; busy: string | null }>({
    sig: gitChangesSignature,
    loading: gitLoading,
    busy: gitBusy,
  });

  useEffect(() => {
    const prev = prevGitStateRef.current;
    const sigChanged = prev.sig !== '' && prev.sig !== gitChangesSignature;
    const finishedRefresh = prev.loading && !gitLoading;
    const finishedMutation = prev.busy !== null && gitBusy === null;
    prevGitStateRef.current = {
      sig: gitChangesSignature,
      loading: gitLoading,
      busy: gitBusy,
    };
    if (sigChanged || finishedRefresh || finishedMutation) {
      setChangesRefreshNonce((n) => n + 1);
    }
  }, [gitChangesSignature, gitLoading, gitBusy]);

  const changesLoadDiffFiles = useMemo(() => {
    if (!currentWsId) return undefined;
    return createDiffFileContentsLoader(
      `${currentWsId}:${changesRefreshNonce}`,
      (oldPath, newPath) =>
        changesGitService.readWorkspaceDiffFileContents?.(currentWsId, oldPath, newPath) ??
        Promise.resolve({ oldContent: null, newContent: null })
    );
  }, [currentWsId, changesRefreshNonce, changesGitService]);

  // Initialize workspace files
  const initWorkspaceFiles = useCallback(async (wsId: string) => {
    const task = (async () => {
      setLoading(true);
      setErrorMessage(null);
      setFolderChildren(new Map());
      setExpandedFolders(new Set());
      setPathToEntryId(new Map());
      setActiveFolderPath('');
      try {
        const res = await invokeCommand<FilesResourceResponse>('ensure_files_resource', {
          supportedSchemaVersion: 1,
          workspaceId: wsId,
        });
        setResourceId(res.resourceId);
        setRootEntry(res.root);

        if (res.root && res.root.kind === 'directory') {
          const rootPathMap = new Map<string, string>([['', res.root.entryId]]);
          const dir = await invokeCommand<FilesDirectoryResponse>('list_files_directory', {
            supportedSchemaVersion: 1,
            workspaceId: wsId,
            resourceId: res.resourceId,
            parentEntryId: res.root.entryId,
            entryId: res.root.entryId,
          });

          for (const entry of dir.entries) {
            rootPathMap.set(entry.displayName, entry.entryId);
          }

          setPathToEntryId(rootPathMap);
          setFolderChildren(new Map([[res.root.entryId, dir.entries]]));
          setExpandedFolders(new Set([res.root.entryId]));
        }
      } catch (err: unknown) {
        const errObj = err as { message?: string };
        setErrorMessage(errObj?.message || translate(filesDiffsMessages, 'errInitWorkspaceFiles'));
      } finally {
        setLoading(false);
      }
    })();
    initWorkspacePromiseRef.current = { wsId, promise: task };
    try {
      await task;
    } finally {
      if (initWorkspacePromiseRef.current?.promise === task) {
        initWorkspacePromiseRef.current = null;
      }
    }
  }, []);

  const hydratedTreeWsRef = useRef<string | null>(
    runtimeMatchesInitialWs && initialRuntime?.resourceId && initialRuntime?.rootEntry
      ? resolvedInitialWsId
      : null
  );

  useEffect(() => {
    if (currentWsId) {
      if (hydratedTreeWsRef.current === currentWsId) {
        hydratedTreeWsRef.current = null;
        return;
      }
      void initWorkspaceFiles(currentWsId);
    } else {
      setResourceId(null);
      setRootEntry(null);
      setFolderChildren(new Map());
      setOpenFiles([]);
      setActiveFileId(null);
      setPathToEntryId(new Map());
      setActiveFolderPath('');
    }
  }, [currentWsId, initWorkspaceFiles]);

  // Window Focus Auto-Refresh (debounced to avoid blocking when unminimizing)
  useEffect(() => {
    let timer: any = null;
    const handleFocus = () => {
      if (currentWsId) {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => {
          void refreshGit(currentWsId);
        }, 1200);
      }
    };
    window.addEventListener('focus', handleFocus);
    return () => {
      if (timer) clearTimeout(timer);
      window.removeEventListener('focus', handleFocus);
    };
  }, [currentWsId, refreshGit]);

  // Menu State Sync
  useEffect(() => {
    const menuState = {
      supportedSchemaVersion: 1,
      ready: Boolean(currentWsId),
      blocked: !currentWsId,
      newItem: null,
      sidebarOpen: true,
      canShowFiles: Boolean(currentWsId && resourceId),
      canCheckForUpdates: false,
    };
    void invokeCommand('set_app_menu_state', menuState).catch(() => {});
    return () => {
      void invokeCommand('set_app_menu_state', {
        supportedSchemaVersion: 1,
        ready: false,
        blocked: true,
        newItem: null,
        sidebarOpen: false,
        canShowFiles: false,
        canCheckForUpdates: false,
      }).catch(() => {});
    };
  }, [currentWsId, resourceId]);

  // Toggle Folder
  const handleToggleFolder = useCallback(
    async (folderEntryId: string, folderRelativePath: string) => {
      if (!currentWsId || !resourceId) return;

      setActiveFolderPath(folderRelativePath);

      if (expandedFolders.has(folderEntryId)) {
        setExpandedFolders((prev) => {
          const next = new Set(prev);
          next.delete(folderEntryId);
          return next;
        });
        return;
      }

      setExpandedFolders((prev) => new Set(prev).add(folderEntryId));

      if (!folderChildren.has(folderEntryId)) {
        setLoadingFolders((prev) => new Set(prev).add(folderEntryId));
        try {
          const dir = await invokeCommand<FilesDirectoryResponse>('list_files_directory', {
            supportedSchemaVersion: 1,
            workspaceId: currentWsId,
            resourceId,
            parentEntryId: folderEntryId,
            entryId: folderEntryId,
          });

          setFolderChildren((prev) => {
            const next = new Map(prev);
            next.delete(folderEntryId);
            next.set(folderEntryId, dir.entries);
            return pruneMapLru(next, MAX_FOLDER_CHILDREN_CACHE, expandedFolders);
          });
          setPathToEntryId((prevPath) => {
            const next = new Map(prevPath);
            for (const item of dir.entries) {
              const fullItemPath = folderRelativePath
                ? `${folderRelativePath}/${item.displayName}`
                : item.displayName;
              next.delete(fullItemPath);
              next.set(fullItemPath, item.entryId);
            }
            return pruneMapLru(next, MAX_PATH_TO_ENTRY_CACHE);
          });
        } catch (err: unknown) {
          const errObj = err as { message?: string };
          setErrorMessage(errObj?.message || translate(filesDiffsMessages, 'errListDirectory'));
        } finally {
          setLoadingFolders((prev) => {
            const next = new Set(prev);
            next.delete(folderEntryId);
            return next;
          });
        }
      }
    },
    [currentWsId, resourceId, expandedFolders, folderChildren]
  );

  // Reveal and expand a target folder inside the Files tree (used by chat/doc folder links)
  const revealFolderInTree = useCallback(
    async (
      wsId: string,
      resolvedResourceId: string,
      targetRelativePath: string,
      switchedWorkspace: boolean
    ) => {
      setMode('files');
      setShowTree(true);

      if (!switchedWorkspace && initWorkspacePromiseRef.current?.wsId === wsId) {
        await initWorkspacePromiseRef.current.promise;
      }

      const ensured = await invokeCommand<FilesResourceResponse>('ensure_files_resource', {
        supportedSchemaVersion: 1,
        workspaceId: wsId,
        resourceId: resolvedResourceId,
      });
      const effectiveResourceId = ensured.resourceId || resolvedResourceId;
      const root = ensured.root;
      if (!root) {
        return;
      }

      const loadedChildren = new Map<string, FilesEntry[]>();
      const loadedPaths = new Map<string, string>([['', root.entryId]]);
      const expandedToAdd = new Set<string>([root.entryId]);

      const segments = targetRelativePath
        .replace(/\\/g, '/')
        .split('/')
        .filter((seg) => Boolean(seg) && seg !== '.');

      let currentParentId = root.entryId;
      let accumulatedPath = '';

      for (const segment of segments) {
        const dir = await invokeCommand<FilesDirectoryResponse>('list_files_directory', {
          supportedSchemaVersion: 1,
          workspaceId: wsId,
          resourceId: effectiveResourceId,
          parentEntryId: currentParentId,
          entryId: currentParentId,
        });
        loadedChildren.set(currentParentId, dir.entries);
        for (const item of dir.entries) {
          const itemPath = accumulatedPath
            ? `${accumulatedPath}/${item.displayName}`
            : item.displayName;
          loadedPaths.set(itemPath, item.entryId);
        }

        const matched =
          dir.entries.find((e) => e.kind === 'directory' && e.displayName === segment) ??
          dir.entries.find(
            (e) =>
              e.kind === 'directory' &&
              e.displayName.toLowerCase() === segment.toLowerCase()
          );
        if (!matched) {
          break;
        }
        currentParentId = matched.entryId;
        accumulatedPath = accumulatedPath
          ? `${accumulatedPath}/${matched.displayName}`
          : matched.displayName;
        expandedToAdd.add(matched.entryId);
      }

      // List the destination folder itself so its immediate contents are visible right away
      const targetDir = await invokeCommand<FilesDirectoryResponse>('list_files_directory', {
        supportedSchemaVersion: 1,
        workspaceId: wsId,
        resourceId: effectiveResourceId,
        parentEntryId: currentParentId,
        entryId: currentParentId,
      });
      loadedChildren.set(currentParentId, targetDir.entries);
      for (const item of targetDir.entries) {
        const itemPath = accumulatedPath
          ? `${accumulatedPath}/${item.displayName}`
          : item.displayName;
        loadedPaths.set(itemPath, item.entryId);
      }

      setResourceId(effectiveResourceId);
      setRootEntry(root);
      setFolderChildren((prev) => {
        const next = switchedWorkspace ? new Map<string, FilesEntry[]>() : new Map(prev);
        for (const [k, v] of loadedChildren.entries()) {
          next.delete(k);
          next.set(k, v);
        }
        return pruneMapLru(next, MAX_FOLDER_CHILDREN_CACHE, expandedToAdd);
      });
      setPathToEntryId((prev) => {
        const next = switchedWorkspace ? new Map<string, string>() : new Map(prev);
        for (const [k, v] of loadedPaths.entries()) {
          next.delete(k);
          next.set(k, v);
        }
        return pruneMapLru(next, MAX_PATH_TO_ENTRY_CACHE);
      });
      setExpandedFolders((prev) => {
        const next = switchedWorkspace ? new Set<string>() : new Set(prev);
        for (const id of expandedToAdd) {
          next.add(id);
        }
        return next;
      });
      setActiveFolderPath(accumulatedPath);
      folderRevealNonceRef.current += 1;
      setFolderRevealTarget({
        entryId: currentParentId,
        nonce: folderRevealNonceRef.current,
      });
    },
    []
  );

  // Open File or Folder Candidate
  const openCandidate = useCallback(
    async (req: FilePreviewRequest, options?: { recordHistory?: boolean }) => {
      const shouldRecordHistory = options?.recordHistory !== false;
      setMode('files');
      const origin = req.workspaceId || currentWsId
        ? { kind: 'workspace', workspaceId: req.workspaceId || currentWsId }
        : { kind: 'global' };

      setLoadingContent(true);
      setFileError(null);

      try {
        const primaryCandidate = req.baseRelativePath
          ? resolveMarkdownRelativeCandidate(req.baseRelativePath, req.candidate)
          : req.candidate;

        let link: ResolvedFileLink | null = null;
        const candidatesToTry: string[] = [primaryCandidate];
        if (
          req.baseRelativePath &&
          primaryCandidate === req.candidate &&
          !/^(?:https?|mailto|file|sidecar):/i.test(req.candidate.trim()) &&
          !/^[a-zA-Z]:[\\/]/.test(req.candidate.trim()) &&
          !req.candidate.trim().startsWith('/') &&
          !req.candidate.trim().startsWith('\\')
        ) {
          const normalizedBase = req.baseRelativePath.replace(/\\/g, '/');
          const lastSlash = normalizedBase.lastIndexOf('/');
          if (lastSlash > 0) {
            const siblingCandidate = `${normalizedBase.slice(0, lastSlash)}/${req.candidate.trim()}`;
            candidatesToTry.unshift(siblingCandidate);
          }
        }

        let lastResolveErr: unknown = null;
        for (const cand of candidatesToTry) {
          try {
            const resolved = await invokeCommand<ResolvedFileLink>('resolve_file_link', {
              supportedSchemaVersion: 1,
              origin,
              candidate: cand,
            });
            if (resolved?.entryId && resolved.resourceId && resolved.workspaceId) {
              link = resolved;
              break;
            }
          } catch (resolveErr) {
            lastResolveErr = resolveErr;
          }
        }

        if (!link) {
          if (lastResolveErr) throw lastResolveErr;
          throw new Error(
            translate(filesDiffsMessages, 'errResolveFile', { candidate: req.candidate })
          );
        }

        const switchedWorkspace =
          link.workspaceId !== currentWsId && link.workspaceId !== 'global-files';

        if (link.kind === 'directory') {
          if (switchedWorkspace) {
            hydratedTreeWsRef.current = link.workspaceId;
            if (onSelectWorkspace) {
              onSelectWorkspace(link.workspaceId);
            }
            setCurrentWsId(link.workspaceId);
          }
          await revealFolderInTree(
            link.workspaceId,
            link.resourceId,
            link.relativePath,
            switchedWorkspace
          );
          if (shouldRecordHistory) {
            recordNavEntry({
              kind: 'folder',
              workspaceId: link.workspaceId,
              entryId: link.entryId,
              relativePath: link.relativePath,
              displayName: link.displayName || translate(filesDiffsMessages, 'workspaceFallback'),
            });
          }
          setLoadingContent(false);
          return;
        }

        setFolderRevealTarget(null);
        if (req.collapseTree) {
          setShowTree(false);
        }

        const effectiveLine = link.line ?? req.line ?? null;
        setTargetLine(effectiveLine);

        if (switchedWorkspace) {
          if (onSelectWorkspace) {
            onSelectWorkspace(link.workspaceId);
          }
          setCurrentWsId(link.workspaceId);
        }
        setResourceId(link.resourceId);

        const recordOpenedFile = (entryIdVal: string, relativePathVal: string, displayNameVal: string) => {
          if (!shouldRecordHistory) return;
          recordNavEntry({
            kind: 'file',
            workspaceId: link.workspaceId,
            entryId: entryIdVal,
            relativePath: relativePathVal,
            displayName: displayNameVal,
          });
        };

        const existing = openFiles.find(
          (f) => f.entryId === link.entryId || f.relativePath === link.relativePath
        );
        if (existing) {
          if (existing.mediaInfo || existing.previewData || existing.isUnsupportedBinary) {
            setIsEditMode(false);
          }
          setActiveFileId(existing.entryId);
          recordOpenedFile(existing.entryId, existing.relativePath, existing.name);
          setLoadingContent(false);
          return;
        }

        if (STREAMABLE_MEDIA_RE.test(link.displayName)) {
          try {
            const mediaInfo = await readFilesMediaInfo(
              link.workspaceId,
              link.resourceId,
              link.entryId
            );
            const src = buildMediaProtocolUrl(mediaInfo.protocolPath);
            const newTab: OpenFileTab = {
              entryId: link.entryId,
              name: link.displayName,
              relativePath: link.relativePath,
              revision: '',
              draftText: '',
              initialText: '',
              byteSize: mediaInfo.byteSize,
              mediaInfo: {
                kind: mediaInfo.kind,
                mime: mediaInfo.mime,
                src,
                byteSize: mediaInfo.byteSize,
              },
              previewData: null,
            };

            setIsEditMode(false);
            setOpenFiles((prev) => appendOpenFileTabLru(prev, newTab));
            setActiveFileId(link.entryId);
            recordOpenedFile(link.entryId, link.relativePath, link.displayName);
            setLoadingContent(false);
            return;
          } catch (err) {
            console.warn('[FilesView] Media info IPC failed, trying legacy preview fallback:', err);
          }

          if (LEGACY_BASE64_PREVIEW_RE.test(link.displayName)) {
            try {
              const preview = await invokeCommand<FilesPreviewResponse>('read_files_preview', {
                supportedSchemaVersion: 1,
                workspaceId: link.workspaceId,
                resourceId: link.resourceId,
                entryId: link.entryId,
              });

              const newTab: OpenFileTab = {
                entryId: link.entryId,
                name: link.displayName,
                relativePath: link.relativePath,
                revision: '',
                draftText: '',
                initialText: '',
                byteSize: preview.byteSize ?? link.byteSize,
                previewData: {
                  mime: preview.mime,
                  base64: preview.base64,
                  byteSize: preview.byteSize ?? link.byteSize,
                },
              };

              setIsEditMode(false);
              setOpenFiles((prev) => appendOpenFileTabLru(prev, newTab));
              setActiveFileId(link.entryId);
              recordOpenedFile(link.entryId, link.relativePath, link.displayName);
              setLoadingContent(false);
              return;
            } catch (err) {
              console.warn('[FilesView] Legacy base64 preview IPC failed:', err);
            }
          }

          const fallbackTab: OpenFileTab = {
            entryId: link.entryId,
            name: link.displayName,
            relativePath: link.relativePath,
            revision: '',
            draftText: '',
            initialText: '',
            byteSize: link.byteSize,
            previewData: null,
            mediaInfo: null,
            isUnsupportedBinary: true,
          };
          setIsEditMode(false);
          setOpenFiles((prev) => appendOpenFileTabLru(prev, fallbackTab));
          setActiveFileId(link.entryId);
          recordOpenedFile(link.entryId, link.relativePath, link.displayName);
          setLoadingContent(false);
          return;
        }

        if (UNSUPPORTED_BINARY_RE.test(link.displayName)) {
          const newTab: OpenFileTab = {
            entryId: link.entryId,
            name: link.displayName,
            relativePath: link.relativePath,
            revision: '',
            draftText: '',
            initialText: '',
            byteSize: link.byteSize,
            previewData: null,
            mediaInfo: null,
            isUnsupportedBinary: true,
          };

          setIsEditMode(false);
          setOpenFiles((prev) => appendOpenFileTabLru(prev, newTab));
          setActiveFileId(link.entryId);
          recordOpenedFile(link.entryId, link.relativePath, link.displayName);
          setLoadingContent(false);
          return;
        }

        try {
          const textRes = await invokeCommand<FilesTextResponse>('read_files_text', {
            supportedSchemaVersion: 1,
            workspaceId: link.workspaceId,
            resourceId: link.resourceId,
            entryId: link.entryId,
          });

          const newTab: OpenFileTab = {
            entryId: link.entryId,
            name: link.displayName,
            relativePath: link.relativePath,
            revision: textRes.revision || '',
            draftText: textRes.text,
            initialText: textRes.text,
            encoding: textRes.encoding,
            lineEnding: textRes.lineEnding,
            byteSize: link.byteSize,
            previewData: null,
            mediaInfo: null,
          };

          setOpenFiles((prev) => appendOpenFileTabLru(prev, newTab));
          setActiveFileId(link.entryId);
          recordOpenedFile(link.entryId, link.relativePath, link.displayName);
        } catch (textErr) {
          console.warn('[FilesView] Text read failed, trying preview fallback:', textErr);
          try {
            const preview = await invokeCommand<FilesPreviewResponse>('read_files_preview', {
              supportedSchemaVersion: 1,
              workspaceId: link.workspaceId,
              resourceId: link.resourceId,
              entryId: link.entryId,
            });

            const newTab: OpenFileTab = {
              entryId: link.entryId,
              name: link.displayName,
              relativePath: link.relativePath,
              revision: '',
              draftText: '',
              initialText: '',
              byteSize: preview.byteSize ?? link.byteSize,
              previewData: {
                mime: preview.mime,
                base64: preview.base64,
                byteSize: preview.byteSize ?? link.byteSize,
              },
            };

            setIsEditMode(false);
            setOpenFiles((prev) => appendOpenFileTabLru(prev, newTab));
            setActiveFileId(link.entryId);
            recordOpenedFile(link.entryId, link.relativePath, link.displayName);
          } catch (previewErr) {
            console.warn('[FilesView] Binary fallback opened for non-previewable file:', previewErr);
            const newTab: OpenFileTab = {
              entryId: link.entryId,
              name: link.displayName,
              relativePath: link.relativePath,
              revision: '',
              draftText: '',
              initialText: '',
              byteSize: link.byteSize,
              previewData: null,
              mediaInfo: null,
              isUnsupportedBinary: true,
            };

            setIsEditMode(false);
            setOpenFiles((prev) => appendOpenFileTabLru(prev, newTab));
            setActiveFileId(link.entryId);
            recordOpenedFile(link.entryId, link.relativePath, link.displayName);
          }
        }
      } catch (err: unknown) {
        const errObj = err as { message?: string };
        setFileError(
          errObj?.message ||
            translate(filesDiffsMessages, 'errOpenCandidate', { candidate: req.candidate })
        );
      } finally {
        setLoadingContent(false);
      }
    },
    [currentWsId, onSelectWorkspace, openFiles, revealFolderInTree, recordNavEntry]
  );

  const handleNavigateHistory = useCallback(
    async (delta: -1 | 1) => {
      const { state: nextState, target } = stepNavHistory(navHistoryRef.current, delta);
      if (!target) return;
      navHistoryRef.current = nextState;
      setNavHistory(nextState);
      setMode('files');

      if (target.kind === 'folder') {
        await openCandidate(
          {
            candidate: target.relativePath || '.',
            workspaceId: target.workspaceId,
            collapseTree: false,
          },
          { recordHistory: false }
        );
        return;
      }

      const existing =
        target.workspaceId === currentWsId
          ? openFiles.find(
              (f) => f.entryId === target.entryId || f.relativePath === target.relativePath
            )
          : undefined;
      if (existing) {
        if (existing.mediaInfo || existing.previewData || existing.isUnsupportedBinary) {
          setIsEditMode(false);
        }
        setActiveFileId(existing.entryId);
        setTargetLine(null);
        return;
      }

      await openCandidate(
        {
          candidate: target.relativePath,
          workspaceId: target.workspaceId,
          collapseTree: false,
        },
        { recordHistory: false }
      );
    },
    [currentWsId, openFiles, openCandidate]
  );

  const handleOpenFile = useCallback(
    async (entry: FilesEntry, parentPath = '') => {
      const relPath = parentPath ? `${parentPath}/${entry.displayName}` : entry.displayName;
      await openCandidate({
        candidate: relPath,
        workspaceId: currentWsId,
        collapseTree: false,
      });
    },
    [currentWsId, openCandidate]
  );

  const handleRevealFile = useCallback(
    (relPath: string) => {
      if (!currentWsId) return;
      void revealFile({ workspaceId: currentWsId, relativePath: relPath });
    },
    [currentWsId]
  );

  const handleOpenDefaultApp = useCallback(
    (relPath: string) => {
      if (!currentWsId) return;
      void openFileDefault({ workspaceId: currentWsId, relativePath: relPath });
    },
    [currentWsId]
  );

  const refreshDirectory = useCallback(
    async (parentEntryId: string, parentRelativePath: string) => {
      if (!currentWsId || !resourceId) return;
      try {
        const dir = await invokeCommand<FilesDirectoryResponse>('list_files_directory', {
          supportedSchemaVersion: 1,
          workspaceId: currentWsId,
          resourceId,
          parentEntryId,
          entryId: parentEntryId,
        });
        setFolderChildren((prev) => {
          const next = new Map(prev);
          next.set(parentEntryId, dir.entries);
          return pruneMapLru(next, MAX_FOLDER_CHILDREN_CACHE, expandedFolders);
        });
        setPathToEntryId((prevPath) => {
          const next = new Map(prevPath);
          for (const item of dir.entries) {
            const fullPath = parentRelativePath
              ? `${parentRelativePath}/${item.displayName}`
              : item.displayName;
            next.set(fullPath, item.entryId);
          }
          return pruneMapLru(next, MAX_PATH_TO_ENTRY_CACHE);
        });
      } catch (err) {
        console.warn('[FilesView] Directory refresh failed:', err);
      }
    },
    [currentWsId, resourceId, expandedFolders]
  );

  const handleCreateEntry = useCallback(
    async (
      parentEntryId: string,
      parentPath: string,
      name: string,
      kind: 'file' | 'directory'
    ) => {
      if (!currentWsId || !resourceId) return;
      const res = await createFilesEntry(currentWsId, resourceId, parentEntryId, name, kind);
      setExpandedFolders((prev) => new Set(prev).add(parentEntryId));
      await refreshDirectory(parentEntryId, parentPath);
      setStatusMessage(
        kind === 'directory'
          ? translate(filesDiffsMessages, 'statusCreatedFolder', { name })
          : translate(filesDiffsMessages, 'statusCreatedFile', { name })
      );
      setTimeout(() => setStatusMessage(null), 2500);
      invalidateWorkspaceEntriesCache(currentWsId);
      void refreshGit(currentWsId);
      if (kind === 'file') {
        await openCandidate({
          candidate: res.relativePath,
          workspaceId: currentWsId,
          collapseTree: false,
        });
      }
    },
    [currentWsId, resourceId, refreshDirectory, refreshGit, openCandidate]
  );

  const handleRenameEntry = useCallback(
    async (entry: FilesEntry, oldRelativePath: string, newName: string) => {
      if (!currentWsId || !resourceId) return;
      const res = await renameFilesEntry(currentWsId, resourceId, entry.entryId, newName);
      const parentPath = oldRelativePath.includes('/')
        ? oldRelativePath.slice(0, oldRelativePath.lastIndexOf('/'))
        : '';
      const parentId = pathToEntryId.get(parentPath) ?? rootEntry?.entryId ?? null;

      setOpenFiles((prev) =>
        prev.map((tab) => {
          if (tab.entryId === entry.entryId || tab.relativePath === oldRelativePath) {
            return rebindOpenFileTabAfterRename(
              tab,
              resourceId,
              res.entry.entryId,
              res.entry.displayName,
              res.relativePath
            );
          }
          if (entry.kind === 'directory' && tab.relativePath.startsWith(`${oldRelativePath}/`)) {
            const suffix = tab.relativePath.slice(oldRelativePath.length + 1);
            return {
              ...tab,
              relativePath: `${res.relativePath}/${suffix}`,
            };
          }
          return tab;
        })
      );

      if (activeFileId === entry.entryId) {
        setActiveFileId(res.entry.entryId);
      }

      setNavHistory((prev) => {
        const next = rebindRenamedInNavHistory(
          prev,
          oldRelativePath,
          res.relativePath,
          res.entry.entryId,
          res.entry.displayName
        );
        navHistoryRef.current = next;
        return next;
      });

      if (entry.kind === 'directory') {
        const affectedPaths = openFiles
          .filter((tab) => tab.relativePath.startsWith(`${oldRelativePath}/`))
          .map((tab) => ({
            oldEntryId: tab.entryId,
            newRelativePath: `${res.relativePath}/${tab.relativePath.slice(oldRelativePath.length + 1)}`,
          }));
        for (const item of affectedPaths) {
          try {
            const relink = await invokeCommand<ResolvedFileLink>('resolve_file_link', {
              supportedSchemaVersion: 1,
              origin: { kind: 'workspace', workspaceId: currentWsId },
              candidate: item.newRelativePath,
            });
            if (relink?.entryId) {
              const targetResId = relink.resourceId || resourceId;
              setOpenFiles((prev) =>
                prev.map((tab) =>
                  tab.entryId === item.oldEntryId
                    ? rebindOpenFileTabAfterRename(
                        tab,
                        targetResId,
                        relink.entryId,
                        relink.displayName || tab.name,
                        relink.relativePath
                      )
                    : tab
                )
              );
              if (activeFileId === item.oldEntryId) {
                setActiveFileId(relink.entryId);
              }
            }
          } catch (err) {
            console.warn('[FilesView] Could not re-link tab after folder rename:', err);
          }
        }
      }

      if (parentId) {
        await refreshDirectory(parentId, parentPath);
      } else {
        await initWorkspaceFiles(currentWsId);
      }
      setStatusMessage(
        translate(filesDiffsMessages, 'statusRenamedTo', { name: res.entry.displayName })
      );
      setTimeout(() => setStatusMessage(null), 2500);
      invalidateWorkspaceEntriesCache(currentWsId);
      void refreshGit(currentWsId);
    },
    [
      currentWsId,
      resourceId,
      openFiles,
      pathToEntryId,
      rootEntry?.entryId,
      activeFileId,
      refreshDirectory,
      initWorkspaceFiles,
      refreshGit,
    ]
  );

  const handleDeleteEntry = useCallback(
    async (entryIdToDelete: string, relativePathToDelete: string, displayName: string) => {
      if (!currentWsId || !resourceId) return;
      try {
        await deleteFilesEntry(currentWsId, resourceId, entryIdToDelete);
      } catch (err: unknown) {
        const errObj = err as { message?: string };
        setFileError(
          errObj?.message ||
            translate(filesDiffsMessages, 'errDeleteEntryNamed', { name: displayName })
        );
        throw err;
      }

      setOpenFiles((prev) => {
        const filtered = prev.filter(
          (tab) =>
            tab.entryId !== entryIdToDelete &&
            tab.relativePath !== relativePathToDelete &&
            !tab.relativePath.startsWith(`${relativePathToDelete}/`)
        );
        if (
          activeFileId === entryIdToDelete ||
          (activeTab &&
            (activeTab.relativePath === relativePathToDelete ||
              activeTab.relativePath.startsWith(`${relativePathToDelete}/`)))
        ) {
          const nextActive = filtered.length > 0 ? filtered[filtered.length - 1].entryId : null;
          setActiveFileId(nextActive);
        }
        return filtered;
      });

      setNavHistory((prev) => {
        const next = pruneDeletedFromNavHistory(prev, entryIdToDelete, relativePathToDelete);
        navHistoryRef.current = next;
        return next;
      });

      const parentPath = relativePathToDelete.includes('/')
        ? relativePathToDelete.slice(0, relativePathToDelete.lastIndexOf('/'))
        : '';
      const parentId = pathToEntryId.get(parentPath) ?? rootEntry?.entryId ?? null;
      if (parentId) {
        await refreshDirectory(parentId, parentPath);
      } else {
        await initWorkspaceFiles(currentWsId);
      }
      setStatusMessage(
        translate(filesDiffsMessages, 'statusDeletedNamed', { name: displayName })
      );
      setTimeout(() => setStatusMessage(null), 2500);
      invalidateWorkspaceEntriesCache(currentWsId);
      void refreshGit(currentWsId);
    },
    [
      currentWsId,
      resourceId,
      activeFileId,
      activeTab,
      pathToEntryId,
      rootEntry?.entryId,
      refreshDirectory,
      initWorkspaceFiles,
      refreshGit,
    ]
  );

  // Listen to navigation bus for file preview requests (from terminal, chat, etc.)
  useEffect(() => {
    const pending = consumePendingFilePreview();
    if (pending) {
      void openCandidate(pending);
    }

    const handleFilePreviewEvent = (e: Event) => {
      const customEvent = e as CustomEvent<FilePreviewRequest>;
      if (customEvent.detail) {
        consumePendingFilePreview();
        void openCandidate(customEvent.detail);
      }
    };

    window.addEventListener(OPEN_RIGHT_DOCK_FILE_EVENT, handleFilePreviewEvent);
    return () => {
      window.removeEventListener(OPEN_RIGHT_DOCK_FILE_EVENT, handleFilePreviewEvent);
    };
  }, [openCandidate]);

  // Sync per-scope runtime snapshot & lightweight dock metadata
  const hasPersistedFilesScopeRef = useRef<boolean>(false);
  useEffect(() => {
    if (!scopeKey) return;
    if (resourceId || rootEntry || openFiles.length > 0 || mode !== initialMode || !showTree || treeWidth !== 210) {
      setFilesRuntimeSnapshot<FilesRuntimeSnapshot>(scopeKey, {
        workspaceId: currentWsId,
        mode,
        openFiles,
        activeFileId,
        showTree,
        treeWidth,
        resourceId,
        rootEntry,
        folderChildren,
        expandedFolders,
        pathToEntryId,
        activeFolderPath,
        navHistory,
      });
    }
    if (!hasPersistedFilesScopeRef.current) {
      hasPersistedFilesScopeRef.current = true;
      if (openFiles.length === 0 && mode === initialMode && showTree && treeWidth === 210) {
        return;
      }
    }
    if (
      !initialPersisted &&
      openFiles.length === 0 &&
      mode === initialMode &&
      showTree &&
      treeWidth === 210
    ) {
      return;
    }
    const activeRelPath =
      openFiles.find((f) => f.entryId === activeFileId)?.relativePath ?? null;
    updateDockScopeFiles(scopeKey, {
      workspaceId: currentWsId,
      mode,
      openPaths: openFiles.map((f) => f.relativePath),
      activePath: activeRelPath,
      showTree,
      treeWidth,
    });
  }, [
    scopeKey,
    initialPersisted,
    currentWsId,
    mode,
    initialMode,
    openFiles,
    activeFileId,
    showTree,
    treeWidth,
    resourceId,
    rootEntry,
    folderChildren,
    expandedFolders,
    pathToEntryId,
    activeFolderPath,
    navHistory,
  ]);

  // Hook for restoring & persisting tabs & active file across sessions (scoped per thread)
  const hadRuntimeFiles = Boolean(
    initialRuntime &&
      initialRuntime.workspaceId === resolvedInitialWsId &&
      initialRuntime.openFiles.length > 0
  );
  useFilesTabsPersistence({
    currentWsId,
    scopeKey,
    skipRestore: hadRuntimeFiles,
    resourceId,
    openFiles,
    activeFileId,
    isEditMode,
    setIsEditMode,
    setOpenFiles,
    setActiveFileId,
    openCandidate,
  });

  const handleCloseTab = (entryIdToClose: string) => {
    setOpenFiles((prev) => {
      const filtered = prev.filter((f) => f.entryId !== entryIdToClose);
      if (activeFileId === entryIdToClose) {
        const nextActive = filtered.length > 0 ? filtered[filtered.length - 1].entryId : null;
        setActiveFileId(nextActive);
      }
      if (filtered.length === 0) {
        setShowTree(true);
      }
      return filtered;
    });
  };

  const handleSave = useCallback(async () => {
    if (!currentWsId || !resourceId || !activeTab) return;

    setIsSaving(true);
    setFileError(null);

    try {
      const hexRevision = await toHex64String(activeTab.revision, activeTab.initialText);
      if (!isValidRevision64(hexRevision)) {
        throw new Error(translate(filesDiffsMessages, 'errInvalidRevision'));
      }

      const saved = await invokeCommand<FilesTextResponse>('save_files_text', {
        supportedSchemaVersion: 1,
        workspaceId: currentWsId,
        resourceId,
        entryId: activeTab.entryId,
        expectedRevision: hexRevision,
        text: activeTab.draftText,
      });

      const updatedRevision =
        saved.revision && isValidRevision64(saved.revision) ? saved.revision : hexRevision;

      setOpenFiles((prev) =>
        prev.map((f) =>
          f.entryId === activeTab.entryId
            ? {
                ...f,
                initialText: f.draftText,
                revision: updatedRevision,
              }
            : f
        )
      );

      setStatusMessage(translate(filesDiffsMessages, 'statusFileSaved'));
      setTimeout(() => setStatusMessage(null), 2500);
      void refreshGit(currentWsId);
    } catch (err: unknown) {
      const errObj = err as { message?: string };
      setFileError(errObj?.message || translate(filesDiffsMessages, 'errSaveFile'));
    } finally {
      setIsSaving(false);
    }
  }, [currentWsId, resourceId, activeTab, refreshGit]);

  // Keyboard Shortcuts & AutoSave
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        if (activeTab && isModified && !isSaving) {
          e.preventDefault();
          void handleSave();
        }
        return;
      }
      if (
        e.altKey &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.shiftKey &&
        (e.key === 'ArrowLeft' || e.key === 'ArrowRight')
      ) {
        const targetEl = e.target as HTMLElement | null;
        const tag = targetEl?.tagName?.toLowerCase();
        if (tag === 'input' || tag === 'textarea' || targetEl?.isContentEditable) {
          return;
        }
        const delta = e.key === 'ArrowLeft' ? -1 : 1;
        if (
          (delta === -1 && canGoBackHistory(navHistoryRef.current)) ||
          (delta === 1 && canGoForwardHistory(navHistoryRef.current))
        ) {
          e.preventDefault();
          void handleNavigateHistory(delta);
        }
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    const handleSaveFileEvent = () => {
      if (activeTab && isModified && !isSaving) {
        void handleSave();
      }
    };
    window.addEventListener('kite:save-file', handleSaveFileEvent);
    return () => {
      window.removeEventListener('keydown', handleKeyDown);
      window.removeEventListener('kite:save-file', handleSaveFileEvent);
    };
  }, [activeTab, isModified, isSaving, handleSave, handleNavigateHistory]);

  useEffect(() => {
    if (!autoSave || !isModified || isSaving || !activeTab) return;
    const timer = setTimeout(() => {
      void handleSave();
    }, 1200);
    return () => clearTimeout(timer);
  }, [autoSave, isModified, isSaving, activeTab?.draftText, handleSave]);

  // Splitter Resizing
  const handleSplitterPointerDown = (e: React.PointerEvent) => {
    e.preventDefault();
    isResizingRef.current = true;
    const startX = e.clientX;
    const startWidth = treeWidth;

    const handlePointerMove = (moveEvt: PointerEvent) => {
      if (!isResizingRef.current) return;
      const delta = moveEvt.clientX - startX;
      setTreeWidth(Math.max(150, Math.min(460, startWidth + delta)));
    };

    const handlePointerUp = () => {
      isResizingRef.current = false;
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', handlePointerUp);
    };

    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', handlePointerUp);
  };

  if (!currentWsId) {
    return (
      <FilesEmptyState
        workspacesList={workspacesList}
        onSelectWorkspace={onSelectWorkspace}
        onSetCurrentWsId={setCurrentWsId}
      />
    );
  }

  const backTarget = peekBackTarget(navHistory);
  const forwardTarget = peekForwardTarget(navHistory);

  return (
    <div
      className="_panel files-pane"
      data-testid="side-files"
      onMouseUp={(e) => {
        if (e.button === 3 && canGoBackHistory(navHistoryRef.current)) {
          e.preventDefault();
          void handleNavigateHistory(-1);
        } else if (e.button === 4 && canGoForwardHistory(navHistoryRef.current)) {
          e.preventDefault();
          void handleNavigateHistory(1);
        }
      }}
    >
      {/* Authentic Toolbar (_toolbar) */}
      <FilesToolbar
        currentWsId={currentWsId}
        activeWorkspaceName={activeWorkspace?.name}
        workspacesList={workspacesList}
        mode={mode}
        showTree={showTree}
        canToggleTree={mode === 'files' && (openFiles.length > 0 || !showTree)}
        canGoBack={canGoBackHistory(navHistory)}
        canGoForward={canGoForwardHistory(navHistory)}
        backLabel={backTarget?.displayName ?? null}
        forwardLabel={forwardTarget?.displayName ?? null}
        gitChanges={gitChanges}
        gitBusy={gitBusy}
        loading={loading || gitLoading}
        statusMessage={statusMessage}
        errorMessage={errorMessage}
        onToggleTree={() => setShowTree((prev) => !prev)}
        onGoBack={() => void handleNavigateHistory(-1)}
        onGoForward={() => void handleNavigateHistory(1)}
        onModeChange={setMode}
        onSelectWorkspace={(wsId) => {
          try {
            localStorage.setItem('kite.selectedWorkspaceId', wsId);
          } catch {}
          if (onSelectWorkspace) {
            onSelectWorkspace(wsId);
          }
          setCurrentWsId(wsId);
        }}
        onPull={() => void handlePull()}
        onPush={() => void handlePush()}
        onRefresh={() => {
          changesGitService.clearCache?.();
          setChangesRefreshNonce((n) => n + 1);
          if (currentWsId) {
            void initWorkspaceFiles(currentWsId);
            void refreshGit(currentWsId);
          }
        }}
      />

      {/* Main View Body */}
      {mode === 'changes' ? (
        <ChangesView
          workspaceName={activeWorkspace?.name}
          changes={gitChanges}
          loading={gitLoading}
          error={gitError}
          selectedPath={selectedDiffPath}
          diff={diffData}
          diffLoading={diffLoading}
          diffError={diffError}
          busy={gitBusy}
          writeError={gitWriteError}
          commitDraft={commitDraft}
          onCommitDraftChange={setCommitDraft}
          onSelectPath={(path) =>
            setSelectedDiffPath((prev) => (prev === path ? null : path))
          }
          onOpenPreview={(relPath) => {
            setMode('files');
            const name = relPath.split('/').pop() || relPath;
            const parent = relPath.includes('/')
              ? relPath.slice(0, relPath.lastIndexOf('/'))
              : '';
            void handleOpenFile(
              { entryId: relPath, displayName: name, kind: 'file' },
              parent
            );
          }}
          onToggleStage={handleToggleStage}
          onStageAll={() => void handleStageAll()}
          onUnstageAll={() => void handleUnstageAll()}
          onDiscardChanges={(file) => void handleDiscardChanges(file)}
          onCommit={(msg, stageAll) => void handleCommit(msg, stageAll)}
          onClearWriteError={() => setGitWriteError(null)}
          loadDiffFiles={changesLoadDiffFiles}
        />
      ) : (
        <div
          className="files-workspace"
          onClick={(event) => {
            const target = event.target as HTMLElement | null;
            if (!target?.closest('.files-code-text')) return;
            const raw = target.textContent ?? '';
            const url = externalUrlFromToken(raw);
            if (url) {
              event.preventDefault();
              void invokeCommand('open_external_link', { url }).catch(() => {});
              return;
            }
            const candidate = pathCandidateFromToken(raw);
            if (!candidate || !currentWsId) return;
            const parent = candidate.includes('/')
              ? candidate.slice(0, candidate.lastIndexOf('/'))
              : '';
            const name = candidate.split('/').pop() || candidate;
            void handleOpenFile({ entryId: candidate, displayName: name, kind: 'file' }, parent);
          }}
        >
          {/* Hierarchical Tree Panel */}
          {showTree && (
            <FilesTreePanel
              rootEntry={rootEntry}
              folderChildren={folderChildren}
              expandedFolders={expandedFolders}
              loadingFolders={loadingFolders}
              activeFileId={activeFileId}
              activeFolderEntryId={pathToEntryId.get(activeFolderPath) ?? rootEntry?.entryId ?? null}
              activeFolderPath={activeFolderPath}
              folderRevealTarget={folderRevealTarget}
              currentWsId={currentWsId}
              resourceId={resourceId}
              loading={loading}
              treeWidth={treeWidth}
              canMutate={Boolean(currentWsId && currentWsId !== 'global-files')}
              onToggleFolder={handleToggleFolder}
              onOpenFile={handleOpenFile}
              onSplitterPointerDown={handleSplitterPointerDown}
              onRevealFile={handleRevealFile}
              onOpenDefaultApp={handleOpenDefaultApp}
              onCreateEntry={handleCreateEntry}
              onRenameEntry={handleRenameEntry}
              onDeleteEntry={handleDeleteEntry}
            />
          )}

          {/* Code Editor and Media Viewer Pane (Unified Single-Row Header) */}
          <div className="files-main">
            <CodeEditorPane
              openFiles={openFiles}
              activeFileId={activeFileId}
              activeTab={activeTab}
              isModified={isModified}
              isSaving={isSaving}
              autoSave={autoSave}
              isEditMode={isEditMode}
              fileError={fileError}
              loadingContent={loadingContent}
              targetLine={targetLine}
              workspaceId={currentWsId}
              workspaceName={activeWorkspace?.name}
              rootEntry={rootEntry}
              activeFolderPath={activeFolderPath}
              pathToEntryId={pathToEntryId}
              expandedFolders={expandedFolders}
              canDeleteActive={Boolean(currentWsId && currentWsId !== 'global-files')}
              onSelectTab={(id) => {
                const target = openFiles.find((t) => t.entryId === id);
                if (target && (target.mediaInfo || target.previewData || target.isUnsupportedBinary)) {
                  setIsEditMode(false);
                }
                setActiveFileId(id);
                setTargetLine(null);
                if (target && currentWsId) {
                  recordNavEntry({
                    kind: 'file',
                    workspaceId: currentWsId,
                    entryId: target.entryId,
                    relativePath: target.relativePath,
                    displayName: target.name,
                  });
                }
              }}
              onCloseTab={handleCloseTab}
              onSave={() => void handleSave()}
              onToggleAutoSave={setAutoSave}
              onToggleEditMode={() => setIsEditMode(!isEditMode)}
              onNavigateInternalFile={(internalPath) => {
                void openCandidate({
                  candidate: internalPath,
                  workspaceId: currentWsId,
                  collapseTree: false,
                  baseRelativePath: activeTab?.relativePath ?? null,
                });
              }}
              onDiscardAndReload={() => {
                if (activeTab) {
                  setOpenFiles((prev) =>
                    prev.map((f) =>
                      f.entryId === activeTab.entryId ? { ...f, draftText: f.initialText } : f
                    )
                  );
                }
              }}
              onReloadFromDisk={() => {
                if (activeTab) {
                  void handleOpenFile({
                    entryId: activeTab.entryId,
                    displayName: activeTab.name,
                    kind: 'file',
                  });
                }
              }}
              onDraftChange={(newText) => {
                if (activeTab) {
                  setOpenFiles((prev) =>
                    prev.map((f) =>
                      f.entryId === activeTab.entryId ? { ...f, draftText: newText } : f
                    )
                  );
                }
              }}
              onRevealInExplorer={handleRevealFile}
              onOpenInDefaultApp={handleOpenDefaultApp}
              onDeleteEntry={handleDeleteEntry}
              onSetActiveFolderPath={(folderPath) => {
                setShowTree(true);
                setActiveFolderPath(folderPath);
              }}
              onToggleFolder={(folderId, folderPath) => {
                setShowTree(true);
                void handleToggleFolder(folderId, folderPath);
              }}
            />
          </div>
        </div>
      )}
    </div>
  );
};
