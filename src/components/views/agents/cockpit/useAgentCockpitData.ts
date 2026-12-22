import { useCallback, useEffect, useState } from 'react';
import {
  answerAgentWorkItem,
  getAgentCockpitSummary,
  isCloseGuardBlockedError,
  listAgentWorkItems,
  listAgentWorkLinks,
  listPrWatches,
  pausePrWatch,
  updateAgentWorkItem,
  type AgentCockpitSummary,
  type AgentItemsRailSummary,
  type AgentWorkItem,
  type PrWatchRecord,
  type SnoozePreset,
} from '../../../../lib/ipc/agentItems';
import { listAgentSuggestions, type AgentSuggestion } from '../../../../lib/ipc/agentSuggestions';
import {
  approveAgentPendingWrite,
  listAgentPendingWrites,
  rejectAgentPendingWrite,
} from '../../../../lib/ipc/learningGovernance';
import { listRoutines } from '../../../../lib/ipc/chat';
import type { RoutineItem } from '../../../../types';
import type { NeedsYouReplyPayload } from '../../../../lib/agentCockpit/needsYouQueue';
import { dispatchAgentLiveApprovalDecision } from '../agentLiveApprovalBridge';
import type { PendingMindWrite } from '../types';
import type { CockpitWorkRowItem } from './AgentCockpitPanel';
import type { CloseGuardPromptState } from './CockpitStatusStrip';

export interface UseAgentCockpitDataOptions {
  agentId: string;
  enabled: boolean;
  onItemsSummaryChange?: (summary: AgentItemsRailSummary) => void;
  onOpenThread?: (threadId: string) => void;
  onSwitchToClassicItem: (item: AgentWorkItem) => void;
}

