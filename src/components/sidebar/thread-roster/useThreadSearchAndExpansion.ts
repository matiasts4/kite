import { useEffect, useRef, useState } from 'react';
import type { Workspace } from '../../../types';
import { searchChatThreads, type ThreadContentSearchMatch } from '../../../lib/ipc/chat';
import {
  MAX_COLLAPSED_WORKSPACE_THREADS,
  type RosterThread,
} from './threadRosterHelpers';

export function useThreadSearchAndExpansion(params: {
  threads: RosterThread[];
  workspaces: Workspace[];
  selectedThreadId?: string | null;
  trimmedSearchQuery: string;
  workspaceThreadsById: Map<string, RosterThread[]>;
}) {
  const {
    threads,
    workspaces,
    selectedThreadId,
    trimmedSearchQuery,
    workspaceThreadsById,
  } = params;

  const [contentMatchesByThreadId, setContentMatchesByThreadId] = useState<
    Record<string, ThreadContentSearchMatch>
  >({});
  const searchSeqRef = useRef(0);
  const [expandedWorkspaces, setExpandedWorkspaces] = useState<Set<string>>(
    () => new Set(workspaces.map((w) => w.id)),
  );
  const [expandedWorkspaceThreadLists, setExpandedWorkspaceThreadLists] = useState<Set<string>>(
    () => new Set(),
  );
  const lastRevealedSelectionRef = useRef<{ threadId: string | null; workspaceId: string | null }>({
    threadId: null,
    workspaceId: null,
  });

  useEffect(() => {
    setExpandedWorkspaces((prev) => {
      let changed = false;
      const next = new Set(prev);
      workspaces.forEach((w) => {
        if (!next.has(w.id)) {
          next.add(w.id);
          changed = true;
        }
      });
      return changed ? next : prev;
    });
  }, [workspaces]);

  useEffect(() => {
    const onWorkspaceAssigned = (e: Event) => {
      const wsId = (e as CustomEvent<{ threadId?: string; workspaceId?: string | null }>).detail
        ?.workspaceId;
      if (!wsId) return;
      setExpandedWorkspaces((prev) => {
        if (prev.has(wsId)) return prev;
        const next = new Set(prev);
        next.add(wsId);
        return next;
      });
    };
    window.addEventListener('kite:thread-workspace-assigned', onWorkspaceAssigned);
    return () => window.removeEventListener('kite:thread-workspace-assigned', onWorkspaceAssigned);
  }, []);

  useEffect(() => {
    if (!selectedThreadId) {
      lastRevealedSelectionRef.current = { threadId: null, workspaceId: null };
      return;
    }
    const active = threads.find((item) => item.id === selectedThreadId);
    const nextWsId = active?.workspaceId ?? null;
    const prevRevealed = lastRevealedSelectionRef.current;
    if (
      !trimmedSearchQuery &&
      prevRevealed.threadId === selectedThreadId &&
      prevRevealed.workspaceId === nextWsId
    ) {
      return;
    }
    if (!trimmedSearchQuery) {
      lastRevealedSelectionRef.current = { threadId: selectedThreadId, workspaceId: nextWsId };
    }
    if (!nextWsId) return;
    setExpandedWorkspaces((prev) => {
      if (prev.has(nextWsId)) return prev;
      const next = new Set(prev);
      next.add(nextWsId);
      return next;
    });
    if (trimmedSearchQuery) return;
    const siblingsInWs = workspaceThreadsById.get(nextWsId) ?? [];
    const selectedIndex = siblingsInWs.findIndex((item) => item.id === selectedThreadId);
    if (selectedIndex >= MAX_COLLAPSED_WORKSPACE_THREADS) {
      setExpandedWorkspaceThreadLists((prev) => {
        if (prev.has(nextWsId)) return prev;
        const next = new Set(prev);
        next.add(nextWsId);
        return next;
      });
    }
  }, [selectedThreadId, threads, workspaceThreadsById, trimmedSearchQuery]);

  useEffect(() => {
    const seq = ++searchSeqRef.current;
    if (trimmedSearchQuery.length < 2) {
      setContentMatchesByThreadId((prev) => (Object.keys(prev).length === 0 ? prev : {}));
      return;
    }
    let cancelled = false;
    const timer = window.setTimeout(() => {
      void searchChatThreads({ query: trimmedSearchQuery, limit: 50 })
        .then((res) => {
          if (cancelled || seq !== searchSeqRef.current) return;
          const nextMap: Record<string, ThreadContentSearchMatch> = {};
          for (const match of res?.matches ?? []) {
            if (match?.threadId && !nextMap[match.threadId]) nextMap[match.threadId] = match;
          }
          setContentMatchesByThreadId(nextMap);
        })
        .catch((err) => {
          if (cancelled || seq !== searchSeqRef.current) return;
          console.warn('[ThreadRoster] search_chat_threads failed:', err);
          setContentMatchesByThreadId((prev) => (Object.keys(prev).length === 0 ? prev : {}));
        });
    }, 140);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [trimmedSearchQuery]);

  return {
    contentMatchesByThreadId,
    expandedWorkspaces,
    setExpandedWorkspaces,
    expandedWorkspaceThreadLists,
    setExpandedWorkspaceThreadLists,
  };
}
