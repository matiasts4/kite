import React, { useCallback, useEffect, useId, useMemo, useState } from 'react';
import type { SubagentRun } from '../../../../types';
import {
  getThreadOrchestrationSnapshot,
  getThreadSubagentDetail,
  respondChatApproval,
  stopSubagentRun,
} from '../../../../lib/ipc/chat';
import { isTauriEnvironment } from '../../../../lib/ipc';
import { getAppLocale } from '../../../../lib/i18n/core';
import { setActiveSubagentInspection } from '../../../../lib/subagentNav';
import { resolveSubagentPrimaryTitle } from '../../../../lib/subagentIdentity/subagentRoleLabels';
import { applySubagentEvent, type ChatSubagentEventPayload } from '../hooks/useSubagentEvents';
import type { ApprovalDecision } from '../ChatApprovalCard';
import type { ExtendedChatThread } from '../types';
import { SubagentSheetHeader } from './SubagentSheetHeader';
import { SubagentSheetBody } from './SubagentSheetBody';
import { buildSubagentSwitcherItems } from './subagentSheetHelpers';
import './subagent-sheet.css';

export interface SubagentWorkbenchSurfaceProps {
  workspaceId: string | null;
  threadId: string;
  subagentId: string;
  childThreadId?: string | null;
  initialRole?: string | null;
  onSelectSubagent?: (nextSubagentId: string, role?: string | null, childThreadId?: string | null) => void;
  onClose?: () => void;
}

/**
 * Companion split-pane subagent viewer mounted directly inside the Center Workbench.
 * Shares Kite's island translucency tokens without a scrim or blur overlay.
 */
