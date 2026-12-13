import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  ArrowLeft,
  CheckCircle2,
  GitBranch,
  Inbox,
  RefreshCw,
  ShieldAlert,
  Zap,
} from 'lucide-react';
import './agent-triage.css';
import { useMessages } from '../../../lib/i18n';
import { agentControlPanelMessages } from '../../../lib/i18n/messages/agentControlPanel';
import { invokeCommand } from '../../../lib/ipc/core';
import {
  answerAgentWorkItem,
  listAgentWorkItems,
  type AgentWorkItem,
} from '../../../lib/ipc/agentItems';
import {
  acceptCampaignSlice,
  listAgentCampaigns,
  listCampaignSlices,
  rejectCampaignSlice,
  type CampaignSlice,
} from '../../../lib/ipc/agentCampaigns';
import {
  approveMandate,
  listMandates,
  rejectMandate,
  updateMandateStatus,
  type MandateRecord,
} from '../../../lib/ipc/mandates';
import { getArgosBrief } from '../../../lib/ipc/argosBrief';
import { undoAutonomousAction } from '../../../lib/ipc/chat';
import type { AgentProfile } from '../../../types';
import type { RoutineCollection, RoutineRunRecord } from '../routines/types';
import { SegmentedIndicator } from '../../ui/SegmentedIndicator';
import { ReadyToReviewTab } from './triage/ReadyToReviewTab';
import { DecisionsTab } from './triage/DecisionsTab';
import { AutomationsTab } from './triage/AutomationsTab';
import type {
  AutomationEntry,
  AutopilotUndoEntry,
  CheckBadgeStatus,
  DecisionInboxItem,
  ReviewReadyItem,
  TriageTabId,
} from './triage/types';

export interface AgentTriageInboxProps {
  agents: AgentProfile[];
  initialTab?: TriageTabId;
  onBackToChats?: () => void;
  onOpenThread?: (agentId: string, threadId: string) => void;
}

function resolveAgentName(agents: AgentProfile[], agentId: string | null | undefined): string {
  if (!agentId) return 'Agent';
  const match = agents.find((a) => a.id === agentId);
  return match?.name?.trim() || agentId;
}

function mapSliceCheckStatus(slice: CampaignSlice): CheckBadgeStatus {
  const verdict = slice.evidence?.gateVerdict?.toUpperCase() ?? '';
  if (verdict.includes('FAIL') || verdict.includes('REJECT')) return 'failed';
  if (verdict.includes('PASS') || verdict.includes('APPROVE')) return 'passed';
  return 'pending';
}

function formatActionError(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  if (typeof err === 'string' && err.trim()) return err;
  if (typeof err === 'object' && err !== null && 'message' in err) {
    const msg = (err as { message?: unknown }).message;
    if (typeof msg === 'string' && msg.trim()) return msg;
  }
  return fallback;
}

function generateRoutineRequestId(): string {
  if (typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function') {
    return crypto.randomUUID();
  }
  return 'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, (c) => {
    const r = Math.floor(Math.random() * 16);
    const v = c === 'x' ? r : (r & 0x3) | 0x8;
    return v.toString(16);
  });
}

function isRoutineConflictError(err: unknown): boolean {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    return (err as { code?: unknown }).code === 'routine_conflict';
  }
  return false;
}

