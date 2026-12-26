import React, { useState } from 'react';
import { GitPullRequest, Link2, Pause, ShieldAlert } from 'lucide-react';
import type { AgentCockpitSummary, PrWatchRecord } from '../../../../lib/ipc/agentItems';
import { useMessages } from '../../../../lib/i18n';
import { agentCockpitMessages } from '../../../../lib/i18n/messages/agentCockpit';

export interface CloseGuardPromptState {
  itemId: string;
  title: string;
  message: string;
}

export interface CockpitStatusStripProps {
  cockpitSummary?: AgentCockpitSummary | null;
  activeWorkLinksCount?: number;
  prWatches?: readonly PrWatchRecord[];
  onPausePrWatch?: (watchId: string) => void;
}

export const CockpitStatusStrip: React.FC<CockpitStatusStripProps> = ({
  cockpitSummary,
  activeWorkLinksCount,
  prWatches = [],
  onPausePrWatch,
}) => {
  const { t } = useMessages(agentCockpitMessages);
  const activeWatches = prWatches.filter((watch) => watch.state === 'active');
  const resolvedLinksCount = cockpitSummary?.activeWorkLinksCount ?? activeWorkLinksCount ?? 0;
  const resolvedWatchCount = Math.max(
    cockpitSummary?.prWatchCount ?? 0,
    activeWatches.length,
  );

  if (resolvedLinksCount === 0 && resolvedWatchCount === 0 && activeWatches.length === 0) {
    return null;
  }

  return (
    <section
      className="ck-status-strip"
      data-testid="ck-status-strip"
      aria-label={t('statusStripAria')}
    >
      <div className="ck-status-strip__chips">
        {resolvedLinksCount > 0 && (
          <span className="ck-status-chip" data-testid="ck-active-work-links-chip">
            <Link2 size={12} aria-hidden="true" />
            <span>
              {t(resolvedLinksCount === 1 ? 'activeLinkOne' : 'activeLinkMany', {
                count: resolvedLinksCount,
              })}
            </span>
          </span>
        )}
        {resolvedWatchCount > 0 && (
          <span className="ck-status-chip" data-testid="ck-pr-watch-count-chip">
            <GitPullRequest size={12} aria-hidden="true" />
            <span>
              {t(resolvedWatchCount === 1 ? 'prWatchOne' : 'prWatchMany', {
                count: resolvedWatchCount,
              })}
            </span>
          </span>
        )}
      </div>

      {activeWatches.length > 0 && (
        <div className="ck-watch-list" aria-label={t('activePrWatchesAria')}>
          {activeWatches.map((watch) => (
            <div
              key={watch.id}
              className="ck-watch-row"
              data-testid={`ck-pr-watch-${watch.id}`}
            >
              <span className="ck-watch-row__title" title={watch.prUrl || watch.prSubject}>
                {watch.prSubject}
              </span>
              {onPausePrWatch && (
                <button
                  type="button"
                  className="ck-btn ck-btn--inline"
                  aria-label={t('pauseWatchAria', { subject: watch.prSubject })}
                  onClick={() => onPausePrWatch(watch.id)}
                >
                  <Pause size={11} aria-hidden="true" />
                  <span>{t('actionPause')}</span>
                </button>
              )}
            </div>
          ))}
        </div>
      )}
    </section>
  );
};

export interface CloseGuardBannerProps {
  prompt: CloseGuardPromptState;
  onForceClose: (itemId: string, reason: string) => void;
  onCancel: () => void;
}

export const CloseGuardBanner: React.FC<CloseGuardBannerProps> = ({
  prompt,
  onForceClose,
  onCancel,
}) => {
  const { t } = useMessages(agentCockpitMessages);
  const [reason, setReason] = useState('');
  const trimmedReason = reason.trim();

  return (
    <div
      className="ck-close-guard"
      role="alert"
      data-testid="ck-close-guard-banner"
    >
      <div className="ck-close-guard__head">
        <ShieldAlert size={13} aria-hidden="true" />
        <span className="ck-close-guard__title">
          {t('closeGuardTitle', { title: prompt.title })}
        </span>
      </div>
      <p className="ck-close-guard__message">{prompt.message}</p>
      <form
        className="ck-close-guard__form"
        onSubmit={(e) => {
          e.preventDefault();
          if (!trimmedReason) return;
          onForceClose(prompt.itemId, trimmedReason);
          setReason('');
        }}
      >
        <input
          type="text"
          className="ck-reply-input"
          aria-label={t('forceCloseReasonAria')}
          placeholder={t('forceCloseReasonPlaceholder')}
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
        <div className="ck-close-guard__actions">
          <button
            type="submit"
            className="ck-btn ck-btn--danger"
            disabled={!trimmedReason}
          >
            {t('forceCloseBtn')}
          </button>
          <button
            type="button"
            className="ck-btn"
            onClick={() => {
              setReason('');
              onCancel();
            }}
          >
            {t('cancelBtn')}
          </button>
        </div>
      </form>
    </div>
  );
};
