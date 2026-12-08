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
import { getAppLocale, translate, useMessages, type AppLocale } from '../../../lib/i18n';
import { browserMarketplacePanelsMessages } from '../../../lib/i18n/messages/browserMarketplacePanels';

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

export function formatRunStatusLabel(
  status?: string | null,
  locale: AppLocale = getAppLocale(),
): string {
  const normalized = (status ?? '').trim().toLowerCase();
  switch (normalized) {
    case 'running':
    case 'inprogress':
    case 'in_progress':
      return translate(browserMarketplacePanelsMessages, 'ccStatusRunning', undefined, locale);
    case 'queued':
      return translate(browserMarketplacePanelsMessages, 'ccStatusQueued', undefined, locale);
    case 'pending':
      return translate(browserMarketplacePanelsMessages, 'ccStatusPending', undefined, locale);
    case 'waiting':
      return translate(browserMarketplacePanelsMessages, 'ccStatusWaiting', undefined, locale);
    case 'needsinput':
      return translate(browserMarketplacePanelsMessages, 'ccStatusNeedsInput', undefined, locale);
    case 'pendingapproval':
      return translate(
        browserMarketplacePanelsMessages,
        'ccStatusApprovalNeeded',
        undefined,
        locale,
      );
    case 'blocked':
      return translate(browserMarketplacePanelsMessages, 'ccStatusBlocked', undefined, locale);
    default:
      return status && status.trim().length > 0
        ? status.trim()
        : translate(browserMarketplacePanelsMessages, 'ccStatusActive', undefined, locale);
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
  const { locale, t } = useMessages(browserMarketplacePanelsMessages);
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
      t('commonWorkspace');
    view = {
      ariaLabel: t('ccRunInspectorAria'),
      eyebrow: t('ccRunEyebrow'),
      title: inspectedRun.role || inspectedRun.typeName || t('ccSubagentFallback'),
      statusText: formatRunStatusLabel(inspectedRun.status, locale),
      isBlocked: isBlockedStatus(inspectedRun.status) || Boolean(linkedSummary?.pendingApproval),
      workspaceId,
      workspaceLabel,
      modelLabel: inspectedRun.model,
      summary:
        linkedSummary?.pendingApproval?.reason ||
        linkedSummary?.pendingApproval?.command ||
        inspectedRun.latestActivity?.trim() ||
        inspectedRun.prompt?.trim() ||
        t('ccRunSummaryFallback'),
      feedbackKey: `run:${inspectedRun.subagentId}`,
      targetThreadId,
      requestId: linkedSummary?.pendingApproval?.requestId,
    };
  } else if (inspectedThread) {
    const raw = rawThreadsById.get(inspectedThread.id);
    const hasApproval = Boolean(raw?.pendingApproval) || raw?.status === 'waiting';
    view = {
      ariaLabel: t('ccThreadInspectorAria'),
      eyebrow: t('ccThreadEyebrow'),
      title: inspectedThread.title,
      statusText: hasApproval
        ? t('ccStatusApprovalNeeded')
        : inspectedThread.isRunning
          ? t('ccStatusRunning')
          : inspectedThread.unread
            ? t('ccStatusUnread')
            : t('ccStatusIdle'),
      isBlocked: hasApproval,
      workspaceId: inspectedThread.workspaceId,
      workspaceLabel: inspectedThread.workspaceName,
      summary:
        raw?.pendingApproval?.reason ||
        raw?.pendingApproval?.command ||
        t('ccThreadSummaryFallback', { workspace: inspectedThread.workspaceName }),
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
          aria-label={t('ccInspectorCloseAria')}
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
          {feedback.state === 'approved' ? t('ccNoticeApproved') : t('ccNoticeDenied')}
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
              {t('commonApprove')}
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
              {t('commonDeny')}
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
              {t('ccOpenThread')}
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
            {t('ccOpenDiffs')}
          </button>
        </div>
      </div>
    </aside>
  );
};

export default CommandCenterInspector;
