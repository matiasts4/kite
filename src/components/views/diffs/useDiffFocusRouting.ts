import { useCallback, useEffect, useRef, useState } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import {
  type DiffPreviewRequest,
  OPEN_RIGHT_DOCK_DIFFS_EVENT,
  consumePendingDiffPreview,
  resolveRepoDiffPaths,
} from '../../../lib/diffPreviewNav';
import type { GitFileChange } from '../files/gitTypes';

export type DiffsSurfaceRole =
  | 'right-dock'
  | 'workbench'
  | 'bottom-drawer'
  | 'standalone';

export const AUTO_EXPAND_FOCUS_LIMIT = 12;

export interface UseDiffFocusRoutingParams {
  surfaceRole: DiffsSurfaceRole;
  isOccluded: boolean;
  currentWsId: string | null;
  activeWorkspaceName: string | null;
  workspacePrefix?: string | null;
  allFiles: GitFileChange[];
  gitLoading: boolean;
  initialFocusPath?: string | null;
  initialFilter?: 'all' | 'staged' | 'unstaged';
  setCurrentWsId: Dispatch<SetStateAction<string | null>>;
  onSelectWorkspace?: (id: string) => void;
  setViewMode: Dispatch<SetStateAction<'focused' | 'stream'>>;
  setFilter: Dispatch<SetStateAction<'all' | 'staged' | 'unstaged'>>;
  setExpandedFiles: Dispatch<SetStateAction<Set<string>>>;
  setSelectedDiffPath: Dispatch<SetStateAction<string | null>>;
  refreshGit: (wsId: string) => unknown;
}

export interface UseDiffFocusRoutingResult {
  turnFocusPaths: string[] | null;
  turnFocusNotice: boolean;
  hasPendingFocusRequest: () => boolean;
  clearTurnFocus: () => void;
  dismissTurnFocusNotice: () => void;
}

function buildAutoExpandedSet(matched: string[], primary: string): Set<string> {
  const expanded = new Set<string>([primary]);
  for (const path of matched) {
    if (expanded.size >= AUTO_EXPAND_FOCUS_LIMIT) break;
    expanded.add(path);
  }
  return expanded;
}

