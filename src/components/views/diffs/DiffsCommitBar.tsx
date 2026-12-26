import React, { useEffect, useState } from 'react';
import {
  CheckIcon,
  AlertCircleIcon,
  CloseIcon,
  ChevronDownIcon,
} from '../files/FileIcons';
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
  /** Controlled draft value (optional; omit setCommitDraft for isolated local typing state). */
  commitDraft?: string;
  setCommitDraft?: (val: string) => void;
  /** Seed value when managing local draft state to avoid parent re-renders on every keystroke. */
  initialCommitDraft?: string;
  /** When true, collapses textarea into a compact 32px review-first trigger bar when draft is empty. */
  collapsible?: boolean;
  gitBusy: string | null;
  canCommit?: boolean;
  hasNoStaged: boolean;
  onCommitSubmit?: () => void;
  onCommit?: (message: string, stageAll: boolean) => void | Promise<void>;
  onCommitKeyDown?: (e: React.KeyboardEvent<HTMLTextAreaElement>) => void;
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
  initialCommitDraft = '',
  collapsible = false,
  gitBusy,
  canCommit: controlledCanCommit,
  hasNoStaged,
  onCommitSubmit,
  onCommit,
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
  const isControlled = typeof setCommitDraft === 'function';
  const [localDraft, setLocalDraft] = useState<string>(() => commitDraft ?? initialCommitDraft);
  const activeDraft = isControlled ? (commitDraft ?? '') : localDraft;
  const [drawerOpen, setDrawerOpen] = useState<boolean>(
    () => !collapsible || Boolean(gitWriteError || activeDraft.trim().length > 0)
  );

  useEffect(() => {
    if (!collapsible) {
      setDrawerOpen(true);
      return;
    }
    if (gitWriteError || activeDraft.trim().length > 0) {
      setDrawerOpen(true);
    }
  }, [collapsible, gitWriteError, activeDraft]);

  const handleDraftChange = (nextValue: string) => {
    if (isControlled) {
      setCommitDraft(nextValue);
    } else {
      setLocalDraft(nextValue);
    }
  };

  const canCommit =
    controlledCanCommit !== undefined
      ? controlledCanCommit
      : Boolean(gitBusy === null && activeDraft.trim().length > 0 && totalFilesCount > 0);

  const triggerCommit = () => {
    if (!canCommit) return;
    if (onCommitSubmit) {
      onCommitSubmit();
      return;
    }
    if (onCommit) {
      const msg = activeDraft.trim();
      void Promise.resolve(onCommit(msg, hasNoStaged)).then(() => {
        if (!isControlled) setLocalDraft('');
      });
    }
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    if (onCommitKeyDown) {
      onCommitKeyDown(e);
      return;
    }
    if (e.key === 'Enter' && (e.ctrlKey || e.metaKey)) {
      e.preventDefault();
      triggerCommit();
    }
  };

  const busyLabel = gitBusy ? (GIT_BUSY_KEYS[gitBusy] ? t(GIT_BUSY_KEYS[gitBusy]) : gitBusy) : null;
  const changedFilesLabel =
    totalFilesCount === 1
      ? t('changedFilesOne')
      : t('changedFilesMany', { count: totalFilesCount });

  return (
    <section
      className={`diffs-commit-bar${collapsible && !drawerOpen ? ' diffs-commit-bar--collapsed' : ''}`}
      aria-label={t('gitCommitAria')}
    >
      {collapsible && (
        <div className="diffs-commit-strip">
          <button
            type="button"
            className="diffs-commit-toggle"
            data-testid="diffs-commit-drawer-toggle"
            aria-expanded={drawerOpen}
            aria-label={t('toggleCommitDrawerAria')}
            onClick={() => setDrawerOpen((prev) => !prev)}
          >
            <span className={`diffs-commit-toggle-chevron${drawerOpen ? '' : ' collapsed'}`}>
              <ChevronDownIcon size={11} />
            </span>
            <span className="diffs-commit-toggle-label">
              {hasNoStaged ? t('commitAllAction') : t('commitAction')}
            </span>
            <span className="diffs-commit-count-pill">{changedFilesLabel}</span>
          </button>

          <div className="diffs-commit-strip-right">
            {busyLabel && (
              <span className="diffs-commit-busy">
                <SpinnerIcon size={12} />
                <span>{busyLabel}</span>
              </span>
            )}
            <div className="diffs-staging-actions">
              <button
                type="button"
                className="diffs-text-btn"
                disabled={gitBusy !== null || unstagedCount === 0}
                onClick={() => void onStageAll()}
              >
                {t('stageAll')}
              </button>
              <span className="diffs-commit-dot" aria-hidden="true">•</span>
              <button
                type="button"
                className="diffs-text-btn"
                disabled={gitBusy !== null || stagedCount === 0}
                onClick={() => void onUnstageAll()}
              >
                {t('unstageAll')}
              </button>
            </div>
          </div>
        </div>
      )}

      {(!collapsible || drawerOpen) && (
        <>
          <div className="diffs-commit-input-row">
            <textarea
              className="diffs-commit-textarea"
              placeholder={t('commitMessagePlaceholder')}
              value={activeDraft}
              disabled={gitBusy !== null}
              onChange={(e) => handleDraftChange(e.target.value)}
              onKeyDown={handleKeyDown}
              rows={2}
              aria-label={t('commitMessageAria')}
            />
            <button
              type="button"
              className="primary-button diffs-commit-btn"
              disabled={!canCommit}
              onClick={triggerCommit}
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

          {!collapsible && (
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
                <span className="diffs-commit-dot" aria-hidden="true">•</span>
                <button
                  type="button"
                  className="diffs-text-btn"
                  disabled={gitBusy !== null || stagedCount === 0}
                  onClick={() => void onUnstageAll()}
                >
                  {t('unstageAll')}
                </button>
              </div>

              <div className="diffs-commit-meta">
                {busyLabel && (
                  <span className="diffs-commit-busy">
                    <SpinnerIcon size={12} />
                    <span>{busyLabel}</span>
                  </span>
                )}
                <span>{changedFilesLabel}</span>
              </div>
            </div>
          )}
        </>
      )}

      {/* Write Error Banner */}
      {gitWriteError && (
        <div className="diffs-commit-error">
          <div className="diffs-commit-error-msg">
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
