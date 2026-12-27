import React from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  Check,
  GitBranch,
  GitPullRequest,
  ShieldAlert,
} from 'lucide-react';
import type {
  GitPrCheckDto,
  GitPrSummaryDto,
  GitWorkbenchAction,
} from '../../../lib/ipc/gitWorkbench';
import type { GitCommitNode } from '../../../lib/ipc/workspaceMods';
import type {
  GitGraphCommitLayout,
  GitGraphLayoutResult,
  GitRefBadge,
} from './gitGraphLayout';

export const GW_ROW_HEIGHT = 34;
export const GW_LANE_WIDTH = 15;
export const GW_GRAPH_PAD_X = 12;

export const GW_ACTION_LABELS: Record<GitWorkbenchAction, string> = {
  checkout: 'Checkout',
  stash: 'Stash',
  'stash-pop': 'Stash Pop',
  merge: 'Merge',
  rebase: 'Rebase',
};

export interface PendingGitConfirmation {
  action: GitWorkbenchAction;
  targetRef: string;
  message: string;
}

export function resolveWorkspacePath(
  worktrees: ReadonlyArray<{ path: string; isMain?: boolean }>
): string | null {
  const main = worktrees.find((wt) => wt.isMain) ?? worktrees[0];
  if (main?.path) return main.path;
  try {
    const raw = localStorage.getItem('kite.workspaces.v1');
    const selectedId = localStorage.getItem('kite.selectedWorkspaceId');
    if (raw) {
      const list = JSON.parse(raw) as Array<{ id?: string; path?: string }>;
      const match = (selectedId ? list.find((w) => w.id === selectedId) : list[0]) ?? list[0];
      if (match?.path) return match.path;
    }
  } catch {
    return null;
  }
  return null;
}

export function pickDefaultTargetRef(
  selectedCommit: GitCommitNode | null,
  selectedLayout: GitGraphCommitLayout | null,
  currentBranch: string
): string {
  if (selectedLayout) {
    const branchBadge = selectedLayout.refBadges.find(
      (b) => b.kind === 'branch' || b.kind === 'remote' || b.kind === 'tag'
    );
    if (branchBadge) return branchBadge.label;
  }
  if (selectedCommit) return selectedCommit.shortHash;
  return currentBranch;
}

function buildEdgePath(
  fromLane: number,
  fromRow: number,
  toLane: number,
  toRow: number
): string {
  const x1 = GW_GRAPH_PAD_X + fromLane * GW_LANE_WIDTH;
  const y1 = fromRow * GW_ROW_HEIGHT + GW_ROW_HEIGHT / 2;
  const x2 = GW_GRAPH_PAD_X + toLane * GW_LANE_WIDTH;
  const y2 = toRow * GW_ROW_HEIGHT + GW_ROW_HEIGHT / 2;
  if (fromLane === toLane) return `M ${x1} ${y1} L ${x2} ${y2}`;
  const midY = y1 + (y2 - y1) * 0.5;
  return `M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}`;
}

/**
 * Formats verbose git relative timestamps ("2 minutes ago", "39 seconds ago")
 * into crisp tabular units ("2m", "39s") for dense commit rows.
 */
export function formatCompactRelativeTime(raw?: string | null): string {
  if (!raw) return '';
  const trimmed = raw.trim();
  if (!trimmed) return '';
  if (/^just now$/i.test(trimmed)) return 'now';
  const match = trimmed.match(/^(\d+)\s*(seconds?|secs?|s|minutes?|mins?|m|hours?|hrs?|h|days?|d|weeks?|wks?|w|months?|mos?|years?|yrs?|y)(?:\s+ago)?$/i);
  if (match) {
    const qty = match[1];
    const unit = match[2].toLowerCase();
    if (unit.startsWith('s')) return `${qty}s`;
    if (unit.startsWith('mo')) return `${qty}mo`;
    if (unit.startsWith('m')) return `${qty}m`;
    if (unit.startsWith('h')) return `${qty}h`;
    if (unit.startsWith('d')) return `${qty}d`;
    if (unit.startsWith('w')) return `${qty}w`;
    if (unit.startsWith('y')) return `${qty}y`;
  }
  return trimmed.replace(/\s+ago$/i, '');
}

