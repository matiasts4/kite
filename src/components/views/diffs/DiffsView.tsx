import React, { useState, useEffect, useMemo, useCallback, useRef } from 'react';
import { getWorkspaceChangesSignature, splitPath, type GitFileChange } from '../files/gitTypes';
import type { DockHostTarget } from '../../../lib/remote/dockHostTarget';
import { useDiffsHostContext } from './useDiffsHostContext';
import { useWorkspaceGit } from '../files/useWorkspaceGit';
import { DiffFileCard } from './DiffFileCard';
import { DiffFileTree } from './DiffFileTree';
import { DiffCodeViewer } from './DiffCodeViewer';
import { useDiffStatsPrewarm } from './useDiffStatsPrewarm';
import { DiffWorkerPoolProvider } from '../../diffs/DiffWorkerPoolProvider';
import { DiffsCommitBar } from './DiffsCommitBar';
import { DiffsToolbar } from './DiffsToolbar';
import { DiffFocusedHeader } from './DiffFocusedHeader';
import {
  DiffCommentBar,
  DiffHandoffBanner,
  DiffInlineCommentsProvider,
} from './DiffCommentBar';
import { clearDiffComments, useWorkspaceDiffComments } from './DiffInlineComments';
import {
  FolderIcon,
  CheckIcon,
  AlertCircleIcon,
  CloseIcon,
} from '../files/FileIcons';
import { SpinnerIcon } from '../chat/ChatIcons';
import {
  useDiffFocusRouting,
  type DiffsSurfaceRole,
} from './useDiffFocusRouting';
import {
  getDiffDataLineStat,
  isTestFilePath,
  type DiffLineStat,
} from '../../../lib/diffs/diffRendering';
import { createDiffFileContentsLoader } from '../../../lib/diffs/diffFileContents';
import {
  type DockScopeKey,
  getDockScopeState,
  updateDockScopeDiffs,
} from '../../dock/dockScopeStore';
import { useMessages } from '../../../lib/i18n';
import { filesDiffsMessages } from '../../../lib/i18n/messages/filesDiffs';
import './diffs.css';

export interface DiffsViewProps {
  workspaceId: string | null;
  hostTarget?: DockHostTarget | null;
  scopeKey?: DockScopeKey;
  surfaceRole?: DiffsSurfaceRole;
  isOccluded?: boolean;
  initialFocusPath?: string | null;
  initialFilter?: 'all' | 'staged' | 'unstaged';
  workspaces?: Array<{ id: string; name?: string; displayName?: string }>;
  onSelectWorkspace?: (id: string) => void;
  onOpenFileInEditor?: (filePath: string) => void;
}

