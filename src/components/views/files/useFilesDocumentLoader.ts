import { useCallback, useEffect, useRef } from 'react';
import type React from 'react';
import type {
  FilesDirectoryResponse,
  FilesEntry,
  FilesResourceResponse,
  FilesTextResponse,
} from '../../../types';
import {
  type FilePreviewRequest,
  openFileInCenterWorkbench,
} from '../../../lib/filePreviewNav';
import { translate } from '../../../lib/i18n';
import { filesDiffsMessages } from '../../../lib/i18n/messages/filesDiffs';
import { invokeCommand } from '../../../lib/ipc';
import type { OpenFileTab } from './CodeEditorPane';
import { matchOpenTabByCandidate } from './filesLinkUtils';
import {
  type FilesNavHistoryEntry,
  type FilesNavHistoryState,
  stepNavHistory,
} from './filesNavHistory';
import {
  buildCandidateList,
  loadResolvedFileTab,
  resolveFileLinkCandidates,
} from './filesResolution';
import {
  MAX_FOLDER_CHILDREN_CACHE,
  MAX_PATH_TO_ENTRY_CACHE,
  appendOpenFileTabLru,
  pruneMapLru,
} from './filesTabHelpers';
import { isValidRevision64, toHex64String } from './syntax';

export interface UseFilesDocumentLoaderOptions {
  currentWsId: string | null;
  resourceId: string | null;
  expandedFolders: Set<string>;
  folderChildren: Map<string, FilesEntry[]>;
  openFiles: OpenFileTab[];
  openFilesRef: React.MutableRefObject<OpenFileTab[]>;
  activeTab: OpenFileTab | null;
  activeTabRef: React.MutableRefObject<OpenFileTab | null>;
  navHistoryRef: React.MutableRefObject<FilesNavHistoryState>;
  suppressSelfFallbackOpenRef: React.MutableRefObject<boolean>;
  workspaceContainerRef: React.RefObject<HTMLDivElement | null>;
  isInsideRightDock: boolean;
  initialHydratedTreeWsId: string | null;
  onSelectWorkspace?: (workspaceId: string) => void;
  setCurrentWsId: React.Dispatch<React.SetStateAction<string | null>>;
  setMode: React.Dispatch<React.SetStateAction<'files' | 'changes'>>;
  setResourceId: React.Dispatch<React.SetStateAction<string | null>>;
  setRootEntry: React.Dispatch<React.SetStateAction<FilesEntry | null>>;
  setFolderChildren: React.Dispatch<React.SetStateAction<Map<string, FilesEntry[]>>>;
  setExpandedFolders: React.Dispatch<React.SetStateAction<Set<string>>>;
  setLoadingFolders: React.Dispatch<React.SetStateAction<Set<string>>>;
  setPathToEntryId: React.Dispatch<React.SetStateAction<Map<string, string>>>;
  setActiveFolderPath: React.Dispatch<React.SetStateAction<string>>;
  setFolderRevealTarget: React.Dispatch<
    React.SetStateAction<{ entryId: string; nonce: number } | null>
  >;
  setOpenFiles: React.Dispatch<React.SetStateAction<OpenFileTab[]>>;
  setActiveFileId: React.Dispatch<React.SetStateAction<string | null>>;
  setNavHistory: React.Dispatch<React.SetStateAction<FilesNavHistoryState>>;
  recordNavEntry: (entry: FilesNavHistoryEntry) => void;
  setTargetLine: React.Dispatch<React.SetStateAction<number | null>>;
  setShowTree: React.Dispatch<React.SetStateAction<boolean>>;
  setIsEditMode: React.Dispatch<React.SetStateAction<boolean>>;
  setIsSaving: React.Dispatch<React.SetStateAction<boolean>>;
  setLoading: React.Dispatch<React.SetStateAction<boolean>>;
  setLoadingContent: React.Dispatch<React.SetStateAction<boolean>>;
  setErrorMessage: React.Dispatch<React.SetStateAction<string | null>>;
  setFileError: React.Dispatch<React.SetStateAction<string | null>>;
  setStatusMessage: React.Dispatch<React.SetStateAction<string | null>>;
  refreshGit: (wsId: string) => Promise<void>;
}