export interface ProportionalDiffBarProps {
  additions: number;
  deletions: number;
  maxChanged: number;
}

export const ProportionalDiffBar: React.FC<ProportionalDiffBarProps> = ({
  additions,
  deletions,
  maxChanged,
}) => {
  const total = additions + deletions;
  if (total <= 0) return null;
  const denom = Math.max(maxChanged, total, 1);
  const addPct = Math.round((additions / denom) * 100);
  const delPct = Math.round((deletions / denom) * 100);
  return (
    <span className="gw-diff-bar" aria-hidden="true">
      {addPct > 0 ? <span className="gw-diff-bar__add" style={{ width: `${addPct}%` }} /> : null}
      {delPct > 0 ? <span className="gw-diff-bar__del" style={{ width: `${delPct}%` }} /> : null}
    </span>
  );
};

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
  onOpenDiffs?: () => void;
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
  onOpenDiffs,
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
        <GitBranch size={11} aria-hidden="true" strokeWidth={1.6} />
        <span className="gw-status-chip__branch">{branch}</span>
        {(ahead > 0 || behind > 0) ? (
          <span className="gw-status-chip__sync">
            {ahead > 0 ? `↑${ahead}` : ''}
            {behind > 0 ? `↓${behind}` : ''}
          </span>
        ) : null}
        {dirtyCount > 0 ? (
          <span className="gw-status-chip__dirty">*{dirtyCount}</span>
        ) : null}
        {prAvailable && prNumber != null ? (
          <span
            className={`gw-status-chip__pr${failingCheckCount > 0 ? ' gw-status-chip__pr--fail' : ''}`}
          >
            <GitPullRequest size={10} aria-hidden="true" strokeWidth={1.7} />
            <span>#{prNumber}</span>
          </span>
        ) : null}
      </button>
    );
  }

  return (
    <div className="gw-sidebar-card" data-testid="git-workbench-sidebar">
      <div className="gw-sidebar-card__head">
        <span className="gw-mono gw-sidebar-card__branch-name" title={branch}>
          {branch}
        </span>
        <button type="button" className="gw-link-btn" onClick={onOpenDock}>
          Open
        </button>
      </div>

      <div className="gw-sidebar-card__meta">
        <span>↑{ahead} ↓{behind}</span>
        <span aria-hidden="true">·</span>
        <span className={dirtyCount > 0 ? 'gw-sidebar-card__dirty' : undefined}>
          {dirtyCount > 0 ? `${dirtyCount} dirty` : 'clean'}
        </span>
        {prAvailable && prNumber != null ? (
          <>
            <span aria-hidden="true">·</span>
            <span className={failingCheckCount > 0 ? 'gw-sidebar-card__fail' : undefined}>
              PR #{prNumber}
            </span>
          </>
        ) : null}
      </div>

      {dirtyCount > 0 ? (
        <button
          type="button"
          className="gw-sidebar-dirty-btn"
          data-testid="gw-sidebar-review-btn"
          onClick={onOpenDiffs ?? onOpenDock}
        >
          <span className="gw-sidebar-dirty-btn__label">
            {dirtyCount} uncommitted {dirtyCount === 1 ? 'file' : 'files'}
          </span>
          <span className="gw-sidebar-dirty-btn__cta">
            <ArrowRight size={11} aria-hidden="true" />
            <span>Review</span>
          </span>
        </button>
      ) : null}

      {commits.length > 0 ? (
        <div className="gw-sidebar-commits">
          {commits.slice(0, 3).map((commit, idx) => (
            <button
              key={commit.hash}
              type="button"
              className="gw-sidebar-commit-row"
              onClick={onOpenDock}
            >
              <span
                className={`gw-sidebar-rail-dot${idx === 0 ? ' gw-sidebar-rail-dot--head' : ''}`}
                aria-hidden="true"
              />
              <span className="gw-mono gw-sidebar-hash">{commit.shortHash}</span>
              <span className="gw-sidebar-dot-sep" aria-hidden="true">·</span>
              <span className="gw-sidebar-subject" title={commit.subject}>
                {commit.subject}
              </span>
              <span className="gw-mono gw-sidebar-time">
                {formatCompactRelativeTime(commit.relativeTime)}
              </span>
            </button>
          ))}
        </div>
      ) : null}
    </div>
  );
};

