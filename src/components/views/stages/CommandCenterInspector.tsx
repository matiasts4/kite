import React from 'react';
import {
  ArrowUpRight,
  CheckCircle2,
  FileDiff,
  X,
  XCircle,
} from 'lucide-react';
import type { ChatThreadSummary } from '../../sidebar/types';
import type { SubagentRun, Workspace } from '../../../types';
import type { CommandCenterThreadSummary } from '../../../lib/stages/commandCenterData';
import { openDiffsInRightDock } from '../../../lib/diffPreviewNav';

export type CommandCenterApprovalFeedback = {
  state: 'busy' | 'approved' | 'denied' | 'error';
  message?: string;
};

const BLOCKED_STATUSES = new Set([
  'waiting',
  'needsinput',
  'pendingapproval',
  'blocked',
]);

export function isBlockedStatus(status?: string | null): boolean {
  return BLOCKED_STATUSES.has((status ?? '').trim().toLowerCase());
}

export function formatRunStatusLabel(status?: string | null): string {
  const normalized = (status ?? '').trim().toLowerCase();
  switch (normalized) {
    case 'running':
    case 'inprogress':
    case 'in_progress':
      return 'Running';
    case 'queued':
      return 'Queued';
    case 'pending':
      return 'Pending';
    case 'waiting':
      return 'Waiting';
    case 'needsinput':
      return 'Needs Input';
    case 'pendingapproval':
      return 'Approval Needed';
    case 'blocked':
      return 'Blocked';
    default:
      return status && status.trim().length > 0 ? status.trim() : 'Active';
  }
}

export interface CommandCenterInspectorProps {
  inspectedRun: SubagentRun | null;
  inspectedThread: CommandCenterThreadSummary | null;
  rawThreadsById: ReadonlyMap<string, ChatThreadSummary>;
  workspaces: Workspace[];
  workspaceNamesById: ReadonlyMap<string, string>;
  approvalFeedback: Record<string, CommandCenterApprovalFeedback>;
  onClose: () => void;
  onSelectThread?: (threadId: string) => void;
  onDecision: (
    key: string,
    targetThreadId: string | null,
    requestId: string | undefined,
    decision: 'allowOnce' | 'deny'
  ) => Promise<void> | void;
}

interface ResolvedInspectorView {
  ariaLabel: string;
  eyebrow: string;
  title: string;
  statusText: string;
  isBlocked: boolean;
  workspaceId: string | null;
  workspaceLabel: string;
  modelLabel?: string | null;
  summary: string;
  feedbackKey: string;
  targetThreadId: string | null;
  requestId?: string;
}