export const SubagentWorkbenchSurface: React.FC<SubagentWorkbenchSurfaceProps> = ({
  workspaceId,
  threadId,
  subagentId,
  childThreadId = null,
  initialRole = null,
  onSelectSubagent,
  onClose,
}) => {
  const isEs = getAppLocale() === 'es';
  const titleId = useId();
  const [thread, setThread] = useState<ExtendedChatThread | null>(null);
  const [detailById, setDetailById] = useState<Record<string, SubagentRun>>({});
  const [activeId, setActiveId] = useState<string>(subagentId);
  const [loadingDetail, setLoadingDetail] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [resolvingApproval, setResolvingApproval] = useState(false);

  useEffect(() => {
    setActiveId(subagentId);
  }, [subagentId]);

  useEffect(() => {
    if (!threadId || !isTauriEnvironment()) return undefined;
    let cancelled = false;
    getThreadOrchestrationSnapshot(threadId)
      .then((snap) => {
        if (!cancelled && snap) {
          setThread({
            schemaVersion: 1,
            revision: '0',
            id: snap.threadId || threadId,
            profileId: null,
            provider: snap.provider ?? ('' as ExtendedChatThread['provider']),
            title: snap.title ?? '',
            items: [],
            subagentRuns: snap.subagentRuns,
            swarmState: snap.swarmState ?? null,
            pendingApproval: snap.pendingApproval ?? null,
            mode: 'acceptEdits',
            plan: false,
            model: snap.model ?? null,
            status: snap.status,
            usage: { inputTokens: 0, outputTokens: 0, costUsd: 0 },
            workspaceId: snap.workspaceId ?? workspaceId ?? null,
            pinned: false,
            createdAtUnixMs: 0,
            updatedAtUnixMs: 0,
          });
        }
      })
      .catch(() => undefined);

    let unlisten: (() => void) | null = null;
    void import('@tauri-apps/api/event')
      .then(({ listen }) =>
        listen<ChatSubagentEventPayload>('chat-subagent-event', (event) => {
          const payload = event.payload;
          if (cancelled || !payload || payload.threadId !== threadId) return;
          setThread((prev) => (prev ? applySubagentEvent(prev, payload) : prev));
          if (payload.kind === 'subagentRunUpdated' && payload.run) {
            setDetailById((prev) => ({ ...prev, [payload.run!.subagentId]: payload.run! }));
          }
        }),
      )
      .then((fn) => {
        if (cancelled) fn();
        else unlisten = fn;
      })
      .catch(() => undefined);

    return () => {
      cancelled = true;
      unlisten?.();
    };
  }, [threadId]);

  useEffect(() => {
    if (!threadId || !activeId || !isTauriEnvironment()) return undefined;
    let cancelled = false;
    setLoadingDetail(true);
    getThreadSubagentDetail(threadId, activeId)
      .then((detail) => {
        if (!cancelled && detail) {
          setDetailById((prev) => ({ ...prev, [detail.subagentId]: detail }));
        }
      })
      .catch(() => undefined)
      .finally(() => {
        if (!cancelled) setLoadingDetail(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeId, threadId]);

  const mergedRuns = useMemo(() => {
    const baseRuns = thread?.subagentRuns ?? [];
    const seen = new Set<string>();
    const out: SubagentRun[] = [];
    for (const run of baseRuns) {
      seen.add(run.subagentId);
      const detailed = detailById[run.subagentId];
      out.push(
        detailed
          ? {
              ...run,
              ...detailed,
              items: (detailed.items?.length ?? 0) >= (run.items?.length ?? 0) ? detailed.items : run.items,
            }
          : run,
      );
    }
    for (const detailed of Object.values(detailById)) {
      if (!seen.has(detailed.subagentId)) out.push(detailed);
    }
    return out;
  }, [detailById, thread?.subagentRuns]);

  const activeRun = useMemo<SubagentRun | null>(() => {
    const matched = mergedRuns.find((r) => r.subagentId === activeId) ?? detailById[activeId];
    if (matched) return matched;
    if (!activeId) return null;
    return {
      subagentId: activeId,
      parentThreadId: threadId,
      parentToolCallId: activeId,
      role: initialRole?.trim() || (isEs ? 'Subagente' : 'Subagent'),
      status: loadingDetail ? 'running' : 'completed',
      childThreadId,
      stepCount: 0,
      items: [],
      startedAtUnixMs: 0,
      updatedAtUnixMs: 0,
    };
  }, [activeId, childThreadId, detailById, initialRole, isEs, loadingDetail, mergedRuns, threadId]);

  const switcherItems = useMemo(
    () => buildSubagentSwitcherItems(mergedRuns, isEs ? 'Subagente' : 'Subagent'),
    [isEs, mergedRuns],
  );

  const handleSelectRun = useCallback(
    (nextId: string | null) => {
      if (!nextId) {
        setActiveSubagentInspection(null);
        onClose?.();
        return;
      }
      setActiveId(nextId);
      const nextRun = mergedRuns.find((r) => r.subagentId === nextId);
      setActiveSubagentInspection({
        threadId,
        subagentId: nextId,
        childThreadId: nextRun?.childThreadId ?? null,
        mode: 'subagent',
        workspaceId,
      });
      const nextTitle = nextRun
        ? resolveSubagentPrimaryTitle(
            {
              title: nextRun.title,
              role: nextRun.role,
              swarmMemberName: nextRun.swarmMemberName,
              typeName: nextRun.typeName,
              provider: nextRun.provider,
              prompt: nextRun.prompt,
              fallbackActivity: nextRun.latestActivity,
            },
            isEs ? 'Subagente' : 'Subagent',
          )
        : null;
      onSelectSubagent?.(nextId, nextTitle, nextRun?.childThreadId ?? null);
    },
    [isEs, mergedRuns, onClose, onSelectSubagent, threadId, workspaceId],
  );

  const handleStop = useCallback(async () => {
    if (!activeRun || stopping) return;
    setStopping(true);
    try {
      const res = await stopSubagentRun(threadId, activeRun.subagentId);
      if (res?.run) {
        setDetailById((prev) => ({ ...prev, [res.run!.subagentId]: res.run! }));
      }
    } catch (err) {
      console.warn('[SubagentWorkbenchSurface] Failed to stop subagent:', err);
    } finally {
      setStopping(false);
    }
  }, [activeRun, stopping, threadId]);

  const handleApprovalDecision = useCallback(
    async (decision: ApprovalDecision, requestId: string) => {
      const childTid = activeRun?.childThreadId;
      if (!childTid || !activeRun || resolvingApproval) return;
      setResolvingApproval(true);
      try {
        await respondChatApproval(childTid, decision, requestId);
        const updated = await getThreadSubagentDetail(threadId, activeRun.subagentId);
        if (updated) {
          setDetailById((prev) => ({ ...prev, [updated.subagentId]: updated }));
        }
      } catch (err) {
        console.warn('[SubagentWorkbenchSurface] Failed to resolve child approval:', err);
      } finally {
        setResolvingApproval(false);
      }
    },
    [activeRun, resolvingApproval, threadId],
  );

  if (!activeRun) return null;

  return (
    <div
      className="subagent-surface"
      data-testid="workbench-subagent-surface"
      data-thread-id={threadId}
      data-subagent-id={activeRun.subagentId}
    >
      <SubagentSheetHeader
        titleId={titleId}
        activeRun={activeRun}
        switcherItems={switcherItems}
        hasPendingApproval={false}
        stopping={stopping}
        onSelectRun={handleSelectRun}
        onStop={() => void handleStop()}
        onClose={() => {
          setActiveSubagentInspection(null);
          onClose?.();
        }}
      />
      <SubagentSheetBody
        workspaceId={workspaceId}
        parentThreadId={threadId}
        activeRun={activeRun}
        loadingDetail={loadingDetail}
        childApproval={null}
        resolvingApproval={resolvingApproval}
        otherWaitingLabel={null}
        onShowWaiting={() => undefined}
        onApprovalDecision={(decision, reqId) => void handleApprovalDecision(decision, reqId)}
      />
    </div>
  );
};
