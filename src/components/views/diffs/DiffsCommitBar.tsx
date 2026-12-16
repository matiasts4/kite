import React from 'react';
import { CheckIcon, AlertCircleIcon, CloseIcon } from '../files/FileIcons';
import { SpinnerIcon } from '../chat/ChatIcons';
import { useMessages } from '../../../lib/i18n';
import { filesDiffsMessages } from '../../../lib/i18n/messages/filesDiffs';

const GIT_BUSY_KEYS: Record<string, keyof typeof filesDiffsMessages.en> = {
  'Staging…': 'gitBusyStaging',
  'Unstaging…': 'gitBusyUnstaging',
  'Staging all…': 'gitBusyStagingAll',
  'Unstaging all…': 'gitBusyUnstagingAll',
  'Discarding…': 'gitBusyDiscarding',
  'Committing all…': 'gitBusyCommittingAll',
  'Committing…': 'gitBusyCommitting',
  'Pulling…': 'gitBusyPulling',
  'Pushing…': 'gitBusyPushing',
};

export interface DiffsCommitBarProps {
  commitDraft: string;
  setCommitDraft: (val: string) => void;
  gitBusy: string | null;
  canCommit: boolean;
  hasNoStaged: boolean;
  onCommitSubmit: () => void;
  onCommitKeyDown: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  unstagedCount: number;
  stagedCount: number;
  totalFilesCount: number;
  onStageAll: () => void | Promise<void>;
  onUnstageAll: () => void | Promise<void>;
  gitWriteError: string | null;
  onDismissWriteError: () => void;
}

export const DiffsCommitBar: React.FC<DiffsCommitBarProps> = ({
  commitDraft,
  setCommitDraft,
  gitBusy,
  canCommit,
  hasNoStaged,
  onCommitSubmit,
  onCommitKeyDown,
  unstagedCount,
  stagedCount,
  totalFilesCount,
  onStageAll,
  onUnstageAll,
  gitWriteError,
  onDismissWriteError,
}) => {
  const { t } = useMessages(filesDiffsMessages);
  const busyLabel = gitBusy ? (GIT_BUSY_KEYS[gitBusy] ? t(GIT_BUSY_KEYS[gitBusy]) : gitBusy) : null;
  const changedFilesLabel =
    totalFilesCount === 1
      ? t('changedFilesOne')
      : t('changedFilesMany', { count: totalFilesCount });

  return (
    <section className="diffs-commit-bar" aria-label={t('gitCommitAria')}>
      <div className="diffs-commit-input-row">
        <textarea
          className="diffs-commit-textarea"
          placeholder={t('commitMessagePlaceholder')}
          value={commitDraft}
          disabled={gitBusy !== null}
          onChange={(e) => setCommitDraft(e.target.value)}
          onKeyDown={onCommitKeyDown}
          rows={2}
          aria-label={t('commitMessageAria')}
        />
        <button
          type="button"
          className="primary-button diffs-commit-btn"
          disabled={!canCommit}
          onClick={onCommitSubmit}
          title={
            hasNoStaged
              ? t('commitAllStagedTitle')
              : t('commitStagedChangesTitle')
          }
        >
          <CheckIcon size={12} />
          <span>{hasNoStaged ? t('commitAllAction') : t('commitAction')}</span>
        </button>
      </div>

      <div className="diffs-commit-subbar">
        <div className="diffs-staging-actions">
          <button
            type="button"
            className="diffs-text-btn"
            disabled={gitBusy !== null || unstagedCount === 0}
            onClick={() => void onStageAll()}
          >
            {t('stageAll')}
          </button>
          <span style={{ opacity: 0.3 }}>•</span>
          <button
            type="button"
            className="diffs-text-btn"
            disabled={gitBusy !== null || stagedCount === 0}
            onClick={() => void onUnstageAll()}
          >
            {t('unstageAll')}
          </button>
        </div>

        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          {busyLabel && (
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '5px', color: 'var(--accent, #818cf8)' }}>
              <SpinnerIcon size={12} />
              <span>{busyLabel}</span>
            </span>
          )}
          <span>
            {changedFilesLabel}
          </span>
        </div>
      </div>

      {/* Write Error Banner */}
      {gitWriteError && (
        <div
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            padding: '6px 10px',
            borderRadius: 'var(--vl-radius-xs, 4px)',
            background: 'var(--danger-fill, rgba(244, 63, 94, 0.15))',
            border: '1px solid color-mix(in srgb, var(--status-failed) 30%, transparent)',
            color: 'var(--danger-ink, var(--status-failed))',
            fontSize: '11px',
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
            <AlertCircleIcon size={13} />
            <span>{gitWriteError}</span>
          </div>
          <button
            type="button"
            className="diffs-text-btn"
            onClick={onDismissWriteError}
            aria-label={t('dismissErrorAria')}
          >
            <CloseIcon size={10} />
          </button>
        </div>
      )}
    </section>
  );
};
