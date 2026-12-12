import React, { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  RefreshCw,
  ShieldCheck,
  Sparkles,
} from 'lucide-react';
import { useMessages } from '../../../../lib/i18n';
import { agentGovernanceMessages } from '../../../../lib/i18n/messages/agentGovernance';
import { isTauriEnvironment } from '../../../../lib/ipc/core';
import {
  inspectAgentReconciliation,
  runAgentReconciliation,
  type ReconcileReport,
} from '../../../../lib/ipc/agentReconcile';
import {
  formatDoctorCode,
  formatDoctorMessage,
  formatDoctorSeverity,
  formatGovernanceTargetId,
  formatGovernanceTargetKind,
  formatReconcileActionSummary,
  formatReconcileLane,
} from './governanceFormat';
import './governance.css';
import '../agents-environment-hub.css';

export interface AgentReconcileBannerProps {
  onReconciled?: () => void;
}

function formatErr(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  if (typeof err === 'string' && err.trim()) return err;
  if (typeof err === 'object' && err !== null && 'message' in err) {
    const msg = (err as { message?: unknown }).message;
    if (typeof msg === 'string' && msg.trim()) return msg;
  }
  return fallback;
}

function isValidReconcileReport(value: unknown): value is ReconcileReport {
  if (typeof value !== 'object' || value === null) return false;
  const candidate = value as Partial<ReconcileReport>;
  return (
    typeof candidate.contractVersion === 'number' &&
    typeof candidate.agentsChecked === 'number' &&
    Array.isArray(candidate.actions) &&
    Array.isArray(candidate.doctorFindings)
  );
}

function getSeverityBadgeClass(severity: string): string {
  const normalized = severity.trim().toLowerCase();
  if (normalized === 'error') return 'gov-badge gov-badge--danger';
  if (normalized === 'warning' || normalized === 'warn') return 'gov-badge gov-badge--warn';
  return 'gov-badge gov-badge--accent';
}

function getLaneBadgeClass(lane: string): string {
  const normalized = lane.trim().toLowerCase();
  if (normalized === 'auto_applied' || normalized === 'auto_apply') {
    return 'gov-badge gov-badge--clean';
  }
  if (normalized === 'staged' || normalized === 'staged_for_review') {
    return 'gov-badge gov-badge--warn';
  }
  return 'gov-badge';
}