export function useAgentCockpitData({
  agentId,
  enabled,
  onItemsSummaryChange,
  onOpenThread,
  onSwitchToClassicItem,
}: UseAgentCockpitDataOptions) {
  const [cockpitPendingWrites, setCockpitPendingWrites] = useState<PendingMindWrite[]>([]);
  const [cockpitWorkItems, setCockpitWorkItems] = useState<AgentWorkItem[]>([]);
  const [cockpitRoutines, setCockpitRoutines] = useState<RoutineItem[]>([]);
  const [cockpitSuggestions, setCockpitSuggestions] = useState<AgentSuggestion[]>([]);
  const [cockpitSummary, setCockpitSummary] = useState<AgentCockpitSummary | null>(null);
  const [cockpitActiveWorkLinksCount, setCockpitActiveWorkLinksCount] = useState<number>(0);
  const [cockpitPrWatches, setCockpitPrWatches] = useState<PrWatchRecord[]>([]);
  const [closeGuardPrompt, setCloseGuardPrompt] = useState<CloseGuardPromptState | null>(null);

  const loadCockpitData = useCallback(async () => {
    if (!agentId) return;
    const [writesRes, itemsRes, suggestionsRes, routinesRes, summaryRes, linksRes, watchesRes] =
      await Promise.all([
        listAgentPendingWrites(agentId, 'pending').catch((err) => {
          console.warn('[AgentControlPanel] Cockpit pending writes load notice:', err);
          return null;
        }),
        listAgentWorkItems(agentId).catch((err) => {
          console.warn('[AgentControlPanel] Cockpit work items load notice:', err);
          return null;
        }),
        listAgentSuggestions(agentId).catch((err) => {
          console.warn('[AgentControlPanel] Cockpit suggestions load notice:', err);
          return null;
        }),
        listRoutines().catch((err) => {
          console.warn('[AgentControlPanel] Cockpit routines load notice:', err);
          return null;
        }),
        getAgentCockpitSummary(agentId).catch((err) => {
          console.warn('[AgentControlPanel] Cockpit summary load notice:', err);
          return null;
        }),
        listAgentWorkLinks(agentId).catch((err) => {
          console.warn('[AgentControlPanel] Cockpit work links load notice:', err);
          return null;
        }),
        listPrWatches(agentId).catch((err) => {
          console.warn('[AgentControlPanel] Cockpit PR watches load notice:', err);
          return null;
        }),
      ]);
    if (writesRes) setCockpitPendingWrites(writesRes.entries ?? []);
    if (itemsRes) {
      setCockpitWorkItems(itemsRes.items ?? []);
      if (itemsRes.summary) onItemsSummaryChange?.(itemsRes.summary);
    }
    if (suggestionsRes) setCockpitSuggestions(suggestionsRes.suggestions ?? []);
    if (routinesRes) {
      setCockpitRoutines((routinesRes.routines ?? []).filter((r) => r.agentId === agentId));
    }
    if (summaryRes) setCockpitSummary(summaryRes);
    if (linksRes) {
      setCockpitActiveWorkLinksCount(
        (linksRes.links ?? []).filter((l) => l.status === 'active').length,
      );
    }
    if (watchesRes) setCockpitPrWatches(watchesRes.watches ?? []);
  }, [agentId, onItemsSummaryChange]);

  useEffect(() => {
    setCloseGuardPrompt(null);
  }, [agentId]);

  useEffect(() => {
    if (!enabled || !agentId) return;
    void loadCockpitData();
    const onRefresh = () => void loadCockpitData();
    window.addEventListener('kite:agent-learning-updated', onRefresh);
    window.addEventListener('kite:routines-changed', onRefresh);
    window.addEventListener('kite:agent-campaigns-changed', onRefresh);
    return () => {
      window.removeEventListener('kite:agent-learning-updated', onRefresh);
      window.removeEventListener('kite:routines-changed', onRefresh);
      window.removeEventListener('kite:agent-campaigns-changed', onRefresh);
    };
  }, [agentId, enabled, loadCockpitData]);

  const handleCockpitNeedsYouReply = useCallback(
    async (payload: NeedsYouReplyPayload) => {
      try {
        if (payload.source === 'live_approval') {
          dispatchAgentLiveApprovalDecision({
            agentId,
            threadId: payload.threadId,
            decision: payload.action === 'approve' ? 'allowOnce' : 'deny',
            requestId: payload.approvalRequestId ?? payload.itemId,
          });
          return;
        }
        if (payload.source === 'pending_write') {
          if (payload.action === 'approve') await approveAgentPendingWrite(agentId, payload.itemId);
          else await rejectAgentPendingWrite(agentId, payload.itemId);
          window.dispatchEvent(new CustomEvent('kite:agent-learning-updated', { detail: { agentId } }));
          await loadCockpitData();
          return;
        }
        if (payload.source === 'work_item' && payload.action === 'reply' && payload.text) {
          const item = cockpitWorkItems.find((w) => w.id === payload.itemId);
          if (!item) return;
          const res = await answerAgentWorkItem({
            agentId,
            itemId: item.id,
            expectedVersion: item.version,
            answer: payload.text,
          });
          if (res?.summary) onItemsSummaryChange?.(res.summary);
          await loadCockpitData();
        }
      } catch (err) {
        console.warn('[AgentControlPanel] Cockpit Needs You action failed:', err);
      }
    },
    [agentId, cockpitWorkItems, loadCockpitData, onItemsSummaryChange],
  );

  const handleCockpitSelectWorkRow = useCallback(
    (row: CockpitWorkRowItem) => {
      const item = cockpitWorkItems.find((w) => w.id === row.id);
      if (!item) return;
      if (item.linkedThreadId && onOpenThread) {
        onOpenThread(item.linkedThreadId);
        return;
      }
      onSwitchToClassicItem(item);
    },
    [cockpitWorkItems, onOpenThread, onSwitchToClassicItem],
  );

  const handleSnoozeWorkItem = useCallback(
    async (itemId: string, preset: SnoozePreset) => {
      const item = cockpitWorkItems.find((w) => w.id === itemId);
      if (!item) return;
      try {
        const res = await updateAgentWorkItem({
          agentId,
          itemId: item.id,
          expectedVersion: item.version,
          snoozePreset: preset,
        });
        if (res?.summary) onItemsSummaryChange?.(res.summary);
        await loadCockpitData();
      } catch (err) {
        console.warn('[AgentControlPanel] Cockpit snooze failed:', err);
      }
    },
    [agentId, cockpitWorkItems, loadCockpitData, onItemsSummaryChange],
  );

  const handleCloseWorkItem = useCallback(
    async (itemId: string) => {
      const item = cockpitWorkItems.find((w) => w.id === itemId);
      if (!item) return;
      try {
        const res = await updateAgentWorkItem({
          agentId,
          itemId: item.id,
          expectedVersion: item.version,
          status: 'done',
        });
        if (res?.summary) onItemsSummaryChange?.(res.summary);
        setCloseGuardPrompt(null);
        await loadCockpitData();
      } catch (err) {
        if (isCloseGuardBlockedError(err)) {
          const message = err instanceof Error ? err.message : String(err);
          setCloseGuardPrompt({ itemId: item.id, title: item.title, message });
          return;
        }
        console.warn('[AgentControlPanel] Cockpit close item failed:', err);
      }
    },
    [agentId, cockpitWorkItems, loadCockpitData, onItemsSummaryChange],
  );

  const handleForceCloseWorkItem = useCallback(
    async (itemId: string, reason: string) => {
      const item = cockpitWorkItems.find((w) => w.id === itemId);
      if (!item || !reason.trim()) return;
      try {
        const res = await updateAgentWorkItem({
          agentId,
          itemId: item.id,
          expectedVersion: item.version,
          status: 'done',
          force: true,
          forceReason: reason.trim(),
        });
        if (res?.summary) onItemsSummaryChange?.(res.summary);
        setCloseGuardPrompt(null);
        await loadCockpitData();
      } catch (err) {
        console.warn('[AgentControlPanel] Cockpit force close failed:', err);
      }
    },
    [agentId, cockpitWorkItems, loadCockpitData, onItemsSummaryChange],
  );

  const handlePausePrWatch = useCallback(
    async (watchId: string) => {
      try {
        await pausePrWatch(agentId, watchId, 'manual_stop');
        await loadCockpitData();
      } catch (err) {
        console.warn('[AgentControlPanel] Cockpit pause PR watch failed:', err);
      }
    },
    [agentId, loadCockpitData],
  );

  return {
    cockpitPendingWrites,
    cockpitWorkItems,
    cockpitRoutines,
    cockpitSuggestions,
    cockpitSummary,
    cockpitActiveWorkLinksCount,
    cockpitPrWatches,
    closeGuardPrompt,
    clearCloseGuardPrompt: () => setCloseGuardPrompt(null),
    handleCockpitNeedsYouReply,
    handleCockpitSelectWorkRow,
    handleSnoozeWorkItem,
    handleCloseWorkItem,
    handleForceCloseWorkItem,
    handlePausePrWatch,
  };
}