export function useDiffFocusRouting({
  surfaceRole,
  isOccluded,
  currentWsId,
  activeWorkspaceName,
  workspacePrefix,
  allFiles,
  gitLoading,
  initialFocusPath = null,
  initialFilter,
  setCurrentWsId,
  onSelectWorkspace,
  setViewMode,
  setFilter,
  setExpandedFiles,
  setSelectedDiffPath,
  refreshGit,
}: UseDiffFocusRoutingParams): UseDiffFocusRoutingResult {
  const [turnFocusPaths, setTurnFocusPaths] = useState<string[] | null>(null);
  const [turnFocusNotice, setTurnFocusNotice] = useState<boolean>(false);
  const [focusTick, setFocusTick] = useState<number>(0);

  const pendingFocusRequestRef = useRef<DiffPreviewRequest | null>(null);
  const focusSeqRef = useRef<number>(0);
  const pendingFocusRefreshSeqRef = useRef<number>(0);
  const isMountedRef = useRef<boolean>(true);
  const appliedInitialFocusRef = useRef<string | null>(null);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const clearTurnFocus = useCallback(() => {
    pendingFocusRequestRef.current = null;
    pendingFocusRefreshSeqRef.current = 0;
    setTurnFocusPaths(null);
    setTurnFocusNotice(false);
  }, []);

  const dismissTurnFocusNotice = useCallback(() => {
    setTurnFocusNotice(false);
  }, []);

  const hasPendingFocusRequest = useCallback(
    () => pendingFocusRequestRef.current !== null,
    []
  );

  // Apply external focus requests dispatched from Thread ChangedFilesCard or per-action edit rows
  const acceptFocusRequest = useCallback(
    (req: DiffPreviewRequest) => {
      pendingFocusRequestRef.current = req;
      setTurnFocusNotice(false);
      const targetWs = req.workspaceId ?? currentWsId;
      if (req.workspaceId && req.workspaceId !== currentWsId) {
        setCurrentWsId(req.workspaceId);
        onSelectWorkspace?.(req.workspaceId);
      }
      if (req.viewMode) {
        setViewMode(req.viewMode);
      }
      setFilter('all');
      if (targetWs) {
        const refreshResult = refreshGit(targetWs) as unknown;
        if (
          refreshResult &&
          typeof (refreshResult as Promise<unknown>).then === 'function'
        ) {
          const seq = ++focusSeqRef.current;
          pendingFocusRefreshSeqRef.current = seq;
          setFocusTick((n) => n + 1);
          Promise.resolve(refreshResult).finally(() => {
            if (pendingFocusRefreshSeqRef.current === seq) {
              pendingFocusRefreshSeqRef.current = 0;
              if (isMountedRef.current) {
                setFocusTick((n) => n + 1);
              }
            }
          });
        } else {
          pendingFocusRefreshSeqRef.current = 0;
          setFocusTick((n) => n + 1);
        }
      } else {
        pendingFocusRefreshSeqRef.current = 0;
        setFocusTick((n) => n + 1);
      }
    },
    [currentWsId, onSelectWorkspace, refreshGit, setCurrentWsId, setFilter, setViewMode]
  );

  // Only the visible RightDock DiffsView consumes global openDiffsInRightDock requests
  const acceptsRightDockEvents = surfaceRole === 'right-dock' && !isOccluded;

  useEffect(() => {
    if (!acceptsRightDockEvents) return;
    const initial = consumePendingDiffPreview();
    if (initial) {
      acceptFocusRequest(initial);
    }
    const handleEvent = (e: Event) => {
      const detail = (e as CustomEvent<DiffPreviewRequest>).detail;
      const pending = consumePendingDiffPreview();
      const req = pending ?? detail;
      if (req) {
        acceptFocusRequest(req);
      }
    };
    window.addEventListener(OPEN_RIGHT_DOCK_DIFFS_EVENT, handleEvent);
    return () => window.removeEventListener(OPEN_RIGHT_DOCK_DIFFS_EVENT, handleEvent);
  }, [acceptsRightDockEvents, acceptFocusRequest]);

  // Apply direct initialFocusPath (e.g. Workbench diff tab opened from DiffFileTree)
  useEffect(() => {
    const cleanTarget = initialFocusPath?.trim() || null;
    if (!cleanTarget || !currentWsId) return;
    const token = `${currentWsId}\0${cleanTarget}\0${initialFilter ?? ''}`;
    if (appliedInitialFocusRef.current === token) return;
    if (allFiles.length === 0) return;

    const matched = resolveRepoDiffPaths(
      [cleanTarget],
      allFiles.map((f) => f.path),
      activeWorkspaceName,
      workspacePrefix
    );
    if (matched.length === 0) return;

    appliedInitialFocusRef.current = token;
    const primary = matched[0];
    if (initialFilter) {
      const targetFile = allFiles.find((f) => f.path === primary);
      const matchesFilter =
        initialFilter === 'all' ||
        (initialFilter === 'staged' && Boolean(targetFile?.staged)) ||
        (initialFilter === 'unstaged' && Boolean(targetFile?.unstaged));
      setFilter(matchesFilter ? initialFilter : 'all');
    }
    setSelectedDiffPath(primary);
    setExpandedFiles((prev) => {
      if (prev.has(primary)) return prev;
      const next = new Set(prev);
      next.add(primary);
      return next;
    });

    if (typeof window !== 'undefined') {
      window.requestAnimationFrame(() => {
        const el = document.getElementById(`diff-file-${encodeURIComponent(primary)}`);
        if (el && typeof el.scrollIntoView === 'function') {
          el.scrollIntoView({ behavior: 'smooth', block: 'start' });
        }
      });
    }
  }, [
    initialFocusPath,
    initialFilter,
    currentWsId,
    allFiles,
    activeWorkspaceName,
    workspacePrefix,
    setFilter,
    setSelectedDiffPath,
    setExpandedFiles,
  ]);

  // Resolve pending thread focus request once gitChanges is ready
  useEffect(() => {
    const req = pendingFocusRequestRef.current;
    if (!req) return;
    if (!currentWsId) return;
    if (req.workspaceId && req.workspaceId !== currentWsId) return;

    const candidates = req.focusPaths?.length
      ? req.focusPaths
      : req.selectedPath
      ? [req.selectedPath]
      : [];
    if (candidates.length === 0) {
      pendingFocusRequestRef.current = null;
      pendingFocusRefreshSeqRef.current = 0;
      setTurnFocusPaths(null);
      setTurnFocusNotice(false);
      return;
    }

    const waitingForRefresh =
      gitLoading || pendingFocusRefreshSeqRef.current !== 0;
    const repoPaths = allFiles.map((f) => f.path);
    const matched = resolveRepoDiffPaths(
      candidates,
      repoPaths,
      req.workspaceName ?? activeWorkspaceName,
      workspacePrefix
    );

    if (matched.length > 0) {
      const primary =
        (req.selectedPath
          ? resolveRepoDiffPaths(
              [req.selectedPath],
              matched,
              req.workspaceName ?? activeWorkspaceName,
              workspacePrefix
            )[0]
          : undefined) || matched[0];
      setTurnFocusPaths(matched);
      setTurnFocusNotice(false);
      setFilter('all');
      setExpandedFiles(buildAutoExpandedSet(matched, primary));
      setSelectedDiffPath(primary);
      if (!waitingForRefresh) {
        pendingFocusRequestRef.current = null;
      }
      if (typeof window !== 'undefined') {
        window.requestAnimationFrame(() => {
          const el = document.getElementById(`diff-file-${encodeURIComponent(primary)}`);
          if (el && typeof el.scrollIntoView === 'function') {
            el.scrollIntoView({ behavior: 'smooth', block: 'start' });
          }
        });
      }
    } else if (!waitingForRefresh) {
      pendingFocusRequestRef.current = null;
      setTurnFocusPaths(null);
      setTurnFocusNotice(true);
    }
  }, [
    allFiles,
    gitLoading,
    workspacePrefix,
    activeWorkspaceName,
    currentWsId,
    setFilter,
    setExpandedFiles,
    setSelectedDiffPath,
    focusTick,
  ]);

  return {
    turnFocusPaths,
    turnFocusNotice,
    hasPendingFocusRequest,
    clearTurnFocus,
    dismissTurnFocusNotice,
  };
}
