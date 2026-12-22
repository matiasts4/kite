import { useCallback } from 'react';
import type React from 'react';
import type { FilesEntry } from '../../../types';
import type { FilePreviewRequest } from '../../../lib/filePreviewNav';
import { translate } from '../../../lib/i18n';
import { filesDiffsMessages } from '../../../lib/i18n/messages/filesDiffs';
import {
  createFilesEntry,
  deleteFilesEntry,
  invokeCommand,
  openFileDefault,
  renameFilesEntry,
  revealFile,
} from '../../../lib/ipc';
import { invalidateWorkspaceEntriesCache } from '../../../lib/workspaceEntriesCache';
import type { OpenFileTab } from './CodeEditorPane';
import {
  type FilesNavHistoryState,
  pruneDeletedFromNavHistory,
  rebindRenamedInNavHistory,
} from './filesNavHistory';
import type { ResolvedFileLink } from './filesResolution';
import { rebindOpenFileTabAfterRename } from './filesTabHelpers';
import type { OpenCandidateOptions } from './useFilesTabsPersistence';

export interface UseFilesEntryActionsOptions {
  currentWsId: string | null;
  resourceId: string | null;
  rootEntry: FilesEntry | null;
  openFiles: OpenFileTab[];
  activeFileId: string | null;
  activeTab: OpenFileTab | null;
  pathToEntryId: Map<string, string>;
  navHistoryRef: React.MutableRefObject<FilesNavHistoryState>;
  setExpandedFolders: React.Dispatch<React.SetStateAction<Set<string>>>;
  setOpenFiles: React.Dispatch<React.SetStateAction<OpenFileTab[]>>;
  setActiveFileId: React.Dispatch<React.SetStateAction<string | null>>;
  setNavHistory: React.Dispatch<React.SetStateAction<FilesNavHistoryState>>;
  setStatusMessage: React.Dispatch<React.SetStateAction<string | null>>;
  setFileError: React.Dispatch<React.SetStateAction<string | null>>;
  refreshDirectory: (parentEntryId: string, parentRelativePath: string) => Promise<void>;
  initWorkspaceFiles: (wsId: string) => Promise<void>;
  refreshGit: (wsId: string) => Promise<void>;
  openCandidate: (req: FilePreviewRequest, options?: OpenCandidateOptions) => Promise<void>;
}

export function useFilesEntryActions({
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
}: UseFilesEntryActionsOptions) {
  const handleRevealFile = useCallback(
    (relPath: string) => {
      if (!currentWsId) return;
      void revealFile({ workspaceId: currentWsId, relativePath: relPath }).catch((err: unknown) => {
        console.warn('[FilesView] reveal_file failed:', err);
        const message =
          typeof err === 'string' && err.trim()
            ? err.trim()
            : err instanceof Error && err.message.trim()
              ? err.message.trim()
              : translate(filesDiffsMessages, 'errOpenCandidate', { candidate: relPath });
        setFileError(message);
      });
    },
    [currentWsId, setFileError]
  );

  const handleOpenDefaultApp = useCallback(
    (relPath: string) => {
      if (!currentWsId) return;
      void openFileDefault({ workspaceId: currentWsId, relativePath: relPath }).catch((err: unknown) => {
        console.warn('[FilesView] open_file_default failed:', err);
        const message =
          typeof err === 'string' && err.trim()
            ? err.trim()
            : err instanceof Error && err.message.trim()
              ? err.message.trim()
              : translate(filesDiffsMessages, 'errOpenCandidate', { candidate: relPath });
        setFileError(message);
      });
    },
    [currentWsId, setFileError]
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
    [
      currentWsId,
      resourceId,
      setExpandedFolders,
      refreshDirectory,
      setStatusMessage,
      refreshGit,
      openCandidate,
    ]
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
      navHistoryRef,
      setOpenFiles,
      setActiveFileId,
      setNavHistory,
      setStatusMessage,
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
      navHistoryRef,
      setFileError,
      setOpenFiles,
      setActiveFileId,
      setNavHistory,
      setStatusMessage,
      refreshDirectory,
      initWorkspaceFiles,
      refreshGit,
    ]
  );

  return {
    handleRevealFile,
    handleOpenDefaultApp,
    handleCreateEntry,
    handleRenameEntry,
    handleDeleteEntry,
  };
}
