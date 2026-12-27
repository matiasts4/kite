import React, {
  useState,
  useEffect,
  useLayoutEffect,
  useRef,
  useCallback,
  useMemo,
} from 'react';
import type { FilesEntry, BootstrapResponse } from '../../types';
import { invokeCommand } from '../../lib/ipc';
import { CodeEditorPane, OpenFileTab } from './files/CodeEditorPane';
import {
  EMPTY_FILES_NAV_HISTORY,
  type FilesNavHistoryEntry,
  type FilesNavHistoryState,
  canGoBack as canGoBackHistory,
  canGoForward as canGoForwardHistory,
  peekBackTarget,
  peekForwardTarget,
  pushNavHistory,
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
import {
  OPEN_LAYOUT_FILE_EVENT,
  consumePendingLayoutFileOpen,
} from '../layout-composer/layoutComposerTypes';
import { setShared } from '../../lib/extensions/extensionSharedBus';
import { CODE_STUDIO_ACTIVE_FILE_PATH_KEY } from '../layout-composer/CodeStudioHeader';
import { externalUrlFromToken, pathCandidateFromToken } from './files/filesLinkUtils';
import { useFilesTabsPersistence } from './files/useFilesTabsPersistence';
import { useFilesSplitterResize } from './files/useFilesSplitterResize';
import { useFilesDocumentLoader } from './files/useFilesDocumentLoader';
import { useFilesEntryActions } from './files/useFilesEntryActions';
import {
  type DockScopeKey,
  getDockScopeState,
  getFilesRuntimeSnapshot,
  setFilesRuntimeSnapshot,
  updateDockScopeFiles,
} from '../dock/dockScopeStore';
import { FilesEmptyState } from './files/FilesEmptyState';
import { translate, useMessages } from '../../lib/i18n';
import { filesDiffsMessages } from '../../lib/i18n/messages/filesDiffs';
import { isElementVisiblyMounted, isWindowVisiblyActive } from '../app/windowVisibility';
import './files.css';

export {
  MAX_OPEN_FILE_TABS,
  MAX_FOLDER_CHILDREN_CACHE,
  MAX_PATH_TO_ENTRY_CACHE,
  pruneMapLru,
  rebindOpenFileTabAfterRename,
  appendOpenFileTabLru,
} from './files/filesTabHelpers';

export interface FilesViewProps {
  workspaceId: string | null;
  scopeKey?: DockScopeKey;
  workspaceName?: string;
  workspaces?: Array<{ id: string; name?: string; displayName?: string }>;
  onSelectWorkspace?: (workspaceId: string) => void;
  initialMode?: 'files' | 'changes';
  initialRevealRequest?: FilePreviewRequest | null;
  defaultHideTree?: boolean;
  hideToolbar?: boolean;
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

const FilesViewInner: React.FC<FilesViewProps> = ({
  workspaceId,
  scopeKey,
  workspaceName,
  workspaces,
  onSelectWorkspace,
  initialMode = 'files',
  initialRevealRequest = null,
  defaultHideTree = false,
  hideToolbar = false,
}) => {
  const { t } = useMessages(filesDiffsMessages);
  const paneRef = useRef<HTMLDivElement | null>(null);
  const [isInsideRightDock, setIsInsideRightDock] = useState(false);

  useLayoutEffect(() => {
    setIsInsideRightDock(Boolean(paneRef.current?.closest('[data-testid="app-browser-sidebar"]')));
  }, []);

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
      const saved =
        typeof window !== 'undefined' ? localStorage.getItem('kite.selectedWorkspaceId') : null;
      const target =
        saved && workspacesList.some((w) => w.id === saved) ? saved : workspacesList[0].id;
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
    () => initialRuntime?.showTree ?? initialPersisted?.showTree ?? !defaultHideTree
  );
  const [treeWidth, setTreeWidth] = useState<number>(
    () => initialRuntime?.treeWidth ?? initialPersisted?.treeWidth ?? 210
  );
  const [isEditMode, setIsEditMode] = useState<boolean>(false);
  const [autoSave, setAutoSave] = useFilesAutoSavePreference();
  const [isSaving, setIsSaving] = useState<boolean>(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [loadingContent, setLoadingContent] = useState<boolean>(false);

  const { treePanelRef, workspaceContainerRef, handleSplitterPointerDown } =
    useFilesSplitterResize({ treeWidth, setTreeWidth });
  const openFilesRef = useRef<OpenFileTab[]>(openFiles);
  openFilesRef.current = openFiles;
  const suppressSelfFallbackOpenRef = useRef<boolean>(false);
  const activeTab = openFiles.find((f) => f.entryId === activeFileId) || null;
  const activeTabRef = useRef<OpenFileTab | null>(activeTab);
  activeTabRef.current = activeTab;
  const isModified = activeTab ? activeTab.draftText !== activeTab.initialText : false;

  const hasPublishedActivePathRef = useRef(false);
  useEffect(() => {
    const nextPath = activeTab?.relativePath ?? null;
    if (nextPath !== null || hasPublishedActivePathRef.current) {
      hasPublishedActivePathRef.current = true;
      setShared(CODE_STUDIO_ACTIVE_FILE_PATH_KEY, nextPath);
    }
  }, [activeTab?.relativePath]);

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

  const initialHydratedTreeWsId =
    runtimeMatchesInitialWs && initialRuntime?.resourceId && initialRuntime?.rootEntry
      ? resolvedInitialWsId
      : null;

  const {
    initWorkspaceFiles,
    handleToggleFolder,
    openCandidate,
    handleNavigateHistory,
    handleOpenFile,
    refreshDirectory,
    handleSave,
    handleSaveEditor,
    handleDiscardAndReload,
    handleReloadFromDisk,
    handleDraftChange,
  } = useFilesDocumentLoader({
    currentWsId,
    resourceId,
    expandedFolders,
    folderChildren,
    openFiles,
    openFilesRef,
    activeTab,
    activeTabRef,
    navHistoryRef,
    suppressSelfFallbackOpenRef,
    workspaceContainerRef,
    isInsideRightDock,
    initialHydratedTreeWsId,
    onSelectWorkspace,
    setCurrentWsId,
    setMode,
    setResourceId,
    setRootEntry,
    setFolderChildren,
    setExpandedFolders,
    setLoadingFolders,
    setPathToEntryId,
    setActiveFolderPath,
    setFolderRevealTarget,
    setOpenFiles,
    setActiveFileId,
    setNavHistory,
    recordNavEntry,
    setTargetLine,
    setShowTree,
    setIsEditMode,
    setIsSaving,
    setLoading,
    setLoadingContent,
    setErrorMessage,
    setFileError,
    setStatusMessage,
    refreshGit,
  });

  const {
    handleRevealFile,
    handleOpenDefaultApp,
    handleCreateEntry,
    handleRenameEntry,
    handleDeleteEntry,
  } = useFilesEntryActions({
    currentWsId,
    resourceId,
    rootEntry,
    openFiles,
    activeFileId,
    activeTab,
    pathToEntryId,
    navHistoryRef,
    setExpandedFolders,
    setOpenFiles,
    setActiveFileId,
    setNavHistory,
    setStatusMessage,
    setFileError,
    refreshDirectory,
    initWorkspaceFiles,
    refreshGit,
    openCandidate,
  });

  // Window Focus Auto-Refresh (debounced and gated so hidden FilesView instances skip refreshes)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | null = null;
    const handleFocus = () => {
      if (!currentWsId) return;
      if (!isWindowVisiblyActive()) return;
      if (paneRef.current && !isElementVisiblyMounted(paneRef.current)) return;
      if (timer) clearTimeout(timer);
      timer = setTimeout(() => {
        if (!isWindowVisiblyActive()) return;
        if (paneRef.current && !isElementVisiblyMounted(paneRef.current)) return;
        void refreshGit(currentWsId);
      }, 1200);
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

  // Listen to navigation bus for file preview requests (from terminal, chat, etc.)
  const appliedInitialRevealKeyRef = useRef<string | null>(null);
  useEffect(() => {
    if (!initialRevealRequest?.candidate?.trim()) return;
    const key = `${initialRevealRequest.workspaceId ?? ''}:${initialRevealRequest.candidate}:${initialRevealRequest.isDirectory ? 'd' : 'f'}`;
    if (appliedInitialRevealKeyRef.current === key) return;
    appliedInitialRevealKeyRef.current = key;
    void openCandidate(initialRevealRequest);
  }, [initialRevealRequest, openCandidate]);

  useEffect(() => {
    const pending = consumePendingFilePreview();
    if (pending) {
      void openCandidate(pending);
    }

    const handleFilePreviewEvent = (e: Event) => {
      if (suppressSelfFallbackOpenRef.current) {
        consumePendingFilePreview();
        return;
      }
      const customEvent = e as CustomEvent<FilePreviewRequest>;
      if (customEvent.detail) {
        consumePendingFilePreview();
        void openCandidate(customEvent.detail);
      }
    };

    const pendingLayout = consumePendingLayoutFileOpen();
    if (pendingLayout?.relativePath?.trim()) {
      if (!pendingLayout.workspaceId || !currentWsId || pendingLayout.workspaceId === currentWsId) {
        setMode('files');
        void openCandidate({
          candidate: pendingLayout.relativePath.trim(),
          workspaceId: pendingLayout.workspaceId ?? currentWsId,
          collapseTree: false,
        });
      }
    }

    const handleLayoutFileEvent = (e: Event) => {
      consumePendingLayoutFileOpen();
      const detail = (e as CustomEvent<{ relativePath?: string; workspaceId?: string | null }>).detail;
      const relPath = detail?.relativePath?.trim();
      if (!relPath) return;
      if (detail?.workspaceId && currentWsId && detail.workspaceId !== currentWsId) return;
      setMode('files');
      void openCandidate({
        candidate: relPath,
        workspaceId: detail?.workspaceId ?? currentWsId,
        collapseTree: false,
      });
    };

    window.addEventListener(OPEN_RIGHT_DOCK_FILE_EVENT, handleFilePreviewEvent);
    window.addEventListener(OPEN_LAYOUT_FILE_EVENT, handleLayoutFileEvent);
    return () => {
      window.removeEventListener(OPEN_RIGHT_DOCK_FILE_EVENT, handleFilePreviewEvent);
      window.removeEventListener(OPEN_LAYOUT_FILE_EVENT, handleLayoutFileEvent);
    };
  }, [openCandidate, currentWsId]);

  // Sync per-scope runtime snapshot & lightweight dock metadata
  const hasPersistedFilesScopeRef = useRef<boolean>(false);
  useEffect(() => {
    if (!scopeKey) return;
    if (
      resourceId ||
      rootEntry ||
      openFiles.length > 0 ||
      mode !== initialMode ||
      !showTree ||
      treeWidth !== 210
    ) {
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
    const activeRelPath = openFiles.find((f) => f.entryId === activeFileId)?.relativePath ?? null;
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

  const handleCloseTab = useCallback((entryIdToClose: string) => {
    setOpenFiles((prev) => {
      const filtered = prev.filter((f) => f.entryId !== entryIdToClose);
      setActiveFileId((curr) =>
        curr === entryIdToClose
          ? filtered.length > 0
            ? filtered[filtered.length - 1].entryId
            : null
          : curr
      );
      if (filtered.length === 0) {
        setShowTree(true);
      }
      return filtered;
    });
  }, []);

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

  const handleGoBack = useCallback(() => {
    void handleNavigateHistory(-1);
  }, [handleNavigateHistory]);
  const handleGoForward = useCallback(() => {
    void handleNavigateHistory(1);
  }, [handleNavigateHistory]);
  const handleToggleEditMode = useCallback(() => {
    setIsEditMode((prev) => !prev);
  }, []);
  const handleSelectEditorTab = useCallback(
    (id: string) => {
      const target = openFilesRef.current.find((tab) => tab.entryId === id);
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
    },
    [currentWsId, recordNavEntry]
  );
  const handleNavigateInternalFile = useCallback(
    (internalPath: string) => {
      void openCandidate({
        candidate: internalPath,
        workspaceId: currentWsId,
        collapseTree: false,
        baseRelativePath: activeTabRef.current?.relativePath ?? null,
      });
    },
    [currentWsId, openCandidate]
  );
  const handleSetActiveFolderPath = useCallback((folderPath: string) => {
    setShowTree(true);
    setActiveFolderPath(folderPath);
  }, []);
  const handleEditorToggleFolder = useCallback(
    (folderId: string, folderPath: string) => {
      setShowTree(true);
      void handleToggleFolder(folderId, folderPath);
    },
    [handleToggleFolder]
  );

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
      ref={paneRef}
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
      {!hideToolbar && (
        <FilesToolbar
          currentWsId={currentWsId}
          activeWorkspaceName={activeWorkspace?.name}
          workspacesList={workspacesList}
          mode={mode}
          showTree={showTree}
          canToggleTree={mode === 'files' && (openFiles.length > 0 || !showTree)}
          gitChanges={gitChanges}
          gitBusy={gitBusy}
          loading={loading || gitLoading}
          statusMessage={statusMessage}
          errorMessage={errorMessage}
          onToggleTree={() => setShowTree((prev) => !prev)}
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
      )}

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
          ref={workspaceContainerRef}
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
              sectionRef={treePanelRef}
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
          {(!isInsideRightDock || openFiles.length > 0) && (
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
                canGoBack={canGoBackHistory(navHistory)}
                canGoForward={canGoForwardHistory(navHistory)}
                backLabel={backTarget?.displayName ?? null}
                forwardLabel={forwardTarget?.displayName ?? null}
                onGoBack={handleGoBack}
                onGoForward={handleGoForward}
                onSelectTab={handleSelectEditorTab}
                onCloseTab={handleCloseTab}
                onSave={handleSaveEditor}
                onToggleAutoSave={setAutoSave}
                onToggleEditMode={handleToggleEditMode}
                onNavigateInternalFile={handleNavigateInternalFile}
                onDiscardAndReload={handleDiscardAndReload}
                onReloadFromDisk={handleReloadFromDisk}
                onDraftChange={handleDraftChange}
                onRevealInExplorer={handleRevealFile}
                onOpenInDefaultApp={handleOpenDefaultApp}
                onDeleteEntry={handleDeleteEntry}
                onSetActiveFolderPath={handleSetActiveFolderPath}
                onToggleFolder={handleEditorToggleFolder}
              />
            </div>
          )}
        </div>
      )}
    </div>
  );
};

export const FilesView = React.memo(FilesViewInner);