export const CommandCenterInspector: React.FC<CommandCenterInspectorProps> = ({
  inspectedRun,
  inspectedThread,
  rawThreadsById,
  workspaces,
  workspaceNamesById,
  approvalFeedback,
  onClose,
  onSelectThread,
  onDecision,
}) => {
  let view: ResolvedInspectorView | null = null;

  if (inspectedRun) {
    const targetThreadId = inspectedRun.childThreadId || inspectedRun.parentThreadId || null;
    const linkedSummary =
      (inspectedRun.childThreadId ? rawThreadsById.get(inspectedRun.childThreadId) : undefined) ??
      (inspectedRun.parentThreadId ? rawThreadsById.get(inspectedRun.parentThreadId) : undefined);
    const workspaceId = linkedSummary?.workspaceId ?? workspaces[0]?.id ?? null;
    const workspaceLabel =
      (workspaceId ? workspaceNamesById.get(workspaceId) : undefined) ??
      inspectedRun.branchName ??
      inspectedRun.workspaceMode ??
      'Workspace';
    view = {
      ariaLabel: 'Run inspector',
      eyebrow: 'Subagent Run',
      title: inspectedRun.role || inspectedRun.typeName || 'Subagent',
      statusText: formatRunStatusLabel(inspectedRun.status),
      isBlocked: isBlockedStatus(inspectedRun.status) || Boolean(linkedSummary?.pendingApproval),
      workspaceId,
      workspaceLabel,
      modelLabel: inspectedRun.model,
      summary:
        linkedSummary?.pendingApproval?.reason ||
        linkedSummary?.pendingApproval?.command ||
        inspectedRun.latestActivity?.trim() ||
        inspectedRun.prompt?.trim() ||
        'Running delegated task in background.',
      feedbackKey: `run:${inspectedRun.subagentId}`,
      targetThreadId,
      requestId: linkedSummary?.pendingApproval?.requestId,
    };
  } else if (inspectedThread) {
    const raw = rawThreadsById.get(inspectedThread.id);
    const hasApproval = Boolean(raw?.pendingApproval) || raw?.status === 'waiting';
    view = {
      ariaLabel: 'Thread inspector',
      eyebrow: 'Thread',
      title: inspectedThread.title,
      statusText: hasApproval
        ? 'Approval Needed'
        : inspectedThread.isRunning
          ? 'Running'
          : inspectedThread.unread
            ? 'Unread'
            : 'Idle',
      isBlocked: hasApproval,
      workspaceId: inspectedThread.workspaceId,
      workspaceLabel: inspectedThread.workspaceName,
      summary:
        raw?.pendingApproval?.reason ||
        raw?.pendingApproval?.command ||
        `Active workspace thread in ${inspectedThread.workspaceName}.`,
      feedbackKey: `thread:${inspectedThread.id}`,
      targetThreadId: inspectedThread.id,
      requestId: raw?.pendingApproval?.requestId,
    };
  }

  if (!view) return null;

  const feedback = approvalFeedback[view.feedbackKey];
  const canDecide =
    view.isBlocked && feedback?.state !== 'approved' && feedback?.state !== 'denied';

  return (
    <aside
      className="cc-inspector"
      data-testid="cc-inline-inspector"
      aria-label={view.ariaLabel}
    >
      <div className="cc-inspector__header">
        <div className="cc-inspector__title-block">
          <span className="cc-inspector__eyebrow">{view.eyebrow}</span>
          <h2 className="cc-inspector__title">{view.title}</h2>
        </div>
        <button
          type="button"
          className="cc-btn cc-btn--compact"
          aria-label="Close inspector"
          onClick={onClose}
        >
          <X size={13} aria-hidden="true" />
        </button>
      </div>

      <div className="cc-inspector__meta">
        <span
          className={`cc-status-pill ${
            view.isBlocked ? 'cc-status-pill--blocked' : 'cc-status-pill--active'
          }`}
        >
          <span className="cc-status-pill__dot" aria-hidden="true" />
          {view.statusText}
        </span>
        <span className="cc-ws-pill">{view.workspaceLabel}</span>
        {view.modelLabel ? <span className="cc-chip cc-chip--mono">{view.modelLabel}</span> : null}
      </div>

      <p className="cc-inspector__summary">{view.summary}</p>

      {feedback?.state === 'error' ? (
        <div className="cc-error-banner" role="alert">
          <span>{feedback.message}</span>
        </div>
      ) : feedback?.state === 'approved' || feedback?.state === 'denied' ? (
        <div className="cc-inspector__notice" role="status">
          {feedback.state === 'approved' ? 'Approved' : 'Denied'}
        </div>
      ) : null}

      <div className="cc-inspector__actions">
        {canDecide ? (
          <div className="cc-inspector__approval-row">
            <button
              type="button"
              className="cc-btn cc-btn--primary"
              disabled={feedback?.state === 'busy'}
              onClick={() =>
                void onDecision(
                  view.feedbackKey,
                  view.targetThreadId,
                  view.requestId,
                  'allowOnce'
                )
              }
            >
              <CheckCircle2 size={13} aria-hidden="true" />
              Approve
            </button>
            <button
              type="button"
              className="cc-btn"
              disabled={feedback?.state === 'busy'}
              onClick={() =>
                void onDecision(view.feedbackKey, view.targetThreadId, view.requestId, 'deny')
              }
            >
              <XCircle size={13} aria-hidden="true" />
              Deny
            </button>
          </div>
        ) : null}

        <div className="cc-inspector__nav-row">
          {onSelectThread && view.targetThreadId ? (
            <button
              type="button"
              className="cc-btn"
              onClick={() => onSelectThread(view.targetThreadId!)}
            >
              <ArrowUpRight size={13} aria-hidden="true" />
              Open Thread
            </button>
          ) : null}
          <button
            type="button"
            className="cc-btn"
            onClick={() =>
              openDiffsInRightDock({
                workspaceId: view.workspaceId,
                workspaceName: view.workspaceLabel,
              })
            }
          >
            <FileDiff size={13} aria-hidden="true" />
            Open Diffs
          </button>
        </div>
      </div>
    </aside>
  );
};

export default CommandCenterInspector;