export const AgentReconcileBanner: React.FC<AgentReconcileBannerProps> = ({ onReconciled }) => {
  const { t } = useMessages(agentGovernanceMessages);
  const tRef = useRef(t);
  tRef.current = t;
  const [report, setReport] = useState<ReconcileReport | null>(null);
  const [activeAction, setActiveAction] = useState<'idle' | 'check' | 'reconcile'>('idle');
  const [cleanupOrphans, setCleanupOrphans] = useState<boolean>(false);
  const [detailsOpen, setDetailsOpen] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    inspectAgentReconciliation({ dryRun: true })
      .then((res) => {
        if (cancelled) return;
        if (isValidReconcileReport(res)) {
          setReport(res);
        }
      })
      .catch((err) => {
        if (cancelled) return;
        if (isTauriEnvironment()) {
          console.warn('[AgentReconcileBanner] Passive reconciliation inspection failed:', err);
        } else {
          const reason = formatErr(err, 'Tauri runtime unavailable');
          if (!reason.includes('running in a web browser')) {
            console.warn(
              '[AgentReconcileBanner] Passive reconciliation inspection failed:',
              reason,
            );
          }
        }
      });
    return () => {
      cancelled = true;
    };
  }, []);

  const handleCheckUpdates = useCallback(async () => {
    setActiveAction('check');
    setError(null);
    try {
      const res = await inspectAgentReconciliation({ dryRun: true });
      if (!isValidReconcileReport(res)) {
        throw new Error(tRef.current('reconcileErrUnexpectedPayload'));
      }
      setReport(res);
    } catch (err) {
      const msg = formatErr(err, tRef.current('reconcileErrCheck'));
      console.error('[AgentReconcileBanner] Check Updates failed:', err);
      setError(msg);
    } finally {
      setActiveAction('idle');
    }
  }, []);

  const handleReconcile = useCallback(async () => {
    setActiveAction('reconcile');
    setError(null);
    try {
      const res = await runAgentReconciliation({
        dryRun: false,
        cleanupOrphans,
        fixDoctorIssues: true,
        createBackup: true,
      });
      if (!isValidReconcileReport(res)) {
        throw new Error(tRef.current('reconcileErrUnexpectedPayload'));
      }
      setReport(res);
      onReconciled?.();
    } catch (err) {
      const msg = formatErr(err, tRef.current('reconcileErrRun'));
      console.error('[AgentReconcileBanner] Reconcile Agents failed:', err);
      setError(msg);
    } finally {
      setActiveAction('idle');
    }
  }, [cleanupOrphans, onReconciled]);

  const busy = activeAction !== 'idle';
  const doctorFindings = report?.doctorFindings ?? [];
  const actions = report?.actions ?? [];
  const attentionCount = report
    ? report.stagedCount + report.autoAppliedCount + doctorFindings.length
    : 0;
  const isAligned = report
    ? report.dryRun
      ? attentionCount === 0
      : report.stagedCount === 0 && doctorFindings.length === 0
    : false;

  const attentionLabel =
    attentionCount === 1
      ? t('reconcileAttentionOne')
      : t('reconcileAttentionMany', { count: attentionCount });

  const appliedStatusLabel =
    report && report.stagedCount > 0
      ? report.stagedCount === 1
        ? t('reconcileStagedOne')
        : t('reconcileStagedMany', { count: report.stagedCount })
      : doctorFindings.length === 1
        ? t('reconcileChecksRemainingOne')
        : t('reconcileChecksRemainingMany', { count: doctorFindings.length });

  const checksBadgeLabel =
    doctorFindings.length === 1
      ? t('reconcileChecksOne')
      : t('reconcileChecksMany', { count: doctorFindings.length });

  return (
    <section className="gov-card" aria-label={t('reconcileAria')}>
      <div className="gov-header">
        <div className="gov-header__title-group">
          <ShieldCheck size={14} aria-hidden="true" />
          <h3 className="gov-header__title">{t('reconcileTitle')}</h3>
          <span className="gov-badge gov-badge--accent">
            {t('reconcileContractBadge', { version: report?.contractVersion ?? 2 })}
          </span>
          {report ? (
            <>
              {isAligned ? (
                <span className="gov-badge gov-badge--clean">
                  <CheckCircle2 size={12} aria-hidden="true" />
                  {t('reconcileStatusAligned')}
                </span>
              ) : report.dryRun ? (
                <span className="gov-badge gov-badge--warn">
                  <AlertTriangle size={12} aria-hidden="true" />
                  {attentionLabel}
                </span>
              ) : (
                <span className="gov-badge gov-badge--warn">
                  <AlertTriangle size={12} aria-hidden="true" />
                  {appliedStatusLabel}
                </span>
              )}
              <span
                className={`gov-badge ${
                  doctorFindings.length > 0 ? 'gov-badge--warn' : 'gov-badge--clean'
                }`}
              >
                {checksBadgeLabel}
              </span>
            </>
          ) : (
            <span className="gov-badge">{t('reconcileStatusReady')}</span>
          )}
        </div>

        <div className="gov-header__actions">
          <label className="agents-reconcile__toggle">
            <input
              type="checkbox"
              checked={cleanupOrphans}
              disabled={busy}
              onChange={(e) => setCleanupOrphans(e.currentTarget.checked)}
            />
            <span>{t('reconcileCleanOrphans')}</span>
          </label>
          <button
            type="button"
            className="gov-btn-sm"
            disabled={busy}
            onClick={() => void handleCheckUpdates()}
          >
            <RefreshCw
              size={12}
              className={activeAction === 'check' ? 'gov-spin' : undefined}
              aria-hidden="true"
            />
            {activeAction === 'check' ? t('reconcileChecking') : t('reconcileCheckUpdates')}
          </button>
          <button
            type="button"
            className="gov-btn-sm gov-btn--primary"
            disabled={busy}
            onClick={() => void handleReconcile()}
          >
            <Sparkles size={12} aria-hidden="true" />
            {activeAction === 'reconcile' ? t('reconcileRunning') : t('reconcileRun')}
          </button>
          {report ? (
            <button
              type="button"
              className={`gov-btn-sm${detailsOpen ? ' gov-btn--active' : ''}`}
              aria-expanded={detailsOpen}
              onClick={() => setDetailsOpen((prev) => !prev)}
            >
              {detailsOpen ? (
                <ChevronUp size={12} aria-hidden="true" />
              ) : (
                <ChevronDown size={12} aria-hidden="true" />
              )}
              <span>{detailsOpen ? t('reconcileHideDetails') : t('reconcileDetails')}</span>
            </button>
          ) : null}
        </div>
      </div>

      {error ? (
        <div className="gov-alert gov-alert--error" role="alert">
          <span className="gov-alert__msg">{error}</span>
          <div className="gov-header__actions">
            <button type="button" className="gov-btn-xs" onClick={() => void handleCheckUpdates()}>
              {t('retry')}
            </button>
            <button type="button" className="gov-btn-xs" onClick={() => setError(null)}>
              {t('dismiss')}
            </button>
          </div>
        </div>
      ) : null}

      {report ? (
        <div className="agents-reconcile__summary">
          <div className="agents-reconcile__stats">
            <span>{t('reconcileStatChecked', { count: report.agentsChecked })}</span>
            <span>{t('reconcileStatAutoApplied', { count: report.autoAppliedCount })}</span>
            <span>{t('reconcileStatStaged', { count: report.stagedCount })}</span>
            {report.oddEntriesPurged > 0 ? (
              <span>{t('reconcileStatPurged', { count: report.oddEntriesPurged })}</span>
            ) : null}
            {report.orphansFound > 0 || report.orphansCleaned > 0 ? (
              <span>
                {report.dryRun
                  ? report.orphansFound === 1
                    ? t('reconcileStatOrphansFoundOne')
                    : t('reconcileStatOrphansFoundMany', { count: report.orphansFound })
                  : report.orphansCleaned === 1
                    ? t('reconcileStatOrphansCleanedOne')
                    : t('reconcileStatOrphansCleanedMany', { count: report.orphansCleaned })}
              </span>
            ) : null}
          </div>
          {report.backupPath ? (
            <span className="gov-mono">{t('reconcileBackupLabel', { path: report.backupPath })}</span>
          ) : null}
        </div>
      ) : null}

      {detailsOpen && report ? (
        <div className="agents-reconcile__details" aria-label={t('reconcileDetailsAria')}>
          <div className="agents-reconcile__section">
            <h4 className="agents-reconcile__section-title">
              {t('reconcileDoctorSectionTitle', { count: doctorFindings.length })}
            </h4>
            {doctorFindings.length === 0 ? (
              <p className="gov-muted">{t('reconcileDoctorEmpty')}</p>
            ) : (
              <ul className="agents-reconcile__list" aria-label={t('reconcileDoctorListAria')}>
                {doctorFindings.map((finding, idx) => (
                  <li
                    key={`${finding.code}-${finding.agentId ?? 'global'}-${idx}`}
                    className="agents-reconcile__item"
                  >
                    <div className="agents-reconcile__item-meta">
                      <span className={getSeverityBadgeClass(finding.severity)}>
                        {formatDoctorSeverity(finding.severity, t)}
                      </span>
                      <span className="gov-badge" title={finding.code}>
                        {formatDoctorCode(finding.code, t)}
                      </span>
                      {finding.agentName ? (
                        <span className="gov-badge">{finding.agentName}</span>
                      ) : null}
                      {finding.autoFixable ? (
                        <span className="gov-badge gov-badge--clean">
                          {t('reconcileAutoFixable')}
                        </span>
                      ) : null}
                    </div>
                    <p className="agents-reconcile__item-msg">
                      {formatDoctorMessage(finding, t)}
                    </p>
                  </li>
                ))}
              </ul>
            )}
          </div>

          <div className="agents-reconcile__section">
            <h4 className="agents-reconcile__section-title">
              {t('reconcileActionsSectionTitle', { count: actions.length })}
            </h4>
            {actions.length === 0 ? (
              <p className="gov-muted">{t('reconcileActionsEmpty')}</p>
            ) : (
              <ul className="agents-reconcile__list" aria-label={t('reconcileActionsListAria')}>
                {actions.map((action, idx) => {
                  const targetLabel = formatGovernanceTargetId(
                    action.targetKind,
                    action.targetId,
                    t,
                  );
                  return (
                    <li
                      key={`${action.agentId}-${action.targetKind}-${action.targetId}-${idx}`}
                      className="agents-reconcile__item"
                    >
                      <div className="agents-reconcile__item-meta">
                        <span className={getLaneBadgeClass(action.lane)} title={action.lane}>
                          {formatReconcileLane(action.lane, t)}
                        </span>
                        <span className="gov-badge gov-badge--accent">
                          {formatGovernanceTargetKind(action.targetKind, t)}
                        </span>
                        {targetLabel ? (
                          <span className="gov-badge" title={action.targetId}>
                            {targetLabel}
                          </span>
                        ) : null}
                        <span className="gov-badge">{action.agentName}</span>
                      </div>
                      <p className="agents-reconcile__item-msg">
                        {formatReconcileActionSummary(action, t)}
                      </p>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        </div>
      ) : null}
    </section>
  );
};
