import React, { useEffect, useRef, useState } from 'react';
import {
  buildTriageInboxSections,
  loadTriageInboxState,
  saveTriageInboxState,
  type TriageInboxPersistedState,
} from '../triageInboxModel';
import { matchesThreadSearch, type ThreadContentSearchMatch } from '../../../lib/ipc/chat';
import type { ThreadStatusFilter } from '../SidebarQuickNav';
import type { RosterChildCandidate } from '../../views/chat/threadInteraction';
import {
  isThreadSettled,
  withActiveChildrenStatus,
  type RosterThread,
} from './threadRosterHelpers';

export function useTriageInboxController(params: {
  isTriageInboxMode: boolean;
  listedThreads: RosterThread[];
  remoteTriageThreads?: RosterThread[];
  query: string;
  trimmedSearchQuery: string;
  contentMatchesByThreadId: Record<string, ThreadContentSearchMatch>;
  effectiveStatusFilter: ThreadStatusFilter;
  activeChildrenByParent: Map<string, RosterChildCandidate[]>;
}) {
  const {
    isTriageInboxMode,
    listedThreads,
    remoteTriageThreads = [],
    query,
    trimmedSearchQuery,
    contentMatchesByThreadId,
    effectiveStatusFilter,
    activeChildrenByParent,
  } = params;

  const [triageState, setTriageState] = useState<TriageInboxPersistedState>(() =>
    loadTriageInboxState(),
  );
  const [snoozePickerThreadId, setSnoozePickerThreadId] = useState<string | null>(null);
  const [triageUndo, setTriageUndo] = useState<{
    label: string;
    previousState: TriageInboxPersistedState;
  } | null>(null);
  const triageUndoTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (triageUndoTimerRef.current !== null) window.clearTimeout(triageUndoTimerRef.current);
    };
  }, []);

  const updateTriageState = (
    updater: (prev: TriageInboxPersistedState) => TriageInboxPersistedState,
    undoLabel?: string,
  ) => {
    setTriageState((prev) => {
      const next = updater(prev);
      saveTriageInboxState(next);
      if (undoLabel) {
        setTriageUndo({ label: undoLabel, previousState: prev });
        if (triageUndoTimerRef.current !== null) window.clearTimeout(triageUndoTimerRef.current);
        triageUndoTimerRef.current = window.setTimeout(() => {
          setTriageUndo(null);
          triageUndoTimerRef.current = null;
        }, 5000);
      }
      return next;
    });
  };

  const handleUndoTriage = () => {
    if (!triageUndo) return;
    if (triageUndoTimerRef.current !== null) {
      window.clearTimeout(triageUndoTimerRef.current);
      triageUndoTimerRef.current = null;
    }
    const restored = triageUndo.previousState;
    setTriageUndo(null);
    setTriageState(restored);
    saveTriageInboxState(restored);
  };

  const triageSections = React.useMemo(() => {
    if (!isTriageInboxMode) {
      return {
        needsYou: [] as RosterThread[],
        running: [] as RosterThread[],
        snoozed: [] as RosterThread[],
        settled: [] as RosterThread[],
      };
    }
    const filtered = listedThreads
      .filter((thread) => {
        const matchesQuery =
          !query ||
          matchesThreadSearch(thread, trimmedSearchQuery) ||
          Boolean(contentMatchesByThreadId[thread.id]);
        if (!matchesQuery) return false;
        if (effectiveStatusFilter === 'all') return true;
        const eff = withActiveChildrenStatus(thread, activeChildrenByParent);
        if (effectiveStatusFilter === 'active') {
          return (
            eff.status === 'running' ||
            eff.status === 'waiting' ||
            !isThreadSettled(eff) ||
            Boolean(thread.pendingApproval || thread.pendingUserInput)
          );
        }
        return Boolean(
          thread.pendingApproval || thread.pendingUserInput || eff.status === 'waiting',
        );
      })
      .map((thread) => withActiveChildrenStatus(thread, activeChildrenByParent));
    return buildTriageInboxSections([...filtered, ...remoteTriageThreads], triageState);
  }, [
    isTriageInboxMode,
    listedThreads,
    remoteTriageThreads,
    query,
    trimmedSearchQuery,
    contentMatchesByThreadId,
    effectiveStatusFilter,
    activeChildrenByParent,
    triageState,
  ]);

  const isTriageSnoozedExpanded = Boolean(query) || triageState.snoozedExpanded;
  const isTriageSettledExpanded = Boolean(query) || triageState.settledExpanded;
  const visibleTriageThreadIds = React.useMemo(() => {
    if (!isTriageInboxMode) return [];
    return [
      ...triageSections.needsYou.map((item) => item.id),
      ...triageSections.running.map((item) => item.id),
      ...(isTriageSnoozedExpanded ? triageSections.snoozed.map((item) => item.id) : []),
      ...(isTriageSettledExpanded ? triageSections.settled.map((item) => item.id) : []),
    ];
  }, [isTriageInboxMode, triageSections, isTriageSnoozedExpanded, isTriageSettledExpanded]);

  return {
    triageState,
    triageSections,
    isTriageSnoozedExpanded,
    isTriageSettledExpanded,
    visibleTriageThreadIds,
    snoozePickerThreadId,
    setSnoozePickerThreadId,
    triageUndo,
    updateTriageState,
    handleUndoTriage,
  };
}
