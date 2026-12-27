import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  GitBranch,
  GitCommitHorizontal,
  RefreshCw,
  Search,
  X,
} from 'lucide-react';
import { setShared } from '../../../lib/extensions/extensionSharedBus';
import {
  getGitCommitDetail,
  getGitPrSummary,
  runGitWorkbenchAction,
  type GitCommitDetailDto,
  type GitPrCheckDto,
  type GitPrSummaryDto,
  type GitWorkbenchAction,
} from '../../../lib/ipc/gitWorkbench';
import {
  listGitTimelineSnapshot,
  type GitCommitNode,
  type GitTimelineSnapshotDto,
} from '../../../lib/ipc/workspaceMods';
import { dispatchModIntent } from '../../../lib/mods/modIntentDispatcher';
import type { ModRendererProps } from '../../../lib/mods/modRendererRegistry';
import { useModHostSlice } from '../../../lib/mods/useModHostSlice';
import { InstrumentEmpty, InstrumentShell } from '../kit/InstrumentPrimitives';
import { computeGitGraphLayout } from './gitGraphLayout';
import {
  GW_ACTION_LABELS,
  GitActionConfirmCard,
  GitGraphCanvas,
  GitWorkbenchCompactView,
  GitWorkbenchPopoverView,
  pickDefaultTargetRef,
  resolveWorkspacePath,
  type PendingGitConfirmation,
} from './GitWorkbenchCompactViews';
import {
  GitCommitDetailPane,
  GitWorkbenchPrPane,
  classifyPrCheck,
} from './GitWorkbenchPrPane';
import './git-workbench-mod.css';

type WorkbenchTab = 'history' | 'pr';
type GuardedGitAction = GitWorkbenchAction;

export const DIFFS_REQUESTED_PATCH_KEY = 'diffs.requested-patch';