export const AgentTriageInbox: React.FC<AgentTriageInboxProps> = ({
  agents,
  initialTab = 'ready',
  onBackToChats,
  onOpenThread,
}) => {
  const { t } = useMessages(agentControlPanelMessages);
  const [activeTab, setActiveTab] = useState<TriageTabId>(initialTab);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  const [readyItems, setReadyItems] = useState<ReviewReadyItem[]>([]);
  const [decisionItems, setDecisionItems] = useState<DecisionInboxItem[]>([]);
  const [automations, setAutomations] = useState<AutomationEntry[]>([]);
  const [quietArchivedCount, setQuietArchivedCount] = useState(0);
  const [undoLog, setUndoLog] = useState<AutopilotUndoEntry[]>([]);

  const [selectedReadyId, setSelectedReadyId] = useState<string | null>(null);
  const [selectedDecisionId, setSelectedDecisionId] = useState<string | null>(null);
  const [dismissedRoutineRunIds, setDismissedRoutineRunIds] = useState<Set<string>>(() => new Set());

  const loadSeqRef = useRef(0);
  const routineRevisionsRef = useRef<Map<string, string>>(new Map());

  const refreshAll = useCallback(async () => {
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setLoadError(null);
    let partialFailure = false;

    const recordWarn = (scope: string, err: unknown) => {
      partialFailure = true;
      console.warn(`[AgentTriageInbox] Failed to load ${scope}:`, err);
    };

    const [mandatesRes, campaignsRes, workItemResponses, routinesRes, routineRunsRes, briefRes] =
      await Promise.all([
        listMandates().catch((err) => {
          recordWarn('mandates', err);
          return null;
        }),
        listAgentCampaigns().catch((err) => {
          recordWarn('campaigns', err);
          return null;
        }),
        Promise.all(
          agents.map((agent) =>
            listAgentWorkItems(agent.id).catch((err) => {
              recordWarn(`work items (${agent.id})`, err);
              return null;
            }),
          ),
        ),
        invokeCommand<RoutineCollection>('list_routines').catch((err) => {
          recordWarn('routines', err);
          return null;
        }),
        invokeCommand<{ runs?: RoutineRunRecord[] }>('list_routine_runs', { limit: 100 }).catch(
          (err) => {
            recordWarn('routine runs', err);
            return null;
          },
        ),
        getArgosBrief({ period: 'on_demand' }).catch((err) => {
          recordWarn('argos brief', err);
          return null;
        }),
      ]);

    const campaigns = campaignsRes?.campaigns ?? [];
    const sliceResponses = await Promise.all(
      campaigns.map((campaign) =>
        listCampaignSlices(campaign.id).catch((err) => {
          recordWarn(`campaign slices (${campaign.id})`, err);
          return null;
        }),
      ),
    );

    if (loadSeqRef.current !== seq) return;

    const nextReady: ReviewReadyItem[] = [];
    const nextDecisions: DecisionInboxItem[] = [];

    // 1. Mandates -> ready (Ready to Review) & proposed (Decisions)
    for (const mandate of (mandatesRes?.mandates ?? []) as MandateRecord[]) {
      const agentId = mandate.proposedByAgentId || agents[0]?.id || 'argos';
      const agentName = resolveAgentName(agents, agentId);
      if (mandate.status === 'ready') {
        nextReady.push({
          id: `mandate:${mandate.id}`,
          source: 'mandate',
          sourceId: mandate.id,
          agentId,
          agentName,
          title: mandate.title,
          summary: mandate.scope,
          branchName: mandate.worktreeBranch ?? null,
          worktreePath: mandate.worktreePath ?? null,
          host: mandate.host || t('triageAutoHostLocal'),
          checkStatus: 'passed',
          diffStat: null,
          targetPaths: mandate.linkedOdd ? [mandate.linkedOdd] : [],
          diffData: null,
          files: [],
          linkedThreadId: null,
          updatedAtUnixMs: mandate.updatedAtUnixMs,
        });
      } else if (mandate.status === 'proposed') {
        nextDecisions.push({
          id: `mandate-prop:${mandate.id}`,
          source: 'mandate_proposal',
          sourceId: mandate.id,
          agentId,
          agentName,
          title: mandate.title,
          question: null,
          description: mandate.scope,
          gateKind: null,
          sensitiveModules: [],
          options: [],
          linkedThreadId: null,
          worktreeBranch: mandate.worktreeBranch ?? null,
          scope: mandate.scope,
          estimatedTokens: mandate.estimatedTokens,
          estimatedMinutes: mandate.estimatedMinutes,
          estimatedCostUsd: mandate.estimatedCostUsd,
          updatedAtUnixMs: mandate.updatedAtUnixMs,
        });
      }
    }

    // 2. Campaign slices -> ready_for_review
    campaigns.forEach((campaign, idx) => {
      const slices = sliceResponses[idx]?.slices ?? [];
      const agentName = resolveAgentName(agents, campaign.agentId);
      for (const slice of slices) {
        if (slice.status === 'ready_for_review') {
          nextReady.push({
            id: `slice:${slice.id}`,
            source: 'slice',
            sourceId: slice.id,
            agentId: campaign.agentId,
            agentName,
            title: slice.title,
            summary: slice.summary,
            branchName: slice.branchName ?? slice.evidence?.branchName ?? null,
            worktreePath: slice.worktreePath ?? null,
            host: t('triageAutoHostLocal'),
            checkStatus: mapSliceCheckStatus(slice),
            diffStat: slice.evidence?.diffStat ?? null,
            targetPaths: slice.oddPath ? [slice.oddPath] : [],
            diffData: null,
            files: [],
            linkedThreadId: slice.activeThreadId ?? null,
            updatedAtUnixMs: slice.updatedAtUnixMs,
          });
        }
      }
    });

    // 3. AgentWorkItems -> needs_you (Decisions) + staged worktree items (Ready to Review)
    const now = Date.now();
    const workItemVersionById = new Map<string, number>();
    for (const resp of workItemResponses) {
      if (!resp || !Array.isArray(resp.items)) continue;
      for (const item of resp.items as AgentWorkItem[]) {
        workItemVersionById.set(item.id, item.version);
        const agentName = resolveAgentName(agents, item.agentId);
        const isSnoozed = item.snoozeUntilUnixMs != null && item.snoozeUntilUnixMs > now;
        if (item.status === 'needs_you' && !isSnoozed) {
          if (item.gateKind === 'worktree_merge_approval') {
            nextReady.push({
              id: `work-item:${item.id}`,
              source: 'work_item',
              sourceId: item.id,
              agentId: item.agentId,
              agentName,
              title: item.title,
              summary: item.description || item.question || item.title,
              branchName: item.worktreeBranch ?? null,
              worktreePath: item.worktreePath ?? null,
              host: t('triageAutoHostLocal'),
              checkStatus: 'pending',
              diffStat: item.diffStat ?? null,
              targetPaths: item.targetPaths ?? [],
              diffData: null,
              files: [],
              linkedThreadId: item.linkedThreadId ?? null,
              gateKind: item.gateKind ?? null,
              expectedVersion: item.version,
              updatedAtUnixMs: item.updatedAtUnixMs,
            });
          } else {
            nextDecisions.push({
              id: `needs-you:${item.id}`,
              source: 'needs_you',
              sourceId: item.id,
              agentId: item.agentId,
              agentName,
              title: item.title,
              question: item.question ?? null,
              description: item.description ?? null,
              gateKind: item.gateKind ?? null,
              sensitiveModules: item.sensitiveModules ?? [],
              options: item.options ?? [],
              linkedThreadId: item.linkedThreadId ?? null,
              worktreeBranch: item.worktreeBranch ?? null,
              expectedVersion: item.version,
              updatedAtUnixMs: item.updatedAtUnixMs,
            });
          }
        } else if (item.status === 'done' && item.worktreeBranch) {
          nextReady.push({
            id: `work-item:${item.id}`,
            source: 'work_item',
            sourceId: item.id,
            agentId: item.agentId,
            agentName,
            title: item.title,
            summary: item.description || item.title,
            branchName: item.worktreeBranch,
            worktreePath: item.worktreePath ?? null,
            host: t('triageAutoHostLocal'),
            checkStatus: 'passed',
            diffStat: item.diffStat ?? null,
            targetPaths: item.targetPaths ?? [],
            diffData: null,
            files: [],
            linkedThreadId: item.linkedThreadId ?? null,
            expectedVersion: item.version,
            updatedAtUnixMs: item.updatedAtUnixMs,
          });
        }
      }
    }

    // 4. Routine runs with worktreeBranch -> Ready to Review; quiet runs -> archived counter
    const routines = routinesRes?.routines ?? [];
    const nextRevisions = new Map<string, string>();
    for (const rev of routinesRes?.agentRevisions ?? []) {
      if (rev?.agentId && rev?.revision) {
        nextRevisions.set(rev.agentId, rev.revision);
      }
    }
    routineRevisionsRef.current = nextRevisions;
    const routineMap = new Map(routines.map((r) => [r.id, r]));
    const runs = routineRunsRes?.runs ?? [];
    let quietCount = 0;

    for (const run of runs) {
      if (run.status === 'quiet' || run.status === 'skipped') {
        quietCount += 1;
        continue;
      }
      if (
        run.status === 'succeeded' &&
        run.worktreeBranch &&
        !dismissedRoutineRunIds.has(run.runId)
      ) {
        const routine = routineMap.get(run.routineId);
        nextReady.push({
          id: `routine-run:${run.runId}`,
          source: 'routine_run',
          sourceId: run.runId,
          agentId: run.agentId,
          agentName: resolveAgentName(agents, run.agentId),
          title: routine?.name || run.worktreeBranch,
          summary: run.summary || routine?.prompt || run.worktreeBranch,
          branchName: run.worktreeBranch,
          worktreePath: run.worktreePath ?? null,
          host: t('triageAutoHostLocal'),
          checkStatus: 'passed',
          diffStat:
            run.changedFilesCount > 0 ? `${run.changedFilesCount} files changed` : null,
          targetPaths: [],
          diffData: null,
          files: [],
          linkedThreadId: run.threadId ?? null,
          approvalItemId: run.approvalItemId ?? null,
          approvalExpectedVersion: run.approvalItemId
            ? workItemVersionById.get(run.approvalItemId)
            : undefined,
          updatedAtUnixMs: run.finishedAtUnixMs ?? run.startedAtUnixMs,
        });
      }
    }

    // 5. Routines -> Automations tab
    const nextAutomations: AutomationEntry[] = routines.map((routine) => {
      const isWorktree =
        routine.isolationMode === 'worktree' ||
        (routine.isolationMode !== 'none' && routine.routineMode !== 'look_around');
      const remoteNode = (routine as unknown as { targetNodeId?: string | null }).targetNodeId;
      return {
        routine,
        agentName: resolveAgentName(agents, routine.agentId),
        hostLabel: remoteNode && remoteNode.trim() ? remoteNode.trim() : t('triageAutoHostLocal'),
        isWorktree,
      };
    });

    // 6. Argos brief -> Autopilot Undo Log
    const nextUndoLog: AutopilotUndoEntry[] = [];
    for (const group of briefRes?.donePerAgent ?? []) {
      for (const action of group.autonomousActions ?? []) {
        nextUndoLog.push({
          agentId: group.agentId,
          agentName: group.agentName || resolveAgentName(agents, group.agentId),
          action,
        });
      }
    }

    nextReady.sort((a, b) => b.updatedAtUnixMs - a.updatedAtUnixMs);
    nextDecisions.sort((a, b) => b.updatedAtUnixMs - a.updatedAtUnixMs);

    setReadyItems(nextReady);
    setDecisionItems(nextDecisions);
    setAutomations(nextAutomations);
    setQuietArchivedCount(quietCount);
    setUndoLog(nextUndoLog);
    if (partialFailure) {
      setLoadError(t('triageLoadError'));
    }
    setLoading(false);
  }, [agents, dismissedRoutineRunIds, t]);

  useEffect(() => {
    void refreshAll();
  }, [refreshAll]);

  const handleOpenThread = useCallback(
    (agentId: string, threadId: string) => {
      if (onOpenThread) {
        onOpenThread(agentId, threadId);
        return;
      }
      window.dispatchEvent(
        new CustomEvent('kite:select-thread', {
          detail: { threadId, agentId, mode: 'agent' },
        }),
      );
    },
    [onOpenThread],
  );

  const handleApproveReady = useCallback(
    async (item: ReviewReadyItem) => {
      setActionError(null);
      try {
        if (item.source === 'mandate') {
          await updateMandateStatus({ id: item.sourceId, status: 'merged' });
        } else if (item.source === 'slice') {
          await acceptCampaignSlice(item.sourceId);
        } else if (item.source === 'work_item') {
          await answerAgentWorkItem({
            agentId: item.agentId,
            itemId: item.sourceId,
            expectedVersion: item.expectedVersion ?? 1,
            optionId: 'approve_and_apply',
            answer: 'Approved via Triage Inbox',
          });
        } else if (item.source === 'routine_run') {
          if (item.approvalItemId) {
            await answerAgentWorkItem({
              agentId: item.agentId,
              itemId: item.approvalItemId,
              expectedVersion: item.approvalExpectedVersion ?? 1,
              optionId: 'approve_and_apply',
              answer: 'Approved via Triage Inbox',
            });
          }
          setDismissedRoutineRunIds((prev) => new Set(prev).add(item.sourceId));
        }
        await refreshAll();
      } catch (err) {
        setActionError(
          t('triageReadyActionError', { message: formatActionError(err, t('errorUnexpected')) }),
        );
      }
    },
    [refreshAll, t],
  );

  const handleDiscardReady = useCallback(
    async (item: ReviewReadyItem) => {
      setActionError(null);
      try {
        if (item.source === 'mandate') {
          await rejectMandate({ id: item.sourceId });
        } else if (item.source === 'slice') {
          await rejectCampaignSlice(item.sourceId, 'Discarded via Triage Inbox');
        } else if (item.source === 'work_item') {
          await answerAgentWorkItem({
            agentId: item.agentId,
            itemId: item.sourceId,
            expectedVersion: item.expectedVersion ?? 1,
            optionId: 'discard',
            answer: 'Discarded via Triage Inbox',
          });
        } else if (item.source === 'routine_run') {
          if (item.approvalItemId) {
            await answerAgentWorkItem({
              agentId: item.agentId,
              itemId: item.approvalItemId,
              expectedVersion: item.approvalExpectedVersion ?? 1,
              optionId: 'discard',
              answer: 'Discarded via Triage Inbox',
            });
          }
          setDismissedRoutineRunIds((prev) => new Set(prev).add(item.sourceId));
        }
        await refreshAll();
      } catch (err) {
        setActionError(
          t('triageReadyActionError', { message: formatActionError(err, t('errorUnexpected')) }),
        );
      }
    },
    [refreshAll, t],
  );

  const handleSteerReady = useCallback(
    async (item: ReviewReadyItem, prompt: string) => {
      setActionError(null);
      try {
        let targetThreadId = item.linkedThreadId;
        if (!targetThreadId) {
          const created = await invokeCommand<{ id?: string; thread?: { id?: string } }>(
            'create_agent_chat',
            {
              agentId: item.agentId,
              title: item.title.slice(0, 72),
            },
          );
          targetThreadId = created?.thread?.id || created?.id || null;
        }
        if (targetThreadId) {
          await invokeCommand('start_agent_chat_turn', {
            threadId: targetThreadId,
            agentId: item.agentId,
            prompt,
            attachments: [],
          });
        }
      } catch (err) {
        setActionError(
          t('triageReadyActionError', { message: formatActionError(err, t('errorUnexpected')) }),
        );
        throw err;
      }
    },
    [t],
  );

  const handleChooseDecisionOption = useCallback(
    async (item: DecisionInboxItem, optionId: string) => {
      setActionError(null);
      try {
        await answerAgentWorkItem({
          agentId: item.agentId,
          itemId: item.sourceId,
          expectedVersion: item.expectedVersion ?? 1,
          optionId,
        });
        await refreshAll();
      } catch (err) {
        setActionError(
          t('triageReadyActionError', { message: formatActionError(err, t('errorUnexpected')) }),
        );
      }
    },
    [refreshAll, t],
  );

  const handleSendDecisionReply = useCallback(
    async (item: DecisionInboxItem, reply: string) => {
      setActionError(null);
      try {
        await answerAgentWorkItem({
          agentId: item.agentId,
          itemId: item.sourceId,
          expectedVersion: item.expectedVersion ?? 1,
          answer: reply,
        });
        await refreshAll();
      } catch (err) {
        setActionError(
          t('triageReadyActionError', { message: formatActionError(err, t('errorUnexpected')) }),
        );
      }
    },
    [refreshAll, t],
  );

  const handleApproveMandate = useCallback(
    async (item: DecisionInboxItem) => {
      setActionError(null);
      try {
        await approveMandate({ id: item.sourceId });
        await refreshAll();
      } catch (err) {
        setActionError(
          t('triageReadyActionError', { message: formatActionError(err, t('errorUnexpected')) }),
        );
      }
    },
    [refreshAll, t],
  );

  const handleRejectMandate = useCallback(
    async (item: DecisionInboxItem) => {
      setActionError(null);
      try {
        await rejectMandate({ id: item.sourceId });
        await refreshAll();
      } catch (err) {
        setActionError(
          t('triageReadyActionError', { message: formatActionError(err, t('errorUnexpected')) }),
        );
      }
    },
    [refreshAll, t],
  );

  const resolveRoutineRevision = useCallback(async (agentId: string): Promise<string> => {
    const cached = routineRevisionsRef.current.get(agentId);
    if (cached) return cached;
    const latest = await invokeCommand<RoutineCollection>('list_routines');
    const nextMap = new Map<string, string>();
    for (const rev of latest?.agentRevisions ?? []) {
      if (rev?.agentId && rev?.revision) {
        nextMap.set(rev.agentId, rev.revision);
      }
    }
    routineRevisionsRef.current = nextMap;
    return nextMap.get(agentId) ?? '';
  }, []);

  const runRoutineMutationWithRetry = useCallback(
    async (agentId: string, mutate: (expectedRevision: string) => Promise<unknown>) => {
      const rev = await resolveRoutineRevision(agentId);
      try {
        await mutate(rev);
      } catch (err) {
        if (!isRoutineConflictError(err)) throw err;
        routineRevisionsRef.current.delete(agentId);
        const freshRev = await resolveRoutineRevision(agentId);
        await mutate(freshRev);
      }
    },
    [resolveRoutineRevision],
  );

  const handleToggleRoutine = useCallback(
    async (routineId: string, nextEnabled: boolean) => {
      setActionError(null);
      const entry = automations.find((a) => a.routine.id === routineId);
      if (!entry) return;
      try {
        await runRoutineMutationWithRetry(entry.routine.agentId, (expectedRevision) =>
          invokeCommand('set_routine_enabled', {
            agentId: entry.routine.agentId,
            routineId,
            expectedRevision,
            enabled: nextEnabled,
          }),
        );
        await refreshAll();
      } catch (err) {
        setActionError(
          t('triageReadyActionError', { message: formatActionError(err, t('errorUnexpected')) }),
        );
      }
    },
    [automations, refreshAll, runRoutineMutationWithRetry, t],
  );

  const handleRunRoutineNow = useCallback(
    async (routineId: string) => {
      setActionError(null);
      const entry = automations.find((a) => a.routine.id === routineId);
      if (!entry) return;
      const requestId = generateRoutineRequestId();
      try {
        await runRoutineMutationWithRetry(entry.routine.agentId, (expectedRevision) =>
          invokeCommand('run_routine_now', {
            agentId: entry.routine.agentId,
            routineId,
            expectedRevision,
            requestId,
          }),
        );
        await refreshAll();
      } catch (err) {
        setActionError(
          t('triageReadyActionError', { message: formatActionError(err, t('errorUnexpected')) }),
        );
      }
    },
    [automations, refreshAll, runRoutineMutationWithRetry, t],
  );

  const handleUndoAction = useCallback(
    async (entry: AutopilotUndoEntry) => {
      setActionError(null);
      try {
        await undoAutonomousAction(
          entry.action.threadId,
          entry.action.entryId,
          entry.action.checkpointRef ?? undefined,
        );
        await refreshAll();
      } catch (err) {
        setActionError(
          t('triageReadyActionError', { message: formatActionError(err, t('errorUnexpected')) }),
        );
      }
    },
    [refreshAll, t],
  );

  const tabs = useMemo(
    () => [
      {
        id: 'ready' as TriageTabId,
        label: t('triageTabReady'),
        count: readyItems.length,
        accent: readyItems.length > 0,
        Icon: GitBranch,
      },
      {
        id: 'decisions' as TriageTabId,
        label: t('triageTabDecisions'),
        count: decisionItems.length,
        accent: decisionItems.length > 0,
        Icon: ShieldAlert,
      },
      {
        id: 'automations' as TriageTabId,
        label: t('triageTabAutomations'),
        count: automations.length,
        accent: false,
        Icon: Zap,
      },
    ],
    [automations.length, decisionItems.length, readyItems.length, t],
  );

  const handleTabKeyDown = (e: React.KeyboardEvent, idx: number) => {
    if (e.key === 'ArrowRight') {
      e.preventDefault();
      setActiveTab(tabs[(idx + 1) % tabs.length].id);
    } else if (e.key === 'ArrowLeft') {
      e.preventDefault();
      setActiveTab(tabs[(idx - 1 + tabs.length) % tabs.length].id);
    }
  };

  return (
    <section
      className="agent-triage glass-island"
      aria-label={t('triageInboxAriaLabel')}
      data-testid="agent-triage-inbox"
    >
      <header className="agent-triage__header">
        <div className="agent-triage__title-block">
          <div className="agent-triage__title-row">
            <Inbox size={16} className="agent-triage__title-icon" aria-hidden="true" />
            <h1 className="agent-triage__title">{t('triageInboxTitle')}</h1>
          </div>
          <p className="agent-triage__subtitle">{t('triageInboxSubtitle')}</p>
        </div>

        <div className="agent-triage__header-actions">
          <button
            type="button"
            className="agent-triage__btn agent-triage__btn--compact"
            onClick={() => void refreshAll()}
            disabled={loading}
          >
            <RefreshCw size={13} aria-hidden="true" />
            <span>{t('triageRefresh')}</span>
          </button>
          {onBackToChats ? (
            <button
              type="button"
              className="agent-triage__btn agent-triage__btn--compact"
              onClick={onBackToChats}
            >
              <ArrowLeft size={13} aria-hidden="true" />
              <span>{t('triageBackToChats')}</span>
            </button>
          ) : null}
        </div>
      </header>

      <div className="agent-triage__tabs-bar">
        <div
          className="agent-triage__segmented ui-segmented"
          role="tablist"
          aria-label={t('triageTabsAriaLabel')}
        >
          {tabs.map((tab, idx) => {
            const isSelected = activeTab === tab.id;
            const TabIcon = tab.Icon;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                aria-selected={isSelected}
                tabIndex={isSelected ? 0 : -1}
                className="agent-triage__seg-btn"
                onClick={() => setActiveTab(tab.id)}
                onKeyDown={(e) => handleTabKeyDown(e, idx)}
                data-testid={`triage-tab-${tab.id}`}
              >
                {isSelected ? <SegmentedIndicator group="agent-triage-tabs" /> : null}
                <TabIcon size={13} aria-hidden="true" />
                <span className="agent-triage__seg-label">{tab.label}</span>
                <span
                  className={`agent-triage__seg-count${
                    tab.accent ? ' agent-triage__seg-count--accent' : ''
                  }`}
                >
                  {tab.count}
                </span>
              </button>
            );
          })}
        </div>

        {loading ? (
          <span className="agent-triage__subtitle" role="status" aria-live="polite">
            {t('triageLoading')}
          </span>
        ) : readyItems.length === 0 && decisionItems.length === 0 && !loadError ? (
          <span className="agent-triage__badge agent-triage__badge--success">
            <CheckCircle2 size={12} aria-hidden="true" />
            <span>{t('triageDecisionsEmptyTitle')}</span>
          </span>
        ) : null}
      </div>

      {loadError || actionError ? (
        <div className="agent-triage__banner" role="alert">
          <AlertCircle size={14} aria-hidden="true" />
          <span>{actionError || loadError}</span>
        </div>
      ) : null}

      <div className="agent-triage__body">
        {activeTab === 'ready' ? (
          <ReadyToReviewTab
            items={readyItems}
            selectedId={selectedReadyId}
            onSelect={setSelectedReadyId}
            onApprove={handleApproveReady}
            onDiscard={handleDiscardReady}
            onSteer={handleSteerReady}
            onOpenThread={handleOpenThread}
          />
        ) : activeTab === 'decisions' ? (
          <DecisionsTab
            items={decisionItems}
            selectedId={selectedDecisionId}
            onSelect={setSelectedDecisionId}
            onChooseOption={handleChooseDecisionOption}
            onSendCustomReply={handleSendDecisionReply}
            onApproveMandate={handleApproveMandate}
            onRejectMandate={handleRejectMandate}
            onOpenThread={handleOpenThread}
          />
        ) : (
          <AutomationsTab
            automations={automations}
            quietArchivedCount={quietArchivedCount}
            undoLog={undoLog}
            onToggleRoutine={handleToggleRoutine}
            onRunRoutineNow={handleRunRoutineNow}
            onUndoAction={handleUndoAction}
          />
        )}
      </div>
    </section>
  );
};
