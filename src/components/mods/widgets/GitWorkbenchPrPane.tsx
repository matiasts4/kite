import React, { useMemo } from 'react';
import {
  CheckCircle2,
  Clock,
  ExternalLink,
  GitPullRequest,
  RefreshCw,
  X,
} from 'lucide-react';
import type {
  GitCommitDetailDto,
  GitPrCheckDto,
  GitPrSummaryDto,
} from '../../../lib/ipc/gitWorkbench';
import { InstrumentEmpty } from '../kit/InstrumentPrimitives';
import { ProportionalDiffBar } from './GitWorkbenchCompactViews';

export {
  GitWorkbenchCompactView,
  GitWorkbenchPopoverView,
  formatCompactRelativeTime,
} from './GitWorkbenchCompactViews';
export type {
  GitWorkbenchCompactProps,
  GitWorkbenchPopoverProps,
} from './GitWorkbenchCompactViews';

export interface GitWorkbenchPrPaneProps {
  prSummary: GitPrSummaryDto | null;
  prLoading: boolean;
  prError: string | null;
  branch: string;
  onRefreshPr: () => void;
  onSendUnresolvedComments: (unresolvedCount: number) => void;
  onFixFailingChecks: (checks: GitPrCheckDto[]) => void;
  onOpenFileInDiffs: (filePath: string) => void;
  onOpenExternalUrl: (url: string) => void;
}

export function classifyPrCheck(check: GitPrCheckDto): 'pass' | 'fail' | 'pending' {
  const conclusion = (check.conclusion ?? '').toLowerCase();
  const status = (check.status ?? '').toLowerCase();
  if (
    conclusion === 'failure' ||
    conclusion === 'failed' ||
    conclusion === 'timed_out' ||
    conclusion === 'cancelled' ||
    conclusion === 'action_required' ||
    conclusion === 'error'
  ) {
    return 'fail';
  }
  if (
    conclusion === 'success' ||
    conclusion === 'passed' ||
    conclusion === 'neutral' ||
    conclusion === 'skipped'
  ) {
    return 'pass';
  }
  if (status === 'completed' && !conclusion) {
    return 'pass';
  }
  return 'pending';
}

function getPrStateTone(state?: string | null): 'ok' | 'accent' | 'warn' | 'danger' | 'neutral' {
  const normalized = (state ?? '').toLowerCase();
  if (normalized === 'open') return 'ok';
  if (normalized === 'merged') return 'accent';
  if (normalized === 'draft') return 'warn';
  if (normalized === 'closed') return 'danger';
  return 'neutral';
}

