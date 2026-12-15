import React, { useEffect, useState } from 'react';
import { invokeCommand } from '../../../lib/ipc/core';
import { translate, useMessages, type AppLocale } from '../../../lib/i18n';
import { routinesPluginsNotificationsMessages } from '../../../lib/i18n/messages/routinesPluginsNotifications';
import type { RoutineItem, RoutineRunRecord } from './types';
import { Clock, ExternalLink, Loader2, RefreshCw, X } from './routineIcons';
import '../notifications.css';

function formatDrawerError(err: unknown, locale?: AppLocale): string {
  if (err instanceof Error) return err.message;
  if (typeof err === 'object' && err !== null && 'message' in err) {
    const msg = (err as { message?: unknown }).message;
    if (typeof msg === 'string' && msg.trim()) return msg;
  }
  return translate(routinesPluginsNotificationsMessages, 'historyLoadError', undefined, locale);
}

export interface RoutineRunHistoryDrawerProps {
  routine: RoutineItem | null;
  onClose: () => void;
  onOpenThread?: (agentId: string, threadId: string) => void;
  onOpenApprovalDot?: (routine: RoutineItem, run: RoutineRunRecord) => void;
}

function formatTimestamp(ms?: number | null, locale?: AppLocale): string {
  if (!ms) return '—';
  return new Date(ms).toLocaleString(locale === 'es' ? 'es' : undefined);
}

function formatDuration(startMs: number, endMs?: number | null): string {
  if (!endMs || endMs < startMs) return '—';
  const sec = Math.round((endMs - startMs) / 1000);
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  const rem = sec % 60;
  return `${min}m ${rem}s`;
}