export function useFilesDocumentLoader({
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
}: UseFilesDocumentLoaderOptions) {
  const folderRevealNonceRef = useRef<number>(0);
  const initWorkspacePromiseRef = useRef<{ wsId: string; promise: Promise<void> } | null>(null);
  const openRequestSeqRef = useRef<number>(0);
  const hydratedTreeWsRef = useRef<string | null>(initialHydratedTreeWsId);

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
  }, [
    setLoading,
    setErrorMessage,
    setFolderChildren,
    setExpandedFolders,
    setPathToEntryId,
    setActiveFolderPath,
    setResourceId,
    setRootEntry,
  ]);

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
  }, [
    currentWsId,
    initWorkspaceFiles,
    setResourceId,
    setRootEntry,
    setFolderChildren,
    setOpenFiles,
    setActiveFileId,
    setPathToEntryId,
    setActiveFolderPath,
  ]);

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
    [
      currentWsId,
      resourceId,
      expandedFolders,
      folderChildren,
      setActiveFolderPath,
      setExpandedFolders,
      setLoadingFolders,
      setFolderChildren,
      setPathToEntryId,
      setErrorMessage,
    ]
  );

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
    [
      setMode,
      setShowTree,
      setResourceId,
      setRootEntry,
      setFolderChildren,
      setPathToEntryId,
      setExpandedFolders,
      setActiveFolderPath,
      setFolderRevealTarget,
    ]
  );

  const openCandidate = useCallback(
    async (
      req: FilePreviewRequest,
      options?: { recordHistory?: boolean; activate?: boolean }
    ) => {
      const shouldRecordHistory = options?.recordHistory !== false;
      const shouldActivate = options?.activate !== false;
      const candidatesToTry = buildCandidateList(req);

      // Fast path: switch immediately if the target file is already open in the active workspace.
      if (!req.workspaceId || req.workspaceId === currentWsId) {
        const fastMatch = matchOpenTabByCandidate(openFilesRef.current, candidatesToTry);
        if (fastMatch) {
          if (!shouldActivate) return;
          openRequestSeqRef.current += 1;
          setMode('files');
          setFileError(null);
          setLoadingContent(false);
          setFolderRevealTarget(null);
          if (req.collapseTree) {
            setShowTree(false);
          }
          setTargetLine(fastMatch.line ?? req.line ?? null);
          const matchedTab = fastMatch.tab;
          if (matchedTab.mediaInfo || matchedTab.previewData || matchedTab.isUnsupportedBinary) {
            setIsEditMode(false);
          }
          setActiveFileId(matchedTab.entryId);
          if (shouldRecordHistory && currentWsId) {
            recordNavEntry({
              kind: 'file',
              workspaceId: currentWsId,
              entryId: matchedTab.entryId,
              relativePath: matchedTab.relativePath,
              displayName: matchedTab.name,
            });
          }
          return;
        }
      }

      const requestSeq = shouldActivate ? ++openRequestSeqRef.current : -1;
      const isStale = () => shouldActivate && openRequestSeqRef.current !== requestSeq;

      if (shouldActivate) {
        setMode('files');
        setLoadingContent(true);
        setFileError(null);
      }
      const origin =
        req.workspaceId || currentWsId
          ? { kind: 'workspace' as const, workspaceId: req.workspaceId || currentWsId! }
          : { kind: 'global' as const };

      try {
        const link = await resolveFileLinkCandidates(origin, candidatesToTry, req.candidate);
        if (isStale()) return;

        const switchedWorkspace =
          link.workspaceId !== currentWsId && link.workspaceId !== 'global-files';

        if (link.kind === 'directory') {
          if (!shouldActivate) return;
          if (switchedWorkspace) {
            hydratedTreeWsRef.current = link.workspaceId;
            if (onSelectWorkspace) onSelectWorkspace(link.workspaceId);
            setCurrentWsId(link.workspaceId);
          }
          await revealFolderInTree(
            link.workspaceId,
            link.resourceId,
            link.relativePath,
            switchedWorkspace
          );
          if (isStale()) return;
          if (shouldRecordHistory) {
            recordNavEntry({
              kind: 'folder',
              workspaceId: link.workspaceId,
              entryId: link.entryId,
              relativePath: link.relativePath,
              displayName: link.displayName || translate(filesDiffsMessages, 'workspaceFallback'),
            });
          }
          return;
        }

        if (shouldActivate) {
          setFolderRevealTarget(null);
          if (req.collapseTree) setShowTree(false);
          setTargetLine(link.line ?? req.line ?? null);
          if (switchedWorkspace) {
            if (onSelectWorkspace) onSelectWorkspace(link.workspaceId);
            setCurrentWsId(link.workspaceId);
          }
        }
        setResourceId(link.resourceId);

        const recordOpenedFile = (
          entryIdVal: string,
          relativePathVal: string,
          displayNameVal: string
        ) => {
          if (!shouldRecordHistory) return;
          recordNavEntry({
            kind: 'file',
            workspaceId: link.workspaceId,
            entryId: entryIdVal,
            relativePath: relativePathVal,
            displayName: displayNameVal,
          });
        };

        const existing = openFilesRef.current.find(
          (f) => f.entryId === link.entryId || f.relativePath === link.relativePath
        );
        if (existing) {
          if (shouldActivate && !isStale()) {
            if (existing.mediaInfo || existing.previewData || existing.isUnsupportedBinary) {
              setIsEditMode(false);
            }
            setActiveFileId(existing.entryId);
            recordOpenedFile(existing.entryId, existing.relativePath, existing.name);
          }
          return;
        }

        const { tab, isNonText } = await loadResolvedFileTab(link);
        setOpenFiles((prev) => appendOpenFileTabLru(prev, tab));
        if (!shouldActivate || isStale()) return;
        if (isNonText) setIsEditMode(false);
        setActiveFileId(tab.entryId);
        recordOpenedFile(tab.entryId, tab.relativePath, tab.name);
      } catch (err: unknown) {
        if (shouldActivate && !isStale()) {
          const errObj = err as { message?: string };
          const isDirReq = Boolean(req.isDirectory) || /[\\/]$/.test(req.candidate.trim());
          setFileError(
            isDirReq
              ? translate(filesDiffsMessages, 'errResolveFolder', { candidate: req.candidate })
              : errObj?.message ||
                translate(filesDiffsMessages, 'errOpenCandidate', { candidate: req.candidate })
          );
        }
      } finally {
        if (shouldActivate && !isStale()) {
          setLoadingContent(false);
        }
      }
    },
    [
      currentWsId,
      openFilesRef,
      onSelectWorkspace,
      revealFolderInTree,
      recordNavEntry,
      setCurrentWsId,
      setMode,
      setFileError,
      setLoadingContent,
      setFolderRevealTarget,
      setShowTree,
      setTargetLine,
      setIsEditMode,
      setActiveFileId,
      setResourceId,
      setOpenFiles,
    ]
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
    [
      currentWsId,
      openFiles,
      openCandidate,
      navHistoryRef,
      setNavHistory,
      setMode,
      setIsEditMode,
      setActiveFileId,
      setTargetLine,
    ]
  );

  const handleOpenFile = useCallback(
    async (entry: FilesEntry, parentPath = '') => {
      const relPath = parentPath ? `${parentPath}/${entry.displayName}` : entry.displayName;
      if (entry.kind !== 'directory') {
        suppressSelfFallbackOpenRef.current = true;
        let claimed = false;
        try {
          claimed = openFileInCenterWorkbench({
            path: relPath,
            workspaceId: currentWsId,
            preview: true,
          });
        } finally {
          suppressSelfFallbackOpenRef.current = false;
        }
        if (claimed) {
          const insideRightDock =
            isInsideRightDock ||
            Boolean(workspaceContainerRef.current?.closest('[data-testid="app-browser-sidebar"]'));
          if (insideRightDock) {
            setShowTree(true);
            setActiveFileId(null);
          }
          return;
        }
      }
      await openCandidate({ candidate: relPath, workspaceId: currentWsId, collapseTree: false });
    },
    [
      currentWsId,
      openCandidate,
      suppressSelfFallbackOpenRef,
      workspaceContainerRef,
      isInsideRightDock,
      setShowTree,
      setActiveFileId,
    ]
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
    [currentWsId, resourceId, expandedFolders, setFolderChildren, setPathToEntryId]
  );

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
  }, [
    currentWsId,
    resourceId,
    activeTab,
    refreshGit,
    setIsSaving,
    setFileError,
    setOpenFiles,
    setStatusMessage,
  ]);

  const handleSaveEditor = useCallback(() => {
    void handleSave();
  }, [handleSave]);

  const handleDiscardAndReload = useCallback(() => {
    const tab = activeTabRef.current;
    if (!tab) return;
    setOpenFiles((prev) =>
      prev.map((f) => (f.entryId === tab.entryId ? { ...f, draftText: f.initialText } : f))
    );
  }, [activeTabRef, setOpenFiles]);

  const handleReloadFromDisk = useCallback(() => {
    const tab = activeTabRef.current;
    if (!tab) return;
    void openCandidate({
      candidate: tab.relativePath || tab.name,
      workspaceId: currentWsId,
      collapseTree: false,
    });
  }, [activeTabRef, currentWsId, openCandidate]);

  const handleDraftChange = useCallback(
    (newText: string) => {
      const tab = activeTabRef.current;
      if (!tab) return;
      setOpenFiles((prev) =>
        prev.map((f) => (f.entryId === tab.entryId ? { ...f, draftText: newText } : f))
      );
    },
    [activeTabRef, setOpenFiles]
  );

  return {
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
  };
}