function formatPrStateLabel(state?: string | null): string {
  if (!state) return '';
  const lower = state.toLowerCase();
  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

export const GitWorkbenchPrPane: React.FC<GitWorkbenchPrPaneProps> = ({
  prSummary,
  prLoading,
  prError,
  branch,
  onRefreshPr,
  onSendUnresolvedComments,
  onFixFailingChecks,
  onOpenFileInDiffs,
  onOpenExternalUrl,
}) => {
  const failingChecks = useMemo(
    () => (prSummary?.checks ?? []).filter((c) => classifyPrCheck(c) === 'fail'),
    [prSummary]
  );

  const passingCount = useMemo(
    () => (prSummary?.checks ?? []).filter((c) => classifyPrCheck(c) === 'pass').length,
    [prSummary]
  );

  const firstFailingIndex = useMemo(
    () => (prSummary?.checks ?? []).findIndex((c) => classifyPrCheck(c) === 'fail'),
    [prSummary]
  );

  const maxChangedLines = useMemo(() => {
    if (!prSummary) return 1;
    let max = 1;
    for (const file of prSummary.files) {
      max = Math.max(max, file.additions + file.deletions);
    }
    return max;
  }, [prSummary]);

  if (prLoading && !prSummary) {
    return (
      <InstrumentEmpty
        icon={<GitPullRequest size={16} />}
        title="Loading pull request..."
        hint={`Checking PR metadata for branch ${branch}.`}
      />
    );
  }

  if (!prSummary || !prSummary.available) {
    return (
      <InstrumentEmpty
        icon={<GitPullRequest size={16} />}
        title="No pull request available"
        hint={
          prError ||
          prSummary?.unavailableReason ||
          `No open pull request detected for branch ${branch}, or GitHub CLI is offline.`
        }
        action={
          <button
            type="button"
            className="gw-btn"
            onClick={onRefreshPr}
            disabled={prLoading}
            data-testid="gw-pr-retry-btn"
          >
            <RefreshCw size={12} aria-hidden="true" />
            <span>Retry</span>
          </button>
        }
      />
    );
  }

  const stateTone = getPrStateTone(prSummary.state);
  const unresolvedCount = prSummary.unresolvedThreadCount;
  const resolvedCount = Math.max(0, prSummary.reviewThreadCount - unresolvedCount);
  const hasReviewActivity = unresolvedCount > 0 || prSummary.reviewThreadCount > 0 || prSummary.commentCount > 0;

  return (
    <div className="gw-pr-board" data-testid="gw-pr-board">
      <section className="gw-pr-hero">
        <div className="gw-pr-hero__top">
          <h3 className="gw-pr-hero__title">{prSummary.title || 'Untitled Pull Request'}</h3>
          <div className="gw-pr-hero__badges">
            {prSummary.state ? (
              <span className="gw-state-pill" data-tone={stateTone}>
                {formatPrStateLabel(prSummary.state)}
              </span>
            ) : null}
            {prSummary.url ? (
              <button
                type="button"
                className="gw-btn gw-btn--icon gw-btn--borderless"
                aria-label="Open pull request in browser"
                title="Open pull request in browser"
                onClick={() => onOpenExternalUrl(prSummary.url!)}
              >
                <ExternalLink size={12} aria-hidden="true" />
              </button>
            ) : null}
          </div>
        </div>
        {prSummary.headRefName || prSummary.baseRefName ? (
          <div className="gw-mono gw-pr-hero__flow">
            <span>{prSummary.headRefName || branch}</span>
            <span aria-hidden="true">→</span>
            <span>{prSummary.baseRefName || 'main'}</span>
          </div>
        ) : null}
        <div className="gw-pr-hero__meta">
          {prSummary.authorLogin ? <span>{prSummary.authorLogin}</span> : null}
          {prSummary.authorLogin && prSummary.number != null ? (
            <span aria-hidden="true">·</span>
          ) : null}
          {prSummary.number != null ? <span>PR #{prSummary.number}</span> : null}
        </div>
      </section>

      <section className="gw-board-section" aria-label="CI Checks">
        <div className="gw-board-section__head">
          <span className="gw-board-section__title">
            CI Checks · {passingCount}/{prSummary.checks.length} passing
          </span>
        </div>
        {prSummary.checks.length === 0 ? (
          <p className="gw-board-empty">No CI checks reported.</p>
        ) : (
          <div className="gw-board-list">
            {prSummary.checks.map((check, idx) => {
              const verdict = classifyPrCheck(check);
              const isPrimaryFail = idx === firstFailingIndex && failingChecks.length > 0;
              return (
                <div
                  key={check.name}
                  className="gw-check-row"
                  data-verdict={verdict}
                >
                  <span className={`gw-check-row__icon gw-check-row__icon--${verdict}`} aria-hidden="true">
                    {verdict === 'pass' ? (
                      <CheckCircle2 size={13} strokeWidth={1.9} />
                    ) : verdict === 'fail' ? (
                      <X size={13} strokeWidth={2.2} />
                    ) : (
                      <Clock size={13} strokeWidth={1.9} />
                    )}
                  </span>
                  <span className="gw-check-row__name" title={check.name}>
                    {check.name}
                  </span>
                  <span className="gw-mono gw-check-row__status">
                    {check.conclusion || check.status}
                  </span>
                  {isPrimaryFail ? (
                    <button
                      type="button"
                      className="gw-btn gw-btn--primary"
                      data-testid="gw-fix-ci-btn"
                      onClick={() => onFixFailingChecks(failingChecks)}
                    >
                      Fix with agent
                    </button>
                  ) : null}
                  {check.detailsUrl ? (
                    <button
                      type="button"
                      className="gw-btn gw-btn--icon gw-btn--borderless"
                      aria-label={`Open details for ${check.name}`}
                      onClick={() => onOpenExternalUrl(check.detailsUrl!)}
                    >
                      <ExternalLink size={11} aria-hidden="true" />
                    </button>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </section>

      {hasReviewActivity ? (
        <section className="gw-board-section" aria-label="Unresolved review">
          <div className="gw-board-section__head">
            <span className="gw-board-section__title">
              Unresolved review · {unresolvedCount}
            </span>
          </div>
          {unresolvedCount > 0 ? (
            <div className="gw-review-card">
              <div className="gw-review-card__copy">
                <p className="gw-review-card__primary">
                  {unresolvedCount} unresolved review {unresolvedCount === 1 ? 'thread' : 'threads'} awaiting action
                </p>
                <p className="gw-review-card__meta">
                  {resolvedCount} resolved · {prSummary.commentCount} conversation {prSummary.commentCount === 1 ? 'comment' : 'comments'}
                </p>
              </div>
              <button
                type="button"
                className="gw-btn"
                data-testid="gw-send-unresolved-btn"
                onClick={() => onSendUnresolvedComments(unresolvedCount)}
              >
                Address in thread
              </button>
            </div>
          ) : (
            <p className="gw-board-empty">
              All review threads resolved · {prSummary.commentCount} conversation {prSummary.commentCount === 1 ? 'comment' : 'comments'}.
            </p>
          )}
        </section>
      ) : null}

      <section className="gw-board-section" aria-label="Changed files">
        <div className="gw-board-section__head">
          <span className="gw-board-section__title">
            Changed files · {prSummary.files.length}
          </span>
        </div>
        {prSummary.files.length === 0 ? (
          <p className="gw-board-empty">No changed files.</p>
        ) : (
          <div className="gw-board-list">
            {prSummary.files.map((file) => (
              <button
                key={file.path}
                type="button"
                className="gw-file-row"
                onClick={() => onOpenFileInDiffs(file.path)}
              >
                <span className="gw-mono gw-file-row__path" title={file.path}>
                  {file.path}
                </span>
                <span className="gw-diff-stats">
                  <span className="gw-diff-add">+{file.additions}</span>
                  <span className="gw-diff-del">-{file.deletions}</span>
                  <ProportionalDiffBar
                    additions={file.additions}
                    deletions={file.deletions}
                    maxChanged={maxChangedLines}
                  />
                </span>
              </button>
            ))}
          </div>
        )}
      </section>
    </div>
  );
};

export interface GitCommitDetailPaneProps {
  selectedHash: string;
  fallbackShortHash?: string;
  fallbackSubject?: string;
  fallbackRelativeTime?: string;
  detail: GitCommitDetailDto | null;
  loading: boolean;
  error: string | null;
  onClose: () => void;
  onRequestAction: (action: 'checkout' | 'merge' | 'rebase') => void;
  onAskAgent?: (detail: GitCommitDetailDto) => void;
  onPublishPatchToDiffs: (payload: {
    title: string;
    commitHash?: string;
    filePath?: string;
    patch: string;
  }) => void;
}

export const GitCommitDetailPane: React.FC<GitCommitDetailPaneProps> = ({
  selectedHash,
  fallbackShortHash,
  fallbackSubject,
  fallbackRelativeTime,
  detail,
  loading,
  error,
  onClose,
  onRequestAction,
  onAskAgent,
  onPublishPatchToDiffs,
}) => {
  const maxChangedLines = useMemo(() => {
    if (!detail) return 1;
    let max = 1;
    for (const file of detail.files) {
      max = Math.max(max, file.additions + file.deletions);
    }
    return max;
  }, [detail]);

  const parentsSummary = detail?.parents.length
    ? `parents ${detail.parents.map((p) => p.slice(0, 7)).join(', ')}`
    : '';
  const displayRelTime = detail?.relativeTime || fallbackRelativeTime || detail?.authoredIso || '';

  return (
    <aside className="gw-detail-pane" data-testid="gw-commit-detail-pane">
      <div className="gw-detail-pane__head">
        <div className="gw-detail-pane__titles">
          <span className="gw-mono gw-detail-pane__sha">
            {detail?.shortHash || fallbackShortHash || selectedHash.slice(0, 7)}
          </span>
          <h3 className="gw-detail-pane__subject" title={detail?.subject || fallbackSubject}>
            {detail?.subject || fallbackSubject || 'Commit details'}
          </h3>
        </div>
        <div className="gw-detail-pane__actions">
          <button
            type="button"
            className="gw-btn"
            data-testid="gw-action-checkout"
            onClick={() => onRequestAction('checkout')}
          >
            Checkout
          </button>
          <button
            type="button"
            className="gw-btn"
            data-testid="gw-action-merge"
            onClick={() => onRequestAction('merge')}
          >
            Merge
          </button>
          <button
            type="button"
            className="gw-btn"
            data-testid="gw-action-rebase"
            onClick={() => onRequestAction('rebase')}
          >
            Rebase
          </button>
          <button
            type="button"
            className="gw-btn gw-btn--icon gw-btn--borderless"
            aria-label="Close commit inspector"
            onClick={onClose}
          >
            <X size={12} aria-hidden="true" />
          </button>
        </div>
      </div>

      {loading ? (
        <p className="gw-muted-note">Loading commit details...</p>
      ) : error ? (
        <p className="gw-error-note">{error}</p>
      ) : detail ? (
        <>
          <div className="gw-detail-pane__body">
            <div className="gw-detail-meta">
              <span>{detail.authorName}</span>
              {displayRelTime ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span>{displayRelTime}</span>
                </>
              ) : null}
              {parentsSummary ? (
                <>
                  <span aria-hidden="true">·</span>
                  <span className="gw-mono">{parentsSummary}</span>
                </>
              ) : null}
            </div>
            {detail.body ? <pre className="gw-detail-message">{detail.body}</pre> : null}
            <div className="gw-detail-files" data-testid="gw-commit-detail-files">
              {detail.files.map((file) => {
                const fileStatus = file.isBinary
                  ? 'binary'
                  : file.additions > 0 && file.deletions === 0
                    ? 'added'
                    : file.deletions > 0 && file.additions === 0
                      ? 'deleted'
                      : 'modified';
                const statusChar = fileStatus === 'binary' ? 'B' : fileStatus.slice(0, 1).toUpperCase();
                return (
                  <button
                    key={file.path}
                    type="button"
                    className="gw-file-row"
                    onClick={() =>
                      onPublishPatchToDiffs({
                        title: `${detail.shortHash}: ${file.path}`,
                        commitHash: detail.hash,
                        filePath: file.path,
                        patch: detail.patch,
                      })
                    }
                  >
                    <span className="gw-mono gw-file-status" data-status={fileStatus}>
                      {statusChar}
                    </span>
                    <span className="gw-mono gw-file-row__path" title={file.path}>
                      {file.path}
                    </span>
                    <span className="gw-diff-stats">
                      <span className="gw-diff-add">+{file.additions}</span>
                      <span className="gw-diff-del">-{file.deletions}</span>
                      {!file.isBinary ? (
                        <ProportionalDiffBar
                          additions={file.additions}
                          deletions={file.deletions}
                          maxChanged={maxChangedLines}
                        />
                      ) : null}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          <div className="gw-detail-pane__footer">
            <button
              type="button"
              className="gw-btn gw-btn--primary"
              data-testid="gw-open-in-diffs-btn"
              onClick={() =>
                onPublishPatchToDiffs({
                  title: `${detail.shortHash}: ${detail.subject}`,
                  commitHash: detail.hash,
                  filePath: detail.files[0]?.path,
                  patch: detail.patch,
                })
              }
            >
              Open in Diffs
            </button>
            {onAskAgent ? (
              <button
                type="button"
                className="gw-btn"
                data-testid="gw-commit-ask-agent-btn"
                onClick={() => onAskAgent(detail)}
              >
                Explain commit
              </button>
            ) : null}
          </div>
        </>
      ) : null}
    </aside>
  );
};
