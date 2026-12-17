import React, { useMemo } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Clock,
  ExternalLink,
  FileDiff,
  GitBranch,
  GitPullRequest,
  MessageSquare,
  RefreshCw,
  Send,
  Wrench,
  X,
} from 'lucide-react';
import type {
  GitCommitDetailDto,
  GitPrCheckDto,
  GitPrSummaryDto,
} from '../../../lib/ipc/gitWorkbench';
import type { GitCommitNode } from '../../../lib/ipc/workspaceMods';
import {
  InstrumentEmpty,
  InstrumentRow,
  InstrumentSection,
} from '../kit/InstrumentPrimitives';

export type GitWorkbenchPrTab = 'pr-overview' | 'pr-comments' | 'pr-checks' | 'pr-files';

export interface GitWorkbenchPrPaneProps {
  activeTab: GitWorkbenchPrTab;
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

export const GitWorkbenchPrPane: React.FC<GitWorkbenchPrPaneProps> = ({
  activeTab,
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

  if (activeTab === 'pr-overview') {
    const stateTone = getPrStateTone(prSummary.state);
    return (
      <div className="gw-pr-pane" data-testid="gw-pr-overview">
        <InstrumentSection
          title={`PR #${prSummary.number ?? '—'}`}
          actions={
            prSummary.url ? (
              <button
                type="button"
                className="gw-btn"
                onClick={() => onOpenExternalUrl(prSummary.url!)}
              >
                <ExternalLink size={11} aria-hidden="true" />
                <span>Open PR</span>
              </button>
            ) : null
          }
        >
          <div className="gw-pr-hero">
            <div className="gw-pr-hero__top">
              <h4 className="gw-pr-hero__title">{prSummary.title || 'Untitled Pull Request'}</h4>
              {prSummary.state ? (
                <span className="gw-state-pill" data-tone={stateTone}>
                  {prSummary.state}
                </span>
              ) : null}
            </div>
            <div className="gw-pr-hero__meta">
              {prSummary.baseRefName || prSummary.headRefName ? (
                <span className="gw-branch-flow">
                  <span className="gw-mono">{prSummary.baseRefName || 'main'}</span>
                  <span aria-hidden="true">&larr;</span>
                  <span className="gw-mono">{prSummary.headRefName || branch}</span>
                </span>
              ) : null}
              {prSummary.authorLogin ? (
                <span className="gw-pr-author">by {prSummary.authorLogin}</span>
              ) : null}
            </div>
          </div>
          {prSummary.body ? (
            <div className="gw-pr-body">{prSummary.body}</div>
          ) : (
            <p className="gw-muted-note">No pull request description provided.</p>
          )}
        </InstrumentSection>
      </div>
    );
  }

  if (activeTab === 'pr-comments') {
    const unresolvedCount = prSummary.unresolvedThreadCount;
    const resolvedCount = Math.max(0, prSummary.reviewThreadCount - unresolvedCount);
    const totalActivity = prSummary.commentCount + prSummary.reviewThreadCount;
    return (
      <div className="gw-pr-pane" data-testid="gw-pr-comments">
        <InstrumentSection
          title={`Review comments (${unresolvedCount} unresolved · ${resolvedCount} resolved)`}
          actions={
            <button
              type="button"
              className="gw-btn gw-btn--accent"
              disabled={unresolvedCount === 0}
              onClick={() => onSendUnresolvedComments(unresolvedCount)}
              data-testid="gw-send-unresolved-btn"
            >
              <Send size={11} aria-hidden="true" />
              <span>
                Send {unresolvedCount} unresolved to agent
              </span>
            </button>
          }
        >
          {totalActivity === 0 ? (
            <InstrumentEmpty
              icon={<MessageSquare size={16} />}
              title="No review comments"
              hint="Review feedback for this pull request will appear here."
            />
          ) : (
            <div className="gw-comment-list">
              <InstrumentRow
                tone={unresolvedCount > 0 ? 'warn' : 'ok'}
                leading={<MessageSquare size={13} aria-hidden="true" />}
                primary="Unresolved review threads"
                secondary={
                  unresolvedCount > 0
                    ? 'Pending author action before merge'
                    : 'All review threads resolved'
                }
                trailing={
                  <span className="gw-state-pill" data-tone={unresolvedCount > 0 ? 'warn' : 'ok'}>
                    {unresolvedCount}
                  </span>
                }
              />
              <InstrumentRow
                tone="neutral"
                leading={<CheckCircle2 size={13} aria-hidden="true" />}
                primary="Resolved review threads"
                trailing={<span className="gw-state-pill">{resolvedCount}</span>}
              />
              <InstrumentRow
                tone="neutral"
                leading={<MessageSquare size={13} aria-hidden="true" />}
                primary="PR conversation comments"
                trailing={<span className="gw-state-pill">{prSummary.commentCount}</span>}
              />
            </div>
          )}
        </InstrumentSection>
      </div>
    );
  }

  if (activeTab === 'pr-checks') {
    return (
      <div className="gw-pr-pane" data-testid="gw-pr-checks">
        <InstrumentSection
          title={`CI Checks (${prSummary.checks.length})`}
          actions={
            failingChecks.length > 0 ? (
              <button
                type="button"
                className="gw-btn gw-btn--danger"
                onClick={() => onFixFailingChecks(failingChecks)}
                data-testid="gw-fix-ci-btn"
              >
                <Wrench size={11} aria-hidden="true" />
                <span>Fix failing CI with agent</span>
              </button>
            ) : null
          }
        >
          {prSummary.checks.length === 0 ? (
            <InstrumentEmpty
              icon={<CheckCircle2 size={16} />}
              title="No CI checks reported"
              hint="Status checks for this pull request will appear once triggered."
            />
          ) : (
            prSummary.checks.map((check) => {
              const verdict = classifyPrCheck(check);
              const tone = verdict === 'pass' ? 'ok' : verdict === 'fail' ? 'danger' : 'warn';
              const icon =
                verdict === 'pass' ? (
                  <CheckCircle2 size={13} aria-hidden="true" />
                ) : verdict === 'fail' ? (
                  <AlertCircle size={13} aria-hidden="true" />
                ) : (
                  <Clock size={13} aria-hidden="true" />
                );
              return (
                <InstrumentRow
                  key={check.name}
                  tone={tone}
                  leading={icon}
                  primary={check.name}
                  secondary={check.status}
                  trailing={
                    <span className="gw-state-pill" data-tone={tone}>
                      {check.conclusion || check.status}
                    </span>
                  }
                  actions={
                    check.detailsUrl ? (
                      <button
                        type="button"
                        className="gw-btn gw-btn--icon"
                        aria-label={`Open details for ${check.name}`}
                        onClick={() => onOpenExternalUrl(check.detailsUrl!)}
                      >
                        <ExternalLink size={11} aria-hidden="true" />
                      </button>
                    ) : null
                  }
                />
              );
            })
          )}
        </InstrumentSection>
      </div>
    );
  }

  // pr-files
  return (
    <div className="gw-pr-pane" data-testid="gw-pr-files">
      <InstrumentSection title={`Changed files (${prSummary.files.length})`}>
        {prSummary.files.length === 0 ? (
          <InstrumentEmpty
            icon={<FileDiff size={16} />}
            title="No changed files"
            hint="Files modified in this pull request will appear here."
          />
        ) : (
          prSummary.files.map((file) => (
            <InstrumentRow
              key={file.path}
              leading={<FileDiff size={13} aria-hidden="true" />}
              primary={<span className="gw-mono">{file.path}</span>}
              trailing={
                <span className="gw-diff-stats">
                  <span className="gw-diff-add">+{file.additions}</span>
                  <span className="gw-diff-del">-{file.deletions}</span>
                </span>
              }
              onClick={() => onOpenFileInDiffs(file.path)}
              actions={
                <button
                  type="button"
                  className="gw-btn"
                  onClick={(e) => {
                    e.stopPropagation();
                    onOpenFileInDiffs(file.path);
                  }}
                >
                  <span>DiffsView</span>
                </button>
              }
            />
          ))
        )}
      </InstrumentSection>
    </div>
  );
};

export interface GitCommitDetailPaneProps {
  selectedHash: string;
  fallbackShortHash?: string;
  fallbackSubject?: string;
  detail: GitCommitDetailDto | null;
  loading: boolean;
  error: string | null;
  onClose: () => void;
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
  detail,
  loading,
  error,
  onClose,
  onPublishPatchToDiffs,
}) => (
  <aside className="gw-detail-pane" data-testid="gw-commit-detail-pane">
    <div className="gw-detail-pane__head">
      <div className="gw-detail-pane__titles">
        <span className="gw-hash-pill">
          {detail?.shortHash || fallbackShortHash || selectedHash.slice(0, 7)}
        </span>
        <h3 className="gw-detail-pane__subject">
          {detail?.subject || fallbackSubject || 'Commit details'}
        </h3>
      </div>
      <div className="gw-detail-pane__actions">
        {detail ? (
          <button
            type="button"
            className="gw-btn gw-btn--accent"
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
            <FileDiff size={11} aria-hidden="true" />
            <span>Open in DiffsView</span>
          </button>
        ) : null}
        <button
          type="button"
          className="gw-btn gw-btn--icon"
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
      <div className="gw-detail-pane__body">
        <div className="gw-detail-meta">
          <span>{detail.authorName}</span>
          <span aria-hidden="true">·</span>
          <span className="gw-mono">{detail.authoredIso}</span>
        </div>
        {detail.body ? <pre className="gw-detail-message">{detail.body}</pre> : null}
        <div className="gw-detail-files" data-testid="gw-commit-detail-files">
          <span className="gw-detail-files__title">Changed files ({detail.files.length})</span>
          {detail.files.map((file) => {
            const fileStatus = file.isBinary
              ? 'binary'
              : file.additions > 0 && file.deletions === 0
                ? 'added'
                : file.deletions > 0 && file.additions === 0
                  ? 'deleted'
                  : 'modified';
            return (
              <InstrumentRow
                key={file.path}
                leading={
                  <span className="gw-file-status" data-status={fileStatus}>
                    {fileStatus.slice(0, 1).toUpperCase()}
                  </span>
                }
                primary={<span className="gw-mono">{file.path}</span>}
                trailing={
                  <span className="gw-diff-stats">
                    <span className="gw-diff-add">+{file.additions}</span>
                    <span className="gw-diff-del">-{file.deletions}</span>
                  </span>
                }
                onClick={() =>
                  onPublishPatchToDiffs({
                    title: `${detail.shortHash}: ${file.path}`,
                    commitHash: detail.hash,
                    filePath: file.path,
                    patch: detail.patch,
                  })
                }
              />
            );
          })}
        </div>
      </div>
    ) : null}
  </aside>
);