export const RoutineRunHistoryDrawer: React.FC<RoutineRunHistoryDrawerProps> = ({
  routine,
  onClose,
  onOpenThread,
  onOpenApprovalDot,
}) => {
  const { locale, t } = useMessages(routinesPluginsNotificationsMessages);
  const [runs, setRuns] = useState<RoutineRunRecord[]>([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [actionableOnly, setActionableOnly] = useState(true);

  const loadRuns = async () => {
    if (!routine) return;
    setLoading(true);
    setError(null);
    try {
      const res = await invokeCommand<{ runs?: RoutineRunRecord[] }>('list_routine_runs', {
        routineId: routine.id,
        limit: 30,
      });
      setRuns(res?.runs ?? []);
    } catch (err: unknown) {
      setError(formatDrawerError(err, locale));
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    if (routine) {
      void loadRuns();
    } else {
      setRuns([]);
      setError(null);
    }
  }, [routine?.id]);

  useEffect(() => {
    if (!routine) return;
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose();
      }
    };
    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [routine, onClose]);

  if (!routine) return null;

  const quietCount = runs.filter((r) => r.status === 'quiet').length;
  const visibleRuns = actionableOnly ? runs.filter((r) => r.status !== 'quiet') : runs;

  return (
    <div
      className="notif-modal-backdrop"
      style={{
        position: 'fixed',
        inset: 0,
        zIndex: 9999,
        backgroundColor: 'var(--glass-modal-scrim, rgba(0, 0, 0, 0.72))',
        backdropFilter: 'blur(3px)',
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
        padding: '16px',
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div
        className="notif-modal-dialog"
        role="dialog"
        aria-label={t('historyDialogAria', { name: routine.name })}
        style={{
          width: 'var(--modal-width-wide, min(960px, calc(100vw - 48px)))',
          maxWidth: 'var(--modal-max-width, min(1140px, calc(100vw - 48px)))',
          maxHeight: 'var(--modal-max-height, min(800px, calc(100vh - 56px), 88vh))',
          background: 'var(--glass-modal-bg, var(--menu-plate, #16171d))',
          borderRadius: 'var(--dialog-radius, 14px)',
          border: '1px solid var(--glass-border, var(--block-stroke, rgba(255, 255, 255, 0.12)))',
          boxShadow: 'var(--glass-shadow, 0 20px 45px rgba(0, 0, 0, 0.55))',
          display: 'flex',
          flexDirection: 'column',
          overflow: 'hidden',
        }}
        onClick={(e) => e.stopPropagation()}
      >
        <div
          style={{
            padding: '16px 20px',
            borderBottom: '1px solid var(--separator, rgba(255, 255, 255, 0.08))',
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '12px',
            flexWrap: 'wrap',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
            <Clock size={16} />
            <div>
              <h2 style={{ margin: 0, fontSize: '15px', fontWeight: 600, color: 'var(--text-primary, #fff)' }}>
                {t('historyHeading', { name: routine.name })}
              </h2>
              <p style={{ margin: '2px 0 0', fontSize: '12px', color: 'var(--text-secondary, #9da2b4)' }}>
                {t('historySubtitle')}
              </p>
            </div>
          </div>
          <div className="routine-triage-bar">
            <span className="routine-quiet-summary">
              {t('routinesQuietTicksSummary', { count: quietCount })}
            </span>
            <button
              type="button"
              className="routine-triage-btn"
              aria-pressed={actionableOnly}
              onClick={() => setActionableOnly((prev) => !prev)}
            >
              {t('routinesActionableOnly')}
            </button>
            <button
              type="button"
              className="secondary-button routine-drawer__refresh-btn"
              onClick={() => void loadRuns()}
              disabled={loading}
              aria-label={t('historyRefreshAria')}
            >
              <RefreshCw size={12} className={loading ? 'animate-spin' : ''} />
              <span>{t('commonRefresh')}</span>
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label={t('historyCloseAria')}
              className="chrome-button"
            >
              <X size={15} />
            </button>
          </div>
        </div>

        <div style={{ padding: '16px 20px', overflowY: 'auto', flex: 1 }}>
          {error ? (
            <p className="routine-feedback routine-feedback--error" role="alert">
              {error}
            </p>
          ) : loading ? (
            <div style={{ display: 'flex', alignItems: 'center', gap: '8px', color: 'var(--text-secondary)' }}>
              <Loader2 size={14} className="animate-spin" />
              <span>{t('historyLoading')}</span>
            </div>
          ) : visibleRuns.length === 0 ? (
            <p style={{ color: 'var(--text-secondary, #9da2b4)', fontSize: '13px', margin: 0 }}>
              {quietCount > 0 && actionableOnly
                ? t('historyQuietOnlyHint', { count: quietCount })
                : t('historyEmpty')}
            </p>
          ) : (
            <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: '8px' }}>
              {visibleRuns.map((run) => {
                const isWaitingApproval =
                  run.status === 'waiting_approval' || Boolean(run.approvalItemId);
                const badgeClass =
                  run.status === 'quiet'
                    ? 'routine-run-badge routine-run-badge--quiet'
                    : run.status === 'failed'
                      ? 'routine-run-badge routine-run-badge--failed'
                      : run.status === 'succeeded'
                        ? 'routine-run-badge routine-run-badge--succeeded'
                        : 'routine-run-badge';
                const statusText =
                  run.status === 'quiet'
                    ? t('historyStatusQuiet')
                    : run.status === 'waiting_approval'
                      ? t('historyStatusWaitingApproval')
                      : run.status === 'running'
                        ? t('historyStatusRunning')
                        : run.status === 'succeeded'
                          ? t('historyStatusSucceeded')
                          : run.status === 'failed'
                            ? t('historyStatusFailed')
                            : run.status === 'skipped'
                              ? t('historyStatusSkipped')
                              : run.status === 'cancelled'
                                ? t('historyStatusCancelled')
                                : run.status;
                return (
                <li
                  key={run.runId}
                  className="ui-card"
                  style={{
                    padding: '12px',
                    borderRadius: 'var(--card-radius, 12px)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: '6px',
                  }}
                >
                  <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '8px' }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                      <strong
                        className={badgeClass}
                        style={
                          isWaitingApproval
                            ? {
                                padding: 'var(--space-0, 2px) var(--space-2, 8px)',
                                borderRadius: 'var(--pill-radius)',
                                backgroundColor: 'var(--warning-tint)',
                                color: 'var(--warning-text)',
                                fontSize: 'var(--text-badge)',
                              }
                            : undefined
                        }
                      >
                        {statusText}
                      </strong>
                      <span style={{ fontSize: 'var(--text-caption)', color: 'var(--text-secondary)' }}>
                        {t('historyTriggerLabel', { kind: run.triggerKind })}
                      </span>
                      {run.worktreeBranch ? (
                        <span
                          className="routine-row__badge"
                          style={{
                            padding: 'var(--space-0, 2px) var(--space-2, 8px)',
                            borderRadius: 'var(--pill-radius)',
                            fontSize: 'var(--text-badge)',
                            backgroundColor: 'var(--glass-field-bg)',
                            border: '1px solid var(--glass-inner-border)',
                            color: 'var(--text-secondary)',
                            fontFamily: 'var(--font-mono)',
                          }}
                        >
                          {t('historyBranchLabel', { branch: run.worktreeBranch })}
                        </span>
                      ) : null}
                      {run.commitSha ? (
                        <span
                          className="routine-row__badge"
                          style={{
                            padding: 'var(--space-0, 2px) var(--space-2, 8px)',
                            borderRadius: 'var(--pill-radius)',
                            fontSize: 'var(--text-badge)',
                            backgroundColor: 'var(--glass-field-bg)',
                            border: '1px solid var(--glass-inner-border)',
                            color: 'var(--text-secondary)',
                            fontFamily: 'var(--font-mono)',
                          }}
                        >
                          {t('historyCommitLabel', { sha: run.commitSha.slice(0, 8) })}
                        </span>
                      ) : null}
                      {run.retryAttempt > 0 ? (
                        <span style={{ fontSize: 'var(--text-caption)', color: 'var(--warning-text)' }}>
                          {t('historyRetryLabel', { attempt: run.retryAttempt })}
                        </span>
                      ) : null}
                    </div>
                    <span style={{ fontSize: 'var(--text-caption)', color: 'var(--text-secondary)' }}>
                      {formatTimestamp(run.startedAtUnixMs, locale)} ({formatDuration(run.startedAtUnixMs, run.finishedAtUnixMs)})
                    </span>
                  </div>
                  {run.summary ? (
                    <p style={{ margin: 0, fontSize: 'var(--text-caption)', color: 'var(--text-primary)' }}>
                      {run.summary}
                    </p>
                  ) : null}
                  {run.error ? (
                    <p style={{ margin: 0, fontSize: 'var(--text-caption)', color: 'var(--status-failed)' }}>
                      {run.error}
                    </p>
                  ) : null}
                  {(isWaitingApproval || (run.threadId && onOpenThread)) ? (
                    <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexWrap: 'wrap' }}>
                      {isWaitingApproval && (
                        <button
                          type="button"
                          className="secondary-button"
                          onClick={() => {
                            if (onOpenApprovalDot) {
                              onOpenApprovalDot(routine, run);
                            } else {
                              window.dispatchEvent(
                                new CustomEvent('kite:open-agent-inspector', {
                                  detail: {
                                    agentId: run.agentId || routine.agentId,
                                    tab: 'items',
                                    itemId: run.approvalItemId ?? routine.pendingApprovalItemId ?? undefined,
                                  },
                                }),
                              );
                            }
                          }}
                          style={{
                            height: 'var(--vl-control-sm)',
                            padding: 'var(--space-0, 0) var(--space-2, 8px)',
                            borderRadius: 'var(--control-radius)',
                            fontSize: 'var(--text-caption)',
                            fontWeight: 600,
                            backgroundColor: 'var(--warning-tint)',
                            color: 'var(--warning-text)',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '4px',
                            cursor: 'pointer',
                          }}
                        >
                          <span>{t('routineOpenApprovalDot')}</span>
                        </button>
                      )}
                      {run.threadId && onOpenThread ? (
                        <button
                          type="button"
                          className="secondary-button"
                          onClick={() => onOpenThread(run.agentId, run.threadId!)}
                          style={{
                            height: 'var(--vl-control-sm)',
                            padding: 'var(--space-0, 0) var(--space-2, 8px)',
                            borderRadius: 'var(--control-radius)',
                            fontSize: 'var(--text-caption)',
                            display: 'inline-flex',
                            alignItems: 'center',
                            gap: '4px',
                          }}
                        >
                          <ExternalLink size={11} />
                          <span>{t('historyOpenThread')}</span>
                        </button>
                      ) : null}
                    </div>
                  ) : null}
                </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </div>
  );
};