export interface GitWorkbenchPopoverProps {
  branch: string;
  ahead: number;
  behind: number;
  dirtyCount: number;
  prSummary: GitPrSummaryDto | null;
  failingChecks: GitPrCheckDto[];
  commits: ReadonlyArray<GitCommitNode>;
  onOpenDock: () => void;
  onOpenDiffs: () => void;
  onRequestStash: () => void;
  onAskAgentWorkingTree: () => void;
  onFixFailingChecks: (checks: GitPrCheckDto[]) => void;
  onSendUnresolvedComments: (count: number) => void;
}

export const GitWorkbenchPopoverView: React.FC<GitWorkbenchPopoverProps> = ({
  branch,
  ahead,
  behind,
  dirtyCount,
  prSummary,
  failingChecks,
  commits,
  onOpenDock,
  onOpenDiffs,
  onRequestStash,
  onAskAgentWorkingTree,
  onFixFailingChecks,
  onSendUnresolvedComments,
}) => {
  const unresolvedCount = prSummary?.unresolvedThreadCount ?? 0;

  return (
    <div className="gw-popover" data-testid="git-workbench-popover">
      <div className="gw-popover__branch-row">
        <span className="gw-mono gw-popover__branch-name" title={branch}>
          {branch}
        </span>
        <span className="gw-mono gw-popover__sync">
          ↑{ahead} ↓{behind}
        </span>
      </div>

      <div className="gw-popover__strip">
        {dirtyCount > 0 ? (
          <>
            <span className="gw-popover__strip-label">
              {dirtyCount} uncommitted {dirtyCount === 1 ? 'file' : 'files'}
            </span>
            <span className="gw-popover__dot-sep" aria-hidden="true">·</span>
            <div className="gw-popover__inline-actions">
              <button type="button" className="gw-popover__text-btn" onClick={onOpenDiffs}>
                Diffs
              </button>
              <span className="gw-popover__dot-sep" aria-hidden="true">·</span>
              <button type="button" className="gw-popover__text-btn" onClick={onRequestStash}>
                Stash
              </button>
              <span className="gw-popover__dot-sep" aria-hidden="true">·</span>
              <button
                type="button"
                className="gw-popover__text-btn gw-popover__text-btn--strong"
                data-testid="gw-popover-ask-agent-btn"
                onClick={onAskAgentWorkingTree}
              >
                Ask
              </button>
            </div>
          </>
        ) : (
          <span className="gw-popover__strip-muted">Working tree clean</span>
        )}
      </div>

      {prSummary?.available && prSummary.number != null ? (
        <div className="gw-popover__strip gw-popover__pr-strip" data-testid="gw-popover-pr-card">
          <span className="gw-popover__pr-id">PR #{prSummary.number}</span>
          {failingChecks.length > 0 ? (
            <>
              <span className="gw-popover__dot-sep" aria-hidden="true">·</span>
              <span className="gw-popover__metric">
                <span className="gw-status-dot gw-status-dot--danger" aria-hidden="true" />
                <span>{failingChecks.length} failing CI</span>
              </span>
            </>
          ) : null}
          {unresolvedCount > 0 ? (
            <>
              <span className="gw-popover__dot-sep" aria-hidden="true">·</span>
              <span className="gw-popover__metric">
                <span className="gw-status-dot gw-status-dot--warn" aria-hidden="true" />
                <span>{unresolvedCount} unresolved</span>
              </span>
            </>
          ) : null}
          {failingChecks.length === 0 && unresolvedCount === 0 && prSummary.checks.length > 0 ? (
            <>
              <span className="gw-popover__dot-sep" aria-hidden="true">·</span>
              <span className="gw-popover__metric">
                <span className="gw-status-dot gw-status-dot--ok" aria-hidden="true" />
                <span>checks passing</span>
              </span>
            </>
          ) : null}
          {failingChecks.length > 0 ? (
            <>
              <span className="gw-popover__dot-sep" aria-hidden="true">·</span>
              <button
                type="button"
                className="gw-popover__text-btn gw-popover__text-btn--strong"
                onClick={() => onFixFailingChecks(failingChecks)}
              >
                Fix CI
              </button>
            </>
          ) : unresolvedCount > 0 ? (
            <>
              <span className="gw-popover__dot-sep" aria-hidden="true">·</span>
              <button
                type="button"
                className="gw-popover__text-btn gw-popover__text-btn--strong"
                onClick={() => onSendUnresolvedComments(unresolvedCount)}
              >
                Address
              </button>
            </>
          ) : null}
        </div>
      ) : null}

      {commits.length > 0 ? (
        <div className="gw-popover__commits">
          {commits.slice(0, 3).map((commit) => (
            <button
              key={commit.hash}
              type="button"
              className="gw-popover__commit-row"
              onClick={onOpenDock}
            >
              <span className="gw-mono gw-popover__commit-meta">{commit.shortHash}</span>
              <span className="gw-popover__dot-sep" aria-hidden="true">·</span>
              <span className="gw-popover__commit-subject" title={commit.subject}>
                {commit.subject}
              </span>
            </button>
          ))}
        </div>
      ) : null}

      <button
        type="button"
        className="gw-popover__footer-btn"
        data-testid="gw-popover-open-workbench-btn"
        onClick={onOpenDock}
      >
        <span>Open full workbench</span>
        <ArrowUpRight size={12} aria-hidden="true" />
      </button>
    </div>
  );
};

