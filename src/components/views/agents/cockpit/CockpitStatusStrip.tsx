import React, { useState } from 'react';
import { GitPullRequest, Link2, Pause, ShieldAlert } from 'lucide-react';
import type { AgentCockpitSummary, PrWatchRecord } from '../../../../lib/ipc/agentItems';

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
      aria-label="Active links and PR watches"
    >
      <div className="ck-status-strip__chips">
        {resolvedLinksCount > 0 && (
          <span className="ck-status-chip" data-testid="ck-active-work-links-chip">
            <Link2 size={11} aria-hidden="true" />
            <span>
              {resolvedLinksCount} active {resolvedLinksCount === 1 ? 'link' : 'links'}
            </span>
          </span>
        )}
        {resolvedWatchCount > 0 && (
          <span className="ck-status-chip" data-testid="ck-pr-watch-count-chip">
            <GitPullRequest size={11} aria-hidden="true" />
            <span>
              {resolvedWatchCount} PR {resolvedWatchCount === 1 ? 'watch' : 'watches'}
            </span>
          </span>
        )}
      </div>

      {activeWatches.length > 0 && (
        <div className="ck-watch-list" aria-label="Active PR watches">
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
                  aria-label={`Pause watch for ${watch.prSubject}`}
                  onClick={() => onPausePrWatch(watch.id)}
                >
                  <Pause size={11} aria-hidden="true" />
                  <span>Pause</span>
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
        <span className="ck-close-guard__title">Cannot close "{prompt.title}"</span>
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
          aria-label="Force close reason"
          placeholder="Reason for force closing..."
          value={reason}
          onChange={(e) => setReason(e.target.value)}
        />
        <div className="ck-close-guard__actions">
          <button
            type="submit"
            className="ck-btn ck-btn--danger"
            disabled={!trimmedReason}
          >
            Force close
          </button>
          <button
            type="button"
            className="ck-btn"
            onClick={() => {
              setReason('');
              onCancel();
            }}
          >
            Cancel
          </button>
        </div>
      </form>
    </div>
  );
};