export interface GitWorkbenchCompactProps {
  mode: 'status-bar' | 'sidebar';
  branch: string;
  ahead: number;
  behind: number;
  dirtyCount: number;
  prNumber?: number | null;
  prAvailable: boolean;
  failingCheckCount: number;
  commits: ReadonlyArray<GitCommitNode>;
  onOpenDock: () => void;
}

export const GitWorkbenchCompactView: React.FC<GitWorkbenchCompactProps> = ({
  mode,
  branch,
  ahead,
  behind,
  dirtyCount,
  prNumber,
  prAvailable,
  failingCheckCount,
  commits,
  onOpenDock,
}) => {
  if (mode === 'status-bar') {
    return (
      <button
        type="button"
        className="gw-status-chip"
        data-testid="git-workbench-statusbar"
        onClick={onOpenDock}
        title={`Git Workbench · ${branch}`}
      >
        <GitBranch size={11} aria-hidden="true" />
        <span>{branch}</span>
        {(ahead > 0 || behind > 0) && (
          <span className="gw-status-chip__sync">
            {ahead > 0 ? `↑${ahead}` : ''}
            {behind > 0 ? `↓${behind}` : ''}
          </span>
        )}
        {dirtyCount > 0 && <span className="gw-status-chip__dirty">{dirtyCount}M</span>}
        {prAvailable && prNumber != null && (
          <span
            className={`gw-status-chip__pr${failingCheckCount > 0 ? ' gw-status-chip__pr--fail' : ''}`}
          >
            #{prNumber}
          </span>
        )}
      </button>
    );
  }

  return (
    <div className="gw-sidebar-card" data-testid="git-workbench-sidebar">
      <div className="gw-sidebar-card__head">
        <span className="gw-sidebar-card__branch">
          <GitBranch size={12} aria-hidden="true" />
          <span className="gw-mono">{branch}</span>
        </span>
        <button type="button" className="gw-link-btn" onClick={onOpenDock}>
          Workbench
        </button>
      </div>
      <div className="gw-sidebar-card__meta">
        <span>↑{ahead} ↓{behind}</span>
        <span aria-hidden="true">·</span>
        <span>{dirtyCount > 0 ? `${dirtyCount} dirty` : 'clean'}</span>
        {prAvailable && prNumber != null ? (
          <>
            <span aria-hidden="true">·</span>
            <span>PR #{prNumber}</span>
          </>
        ) : null}
      </div>
      {commits.length > 0 && (
        <div className="gw-sidebar-commits">
          {commits.slice(0, 3).map((commit) => (
            <div key={commit.hash} className="gw-sidebar-commit-row">
              <span className="gw-sidebar-dot" aria-hidden="true" />
              <span className="gw-sidebar-subject" title={commit.subject}>
                {commit.subject}
              </span>
              <span className="gw-mono gw-sidebar-hash">{commit.shortHash}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