export interface GitActionConfirmCardProps {
  pendingConfirm: PendingGitConfirmation;
  branch: string;
  busy: boolean;
  onChange: (next: PendingGitConfirmation) => void;
  onConfirm: () => void;
  onCancel: () => void;
}

export const GitActionConfirmCard: React.FC<GitActionConfirmCardProps> = ({
  pendingConfirm,
  branch,
  busy,
  onChange,
  onConfirm,
  onCancel,
}) => {
  const confirmLabel = GW_ACTION_LABELS[pendingConfirm.action];
  const needsRef = pendingConfirm.action !== 'stash' && pendingConfirm.action !== 'stash-pop';
  return (
    <div
      className="gw-confirm-card"
      role="alertdialog"
      aria-label={`Confirm ${confirmLabel}`}
      data-testid="gw-action-confirm-card"
    >
      <div className="gw-confirm-card__head">
        <ShieldAlert size={13} aria-hidden="true" className="gw-confirm-card__icon" />
        <span className="gw-confirm-card__title">
          Confirm {confirmLabel}
          {needsRef ? ` (${pendingConfirm.targetRef || branch})` : ` on ${branch}`}
        </span>
      </div>
      {needsRef ? (
        <label className="gw-confirm-field">
          <span className="gw-confirm-field__label">Target ref</span>
          <input
            type="text"
            className="gw-input"
            value={pendingConfirm.targetRef}
            onChange={(e) => onChange({ ...pendingConfirm, targetRef: e.target.value })}
            data-testid="gw-action-ref-input"
          />
        </label>
      ) : pendingConfirm.action === 'stash' ? (
        <label className="gw-confirm-field">
          <span className="gw-confirm-field__label">Stash message (optional)</span>
          <input
            type="text"
            className="gw-input"
            placeholder="WIP checkpoint"
            value={pendingConfirm.message}
            onChange={(e) => onChange({ ...pendingConfirm, message: e.target.value })}
            data-testid="gw-action-msg-input"
          />
        </label>
      ) : null}
      <div className="gw-confirm-card__actions">
        <button
          type="button"
          className="gw-btn gw-btn--primary"
          disabled={busy}
          onClick={onConfirm}
          data-testid="gw-action-confirm-btn"
        >
          <Check size={11} aria-hidden="true" />
          <span>Confirm {confirmLabel}</span>
        </button>
        <button
          type="button"
          className="gw-btn"
          disabled={busy}
          onClick={onCancel}
          data-testid="gw-action-cancel-btn"
        >
          <span>Cancel</span>
        </button>
      </div>
    </div>
  );
};

