import { useEffect, useRef } from 'react';
import type { OpenFileTab } from './CodeEditorPane';
import type { FilePreviewRequest } from '../../../lib/filePreviewNav';
import type { DockScopeKey } from '../../dock/dockScopeStore';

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
  openCandidate: (req: FilePreviewRequest) => Promise<void>;
}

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

  // 1. Restore tabs when workspace resource is ready
  useEffect(() => {
    if (!currentWsId || !resourceId) return;
    const storageKey = filesViewStateStorageKey(currentWsId, scopeKey);
    if (restoredStorageKeyRef.current === storageKey) return;
    restoredStorageKeyRef.current = storageKey;
    if (skipRestore) return;

    try {
      const raw = localStorage.getItem(storageKey);
      if (!raw) return;
      const parsed = JSON.parse(raw);
      if (!parsed || !Array.isArray(parsed.openRelativePaths) || parsed.openRelativePaths.length === 0) return;

      if (parsed.isEditMode !== undefined) {
        setIsEditMode(parsed.isEditMode);
      }

      isRestoringTabsRef.current = true;
      void (async () => {
        try {
          for (const candidate of parsed.openRelativePaths) {
            await openCandidate({
              candidate,
              workspaceId: currentWsId,
              collapseTree: false,
            });
          }
          if (parsed.activeRelativePath) {
            setOpenFiles((currentTabs) => {
              const match = currentTabs.find((t) => t.relativePath === parsed.activeRelativePath);
              if (match) {
                setActiveFileId(match.entryId);
              }
              return currentTabs;
            });
          }
        } finally {
          isRestoringTabsRef.current = false;
        }
      })();
    } catch {}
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