export const GitWorkbenchMod: React.FC<ModRendererProps> = ({
  region,
  slot,
  config,
  onAction,
  onOpenInDock,
}) => {
  const git = useModHostSlice('git');
  const workspacePath = useMemo(() => resolveWorkspacePath(git.worktrees), [git.worktrees]);
  const commitLimit = typeof config?.commitLimit === 'number' ? config.commitLimit : 24;

  const [activeTab, setActiveTab] = useState<WorkbenchTab>('history');
  const [actionsMenuOpen, setActionsMenuOpen] = useState(false);
  const actionsWrapRef = useRef<HTMLDivElement | null>(null);

  const [commitQuery, setCommitQuery] = useState('');
  const [snapshot, setSnapshot] = useState<GitTimelineSnapshotDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [snapshotError, setSnapshotError] = useState<string | null>(null);

  const [selectedHash, setSelectedHash] = useState<string | null>(null);
  const [commitDetail, setCommitDetail] = useState<GitCommitDetailDto | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);

  const [pendingConfirm, setPendingConfirm] = useState<PendingGitConfirmation | null>(null);
  const [actionBusy, setActionBusy] = useState(false);
  const [actionFeedback, setActionFeedback] = useState<{ ok: boolean; text: string } | null>(null);

  const [prSummary, setPrSummary] = useState<GitPrSummaryDto | null>(null);
  const [prLoading, setPrLoading] = useState(false);
  const [prError, setPrError] = useState<string | null>(null);

  const intentOpts = useMemo(
    () => ({
      explicitUserGesture: true,
      sourceModId: 'git-workbench',
      onLegacyAction: onAction,
    }),
    [onAction]
  );

  useEffect(() => {
    if (!actionsMenuOpen) return;
    const handlePointerDown = (e: MouseEvent) => {
      if (actionsWrapRef.current && !actionsWrapRef.current.contains(e.target as Node)) {
        setActionsMenuOpen(false);
      }
    };
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setActionsMenuOpen(false);
    };
    document.addEventListener('mousedown', handlePointerDown);
    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('mousedown', handlePointerDown);
      document.removeEventListener('keydown', handleKeyDown);
    };
  }, [actionsMenuOpen]);

  const loadSnapshot = useCallback(async () => {
    if (!workspacePath) {
      setSnapshot(null);
      setSnapshotError(null);
      return;
    }
    setLoading(true);
    setSnapshotError(null);
    try {
      const res = await listGitTimelineSnapshot(workspacePath, commitLimit);
      setSnapshot(res);
    } catch (err) {
      setSnapshot(null);
      setSnapshotError(err instanceof Error ? err.message : 'Failed to load git graph.');
    } finally {
      setLoading(false);
    }
  }, [workspacePath, commitLimit]);

  const loadPrSummary = useCallback(async () => {
    if (!workspacePath) {
      setPrSummary(null);
      setPrError(null);
      return;
    }
    setPrLoading(true);
    setPrError(null);
    try {
      const res = await getGitPrSummary(workspacePath);
      setPrSummary(res);
    } catch (err) {
      setPrSummary(null);
      setPrError(err instanceof Error ? err.message : 'Failed to load pull request summary.');
    } finally {
      setPrLoading(false);
    }
  }, [workspacePath]);

  useEffect(() => {
    void loadSnapshot();
    void loadPrSummary();
  }, [loadSnapshot, loadPrSummary]);

  const branch = snapshot?.branch || git.branch || 'main';
  const ahead = snapshot?.ahead ?? git.ahead ?? 0;
  const behind = snapshot?.behind ?? git.behind ?? 0;
  const dirtyCount = snapshot?.dirtyCount ?? git.changedCount ?? 0;
  const commits = useMemo(() => snapshot?.commits ?? [], [snapshot]);
  const normalizedQuery = commitQuery.trim().toLowerCase();

  const workingTreeStats = useMemo(() => {
    let additions = 0;
    let deletions = 0;
    for (const file of git.modifiedFiles) {
      additions += file.insertions ?? 0;
      deletions += file.deletions ?? 0;
    }
    return { additions, deletions };
  }, [git.modifiedFiles]);

  const visibleCommits = useMemo(() => {
    if (!normalizedQuery) return commits;
    return commits.filter((c) => {
      const refsText = (c.refs ?? []).join(' ');
      return `${c.subject} ${c.shortHash} ${c.hash} ${c.author} ${refsText}`
        .toLowerCase()
        .includes(normalizedQuery);
    });
  }, [commits, normalizedQuery]);

  const graphLayout = useMemo(() => computeGitGraphLayout(visibleCommits), [visibleCommits]);
  const layoutByHash = useMemo(
    () => new Map(graphLayout.rows.map((r) => [r.hash, r])),
    [graphLayout.rows]
  );

  const selectedCommit = useMemo(
    () => commits.find((c) => c.hash === selectedHash) ?? null,
    [commits, selectedHash]
  );

  const handleSelectCommit = useCallback(
    async (commit: GitCommitNode) => {
      setSelectedHash(commit.hash);
      setDetailError(null);
      if (!workspacePath) {
        setCommitDetail(null);
        return;
      }
      setDetailLoading(true);
      try {
        const detail = await getGitCommitDetail(workspacePath, commit.hash);
        setCommitDetail(detail);
      } catch (err) {
        setCommitDetail(null);
        setDetailError(err instanceof Error ? err.message : 'Failed to load commit details.');
      } finally {
        setDetailLoading(false);
      }
    },
    [workspacePath]
  );

  const handleCommitListKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLDivElement>) => {
      if (visibleCommits.length === 0) return;
      if (e.key === 'Escape' && selectedHash) {
        e.preventDefault();
        setSelectedHash(null);
        setCommitDetail(null);
        setDetailError(null);
        return;
      }
      if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
      e.preventDefault();
      const currentIdx = visibleCommits.findIndex((c) => c.hash === selectedHash);
      const nextIdx =
        e.key === 'ArrowDown'
          ? Math.min(visibleCommits.length - 1, currentIdx < 0 ? 0 : currentIdx + 1)
          : Math.max(0, currentIdx < 0 ? 0 : currentIdx - 1);
      const target = visibleCommits[nextIdx];
      if (target) void handleSelectCommit(target);
    },
    [handleSelectCommit, selectedHash, visibleCommits]
  );

  const handlePublishPatchToDiffs = useCallback(
    (payload: { title: string; commitHash?: string; filePath?: string; patch: string }) => {
      setShared(DIFFS_REQUESTED_PATCH_KEY, payload);
      dispatchModIntent('panel.open:diffs', intentOpts);
    },
    [intentOpts]
  );

  const handleAskAgentWorkingTree = useCallback(() => {
    dispatchModIntent(
      {
        type: 'prompt.insert',
        text: `Review the ${dirtyCount} uncommitted change(s) on branch ${branch} and summarize any bugs, risks, or missing tests.`,
      },
      intentOpts
    );
  }, [branch, dirtyCount, intentOpts]);

  const handleAskAgentCommit = useCallback(
    (detail: GitCommitDetailDto) => {
      const filesSummary = detail.files
        .slice(0, 6)
        .map((f) => `${f.path} (+${f.additions}/-${f.deletions})`)
        .join(', ');
      dispatchModIntent(
        {
          type: 'prompt.insert',
          text: `Explain commit ${detail.shortHash} ("${detail.subject}") on ${branch}. Changed files: ${filesSummary || 'none'}. Highlight risks or follow-ups.`,
        },
        intentOpts
      );
    },
    [branch, intentOpts]
  );

  const handleRequestAction = useCallback(
    (action: GuardedGitAction) => {
      setActionsMenuOpen(false);
      setActionFeedback(null);
      const selectedLayout = selectedCommit ? layoutByHash.get(selectedCommit.hash) ?? null : null;
      const defaultRef =
        action === 'stash' || action === 'stash-pop'
          ? branch
          : pickDefaultTargetRef(selectedCommit, selectedLayout, branch);
      setPendingConfirm({
        action,
        targetRef: defaultRef,
        message: '',
      });
    },
    [branch, layoutByHash, selectedCommit]
  );

  const handleConfirmAction = useCallback(async () => {
    if (!pendingConfirm || !workspacePath) return;
    setActionBusy(true);
    setActionFeedback(null);
    try {
      const targetRef =
        pendingConfirm.action !== 'stash' &&
        pendingConfirm.action !== 'stash-pop' &&
        pendingConfirm.targetRef.trim()
          ? pendingConfirm.targetRef.trim()
          : null;
      const message =
        pendingConfirm.action === 'stash' && pendingConfirm.message.trim()
          ? pendingConfirm.message.trim()
          : null;
      const result = await runGitWorkbenchAction(
        workspacePath,
        pendingConfirm.action,
        targetRef,
        message
      );
      const actionLabel = GW_ACTION_LABELS[pendingConfirm.action];
      setActionFeedback({
        ok: result.ok,
        text: result.summary || result.stdout || result.stderr || `${actionLabel} completed.`,
      });
      setPendingConfirm(null);
      if (result.ok) {
        void loadSnapshot();
      }
    } catch (err) {
      setActionFeedback({
        ok: false,
        text: err instanceof Error ? err.message : 'Git action failed.',
      });
    } finally {
      setActionBusy(false);
    }
  }, [loadSnapshot, pendingConfirm, workspacePath]);

  const handleSendUnresolvedComments = useCallback(
    (unresolvedThreadCount: number) => {
      if (unresolvedThreadCount <= 0) return;
      const prLabel = prSummary?.number ? `PR #${prSummary.number}` : `branch ${branch}`;
      dispatchModIntent(
        {
          type: 'prompt.insert',
          text: `Inspect and address the ${unresolvedThreadCount} unresolved review thread(s) on ${prLabel} (branch ${branch}).`,
        },
        intentOpts
      );
    },
    [branch, intentOpts, prSummary]
  );

  const handleFixFailingChecks = useCallback(
    (failing: GitPrCheckDto[]) => {
      if (failing.length === 0) return;
      const names = failing.map((c) => `${c.name} (${c.conclusion || c.status})`).join(', ');
      const prLabel = prSummary?.number ? `PR #${prSummary.number}` : `branch ${branch}`;
      dispatchModIntent(
        {
          type: 'prompt.insert',
          text: `Diagnose and fix the failing CI check(s) on ${prLabel}: ${names}.`,
        },
        intentOpts
      );
    },
    [branch, intentOpts, prSummary]
  );

  const handleOpenPrFileInDiffs = useCallback(
    (filePath: string) => {
      const prTitle = prSummary?.number
        ? `PR #${prSummary.number}: ${filePath}`
        : `PR Diff: ${filePath}`;
      handlePublishPatchToDiffs({
        title: prTitle,
        commitHash: prSummary?.headRefName ?? branch,
        filePath,
        patch: '',
      });
    },
    [branch, handlePublishPatchToDiffs, prSummary]
  );

  const handleOpenExternalUrl = useCallback(
    (url: string) => {
      dispatchModIntent({ type: 'url.openBrowser', url }, intentOpts);
    },
    [intentOpts]
  );

  const unresolvedCount = prSummary?.unresolvedThreadCount ?? 0;
  const failingChecks = useMemo(
    () => (prSummary?.checks ?? []).filter((c) => classifyPrCheck(c) === 'fail'),
    [prSummary]
  );
  const failingCheckCount = failingChecks.length;

  const prDotTone: 'danger' | 'warn' | 'ok' | null =
    failingCheckCount > 0
      ? 'danger'
      : unresolvedCount > 0
        ? 'warn'
        : prSummary?.available
          ? 'ok'
          : null;

  const handleOpenDock = () =>
    onOpenInDock
      ? onOpenInDock()
      : dispatchModIntent({ type: 'mod.openDock', modId: 'git-workbench' }, intentOpts);

  const handleOpenDiffs = () => {
    setActionsMenuOpen(false);
    dispatchModIntent('panel.open:diffs', intentOpts);
  };

  if (slot === 'titlebar.pill') {
    return (
      <GitWorkbenchPopoverView
        branch={branch}
        ahead={ahead}
        behind={behind}
        dirtyCount={dirtyCount}
        prSummary={prSummary}
        failingChecks={failingChecks}
        commits={commits}
        onOpenDock={handleOpenDock}
        onOpenDiffs={handleOpenDiffs}
        onRequestStash={handleOpenDock}
        onAskAgentWorkingTree={handleAskAgentWorkingTree}
        onFixFailingChecks={handleFixFailingChecks}
        onSendUnresolvedComments={handleSendUnresolvedComments}
      />
    );
  }

  if (region === 'status-bar' || region === 'sidebar' || slot === 'sidebar.mod-dock') {
    return (
      <GitWorkbenchCompactView
        mode={region === 'status-bar' ? 'status-bar' : 'sidebar'}
        branch={branch}
        ahead={ahead}
        behind={behind}
        dirtyCount={dirtyCount}
        prNumber={prSummary?.number}
        prAvailable={Boolean(prSummary?.available)}
        failingCheckCount={failingCheckCount}
        commits={commits}
        onOpenDock={handleOpenDock}
        onOpenDiffs={handleOpenDiffs}
      />
    );
  }

  const showWorkingTree = dirtyCount > 0 && !normalizedQuery;

  return (
    <InstrumentShell className="gw-shell" data-testid="git-workbench-dock">
      <header className="gw-studio-head">
        <div className="gw-studio-head__left">
          <GitBranch size={13} strokeWidth={1.6} className="gw-studio-head__icon" aria-hidden="true" />
          <span className="gw-mono gw-studio-head__branch" title={branch}>
            {branch}
          </span>
          <span className="gw-mono gw-studio-head__sync">
            ↑{ahead} ↓{behind}
          </span>
          <span className="gw-studio-head__sep" aria-hidden="true" />
          <nav className="gw-nav-tabs" role="tablist" aria-label="Git workbench views">
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'history'}
              data-testid="gw-tab-history"
              className="gw-nav-tab"
              onClick={() => setActiveTab('history')}
            >
              History
            </button>
            <button
              type="button"
              role="tab"
              aria-selected={activeTab === 'pr'}
              data-testid="gw-tab-pr"
              className="gw-nav-tab"
              onClick={() => setActiveTab('pr')}
            >
              <span>{prSummary?.available && prSummary.number != null ? `PR #${prSummary.number}` : 'PR'}</span>
              {prDotTone ? (
                <span className={`gw-tab-dot gw-tab-dot--${prDotTone}`} aria-hidden="true" />
              ) : null}
            </button>
          </nav>
        </div>

        <div className="gw-header-actions">
          <div className="gw-actions-wrap" ref={actionsWrapRef}>
            <button
              type="button"
              className="gw-btn gw-btn--ghost"
              aria-haspopup="menu"
              aria-expanded={actionsMenuOpen}
              data-testid="gw-actions-menu-btn"
              onClick={() => setActionsMenuOpen((open) => !open)}
            >
              <span>Actions</span>
              <ChevronDown size={11} aria-hidden="true" />
            </button>
            {actionsMenuOpen ? (
              <div className="gw-actions-menu" role="menu" aria-label="Workspace git actions">
                <button
                  type="button"
                  role="menuitem"
                  className="gw-actions-menu__item"
                  data-testid="gw-action-stash"
                  onClick={() => handleRequestAction('stash')}
                >
                  Stash working tree
                </button>
                <button
                  type="button"
                  role="menuitem"
                  className="gw-actions-menu__item"
                  data-testid="gw-action-stash-pop"
                  onClick={() => handleRequestAction('stash-pop')}
                >
                  Stash Pop
                </button>
                <div className="gw-actions-menu__sep" role="separator" />
                <button
                  type="button"
                  role="menuitem"
                  className="gw-actions-menu__item"
                  onClick={handleOpenDiffs}
                >
                  Open Diffs
                </button>
              </div>
            ) : null}
          </div>
          <button
            type="button"
            className="gw-btn gw-btn--icon gw-btn--borderless"
            aria-label="Refresh git workbench"
            disabled={loading || prLoading}
            onClick={() => {
              void loadSnapshot();
              void loadPrSummary();
            }}
          >
            <RefreshCw size={12} aria-hidden="true" />
          </button>
        </div>
      </header>

      {activeTab === 'history' ? (
        <div className="gw-graph-view" data-testid="gw-graph-tab">
          <div className="gw-filter-bar">
            <label className="gw-search">
              <Search size={12} aria-hidden="true" className="gw-search__icon" />
              <input
                type="search"
                className="gw-search__input"
                aria-label="Filter commits"
                placeholder="Filter commits, branch, or SHA..."
                data-testid="gw-commit-filter-input"
                value={commitQuery}
                onChange={(e) => setCommitQuery(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === 'Escape' && commitQuery) {
                    e.preventDefault();
                    setCommitQuery('');
                  }
                }}
              />
              {commitQuery ? (
                <button
                  type="button"
                  className="gw-search__clear"
                  aria-label="Clear commit filter"
                  onClick={() => setCommitQuery('')}
                >
                  <X size={11} aria-hidden="true" />
                </button>
              ) : null}
            </label>
            <span className="gw-mono gw-filter-bar__count">
              {visibleCommits.length} {visibleCommits.length === 1 ? 'commit' : 'commits'}
            </span>
          </div>

          {pendingConfirm ? (
            <GitActionConfirmCard
              pendingConfirm={pendingConfirm}
              branch={branch}
              busy={actionBusy}
              onChange={setPendingConfirm}
              onConfirm={() => void handleConfirmAction()}
              onCancel={() => setPendingConfirm(null)}
            />
          ) : null}

          {actionFeedback ? (
            <div
              className={`gw-feedback${actionFeedback.ok ? ' gw-feedback--ok' : ' gw-feedback--err'}`}
              data-testid="gw-action-feedback"
            >
              <span>{actionFeedback.text}</span>
              <button
                type="button"
                className="gw-btn gw-btn--icon gw-btn--borderless"
                aria-label="Dismiss message"
                onClick={() => setActionFeedback(null)}
              >
                <X size={11} aria-hidden="true" />
              </button>
            </div>
          ) : null}

          <div className={`gw-split${selectedHash ? ' gw-split--with-detail' : ''}`}>
            <div className="gw-graph-scroll">
              {visibleCommits.length === 0 && !showWorkingTree ? (
                <InstrumentEmpty
                  icon={<GitCommitHorizontal size={16} />}
                  title={
                    snapshotError
                      ? 'Unable to load Git graph'
                      : normalizedQuery
                        ? 'No matching commits'
                        : 'No commits yet'
                  }
                  hint={
                    snapshotError ||
                    (normalizedQuery
                      ? `No commits match "${commitQuery}".`
                      : 'Commits and branch lanes for this workspace will appear here.')
                  }
                  action={
                    normalizedQuery ? (
                      <button
                        type="button"
                        className="gw-btn"
                        onClick={() => setCommitQuery('')}
                      >
                        Clear filter
                      </button>
                    ) : undefined
                  }
                />
              ) : (
                <GitGraphCanvas
                  showWorkingTree={showWorkingTree}
                  dirtyCount={dirtyCount}
                  workingTreeStats={workingTreeStats}
                  visibleCommits={visibleCommits}
                  graphLayout={graphLayout}
                  layoutByHash={layoutByHash}
                  selectedHash={selectedHash}
                  onSelectCommit={(commit) => void handleSelectCommit(commit)}
                  onListKeyDown={handleCommitListKeyDown}
                  onOpenDiffs={handleOpenDiffs}
                  onRequestStash={() => handleRequestAction('stash')}
                  onReviewWorkingTree={handleAskAgentWorkingTree}
                />
              )}
            </div>

            {selectedHash ? (
              <GitCommitDetailPane
                selectedHash={selectedHash}
                fallbackShortHash={selectedCommit?.shortHash}
                fallbackSubject={selectedCommit?.subject}
                fallbackRelativeTime={selectedCommit?.relativeTime}
                detail={commitDetail}
                loading={detailLoading}
                error={detailError}
                onClose={() => {
                  setSelectedHash(null);
                  setCommitDetail(null);
                  setDetailError(null);
                }}
                onRequestAction={(action) => handleRequestAction(action)}
                onAskAgent={handleAskAgentCommit}
                onPublishPatchToDiffs={handlePublishPatchToDiffs}
              />
            ) : null}
          </div>
        </div>
      ) : (
        <div className="gw-pr-scroll">
          <GitWorkbenchPrPane
            prSummary={prSummary}
            prLoading={prLoading}
            prError={prError}
            branch={branch}
            onRefreshPr={() => void loadPrSummary()}
            onSendUnresolvedComments={handleSendUnresolvedComments}
            onFixFailingChecks={handleFixFailingChecks}
            onOpenFileInDiffs={handleOpenPrFileInDiffs}
            onOpenExternalUrl={handleOpenExternalUrl}
          />
        </div>
      )}
    </InstrumentShell>
  );
};