export const DiffsView: React.FC<DiffsViewProps> = ({
  workspaceId,
  hostTarget = null,
  scopeKey,
  surfaceRole = 'right-dock',
  isOccluded = false,
  initialFocusPath = null,
  initialFilter,
  workspaces = [],
  onSelectWorkspace,
  onOpenFileInEditor,
}) => {
  const { t } = useMessages(filesDiffsMessages);
  const {
    isRemoteHost,
    remoteHostLabel,
    remoteWorkspaceId,
    effectiveWorkspaces,
    gitService,
  } = useDiffsHostContext(hostTarget, workspaces);

  const initialPersistedDiffs = useMemo(
    () => (!isRemoteHost && scopeKey ? getDockScopeState(scopeKey).diffs ?? null : null),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [scopeKey, isRemoteHost]
  );

  const [currentWsId, setCurrentWsId] = useState<string | null>(() =>
    isRemoteHost
      ? remoteWorkspaceId
      : initialPersistedDiffs?.workspaceId ||
        workspaceId ||
        (typeof window !== 'undefined' ? localStorage.getItem('kite.selectedWorkspaceId') : null)
  );

  useEffect(() => {
    if (isRemoteHost) {
      setCurrentWsId(remoteWorkspaceId);
      return;
    }
    if (!workspaceId) return;
    setCurrentWsId((prev) => (scopeKey && scopeKey !== 'code' ? (prev ?? workspaceId) : workspaceId));
  }, [isRemoteHost, remoteWorkspaceId, workspaceId, scopeKey]);

  useEffect(() => {
    if (isRemoteHost || currentWsId || !workspaces || workspaces.length === 0) return;
    const saved = typeof window !== 'undefined' ? localStorage.getItem('kite.selectedWorkspaceId') : null;
    const target = (saved && workspaces.some((w) => w.id === saved)) ? saved : workspaces[0].id;
    setCurrentWsId(target);
    onSelectWorkspace?.(target);
  }, [isRemoteHost, currentWsId, workspaces, onSelectWorkspace]);

  useEffect(() => {
    if (!isRemoteHost && currentWsId && (!scopeKey || scopeKey === 'code')) {
      try { localStorage.setItem('kite.selectedWorkspaceId', currentWsId); } catch {}
    }
  }, [isRemoteHost, currentWsId, scopeKey]);

  const activeWorkspaceName = useMemo(() => {
    if (!currentWsId) return null;
    const found = effectiveWorkspaces?.find((w) => w.id === currentWsId);
    return found?.displayName || found?.name || t('workspaceFallback');
  }, [currentWsId, effectiveWorkspaces, t]);
  // Layout & Visibility preferences with localStorage
  const [layout, setLayout] = useState<'unified' | 'split'>(() => {
    try {
      const saved = localStorage.getItem('kite.diffs.layout.v1');
      if (saved === 'unified' || saved === 'split') return saved;
    } catch {}
    return 'unified';
  });

  const [wordWrap, setWordWrap] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('kite.diffs.wordwrap.v1');
      if (saved !== null) return saved === 'true';
    } catch {}
    return true; // Default to true so lines are never clipped!
  });

  const [fileTreeOpen, setFileTreeOpen] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem('kite.diffs.filetree.v1');
      if (saved !== null) return saved === 'true';
    } catch {}
    return true; // Default to true so changed files are immediately visible!
  });

  const [viewMode, setViewMode] = useState<'focused' | 'stream'>(() => {
    try {
      const saved = localStorage.getItem('kite.diffs.viewmode.v1');
      if (saved === 'focused' || saved === 'stream') return saved;
    } catch {}
    return 'stream'; // Default to stream with all cards collapsed for instant load and easy one-by-one review
  });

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
    setSelectedDiffPath,
    setGitWriteError,
    refreshGit,
    handleToggleStage,
    handleStageAll,
    handleUnstageAll,
    handleDiscardChanges,
    handleCommit,
  } = useWorkspaceGit(currentWsId, gitService, {
    fetchSelectedDiff: viewMode === 'focused',
  });

  const [ignoreWhitespace, setIgnoreWhitespace] = useState<boolean>(() => {
    try {
      return localStorage.getItem('kite.diffs.ignorews.v1') === 'true';
    } catch {}
    return false;
  });

  const [hideTestFiles, setHideTestFiles] = useState<boolean>(() => {
    try {
      return localStorage.getItem('kite.diffs.hidetests.v1') === 'true';
    } catch {}
    return false;
  });

  const [filter, setFilter] = useState<'all' | 'staged' | 'unstaged'>(
    () => initialFilter ?? initialPersistedDiffs?.filter ?? 'all'
  );
  const [expandedFiles, setExpandedFiles] = useState<Set<string>>(
    () => new Set(initialPersistedDiffs?.expandedFiles ?? [])
  );
  const [fileStatsMap, setFileStatsMap] = useState<Map<string, DiffLineStat>>(() => new Map());
  const [refreshNonce, setRefreshNonce] = useState<number>(0);
  const [fileContentsEpoch, setFileContentsEpoch] = useState<number>(0);
  const queuedComments = useWorkspaceDiffComments(currentWsId);
  const handleClearComments = useCallback(() => clearDiffComments(currentWsId), [currentWsId]);
  const gitChangesSignature = useMemo(() => getWorkspaceChangesSignature(gitChanges), [gitChanges]);
  const prevGitStateRef = useRef<{ sig: string; loading: boolean; busy: string | null }>({
    sig: gitChangesSignature,
    loading: gitLoading,
    busy: gitBusy,
  });

  useEffect(() => {
    const prev = prevGitStateRef.current;
    const sigChanged = prev.sig !== '' && prev.sig !== gitChangesSignature;
    const finishedMutation = prev.busy !== null && gitBusy === null;
    prevGitStateRef.current = {
      sig: gitChangesSignature,
      loading: gitLoading,
      busy: gitBusy,
    };
    if (sigChanged || finishedMutation) {
      setRefreshNonce((n) => n + 1);
    }
  }, [gitChangesSignature, gitLoading, gitBusy]);

  // Responsive dock width observer
  const containerRef = useRef<HTMLDivElement>(null);
  const [isNarrow, setIsNarrow] = useState<boolean>(false);
  const [isCompactDock, setIsCompactDock] = useState<boolean>(false);
  const userToggledTreeRef = useRef<boolean>(false);

  const handleSetFileTreeOpen = useCallback<React.Dispatch<React.SetStateAction<boolean>>>(
    (updater) => {
      userToggledTreeRef.current = true;
      setFileTreeOpen((prev) => {
        const next = typeof updater === 'function' ? updater(prev) : updater;
        try {
          localStorage.setItem('kite.diffs.filetree.v1', String(next));
        } catch {}
        return next;
      });
    },
    []
  );

  useEffect(() => {
    const el = containerRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver((entries) => {
      for (const entry of entries) {
        const width = entry.contentRect.width;
        setIsNarrow(width < 500);
        const compact = width > 0 && width < 640;
        setIsCompactDock(compact);
        if (!userToggledTreeRef.current) {
          if (compact) {
            setFileTreeOpen(false);
          } else if (width >= 640) {
            try {
              const saved = localStorage.getItem('kite.diffs.filetree.v1');
              setFileTreeOpen(saved !== null ? saved === 'true' : true);
            } catch {
              setFileTreeOpen(true);
            }
          }
        }
      }
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    try {
      localStorage.setItem('kite.diffs.layout.v1', layout);
    } catch {}
  }, [layout]);

  useEffect(() => {
    try {
      localStorage.setItem('kite.diffs.wordwrap.v1', String(wordWrap));
    } catch {}
  }, [wordWrap]);

  useEffect(() => {
    try {
      localStorage.setItem('kite.diffs.viewmode.v1', viewMode);
    } catch {}
  }, [viewMode]);

  useEffect(() => {
    try {
      localStorage.setItem('kite.diffs.ignorews.v1', String(ignoreWhitespace));
    } catch {}
  }, [ignoreWhitespace]);

  useEffect(() => {
    try {
      localStorage.setItem('kite.diffs.hidetests.v1', String(hideTestFiles));
    } catch {}
  }, [hideTestFiles]);

  // Staged / Unstaged grouping
  const allFiles = gitChanges?.files || [];

  const {
    turnFocusPaths,
    turnFocusNotice,
    hasPendingFocusRequest,
    clearTurnFocus,
    dismissTurnFocusNotice,
  } = useDiffFocusRouting({
    surfaceRole,
    isOccluded,
    currentWsId,
    activeWorkspaceName,
    workspacePrefix: gitChanges?.workspacePrefix,
    allFiles,
    gitLoading,
    initialFocusPath,
    initialFilter,
    setCurrentWsId,
    onSelectWorkspace,
    setViewMode,
    setFilter,
    setExpandedFiles,
    setSelectedDiffPath,
    refreshGit,
  });

  // Restore persisted selected diff path once git changes arrive for this scope
  const restoredSelectedDiffRef = useRef<boolean>(false);
  useEffect(() => {
    if (restoredSelectedDiffRef.current) return;
    if (!scopeKey || !initialPersistedDiffs?.selectedDiffPath || allFiles.length === 0) return;
    restoredSelectedDiffRef.current = true;
    const savedPath = initialPersistedDiffs.selectedDiffPath;
    if (allFiles.some((f) => f.path === savedPath)) {
      setSelectedDiffPath(savedPath);
    }
  }, [scopeKey, initialPersistedDiffs, allFiles, setSelectedDiffPath]);

  // Persist per-scope Diffs context whenever filter, selection, or expanded files change
  const hasPersistedDiffsScopeRef = useRef<boolean>(false);
  useEffect(() => {
    if (!scopeKey) return;
    if (!hasPersistedDiffsScopeRef.current) {
      hasPersistedDiffsScopeRef.current = true;
      if (!selectedDiffPath && filter === 'all' && expandedFiles.size === 0) {
        return;
      }
    }
    updateDockScopeDiffs(scopeKey, {
      workspaceId: currentWsId,
      selectedDiffPath: selectedDiffPath ?? null,
      filter,
      expandedFiles: Array.from(expandedFiles),
    });
  }, [scopeKey, currentWsId, selectedDiffPath, filter, expandedFiles]);
  const stagedFiles = useMemo(() => allFiles.filter((f) => f.staged), [allFiles]);
  const unstagedFiles = useMemo(() => allFiles.filter((f) => f.unstaged), [allFiles]);
  const hasNoStaged = stagedFiles.length === 0;

  // Filtered files (scoped to thread turn paths when focused)
  const baseDisplayedFiles = useMemo(() => {
    if (turnFocusPaths && turnFocusPaths.length > 0) {
      const focusSet = new Set(turnFocusPaths);
      const focused = allFiles.filter((f) => focusSet.has(f.path));
      if (focused.length > 0) {
        return focused;
      }
    }
    if (filter === 'staged') return stagedFiles;
    if (filter === 'unstaged') return unstagedFiles;
    return allFiles;
  }, [turnFocusPaths, filter, stagedFiles, unstagedFiles, allFiles]);

  const displayedFiles = useMemo(() => {
    if (!hideTestFiles) return baseDisplayedFiles;
    return baseDisplayedFiles.filter((f) => !isTestFilePath(f.path));
  }, [baseDisplayedFiles, hideTestFiles]);

  const isTurnFocusActive = useMemo(() => {
    if (!turnFocusPaths || turnFocusPaths.length === 0) return false;
    const focusSet = new Set(turnFocusPaths);
    return allFiles.some((f) => focusSet.has(f.path));
  }, [turnFocusPaths, allFiles]);

  // Auto-select first file if none selected or selected file filtered out
  useEffect(() => {
    if (displayedFiles.length > 0) {
      if (!selectedDiffPath || !displayedFiles.some((f) => f.path === selectedDiffPath)) {
        setSelectedDiffPath(displayedFiles[0].path);
      }
    }
  }, [displayedFiles, selectedDiffPath, setSelectedDiffPath]);

  const activeSelectedFile = useMemo(() => {
    if (!selectedDiffPath) return displayedFiles[0] || null;
    return displayedFiles.find((f) => f.path === selectedDiffPath) || displayedFiles[0] || null;
  }, [selectedDiffPath, displayedFiles]);

  // Stepper navigation in Focused mode
  const currentIndex = useMemo(() => {
    if (!activeSelectedFile) return -1;
    return displayedFiles.findIndex((f) => f.path === activeSelectedFile.path);
  }, [displayedFiles, activeSelectedFile]);

  const handlePrevFile = useCallback(() => {
    if (currentIndex > 0) {
      setSelectedDiffPath(displayedFiles[currentIndex - 1].path);
    }
  }, [currentIndex, displayedFiles, setSelectedDiffPath]);

  const handleNextFile = useCallback(() => {
    if (currentIndex < displayedFiles.length - 1) {
      setSelectedDiffPath(displayedFiles[currentIndex + 1].path);
    }
  }, [currentIndex, displayedFiles, setSelectedDiffPath]);

  // Keyboard navigation Alt+Left and Alt+Right for reviewing files file-by-file
  useEffect(() => {
    if (viewMode !== 'focused') return;
    const handleKeyDown = (e: KeyboardEvent) => {
      const tag = (e.target as HTMLElement)?.tagName?.toLowerCase();
      if (tag === 'textarea' || tag === 'input' || tag === 'select') return;

      if (e.altKey && e.key === 'ArrowLeft') {
        e.preventDefault();
        handlePrevFile();
      } else if (e.altKey && e.key === 'ArrowRight') {
        e.preventDefault();
        handleNextFile();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [viewMode, handlePrevFile, handleNextFile]);

  // Reset expanded files when switching workspaces so all diffs start collapsed
  const currentWorkspaceRef = useRef<string | null>(null);
  useEffect(() => {
    if (currentWsId && currentWsId !== currentWorkspaceRef.current) {
      const previousWsId = currentWorkspaceRef.current;
      currentWorkspaceRef.current = currentWsId;
      if (previousWsId !== null && !hasPendingFocusRequest()) {
        clearTurnFocus();
        setExpandedFiles(new Set());
      }
      setFileStatsMap(new Map());
    }
  }, [currentWsId, clearTurnFocus, hasPendingFocusRequest]);

  // Pre-load adjacent diffs in background in Focused mode so next/prev switching is 0ms instant
  useEffect(() => {
    if (viewMode !== 'focused' || !currentWsId || displayedFiles.length <= 1 || currentIndex < 0) return;
    const toPreload = [
      displayedFiles[currentIndex - 1],
      displayedFiles[currentIndex + 1],
    ].filter(Boolean);

    for (const f of toPreload) {
      void gitService.readWorkspaceFileDiff(currentWsId, f.path, f.status === 'untracked');
    }
  }, [viewMode, currentWsId, displayedFiles, currentIndex, gitService]);

  // Collapse / Expand All toggle (for Stream mode)
  const allCollapsed = useMemo(() => {
    if (displayedFiles.length === 0) return true;
    return displayedFiles.every((f) => !expandedFiles.has(f.path));
  }, [displayedFiles, expandedFiles]);

  const toggleAllCollapse = () => {
    if (allCollapsed) {
      setExpandedFiles(new Set(displayedFiles.map((f) => f.path)));
    } else {
      setExpandedFiles(new Set());
    }
  };

  const toggleFileCollapse = useCallback((path: string) => {
    setExpandedFiles((prev) => {
      const next = new Set(prev);
      if (next.has(path)) {
        next.delete(path);
      } else {
        next.add(path);
      }
      return next;
    });
  }, []);

  const handleSelectFileFromTree = (path: string) => {
    setSelectedDiffPath(path);
    // Expand file if collapsed in stream mode
    setExpandedFiles((prev) => {
      const next = new Set(prev);
      next.add(path);
      return next;
    });
    if (isCompactDock) {
      setFileTreeOpen(false);
    }
    // If in stream mode, scroll to card
    if (viewMode === 'stream') {
      const targetEl = document.getElementById(`diff-file-${encodeURIComponent(path)}`);
      if (targetEl && typeof targetEl.scrollIntoView === 'function') {
        targetEl.scrollIntoView({ behavior: 'smooth', block: 'start' });
      }
    }
  };

  const loadDiffFiles = useMemo(() => {
    if (!currentWsId) return undefined;
    return createDiffFileContentsLoader(`${currentWsId}:${fileContentsEpoch}`, (oldPath, newPath) =>
      gitService.readWorkspaceDiffFileContents?.(currentWsId, oldPath, newPath) ??
      Promise.resolve({ oldContent: null, newContent: null })
    );
  }, [currentWsId, fileContentsEpoch, gitService]);

  const handleDiscardCard = useCallback(
    (target: GitFileChange) => {
      void handleDiscardChanges(target);
    },
    [handleDiscardChanges]
  );

  const handleOpenFileCard = useCallback(
    (filePath: string) => {
      onOpenFileInEditor?.(filePath);
    },
    [onOpenFileInEditor]
  );

  const handleDismissWriteError = useCallback(() => {
    setGitWriteError(null);
  }, [setGitWriteError]);

  const handleCardStatsComputed = useCallback((filePath: string, stat: DiffLineStat) => {
    setFileStatsMap((prev) => {
      const existing = prev.get(filePath);
      if (existing && existing.additions === stat.additions && existing.deletions === stat.deletions) {
        return prev;
      }
      const next = new Map(prev);
      next.set(filePath, stat);
      return next;
    });
  }, []);

  useDiffStatsPrewarm({
    workspaceId: currentWsId,
    files: displayedFiles,
    fileStatsMap,
    gitService,
    ignoreWhitespace,
    onStat: handleCardStatsComputed,
  });

  // Stats for active selected file
  const activeStats = useMemo(
    () =>
      getDiffDataLineStat(diffData, {
        ignoreWhitespace,
        filePath: activeSelectedFile?.path,
        oldPath: activeSelectedFile?.oldPath,
        status: activeSelectedFile?.status,
      }),
    [diffData, ignoreWhitespace, activeSelectedFile]
  );

  useEffect(() => {
    if (activeSelectedFile && diffData) {
      handleCardStatsComputed(activeSelectedFile.path, activeStats);
    }
  }, [activeSelectedFile, diffData, activeStats, handleCardStatsComputed]);

  const totalStats = useMemo<DiffLineStat>(() => {
    let additions = 0;
    let deletions = 0;
    for (const file of displayedFiles) {
      const stat = fileStatsMap.get(file.path);
      if (stat) {
        additions += stat.additions;
        deletions += stat.deletions;
      }
    }
    return { additions, deletions };
  }, [displayedFiles, fileStatsMap]);

  if (!currentWsId) {
    return (
      <div className="diffs-container">
        <div className="diffs-empty-state">
          <FolderIcon size={36} className="diffs-empty-icon" />
          <p className="diffs-empty-title">{t('noWorkspaceSelected')}</p>
          <p className="diffs-empty-desc">{t('noWorkspaceSelectedDesc')}</p>
          {workspaces && workspaces.length > 0 && (
            <div className="diffs-empty-ws-list">
              {workspaces.map((ws) => (
                <button
                  key={ws.id}
                  type="button"
                  className="diffs-filter-pill active diffs-empty-ws-btn"
                  onClick={() => {
                    setCurrentWsId(ws.id);
                    onSelectWorkspace?.(ws.id);
                    try {
                      localStorage.setItem('kite.selectedWorkspaceId', ws.id);
                    } catch {}
                  }}
                >
                  <FolderIcon size={13} />
                  <span className="diffs-empty-ws-name">
                    {ws.displayName ?? ws.name ?? t('workspaceFallback')}
                  </span>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>
    );
  }

  if (gitChanges === null && gitLoading) {
    return (
      <div className="diffs-container">
        <div className="diffs-empty-state">
          <SpinnerIcon size={24} className="diffs-empty-icon" />
          <p className="diffs-empty-desc">{t('readingWorkspaceGitStatus')}</p>
        </div>
      </div>
    );
  }

  if (gitChanges && !gitChanges.isRepo) {
    return (
      <div className="diffs-container">
        <div className="diffs-empty-state">
          <p className="diffs-empty-title">{t('notAGitRepoTitle')}</p>
          <p className="diffs-empty-desc">
            {t('notAGitRepoDiffsDesc')}
          </p>
        </div>
      </div>
    );
  }

  if (gitChanges === null && gitError !== null) {
    return (
      <div className="diffs-container">
        <div className="diffs-empty-state">
          <AlertCircleIcon size={32} className="diffs-empty-icon diffs-empty-icon--danger" />
          <p className="diffs-empty-title">{t('changesCouldNotBeRead')}</p>
          <p className="diffs-empty-desc">{gitError}</p>
        </div>
      </div>
    );
  }

  const isClean = allFiles.length === 0;

  return (
    <DiffWorkerPoolProvider>
      <DiffInlineCommentsProvider workspaceId={currentWsId}>
      <div className="diffs-container" ref={containerRef}>
      {/* Top Zone 1: Expandable Commit Bar (collapsed by default for review-first layout) */}
      {!isRemoteHost && (
        <DiffsCommitBar
          initialCommitDraft={commitDraft}
          collapsible={true}
          gitBusy={gitBusy}
          hasNoStaged={hasNoStaged}
          onCommit={handleCommit}
          unstagedCount={unstagedFiles.length}
          stagedCount={stagedFiles.length}
          totalFilesCount={allFiles.length}
          onStageAll={handleStageAll}
          onUnstageAll={handleUnstageAll}
          gitWriteError={gitWriteError}
          onDismissWriteError={handleDismissWriteError}
        />
      )}

      {/* Top Zone 2: Toolbar */}
      <DiffsToolbar
        workspaces={effectiveWorkspaces}
        currentWsId={currentWsId}
        activeWorkspaceName={activeWorkspaceName}
        remoteHostLabel={remoteHostLabel}
        onSelectWorkspaceId={(id) => {
          clearTurnFocus();
          setCurrentWsId(id);
          if (!isRemoteHost) {
            onSelectWorkspace?.(id);
            try {
              localStorage.setItem('kite.selectedWorkspaceId', id);
            } catch {}
          }
        }}
        filter={filter}
        setFilter={(nextFilter) => {
          clearTurnFocus();
          setFilter(nextFilter);
        }}
        allFilesCount={allFiles.length}
        stagedFilesCount={stagedFiles.length}
        unstagedFilesCount={unstagedFiles.length}
        gitLoading={gitLoading}
        onRefresh={() => {
          gitService.clearCache?.();
          setRefreshNonce((n) => n + 1);
          setFileContentsEpoch((n) => n + 1);
          setFileStatsMap(new Map());
          if (currentWsId) void refreshGit(currentWsId);
        }}
        isNarrow={isNarrow}
        viewMode={viewMode}
        setViewMode={setViewMode}
        layout={layout}
        setLayout={setLayout}
        wordWrap={wordWrap}
        setWordWrap={setWordWrap}
        ignoreWhitespace={ignoreWhitespace}
        setIgnoreWhitespace={setIgnoreWhitespace}
        hideTestFiles={hideTestFiles}
        setHideTestFiles={setHideTestFiles}
        totalStats={totalStats}
        fileTreeOpen={fileTreeOpen}
        setFileTreeOpen={handleSetFileTreeOpen}
        allCollapsed={allCollapsed}
        onToggleAllCollapse={toggleAllCollapse}
        displayedFilesCount={displayedFiles.length}
      />

      {/* Handoff Patch Banner (from Git Graph & PR Workbench via extensionSharedBus) */}
      <DiffHandoffBanner
        layout={layout}
        wordWrap={wordWrap}
        ignoreWhitespace={ignoreWhitespace}
        onSelectFilePath={(handoffPath) => {
          const matched = allFiles.find(
            (f) => f.path === handoffPath || f.path.endsWith(`/${handoffPath}`)
          );
          if (matched) {
            handleSelectFileFromTree(matched.path);
          }
        }}
      />

      {/* Focused Thread Turn Changes Bar */}
      {isTurnFocusActive && (
        <div className="diffs-turn-focus-bar" role="status" aria-label={t('focusedTurnChangesAria')}>
          <span className="diffs-turn-focus-bar__label">
            {displayedFiles.length === 1
              ? t('showingThreadChangesOne')
              : t('showingThreadChangesMany', { count: displayedFiles.length })}
          </span>
          <button
            type="button"
            className="diffs-turn-focus-bar__clear"
            onClick={clearTurnFocus}
          >
            {t('showAllCount', { count: allFiles.length })}
          </button>
        </div>
      )}

      {/* Committed / Clean Focused Turn Fallback Notice */}
      {!isTurnFocusActive && turnFocusNotice && (
        <div
          className="diffs-turn-focus-bar diffs-turn-focus-bar--notice"
          role="status"
          data-testid="diffs-turn-focus-notice"
        >
          <span className="diffs-turn-focus-bar__label">
            {t('focusedTurnNoUncommittedChanges')}
          </span>
          <button
            type="button"
            className="diffs-text-btn"
            onClick={dismissTurnFocusNotice}
            aria-label={t('dismissNoticeAria')}
          >
            <CloseIcon size={11} />
          </button>
        </div>
      )}

      {/* Body Area: File Tree + Diff Viewer (Focused or Stream) */}
      <div className="diffs-body">
        {/* Collapsible File Tree Drawer (overlay drawer on compact docks < 640px) */}
        {fileTreeOpen && displayedFiles.length > 0 && (
          <>
            {isCompactDock && (
              <div
                className="diffs-tree-overlay-scrim"
                onClick={() => setFileTreeOpen(false)}
                aria-hidden="true"
              />
            )}
            <DiffFileTree
              files={displayedFiles}
              activePath={selectedDiffPath}
              onSelectFile={handleSelectFileFromTree}
              fileStats={fileStatsMap}
              workspaceId={workspaceId}
              overlay={isCompactDock}
            />
          </>
        )}

        {/* Clean Working Tree State */}
        {isClean ? (
          <div className="diffs-empty-state">
            <CheckIcon size={32} className="diffs-empty-icon diffs-empty-icon--success" />
            <p className="diffs-empty-title">{t('workingTreeCleanTitle')}</p>
            <p className="diffs-empty-desc">
              {t('workingTreeCleanDiffsDesc')}
            </p>
          </div>
        ) : displayedFiles.length === 0 ? (
          <div className="diffs-empty-state">
            <p className="diffs-empty-title">
              {hideTestFiles && baseDisplayedFiles.length > 0
                ? t('allMatchingChangesAreTests')
                : t('noFilesMatchFilter')}
            </p>
            <p className="diffs-empty-desc">
              {hideTestFiles && baseDisplayedFiles.length > 0
                ? t('showTestFilesToInspect')
                : t('noFilesInFilterCategory', {
                    filter:
                      filter === 'staged'
                        ? t('filterStaged')
                        : filter === 'unstaged'
                        ? t('filterUnstaged')
                        : t('filterAll'),
                  })}
            </p>
            {hideTestFiles && baseDisplayedFiles.length > 0 && (
              <button
                type="button"
                className="diffs-turn-focus-bar__clear"
                onClick={() => setHideTestFiles(false)}
              >
                {t('showTestFiles')}
              </button>
            )}
          </div>
        ) : viewMode === 'focused' && activeSelectedFile ? (
          /* Focused Single-File Master-Detail View */
          <div className="diffs-focused-pane">
            <DiffFocusedHeader
              activeSelectedFile={activeSelectedFile}
              displayedFiles={displayedFiles}
              currentIndex={currentIndex}
              onPrevFile={handlePrevFile}
              onNextFile={handleNextFile}
              onSelectDiffPath={setSelectedDiffPath}
              activeStats={activeStats}
              onOpenFileInEditor={onOpenFileInEditor}
              gitBusy={gitBusy}
              onToggleStage={handleToggleStage}
              onDiscardChanges={handleDiscardChanges}
            />

            {/* Focused Diff Code Viewer Content */}
            <div className="diffs-focused-content scroll-quiet" key={activeSelectedFile.path}>
              {diffLoading ? (
                <div className="diffs-focused-loading">
                  <SpinnerIcon size={15} />
                  <span>{t('loadingDiffForFile', { name: splitPath(activeSelectedFile.path).name })}</span>
                </div>
              ) : diffError ? (
                <div className="diffs-focused-error">{diffError}</div>
              ) : (
                <DiffCodeViewer
                  diff={diffData}
                  layout={layout}
                  wordWrap={wordWrap}
                  ignoreWhitespace={ignoreWhitespace}
                  filePath={activeSelectedFile.path}
                  oldPath={activeSelectedFile.oldPath}
                  status={activeSelectedFile.status}
                  cacheKey={`${currentWsId}:${activeSelectedFile.path}:${activeSelectedFile.status}:${activeSelectedFile.staged ? 's' : 'u'}:${refreshNonce}`}
                  loadDiffFiles={loadDiffFiles}
                />
              )}
            </div>
          </div>
        ) : (
          /* Multi-File Continuous Stream (accordion cards with lazy loading) */
          <div className="diffs-stream scroll-quiet">
            {displayedFiles.map((file) => (
              <DiffFileCard
                key={file.path}
                file={file}
                workspaceId={currentWsId}
                gitService={gitService}
                refreshKey={refreshNonce}
                collapsed={!expandedFiles.has(file.path)}
                layout={layout}
                wordWrap={wordWrap}
                ignoreWhitespace={ignoreWhitespace}
                loadDiffFiles={loadDiffFiles}
                busy={gitBusy !== null}
                onStatsComputed={handleCardStatsComputed}
                onToggleCollapse={toggleFileCollapse}
                onToggleStage={handleToggleStage}
                onDiscard={handleDiscardCard}
                onOpenFile={handleOpenFileCard}
              />
            ))}
          </div>
        )}
      </div>

      {/* Floating/Sticky Inline Review Comment Bar */}
      <DiffCommentBar comments={queuedComments} onClear={handleClearComments} />
    </div>
      </DiffInlineCommentsProvider>
    </DiffWorkerPoolProvider>
  );
};
