import React, { useEffect, useMemo, useState } from 'react';
import { AlertTriangle, ChevronRight, GitBranch, Square } from 'lucide-react';
import { useMessages } from '../../../lib/i18n';
import { subagentsCampaignsMessages } from '../../../lib/i18n/messages/subagentsCampaigns';
import type { SubagentRun } from '../../../types';
import { AgentStatusIndicator } from '../../ui/AgentStatusIndicator';
import { BrandLogo } from '../../ui/BrandLogo';
import { SubagentRoleIcon } from '../../ui/SubagentRoleIcon';
import { normalizeProviderEngine } from '../../../lib/subagentIdentity/subagentPresentation';
import { resolveSubagentRoleChip } from '../../../lib/subagentIdentity/subagentRoleLabels';
import { LiveElapsedClock } from '../chat/LiveElapsedClock';
import { changedFilesForTurn } from '../chat/pane/threadTurnHelpers';
import { formatInspectorModelName } from './swarmBoardHelpers';
import {
  cleanRunPreviewText,
  filterInspectorSteps,
  formatSubagentDisplayTitle,
  getRunSilentMinutes,
  isRunActive,
  isRunBlocked,
  isRunStalled,
  settledPrefixLabel,
} from './subagentInspectorHelpers';

export interface SubagentRunCardProps {
  run: SubagentRun;
  hasPendingApproval?: boolean;
  stopping?: boolean;
  onInspect: () => void;
  onStop?: () => void;
}

