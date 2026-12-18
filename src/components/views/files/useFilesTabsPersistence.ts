import { useEffect, useRef } from 'react';
import type { OpenFileTab } from './CodeEditorPane';
import type { FilePreviewRequest } from '../../../lib/filePreviewNav';
import type { DockScopeKey } from '../../dock/dockScopeStore';

export interface OpenCandidateOptions {
  recordHistory?: boolean;
  activate?: boolean;
}

export interface UseFilesTabsPersistenceOptions {
  currentWsId: string | null;
  scopeKey?: DockScopeKey;
  skipRestore?: boolean;
  resourceId: string | null;
  openFiles: OpenFileTab[];
  activeFileId: string | null;
  isEditMode: boolean;
  setIsEditMode: (mode: boolean) => void;
  setOpenFiles: React.Dispatch<React.SetStateAction<OpenFileTab[]>>;
  setActiveFileId: (id: string | null) => void;
  openCandidate: (req: FilePreviewRequest, options?: OpenCandidateOptions) => Promise<void>;
}

const BACKGROUND_RESTORE_CONCURRENCY = 4;

function filesViewStateStorageKey(currentWsId: string, scopeKey?: DockScopeKey): string {
  if (scopeKey && scopeKey !== 'code') {
    return `kite.files.viewState.${scopeKey}.${currentWsId}`;
  }
  return `kite.files.viewState.${currentWsId}`;
}

export function useFilesTabsPersistence({
  currentWsId,
  scopeKey,
  skipRestore = false,
  resourceId,
  openFiles,
  activeFileId,
  isEditMode,
  setIsEditMode,
  setOpenFiles,
  setActiveFileId,
  openCandidate,
}: UseFilesTabsPersistenceOptions) {
  const isRestoringTabsRef = useRef(false);
  const restoredStorageKeyRef = useRef<string | null>(null);
  const activeFileIdRef = useRef<string | null>(activeFileId);
  activeFileIdRef.current = activeFileId;

  // 1. Restore active tab first, then remaining background tabs in parallel batches
  useEffect(() => {
    if (!currentWsId || !resourceId) return;
    const storageKey = filesViewStateStorageKey(currentWsId, scopeKey);
    if (restoredStorageKeyRef.current === storageKey) return;
    restoredStorageKeyRef.current = storageKey;
    if (skipRestore) return;

    let cancelled = false;
    try {
      const raw = localStorage.getItem(storageKey);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.openRelativePaths) || parsed.openRelativePaths.length === 0) return;

      const uniquePaths: string[] = [];
      const seen = new Set<string>();
      for (const item of parsed.openRelativePaths) {
        if (typeof item === 'string' && item.trim() && !seen.has(item)) {
          seen.add(item);
          uniquePaths.push(item);
        }
      }
      if (uniquePaths.length === 0) return;

      if (parsed.isEditMode !== undefined) {
        setIsEditMode(parsed.isEditMode);
      }

      const activeCandidate =
        typeof parsed.activeRelativePath === 'string' && parsed.activeRelativePath.trim()
          ? parsed.activeRelativePath
          : uniquePaths[0];
      const backgroundCandidates = uniquePaths.filter((p) => p !== activeCandidate);

      isRestoringTabsRef.current = true;
      void (async () => {
        try {
          // Only activate the restored primary tab if nothing else already opened on mount (e.g. Chat file link).
          const shouldActivatePrimary = !activeFileIdRef.current;
          await openCandidate(
            {
              candidate: activeCandidate,
              workspaceId: currentWsId,
              collapseTree: false,
            },
            {
              recordHistory: shouldActivatePrimary,
              activate: shouldActivatePrimary,
            }
          );

          for (let i = 0; i < backgroundCandidates.length; i += BACKGROUND_RESTORE_CONCURRENCY) {
            if (cancelled) break;
            const batch = backgroundCandidates.slice(i, i + BACKGROUND_RESTORE_CONCURRENCY);
            await Promise.allSettled(
              batch.map((candidate) =>
                openCandidate(
                  {
                    candidate,
                    workspaceId: currentWsId,
                    collapseTree: false,
                  },
                  {
                    recordHistory: false,
                    activate: false,
                  }
                )
              )
            );
          }

          if (!cancelled && shouldActivatePrimary && activeCandidate) {
            setOpenFiles((currentTabs) => {
              if (!activeFileIdRef.current) {
                const match = currentTabs.find((t) => t.relativePath === activeCandidate);
                if (match) {
                  setActiveFileId(match.entryId);
                }
              }
              return currentTabs;
            });
          }
        } finally {
          isRestoringTabsRef.current = false;
        }
      })();
    } catch {}
    return () => {
      cancelled = true;
    };
  }, [
    currentWsId,
    scopeKey,
    skipRestore,
    resourceId,
    openCandidate,
    setIsEditMode,
    setOpenFiles,
    setActiveFileId,
  ]);

  // 2. Persist tabs & active file whenever they change
  useEffect(() => {
    if (!currentWsId || isRestoringTabsRef.current) return;
    const storageKey = filesViewStateStorageKey(currentWsId, scopeKey);
    try {
      const active = openFiles.find((f) => f.entryId === activeFileId);
      const stateToStore = {
        activeRelativePath: active?.relativePath || null,
        openRelativePaths: openFiles.map((f) => f.relativePath),
        isEditMode,
      };
      localStorage.setItem(storageKey, JSON.stringify(stateToStore));
    } catch {}
  }, [currentWsId, scopeKey, openFiles, activeFileId, isEditMode]);
}
