import React, { useCallback, useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import {
  Check,
  CheckCheck,
  ChevronDown,
  ChevronRight,
  RefreshCw,
  ShieldAlert,
  X,
} from 'lucide-react';
import { translate, useMessages } from '../../../../lib/i18n';
import { agentGovernanceMessages } from '../../../../lib/i18n/messages/agentGovernance';
import {
  approveAgentPendingWrite,
  batchReviewAgentPendingWrites,
  listAgentPendingWrites,
  rejectAgentPendingWrite,
} from '../../../../lib/ipc/learningGovernance';
import { type PendingMindWrite } from '../types';
import { formatGovernanceTargetKind, formatPendingMindWrite } from './governanceFormat';
import './governance.css';

export function formatTargetKindLabel(targetKind: string): string {
  return formatGovernanceTargetKind(targetKind, (key, params) =>
    translate(agentGovernanceMessages, key, params),
  );
}

function getOriginBadgeClass(origin: string): string {
  const normalized = origin.trim().toLowerCase();
  if (normalized === 'template_upgrade') return 'gov-badge gov-badge--warn';
  if (normalized === 'agent_doctor') return 'gov-badge gov-badge--accent';
  return 'gov-badge';
}

function getOriginItemClass(origin: string): string {
  const normalized = origin.trim().toLowerCase();
  if (normalized === 'template_upgrade') return 'gov-pending__item gov-pending__item--upgrade';
  if (normalized === 'agent_doctor') return 'gov-pending__item gov-pending__item--doctor';
  return 'gov-pending__item';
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

function renderDiffLines(diffText: string): React.ReactNode {
  const lines = diffText.split(/\r?\n/);
  return lines.map((line, index) => {
    let cls = 'gov-diff__line';
    if (line.startsWith('+') && !line.startsWith('+++')) {
      cls = 'gov-diff__line gov-diff__line--add';
    } else if (line.startsWith('-') && !line.startsWith('---')) {
      cls = 'gov-diff__line gov-diff__line--del';
    } else if (line.startsWith('@@') || line.startsWith('---') || line.startsWith('+++')) {
      cls = 'gov-diff__line gov-diff__line--meta';
    }
    return (
      <div key={`${index}-${line.slice(0, 16)}`} className={cls}>
        {line || ' '}
      </div>
    );
  });
}

export const PendingWritesQueuePanel: React.FC<{
  agentId: string;
  compact?: boolean;
  onMutated?: () => void;
}> = ({ agentId, compact = false, onMutated }) => {
  const { t } = useMessages(agentGovernanceMessages);
  const tRef = useRef(t);
  tRef.current = t;
  const [entries, setEntries] = useState<PendingMindWrite[]>([]);
  const [pendingCount, setPendingCount] = useState<number>(0);
  const [loading, setLoading] = useState<boolean>(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [batchBusy, setBatchBusy] = useState<boolean>(false);
  const [toggledDiffIds, setToggledDiffIds] = useState<Record<string, boolean>>({});
  const [expandedContentId, setExpandedContentId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadQueue = useCallback(async () => {
    if (!agentId.trim()) return;
    setLoading(true);
    setError(null);
    try {
      const res = await listAgentPendingWrites(agentId, 'pending');
      const nextEntries = Array.isArray(res?.entries) ? res.entries : [];
      setEntries(nextEntries);
      setPendingCount(
        typeof res?.pendingCount === 'number' ? res.pendingCount : nextEntries.length,
      );
    } catch (err) {
      const msg = formatErr(err, tRef.current('errLoadQueue'));
      console.error('[PendingWritesQueuePanel] Failed to list pending writes:', err);
      setError(msg);
    } finally {
      setLoading(false);
    }
  }, [agentId]);

  useEffect(() => {
    void loadQueue();
  }, [loadQueue]);

  useEffect(() => {
    if (!agentId.trim()) return undefined;
    let cancelled = false;
    let unlisten: (() => void) | undefined;

    try {
      if (typeof listen === 'function') {
        void Promise.resolve(
          listen<{ agentId?: string; pendingCount?: number }>(
            'kite:agent-pending-writes-changed',
            (event) => {
              if (cancelled) return;
              if (!event?.payload?.agentId || event.payload.agentId === agentId) {
                void loadQueue();
              }
            },
          ),
        )
          .then((fn) => {
            if (cancelled) {
              if (typeof fn === 'function') fn();
            } else {
              unlisten = fn;
            }
          })
          .catch((err) => {
            console.warn('[PendingWritesQueuePanel] Event subscription unavailable:', err);
          });
      }
    } catch (err) {
      console.warn('[PendingWritesQueuePanel] Could not attach pending-writes listener:', err);
    }

    return () => {
      cancelled = true;
      if (typeof unlisten === 'function') {
        try {
          unlisten();
        } catch (err) {
          console.warn('[PendingWritesQueuePanel] Error during unlisten cleanup:', err);
        }
      }
    };
  }, [agentId, loadQueue]);

  const handleSingleDecision = async (writeId: string, approve: boolean) => {
    setBusyId(writeId);
    setError(null);
    try {
      if (approve) {
        await approveAgentPendingWrite(agentId, writeId);
      } else {
        await rejectAgentPendingWrite(agentId, writeId);
      }
      await loadQueue();
      onMutated?.();
    } catch (err) {
      const msg = formatErr(err, approve ? t('errApproveOne') : t('errRejectOne'));
      console.error('[PendingWritesQueuePanel] Single review failed:', err);
      setError(msg);
    } finally {
      setBusyId(null);
    }
  };

  const handleBatchDecision = async (approve: boolean) => {
    const ids = entries.map((e) => e.id);
    if (ids.length === 0) return;
    setBatchBusy(true);
    setError(null);
    try {
      await batchReviewAgentPendingWrites(agentId, ids, approve);
      await loadQueue();
      onMutated?.();
    } catch (err) {
      const msg = formatErr(err, approve ? t('errBatchApprove') : t('errBatchReject'));
      console.error('[PendingWritesQueuePanel] Batch review failed:', err);
      setError(msg);
    } finally {
      setBatchBusy(false);
    }
  };

  const toggleDiff = (id: string, currentlyOpen: boolean) => {
    setToggledDiffIds((prev) => ({ ...prev, [id]: !currentlyOpen }));
  };

  // In the compact Agent Inbox, stay completely invisible when there is nothing to review.
  if (compact && entries.length === 0 && !error) {
    return null;
  }

  const anyBusy = batchBusy || busyId !== null;
  const countLabel =
    pendingCount === 1
      ? t('pendingCountOne')
      : t('pendingCountMany', { count: pendingCount });
  const actionBtnSize = compact ? 'gov-btn-xs' : 'gov-btn-sm';

  return (
    <section
      className={`gov-card gov-pending${compact ? ' gov-pending--compact' : ''}`}
      aria-label={t('pendingWritesAria')}
    >
      <div className="gov-pending__head">
        <div className="gov-pending__title-row">
          <ShieldAlert
            size={14}
            className={pendingCount > 0 ? 'gov-pending__icon--warn' : 'gov-pending__icon'}
            aria-hidden="true"
          />
          <h3 className="gov-header__title">
            {compact ? t('pendingWritesTitle') : t('pendingWritesTitleFull')}
          </h3>
          <span
            className={`gov-pending__count ${
              pendingCount > 0 ? 'gov-pending__count--warn' : 'gov-pending__count--clean'
            }`}
          >
            {countLabel}
          </span>
        </div>

        <div className="gov-pending__head-right">
          {!compact && entries.length > 0 ? (
            <>
              <button
                type="button"
                className="gov-btn-sm gov-btn--primary"
                disabled={anyBusy}
                onClick={() => void handleBatchDecision(true)}
              >
                <CheckCheck size={12} aria-hidden="true" />
                {t('approveAll')}
              </button>
              <button
                type="button"
                className="gov-btn-sm gov-btn--danger"
                disabled={anyBusy}
                onClick={() => void handleBatchDecision(false)}
              >
                <X size={12} aria-hidden="true" />
                {t('rejectAll')}
              </button>
            </>
          ) : null}
          <button
            type="button"
            className={compact ? 'gov-btn-icon' : 'gov-btn-sm'}
            aria-label={t('refreshPendingAria')}
            title={t('refresh')}
            disabled={loading || anyBusy}
            onClick={() => void loadQueue()}
          >
            <RefreshCw size={12} className={loading ? 'gov-spin' : undefined} aria-hidden="true" />
            {!compact ? <span>{loading ? t('loading') : t('refresh')}</span> : null}
          </button>
        </div>
      </div>

      {compact && entries.length > 0 ? (
        <div className="gov-pending__batch-bar">
          <button
            type="button"
            className="gov-btn-xs gov-btn--primary"
            disabled={anyBusy}
            onClick={() => void handleBatchDecision(true)}
          >
            <CheckCheck size={12} aria-hidden="true" />
            {t('approveAll')}
          </button>
          <button
            type="button"
            className="gov-btn-xs gov-btn--danger"
            disabled={anyBusy}
            onClick={() => void handleBatchDecision(false)}
          >
            <X size={12} aria-hidden="true" />
            {t('rejectAll')}
          </button>
        </div>
      ) : null}

      {error ? (
        <div className="gov-alert gov-alert--error" role="alert">
          <span className="gov-alert__msg">{error}</span>
          <div className="gov-header__actions">
            <button type="button" className="gov-btn-xs" onClick={() => void loadQueue()}>
              {t('retry')}
            </button>
            <button type="button" className="gov-btn-xs" onClick={() => setError(null)}>
              {t('dismiss')}
            </button>
          </div>
        </div>
      ) : null}

      {entries.length === 0 && !loading ? (
        <p className="gov-muted">{t('emptyPendingQueue')}</p>
      ) : null}

      {entries.length > 0 ? (
        <ul className="gov-pending__list" aria-label={t('pendingListAria')}>
          {entries.map((entry) => {
            const itemBusy = batchBusy || busyId === entry.id;
            const formatted = formatPendingMindWrite(entry, t);
            const hasDiff = Boolean(entry.diffPreview && entry.diffPreview.trim());
            const diffOpen =
              entry.id in toggledDiffIds ? Boolean(toggledDiffIds[entry.id]) : !compact;
            const isContentExpanded = expandedContentId === entry.id;

            return (
              <li key={entry.id} className={getOriginItemClass(entry.origin)}>
                <div className="gov-pending__eyebrow">
                  <div className="gov-pending__eyebrow-left">
                    <span
                      className={`${getOriginBadgeClass(entry.origin)} gov-pending__origin-pill`}
                      title={entry.origin}
                    >
                      {formatted.originLabel}
                    </span>
                    <span className="gov-pending__scope" title={`${entry.targetKind} · ${entry.targetId}`}>
                      {formatted.kindLabel}
                      {formatted.targetLabel ? (
                        <>
                          <span className="gov-pending__dot" aria-hidden="true">
                            ·
                          </span>
                          <span className="gov-pending__target">{formatted.targetLabel}</span>
                        </>
                      ) : null}
                    </span>
                  </div>
                  <span className="gov-pending__age">{formatted.relativeAge}</span>
                </div>

                <div className="gov-pending__body">
                  <p className="gov-pending__summary">{formatted.title}</p>
                  {formatted.reason ? (
                    <p className="gov-pending__reason">{formatted.reason}</p>
                  ) : null}
                </div>

                {hasDiff && diffOpen ? (
                  <pre
                    className="gov-diff gov-diff--structured"
                    aria-label={t('diffPreviewAria', { target: entry.targetId })}
                  >
                    {renderDiffLines(entry.diffPreview)}
                  </pre>
                ) : null}

                <div className="gov-pending__footer">
                  <div className="gov-pending__footer-tools">
                    {hasDiff ? (
                      <button
                        type="button"
                        className="gov-pending__diff-toggle"
                        aria-expanded={diffOpen}
                        onClick={() => toggleDiff(entry.id, diffOpen)}
                      >
                        {diffOpen ? (
                          <ChevronDown size={12} aria-hidden="true" />
                        ) : (
                          <ChevronRight size={12} aria-hidden="true" />
                        )}
                        <span>{diffOpen ? t('hideDiff') : t('viewDiff')}</span>
                        {formatted.diffStats ? (
                          <span className="gov-pending__diff-stats">
                            {formatted.diffStats.additions > 0 ? (
                              <span className="gov-diff__stat--add">
                                +{formatted.diffStats.additions}
                              </span>
                            ) : null}
                            {formatted.diffStats.deletions > 0 ? (
                              <span className="gov-diff__stat--del">
                                -{formatted.diffStats.deletions}
                              </span>
                            ) : null}
                          </span>
                        ) : null}
                      </button>
                    ) : null}
                    {!compact && entry.proposedContent ? (
                      <button
                        type="button"
                        className="gov-btn-xs"
                        onClick={() =>
                          setExpandedContentId(isContentExpanded ? null : entry.id)
                        }
                      >
                        {isContentExpanded ? t('hideFullContent') : t('showFullContent')}
                      </button>
                    ) : null}
                  </div>

                  <div className="gov-pending__footer-actions">
                    <button
                      type="button"
                      className={`${actionBtnSize} gov-btn--danger`}
                      disabled={anyBusy}
                      aria-label={t('rejectTargetAria', { target: entry.targetId })}
                      onClick={() => void handleSingleDecision(entry.id, false)}
                    >
                      <X size={12} aria-hidden="true" />
                      {t('reject')}
                    </button>
                    <button
                      type="button"
                      className={`${actionBtnSize} gov-btn--primary`}
                      disabled={anyBusy}
                      aria-label={t('approveTargetAria', { target: entry.targetId })}
                      onClick={() => void handleSingleDecision(entry.id, true)}
                    >
                      <Check size={12} aria-hidden="true" />
                      {itemBusy && busyId === entry.id ? t('working') : t('approve')}
                    </button>
                  </div>
                </div>

                {!compact && entry.proposedContent && isContentExpanded ? (
                  <pre className="gov-diff">{entry.proposedContent}</pre>
                ) : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
};