/** Compact interactive card summarizing a single subagent execution inside RightDock overviews. */
const SubagentRunCardInner: React.FC<SubagentRunCardProps> = ({
  run,
  hasPendingApproval = false,
  stopping = false,
  onInspect,
  onStop,
}) => {
  const { locale, t } = useMessages(subagentsCampaignsMessages);
  const blocked = hasPendingApproval || isRunBlocked(run.status);
  const running = !blocked && isRunActive(run.status);
  const active = blocked || running;
  const [stallClockMs, setStallClockMs] = useState(() => Date.now());
  useEffect(() => {
    if (!running) return;
    setStallClockMs(Date.now());
    const id = window.setInterval(() => setStallClockMs(Date.now()), 30_000);
    return () => window.clearInterval(id);
  }, [running, run.updatedAtUnixMs, run.stalled]);
  const stalled = running && isRunStalled(run, stallClockMs, blocked);
  const silentMinutes = stalled ? getRunSilentMinutes(run, stallClockMs) : 0;
  const rawRunStatus = (run.status ?? '').trim().toLowerCase();
  const pendingApprovalFlag =
    hasPendingApproval ||
    rawRunStatus === 'pendingapproval' ||
    rawRunStatus === 'pending_approval' ||
    rawRunStatus === 'waiting_approval' ||
    rawRunStatus === 'waitingapproval' ||
    rawRunStatus === 'awaiting_approval';
  const pendingInputFlag =
    !pendingApprovalFlag &&
    (rawRunStatus === 'needsinput' ||
      rawRunStatus === 'needs_input' ||
      rawRunStatus === 'waiting_input' ||
      rawRunStatus === 'waitinginput' ||
      rawRunStatus === 'awaiting_input');
  const leadingHasProviderLogo = normalizeProviderEngine(run.provider, run.model) !== null;
  const visualStatus = pendingApprovalFlag
    ? 'waiting_approval'
    : pendingInputFlag
      ? 'waiting_input'
      : blocked || stalled
        ? 'waiting'
        : run.status;
  const modelLabel = formatInspectorModelName(run.model, run.provider, locale);
  const preview = (stalled && run.stallReason?.trim()) || cleanRunPreviewText(run);
  const roleLabel = formatSubagentDisplayTitle(run, locale);
  const roleChip = resolveSubagentRoleChip(run.role, roleLabel, run.typeName, run.provider);
  const settledLabel = settledPrefixLabel(run.status, locale);
  const branchOrWorkspace =
    run.branchName?.trim() ||
    (run.workspaceMode && run.workspaceMode !== 'inherit' ? run.workspaceMode : '');
  const stepCount = run.stepCount ?? run.items?.length ?? 0;

  const diffStats = useMemo(() => {
    if (
      run.changedFilesSummary &&
      (run.changedFilesSummary.filesCount > 0 ||
        run.changedFilesSummary.addedLines > 0 ||
        run.changedFilesSummary.removedLines > 0)
    ) {
      return {
        filesCount: run.changedFilesSummary.filesCount,
        added: run.changedFilesSummary.addedLines,
        removed: run.changedFilesSummary.removedLines,
      };
    }
    if (!run.items || run.items.length === 0) return null;
    const files = changedFilesForTurn(filterInspectorSteps(run.items, run.prompt));
    if (files.length === 0) return null;
    return {
      filesCount: files.length,
      added: files.reduce((sum, f) => sum + f.additions, 0),
      removed: files.reduce((sum, f) => sum + f.deletions, 0),
    };
  }, [run.changedFilesSummary, run.items, run.prompt]);

  return (
    <div
      className={`subagent-run-card${active ? ' subagent-run-card--active' : ''}${blocked ? ' subagent-run-card--waiting' : ''}${stalled ? ' subagent-run-card--stalled' : ''}`}
      data-testid="subagent-run-card"
      data-subagent-id={run.subagentId}
      data-stalled={stalled ? 'true' : undefined}
    >
      <div className="subagent-run-card__row">
        <button
          type="button"
          className="subagent-run-card__trigger"
          onClick={onInspect}
          aria-label={t('inspectRoleAria', { role: roleLabel })}
        >
          <div className="subagent-run-card__top">
            <div className="subagent-run-card__identity">
              <SubagentRoleIcon
                scope="subagent"
                provider={run.provider}
                model={run.model}
                typeName={run.typeName}
                role={run.role || roleLabel}
                id={run.subagentId}
                status={visualStatus}
                hasPendingApproval={pendingApprovalFlag}
                hasPendingUserInput={pendingInputFlag}
                variant="badge"
                size={18}
              />
              <span className="subagent-run-card__role">{roleLabel}</span>
              {roleChip && (
                <span className="subagent-inspector__type-label" data-testid="subagent-run-card-role-chip">
                  {roleChip}
                </span>
              )}
              <span className="subagent-badge subagent-badge--model">
                {run.provider && !leadingHasProviderLogo && <BrandLogo engine={run.provider} size={11} />}
                <span>{modelLabel}</span>
              </span>
              {branchOrWorkspace && (
                <span
                  className={`subagent-badge${
                    run.branchName || run.workspaceMode === 'branch' ? ' subagent-badge--branch' : ''
                  }`}
                >
                  <GitBranch size={10} aria-hidden="true" />
                  <span>{branchOrWorkspace}</span>
                </span>
              )}
              {diffStats && (
                <span
                  className="subagent-badge subagent-badge--diff"
                  data-testid="subagent-run-card-diff"
                  title={t('changedFilesTitle', {
                    count: diffStats.filesCount,
                    unit:
                      diffStats.filesCount === 1
                        ? t('changedFileSingular')
                        : t('changedFilePlural'),
                  })}
                >
                  <span className="subagent-diff-add">+{diffStats.added}</span>
                  <span className="subagent-diff-del">-{diffStats.removed}</span>
                </span>
              )}
              {blocked && (
                <span className="subagent-badge subagent-badge--waiting">
                  {t('needsApprovalBadge')}
                </span>
              )}
              {stalled && (
                <span
                  className="subagent-badge subagent-badge--stalled"
                  data-testid="subagent-run-card-stalled"
                  title={run.stallReason ?? undefined}
                >
                  <AlertTriangle size={10} aria-hidden="true" />
                  <span>{t('stalledSilentBadge', { mins: silentMinutes })}</span>
                </span>
              )}
            </div>

            <div className="subagent-run-card__telemetry">
              {blocked ? (
                <span className="subagent-run-card__live">
                  <AgentStatusIndicator status="waiting" size={12} />
                  <span className="subagent-inspector__status-text subagent-inspector__status-text--waiting">
                    {t('statusWaiting')}
                  </span>
                </span>
              ) : stalled ? (
                <span
                  className="subagent-run-card__live subagent-run-card__live--stalled"
                  aria-label={t('statusStalled')}
                  title={run.stallReason ?? undefined}
                >
                  <AgentStatusIndicator status="waiting" size={12} />
                  <LiveElapsedClock
                    className="subagent-inspector__status-text subagent-inspector__status-text--waiting"
                    running={true}
                    startedAtUnixMs={run.startedAtUnixMs}
                    prefix=""
                    format="clock"
                    idleLabel=""
                  />
                </span>
              ) : running ? (
                <span className="subagent-run-card__live" aria-label={t('statusWorking')}>
                  <AgentStatusIndicator status="running" size={13} />
                  <LiveElapsedClock
                    className="subagent-inspector__status-text"
                    running={true}
                    startedAtUnixMs={run.startedAtUnixMs}
                    prefix=""
                    format="clock"
                    idleLabel=""
                  />
                </span>
              ) : (
                <span className="subagent-run-card__settled">
                  <AgentStatusIndicator status={run.status} size={12} />
                  <LiveElapsedClock
                    className="subagent-inspector__status-text"
                    running={false}
                    startedAtUnixMs={run.startedAtUnixMs}
                    completedAtUnixMs={run.completedAtUnixMs ?? run.updatedAtUnixMs ?? null}
                    prefix={`${settledLabel} · `}
                    format="duration"
                    idleLabel={settledLabel}
                  />
                </span>
              )}
              {stepCount > 0 && (
                <span className="subagent-run-card__steps">
                  {stepCount} {stepCount === 1 ? t('stepSingular') : t('stepPlural')}
                </span>
              )}
              <span className="subagent-run-card__chevron" aria-hidden="true">
                <ChevronRight size={12} />
              </span>
            </div>
          </div>

          {preview && preview.toLowerCase() !== roleLabel.toLowerCase() && (
            <p className={`subagent-run-card__preview${stalled ? ' subagent-run-card__preview--stalled' : ''}`}>
              {preview}
            </p>
          )}
        </button>

        {active && onStop && (
          <div className="subagent-run-card__actions">
            <button
              type="button"
              className="subagent-stop-btn"
              aria-label={t('stopEntryAria', { title: roleLabel })}
              disabled={stopping}
              onClick={onStop}
            >
              <Square size={10} aria-hidden="true" />
              <span>{t('stopLabel')}</span>
            </button>
          </div>
        )}
      </div>
    </div>
  );
};

export const SubagentRunCard = React.memo(SubagentRunCardInner);
