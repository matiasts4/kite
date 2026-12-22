import { useCallback, useEffect, useRef } from 'react';
import { invokeCommand } from '../../../../lib/ipc';
import { listAgentGroups, type AgentGroupRoom } from '../../../../lib/ipc/agentGroups';
import {
  isSensitiveApprovalItem,
  listAgentWorkItems,
  type AgentItemsRailSummary,
  type AgentWorkItem,
} from '../../../../lib/ipc/agentItems';
import { listAgentSuggestions, type AgentSuggestion } from '../../../../lib/ipc/agentSuggestions';
import { subscribeLiveChatRuns } from '../../../../lib/liveChatRunsStore';
import type { AgentControlPanelTab, InspectedAgentEntry } from '../AgentControlPanel';
import type { ItemsFilterTab } from '../AgentItemsPanel';
import type { AgentMindSnapshot } from '../types';
import {
  INSPECTOR_DESKTOP_MIN_WIDTH,
  type AgentViewMode,
} from './agentsViewTypes';

export interface UseAgentsViewSyncParams {
  activeAgentId: string | null;
  selectedAgentId: string | null;
  selectedAgentIdRef: React.MutableRefObject<string | null>;
  loadedAgentDataRef: React.MutableRefObject<string | null>;
  viewMode: AgentViewMode;
  inspectorOpen: boolean;
  viewportWidth: number;
  inspectorTab: AgentControlPanelTab;
  isCreating: boolean;
  isBundleOpen: boolean;
  isEvalOpen: boolean;
  setInspectorOpen: (next: boolean) => void;
  setNarrowInspectorOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setInspectorTab: React.Dispatch<React.SetStateAction<AgentControlPanelTab>>;
  setInspectedEntry: React.Dispatch<React.SetStateAction<InspectedAgentEntry | null>>;
  setItemsFilterRequest: React.Dispatch<
    React.SetStateAction<{ filter: ItemsFilterTab; seq: number } | null>
  >;
  setViewportWidth: React.Dispatch<React.SetStateAction<number>>;
  setViewMode: (mode: AgentViewMode) => void;
  setLastAutomationSubTab: React.Dispatch<React.SetStateAction<'playbooks' | 'audit'>>;
  setGroupRooms: React.Dispatch<React.SetStateAction<AgentGroupRoom[]>>;
  setSelectedGroupId: React.Dispatch<React.SetStateAction<string | null>>;
  setEditingGroupRoom: React.Dispatch<React.SetStateAction<AgentGroupRoom | null>>;
  setIsGroupModalOpen: React.Dispatch<React.SetStateAction<boolean>>;
  setNeedsYouCount: React.Dispatch<React.SetStateAction<number>>;
  setSensitiveApprovalCount: React.Dispatch<React.SetStateAction<number>>;
  setSensitiveModules: React.Dispatch<React.SetStateAction<string[]>>;
  setPendingSuggestionsCount: React.Dispatch<React.SetStateAction<number>>;
  setMind: React.Dispatch<React.SetStateAction<AgentMindSnapshot | null>>;
  setLiveRunningCount: React.Dispatch<React.SetStateAction<number>>;
  loadAgentData: (agentId: string) => Promise<void>;
  fetchStarters: (force?: boolean) => Promise<void>;
}