export interface GitGraphCanvasProps {
  showWorkingTree: boolean;
  dirtyCount: number;
  workingTreeStats: { additions: number; deletions: number };
  visibleCommits: ReadonlyArray<GitCommitNode>;
  graphLayout: GitGraphLayoutResult;
  layoutByHash: Map<string, GitGraphCommitLayout>;
  selectedHash: string | null;
  onSelectCommit: (commit: GitCommitNode) => void;
  onListKeyDown: (e: React.KeyboardEvent<HTMLDivElement>) => void;
  onOpenDiffs: () => void;
  onRequestStash: () => void;
  onReviewWorkingTree: () => void;
}

export const GitGraphCanvas: React.FC<GitGraphCanvasProps> = ({
  showWorkingTree,
  dirtyCount,
  workingTreeStats,
  visibleCommits,
  graphLayout,
  layoutByHash,
  selectedHash,
  onSelectCommit,
  onListKeyDown,
  onOpenDiffs,
  onRequestStash,
  onReviewWorkingTree,
}) => {
  const rowOffset = showWorkingTree ? 1 : 0;
  const totalGraphRows = visibleCommits.length + rowOffset;
  const graphSvgWidth = Math.max(
    GW_GRAPH_PAD_X * 2 + Math.max(graphLayout.laneCount - 1, 0) * GW_LANE_WIDTH + 8,
    28
  );
  const graphSvgHeight = totalGraphRows * GW_ROW_HEIGHT;
  const headRowLayout = visibleCommits.length > 0 ? graphLayout.rows[0] : null;
  const wtConnectorPath =
    showWorkingTree && headRowLayout
      ? headRowLayout.lane === 0
        ? `M ${GW_GRAPH_PAD_X} ${GW_ROW_HEIGHT / 2 + 4.5} L ${GW_GRAPH_PAD_X} ${rowOffset * GW_ROW_HEIGHT + GW_ROW_HEIGHT / 2 - 4.5}`
        : (() => {
            const x1 = GW_GRAPH_PAD_X;
            const y1 = GW_ROW_HEIGHT / 2 + 4.5;
            const x2 = GW_GRAPH_PAD_X + headRowLayout.lane * GW_LANE_WIDTH;
            const y2 = rowOffset * GW_ROW_HEIGHT + GW_ROW_HEIGHT / 2 - 4.5;
            const midY = y1 + (y2 - y1) * 0.5;
            return `M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}`;
          })()
      : null;

  const renderRefBadge = (badge: GitRefBadge) => (
    <span
      key={`${badge.kind}:${badge.label}`}
      className={`gw-ref-chip gw-ref-chip--${badge.kind}`}
      title={badge.label}
    >
      {badge.label}
    </span>
  );

  return (
    <div className="gw-graph-canvas" style={{ minHeight: `${graphSvgHeight}px` }}>
      <svg
        className="gw-graph-svg"
        width={graphSvgWidth}
        height={graphSvgHeight}
        aria-hidden="true"
        data-testid="gw-graph-svg"
      >
        {wtConnectorPath ? <path d={wtConnectorPath} className="gw-wt-connector" /> : null}
        {showWorkingTree ? (
          <circle cx={GW_GRAPH_PAD_X} cy={GW_ROW_HEIGHT / 2} r={4.5} className="gw-node-wt" />
        ) : null}
        {graphLayout.rows.map((row) =>
          row.edges.map((edge, idx) => (
            <path
              key={`${row.hash}-e-${idx}`}
              d={buildEdgePath(
                edge.fromLane,
                edge.fromRow + rowOffset,
                edge.toLane,
                edge.toRow + rowOffset
              )}
              className={`gw-edge gw-lane-${edge.colorTokenIndex}${
                edge.kind === 'merge' ? ' gw-edge--merge' : ''
              }`}
            />
          ))
        )}
        {graphLayout.rows.map((row) => {
          const cx = GW_GRAPH_PAD_X + row.lane * GW_LANE_WIDTH;
          const cy = (row.row + rowOffset) * GW_ROW_HEIGHT + GW_ROW_HEIGHT / 2;
          const commit = visibleCommits[row.row];
          const isMerge = (commit?.parents.length ?? 0) > 1;
          const isHead = row.refBadges.some((b) => b.kind === 'head');
          const isSelected = row.hash === selectedHash;
          return (
            <g key={row.hash} className={`gw-lane-${row.colorTokenIndex}`}>
              {isHead || isSelected ? (
                <circle cx={cx} cy={cy} r={7.5} className="gw-node-halo" />
              ) : null}
              <circle
                cx={cx}
                cy={cy}
                r={isMerge || isHead ? 4.5 : 3.5}
                className={`gw-node${isMerge ? ' gw-node--merge' : ''}${
                  isHead ? ' gw-node--head' : ''
                }`}
              />
              {isHead ? <circle cx={cx} cy={cy} r={2} className="gw-node-core" /> : null}
            </g>
          );
        })}
      </svg>

      <div
        className="gw-commit-list"
        style={{ paddingLeft: `${graphSvgWidth + 6}px` }}
        data-testid="gw-commit-list"
        role="listbox"
        aria-label="Commit history"
        tabIndex={0}
        onKeyDown={onListKeyDown}
      >
        {showWorkingTree ? (
          <div
            className="gw-wt-row"
            style={{ height: `${GW_ROW_HEIGHT}px` }}
            data-testid="gw-working-tree-card"
          >
            <div className="gw-wt-row__info">
              <span className="gw-wt-row__title">Working Tree</span>
              <span className="gw-wt-row__sep" aria-hidden="true">·</span>
              <span className="gw-wt-row__count">
                {dirtyCount} modified {dirtyCount === 1 ? 'file' : 'files'}
              </span>
              {workingTreeStats.additions > 0 || workingTreeStats.deletions > 0 ? (
                <span className="gw-diff-stats gw-wt-row__stats">
                  <span className="gw-diff-add">+{workingTreeStats.additions}</span>
                  <span className="gw-diff-del">-{workingTreeStats.deletions}</span>
                </span>
              ) : null}
            </div>
            <div className="gw-wt-row__actions">
              <button type="button" className="gw-text-action" onClick={onOpenDiffs}>
                Diff
              </button>
              <button type="button" className="gw-text-action" onClick={onRequestStash}>
                Stash
              </button>
              <button
                type="button"
                className="gw-text-action gw-text-action--primary"
                data-testid="gw-working-tree-ask-agent-btn"
                onClick={onReviewWorkingTree}
              >
                Review
              </button>
            </div>
          </div>
        ) : null}

        {visibleCommits.map((commit) => {
          const rowLayout = layoutByHash.get(commit.hash);
          const isSelected = commit.hash === selectedHash;
          return (
            <button
              key={commit.hash}
              type="button"
              role="option"
              aria-selected={isSelected}
              className={`gw-commit-row${isSelected ? ' gw-commit-row--selected' : ''}`}
              style={{ height: `${GW_ROW_HEIGHT}px` }}
              onClick={() => onSelectCommit(commit)}
              data-testid={`gw-commit-row-${commit.shortHash}`}
            >
              <span className="gw-commit-row__subject" title={commit.subject}>
                {commit.subject}
              </span>
              {rowLayout && rowLayout.refBadges.length > 0 ? (
                <span className="gw-commit-row__refs">
                  {rowLayout.refBadges.map(renderRefBadge)}
                </span>
              ) : null}
              <span className="gw-mono gw-commit-row__sha">{commit.shortHash}</span>
              <span className="gw-mono gw-commit-row__time">
                {formatCompactRelativeTime(commit.relativeTime)}
              </span>
            </button>
          );
        })}
      </div>
    </div>
  );
};