export function useAgentsViewSync(params: UseAgentsViewSyncParams) {
  const {
    activeAgentId,
    selectedAgentId,
    selectedAgentIdRef,
    loadedAgentDataRef,
    viewMode,
    inspectorOpen,
    viewportWidth,
    inspectorTab,
    isCreating,
    isBundleOpen,
    isEvalOpen,
    setInspectorOpen,
    setNarrowInspectorOpen,
    setInspectorTab,
    setInspectedEntry,
    setItemsFilterRequest,
    setViewportWidth,
    setViewMode,
    setLastAutomationSubTab,
    setGroupRooms,
    setSelectedGroupId,
    setEditingGroupRoom,
    setIsGroupModalOpen,
    setNeedsYouCount,
    setSensitiveApprovalCount,
    setSensitiveModules,
    setPendingSuggestionsCount,
    setMind,
    setLiveRunningCount,
    loadAgentData,
    fetchStarters,
  } = params;

  const itemsSeqRef = useRef<number>(0);
  const suggestionsSeqRef = useRef<number>(0);

  useEffect(() => {
    setInspectedEntry(null);
  }, [activeAgentId, setInspectedEntry]);

  useEffect(() => {
    const handleResize = () => {
      const nextWidth = window.innerWidth;
      setViewportWidth(nextWidth);
      if (nextWidth >= INSPECTOR_DESKTOP_MIN_WIDTH) {
        setNarrowInspectorOpen(false);
      }
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [setNarrowInspectorOpen, setViewportWidth]);

  useEffect(() => {
    const handleOpenInspector = (event: Event) => {
      const detail = (
        event as CustomEvent<{
          tab?: AgentControlPanelTab;
          filter?: ItemsFilterTab;
          suggestion?: AgentSuggestion;
          item?: AgentWorkItem;
        }>
      ).detail;
      const nextTab: AgentControlPanelTab = detail?.suggestion
        ? 'suggestions'
        : detail?.item
          ? 'items'
          : detail?.tab === 'suggestions' ||
              detail?.tab === 'evolution' ||
              detail?.tab === 'overview' ||
              detail?.tab === 'items'
            ? detail.tab
            : 'items';
      setInspectorTab(nextTab);
      if (detail?.filter) {
        setItemsFilterRequest({ filter: detail.filter, seq: Date.now() });
      }
      if (detail?.suggestion) {
        setInspectedEntry({ kind: 'suggestion', suggestion: detail.suggestion });
      } else if (detail?.item) {
        setInspectedEntry({ kind: 'item', item: detail.item });
      } else {
        setInspectedEntry(null);
      }
      setViewMode('chats');
      if (typeof window !== 'undefined' && window.innerWidth < INSPECTOR_DESKTOP_MIN_WIDTH) {
        setNarrowInspectorOpen(true);
        return;
      }
      setInspectorOpen(true);
    };
    window.addEventListener('kite:open-agent-inspector', handleOpenInspector);
    return () => window.removeEventListener('kite:open-agent-inspector', handleOpenInspector);
  }, [
    setInspectedEntry,
    setInspectorOpen,
    setInspectorTab,
    setItemsFilterRequest,
    setNarrowInspectorOpen,
    setViewMode,
  ]);

  const refreshInspectorSummaries = useCallback(
    async (agentId: string | null) => {
      const itemsSeq = ++itemsSeqRef.current;
      const suggestionsSeq = ++suggestionsSeqRef.current;
      if (!agentId) {
        setNeedsYouCount(0);
        setSensitiveApprovalCount(0);
        setSensitiveModules([]);
        setPendingSuggestionsCount(0);
        return;
      }
      try {
        const [itemsRes, suggestionsRes] = await Promise.all([
          listAgentWorkItems(agentId).catch((err) => {
            console.warn('[AgentsView] Failed to load agent work items summary:', err);
            return null;
          }),
          listAgentSuggestions(agentId, 'pending').catch((err) => {
            console.warn('[AgentsView] Failed to load agent suggestions summary:', err);
            return null;
          }),
        ]);
        if (itemsSeqRef.current === itemsSeq) {
          if (itemsRes && typeof itemsRes === 'object') {
            const now = Date.now();
            const activeNeedsYouItems = Array.isArray(itemsRes.items)
              ? itemsRes.items.filter(
                  (item) =>
                    item.status === 'needs_you' &&
                    !(item.snoozeUntilUnixMs != null && item.snoozeUntilUnixMs > now),
                )
              : [];
            if (typeof itemsRes.summary?.needsYouCount === 'number') {
              setNeedsYouCount(itemsRes.summary.needsYouCount);
            } else if (Array.isArray(itemsRes.items)) {
              setNeedsYouCount(activeNeedsYouItems.length);
            } else {
              setNeedsYouCount(0);
            }
            if (typeof itemsRes.summary?.sensitiveApprovalCount === 'number') {
              setSensitiveApprovalCount(itemsRes.summary.sensitiveApprovalCount);
            } else {
              setSensitiveApprovalCount(
                activeNeedsYouItems.filter((item) => isSensitiveApprovalItem(item)).length,
              );
            }
            if (Array.isArray(itemsRes.summary?.sensitiveModules)) {
              setSensitiveModules(itemsRes.summary.sensitiveModules);
            } else {
              setSensitiveModules(
                Array.from(
                  new Set(
                    activeNeedsYouItems
                      .flatMap((item) => item.sensitiveModules ?? [])
                      .filter(Boolean),
                  ),
                ),
              );
            }
          } else {
            setNeedsYouCount(0);
            setSensitiveApprovalCount(0);
            setSensitiveModules([]);
          }
        }

        if (suggestionsSeqRef.current === suggestionsSeq) {
          if (suggestionsRes && typeof suggestionsRes === 'object') {
            if (typeof suggestionsRes.pendingCount === 'number') {
              setPendingSuggestionsCount(suggestionsRes.pendingCount);
            } else if (Array.isArray(suggestionsRes.suggestions)) {
              setPendingSuggestionsCount(
                suggestionsRes.suggestions.filter((s) => s.status === 'pending').length,
              );
            } else {
              setPendingSuggestionsCount(0);
            }
          } else {
            setPendingSuggestionsCount(0);
          }
        }
      } catch (err) {
        console.warn('[AgentsView] Failed to refresh inspector summaries:', err);
      }
    },
    [setNeedsYouCount, setPendingSuggestionsCount, setSensitiveApprovalCount, setSensitiveModules],
  );

  const handleItemsSummaryChange = useCallback(
    (summary: AgentItemsRailSummary) => {
      itemsSeqRef.current += 1;
      setNeedsYouCount(summary.needsYouCount);
      setSensitiveApprovalCount(summary.sensitiveApprovalCount ?? 0);
      setSensitiveModules(summary.sensitiveModules ?? []);
    },
    [setNeedsYouCount, setSensitiveApprovalCount, setSensitiveModules],
  );

  useEffect(() => {
    void refreshInspectorSummaries(activeAgentId);
  }, [activeAgentId, refreshInspectorSummaries]);

  useEffect(() => {
    if (!activeAgentId) return;
    let cancelled = false;
    const onItemsChanged = (ev: Event) => {
      const detail = (
        ev as CustomEvent<{
          agentId?: string;
          summary?: Partial<AgentItemsRailSummary>;
        }>
      ).detail;
      if (detail?.agentId && detail.agentId !== activeAgentId) return;
      if (typeof detail?.summary?.needsYouCount === 'number') {
        itemsSeqRef.current += 1;
        setNeedsYouCount(detail.summary.needsYouCount);
        if (typeof detail.summary.sensitiveApprovalCount === 'number') {
          setSensitiveApprovalCount(detail.summary.sensitiveApprovalCount);
        }
        if (Array.isArray(detail.summary.sensitiveModules)) {
          setSensitiveModules(detail.summary.sensitiveModules);
        }
      } else {
        void refreshInspectorSummaries(activeAgentId);
      }
    };
    const onSuggestionsChanged = (ev: Event) => {
      const detail = (ev as CustomEvent<{ agentId?: string; pendingCount?: number }>).detail;
      if (detail?.agentId && detail.agentId !== activeAgentId) return;
      if (typeof detail?.pendingCount === 'number') {
        suggestionsSeqRef.current += 1;
        setPendingSuggestionsCount(detail.pendingCount);
      } else {
        void refreshInspectorSummaries(activeAgentId);
      }
    };
    const onTurnSettled = (ev: Event) => {
      const detail = (ev as CustomEvent<{ agentId?: string; profileId?: string }>).detail;
      const target = detail?.agentId || detail?.profileId;
      if (target && target !== activeAgentId) return;
      void refreshInspectorSummaries(activeAgentId);
      if (loadedAgentDataRef.current === activeAgentId) {
        void invokeCommand<AgentMindSnapshot>('load_agent_mind', { agentId: activeAgentId })
          .then((mindSnap) => {
            if (!cancelled && selectedAgentIdRef.current === activeAgentId && mindSnap) {
              setMind(mindSnap);
            }
          })
          .catch((err) => {
            console.warn('[AgentsView] Failed to refresh agent mind after turn settled:', err);
          });
      }
    };
    const onWindowFocus = () => {
      void refreshInspectorSummaries(activeAgentId);
    };
    window.addEventListener('kite:agent-items-changed', onItemsChanged);
    window.addEventListener('kite:agent-suggestions-changed', onSuggestionsChanged);
    window.addEventListener('kite:agent-turn-settled', onTurnSettled);
    window.addEventListener('focus', onWindowFocus);
    return () => {
      cancelled = true;
      window.removeEventListener('kite:agent-items-changed', onItemsChanged);
      window.removeEventListener('kite:agent-suggestions-changed', onSuggestionsChanged);
      window.removeEventListener('kite:agent-turn-settled', onTurnSettled);
      window.removeEventListener('focus', onWindowFocus);
    };
  }, [
    activeAgentId,
    loadedAgentDataRef,
    refreshInspectorSummaries,
    selectedAgentIdRef,
    setMind,
    setNeedsYouCount,
    setPendingSuggestionsCount,
    setSensitiveApprovalCount,
    setSensitiveModules,
  ]);

  useEffect(() => {
    if (!selectedAgentId) return;
    const needsOverviewData =
      viewMode === 'chats' &&
      inspectorOpen &&
      viewportWidth >= INSPECTOR_DESKTOP_MIN_WIDTH &&
      inspectorTab === 'overview';
    if (viewMode === 'chats' && !isCreating && !isBundleOpen && !isEvalOpen && !needsOverviewData) return;
    if (loadedAgentDataRef.current === selectedAgentId) return;
    loadedAgentDataRef.current = selectedAgentId;
    void loadAgentData(selectedAgentId);
  }, [
    selectedAgentId,
    viewMode,
    isCreating,
    isBundleOpen,
    isEvalOpen,
    inspectorOpen,
    viewportWidth,
    inspectorTab,
    loadedAgentDataRef,
    loadAgentData,
  ]);

  useEffect(() => {
    if (viewMode === 'skills' || viewMode === 'starters' || isBundleOpen) {
      void fetchStarters();
    }
  }, [viewMode, isBundleOpen, fetchStarters]);

  useEffect(() => {
    const openMode = (event: Event) => {
      const detail = (
        event as CustomEvent<{ viewMode?: AgentViewMode; createGroup?: boolean; groupId?: string }>
      ).detail;
      if (detail?.viewMode) {
        if (detail.viewMode === 'items' || detail.viewMode === 'suggestions') {
          setInspectorTab(detail.viewMode);
          setViewMode('chats');
          if (typeof window !== 'undefined' && window.innerWidth < INSPECTOR_DESKTOP_MIN_WIDTH) {
            setNarrowInspectorOpen(true);
          } else {
            setInspectorOpen(true);
          }
        } else {
          setViewMode(detail.viewMode);
          if (detail.viewMode === 'playbooks' || detail.viewMode === 'audit') {
            setLastAutomationSubTab(detail.viewMode);
          }
        }
      }
      if (detail?.groupId) {
        setSelectedGroupId(detail.groupId);
      }
      if (detail?.createGroup) {
        setEditingGroupRoom(null);
        setIsGroupModalOpen(true);
      }
    };
    window.addEventListener('studio-open-agent-mode', openMode);
    return () => window.removeEventListener('studio-open-agent-mode', openMode);
  }, [
    setEditingGroupRoom,
    setInspectorOpen,
    setInspectorTab,
    setIsGroupModalOpen,
    setLastAutomationSubTab,
    setNarrowInspectorOpen,
    setSelectedGroupId,
    setViewMode,
  ]);

  useEffect(() => {
    if (viewMode !== 'groups') return;
    let active = true;
    listAgentGroups()
      .then((rooms) => {
        if (!active || !Array.isArray(rooms)) return;
        setGroupRooms(rooms);
        setSelectedGroupId((prev) => (prev && rooms.some((r) => r.id === prev) ? prev : rooms[0]?.id ?? null));
      })
      .catch((err) => {
        console.warn('[AgentsView] Failed to load group rooms:', err);
      });
    return () => {
      active = false;
    };
  }, [setGroupRooms, setSelectedGroupId, viewMode]);

  useEffect(() => {
    let isMounted = true;
    const applyRuns = (
      runs: Array<{ agentId?: string; profileId?: string | null; status?: string; needsYou?: boolean }>,
    ) => {
      if (!isMounted || !selectedAgentId) return;
      const count = runs.filter(
        (r) =>
          (r.profileId ?? r.agentId) === selectedAgentId &&
          (!r.status || r.status === 'running' || r.status === 'waiting' || r.needsYou),
      ).length;
      setLiveRunningCount((prev) => (prev === count ? prev : count));
    };

    const unsubscribe = subscribeLiveChatRuns(applyRuns, { immediate: true });
    return () => {
      isMounted = false;
      unsubscribe();
    };
  }, [selectedAgentId, setLiveRunningCount]);

  return { handleItemsSummaryChange };
}
