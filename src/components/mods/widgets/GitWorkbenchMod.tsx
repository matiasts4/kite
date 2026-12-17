import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Archive,
  ArchiveRestore,
  Check,
  FileDiff,
  FolderGit2,
  GitBranch,
  GitCommitHorizontal,
  GitMerge,
  RefreshCw,
  RotateCcw,
  ShieldAlert,
  X,
  type LucideIcon,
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
import {
  InstrumentEmpty,
  InstrumentHeader,
  InstrumentShell,
  InstrumentTabs,
  InstrumentTelemetryStrip,
  type InstrumentTabItem,
  type InstrumentTelemetryItem,
} from '../kit/InstrumentPrimitives';
import {
  computeGitGraphLayout,
  type GitGraphCommitLayout,
  type GitRefBadge,
} from './gitGraphLayout';
import {
  GitCommitDetailPane,
  GitWorkbenchCompactView,
  GitWorkbenchPrPane,
  classifyPrCheck,
  type GitWorkbenchPrTab,
} from './GitWorkbenchPrPane';
import './git-workbench-mod.css';

type WorkbenchTab = 'graph' | GitWorkbenchPrTab;
type GuardedGitAction = GitWorkbenchAction;

interface PendingGitConfirmation {
  action: GuardedGitAction;
  targetRef: string;
  message: string;
}

const ROW_HEIGHT = 44;
const LANE_WIDTH = 16;
const GRAPH_PAD_X = 12;

export const DIFFS_REQUESTED_PATCH_KEY = 'diffs.requested-patch';

const GUARDED_ACTIONS: ReadonlyArray<{
  action: GuardedGitAction;
  label: string;
  Icon: LucideIcon;
}> = [
  { action: 'checkout', label: 'Checkout', Icon: GitBranch },
  { action: 'stash', label: 'Stash', Icon: Archive },
  { action: 'stash-pop', label: 'Stash Pop', Icon: ArchiveRestore },
  { action: 'merge', label: 'Merge', Icon: GitMerge },
  { action: 'rebase', label: 'Rebase', Icon: RotateCcw },
];

function resolveWorkspacePath(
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

function pickDefaultTargetRef(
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
  const x1 = GRAPH_PAD_X + fromLane * LANE_WIDTH;
  const y1 = fromRow * ROW_HEIGHT + ROW_HEIGHT / 2;
  const x2 = GRAPH_PAD_X + toLane * LANE_WIDTH;
  const y2 = toRow * ROW_HEIGHT + ROW_HEIGHT / 2;
  if (fromLane === toLane) {
    return `M ${x1} ${y1} L ${x2} ${y2}`;
  }
  const midY = y1 + (y2 - y1) * 0.5;
  return `M ${x1} ${y1} C ${x1} ${midY}, ${x2} ${midY}, ${x2} ${y2}`;
}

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

  const [activeTab, setActiveTab] = useState<WorkbenchTab>('graph');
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

  const graphLayout = useMemo(() => computeGitGraphLayout(commits), [commits]);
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

  const handlePublishPatchToDiffs = useCallback(
    (payload: { title: string; commitHash?: string; filePath?: string; patch: string }) => {
      setShared(DIFFS_REQUESTED_PATCH_KEY, payload);
      dispatchModIntent('panel.open:diffs', intentOpts);
    },
    [intentOpts]
  );

  const handleRequestAction = useCallback(
    (action: GuardedGitAction) => {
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
      const actionLabel =
        GUARDED_ACTIONS.find((a) => a.action === pendingConfirm.action)?.label ??
        pendingConfirm.action;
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
  const failingCheckCount = useMemo(
    () => (prSummary?.checks ?? []).filter((c) => classifyPrCheck(c) === 'fail').length,
    [prSummary]
  );

  const handleOpenDock = () =>
    onOpenInDock
      ? onOpenInDock()
      : dispatchModIntent({ type: 'mod.openDock', modId: 'git-workbench' }, intentOpts);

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
      />
    );
  }

  const tabs: InstrumentTabItem[] = [
    { id: 'graph', label: 'Graph', count: commits.length || undefined },
    {
      id: 'pr-overview',
      label: 'PR Overview',
      count: prSummary?.available && prSummary.number != null ? `#${prSummary.number}` : undefined,
    },
    {
      id: 'pr-comments',
      label: 'PR Comments',
      count: unresolvedCount > 0 ? unresolvedCount : undefined,
    },
    {
      id: 'pr-checks',
      label: 'PR Checks',
      count: prSummary?.checks.length || undefined,
    },
    {
      id: 'pr-files',
      label: 'PR Files',
      count: prSummary?.files.length || undefined,
    },
  ];

  const telemetryItems: InstrumentTelemetryItem[] = [
    { id: 'branch', label: 'Branch', value: branch, tone: 'accent' },
    {
      id: 'sync',
      label: 'Sync',
      value: `↑${ahead} ↓${behind}`,
      tone: ahead > 0 || behind > 0 ? 'accent' : 'neutral',
    },
    {
      id: 'dirty',
      label: 'Tree',
      value: dirtyCount > 0 ? `${dirtyCount} dirty` : 'clean',
      tone: dirtyCount > 0 ? 'warn' : 'ok',
    },
    {
      id: 'pr',
      label: 'PR',
      value: prSummary?.available && prSummary.number != null ? `#${prSummary.number}` : 'none',
      tone: failingCheckCount > 0 ? 'danger' : prSummary?.available ? 'ok' : 'neutral',
    },
  ];

  const graphSvgWidth = Math.max(
    GRAPH_PAD_X * 2 + Math.max(graphLayout.laneCount - 1, 0) * LANE_WIDTH + 8,
    28
  );
  const graphSvgHeight = commits.length * ROW_HEIGHT;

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
    <InstrumentShell className="gw-shell" data-testid="git-workbench-dock">
      <InstrumentHeader
        icon={<FolderGit2 size={14} />}
        title="Git Workbench"
        subtitle={branch}
        badge={prSummary?.available && prSummary.number != null ? `PR #${prSummary.number}` : undefined}
        tone={failingCheckCount > 0 ? 'danger' : prSummary?.available ? 'accent' : 'neutral'}
        actions={
          <div className="gw-header-actions">
            <button
              type="button"
              className="gw-btn"
              onClick={() => dispatchModIntent('panel.open:diffs', intentOpts)}
            >
              <FileDiff size={12} aria-hidden="true" />
              <span>Diffs</span>
            </button>
            <button
              type="button"
              className="gw-btn gw-btn--icon"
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
        }
      />

      <InstrumentTelemetryStrip items={telemetryItems} ariaLabel="Git workbench telemetry" />

      <InstrumentTabs
        tabs={tabs}
        activeId={activeTab}
        onChange={(id) => setActiveTab(id as WorkbenchTab)}
        ariaLabel="Git workbench views"
      />

      {activeTab === 'graph' ? (
        <div className="gw-graph-view" data-testid="gw-graph-tab">
          <div className="gw-action-bar" role="toolbar" aria-label="Guarded git actions">
            {GUARDED_ACTIONS.map(({ action, label, Icon }) => (
              <button
                key={action}
                type="button"
                className="gw-btn"
                onClick={() => handleRequestAction(action)}
                data-testid={`gw-action-${action}`}
              >
                <Icon size={11} aria-hidden />
                <span>{label}</span>
              </button>
            ))}
          </div>

          {pendingConfirm ? (() => {
            const confirmLabel =
              GUARDED_ACTIONS.find((a) => a.action === pendingConfirm.action)?.label ??
              pendingConfirm.action;
            const needsRef =
              pendingConfirm.action !== 'stash' && pendingConfirm.action !== 'stash-pop';
            return (
              <div
                className="gw-confirm-card"
                role="alertdialog"
                aria-label={`Confirm ${confirmLabel}`}
                data-testid="gw-action-confirm-card"
              >
                <div className="gw-confirm-card__head">
                  <ShieldAlert size={14} aria-hidden="true" className="gw-confirm-card__icon" />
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
                      onChange={(e) =>
                        setPendingConfirm({ ...pendingConfirm, targetRef: e.target.value })
                      }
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
                      onChange={(e) =>
                        setPendingConfirm({ ...pendingConfirm, message: e.target.value })
                      }
                      data-testid="gw-action-msg-input"
                    />
                  </label>
                ) : null}
                <div className="gw-confirm-card__actions">
                  <button
                    type="button"
                    className="gw-btn gw-btn--accent"
                    disabled={actionBusy}
                    onClick={() => void handleConfirmAction()}
                    data-testid="gw-action-confirm-btn"
                  >
                    <Check size={11} aria-hidden="true" />
                    <span>Confirm {confirmLabel}</span>
                  </button>
                  <button
                    type="button"
                    className="gw-btn"
                    disabled={actionBusy}
                    onClick={() => setPendingConfirm(null)}
                    data-testid="gw-action-cancel-btn"
                  >
                    <X size={11} aria-hidden="true" />
                    <span>Cancel</span>
                  </button>
                </div>
              </div>
            );
          })() : null}

          {actionFeedback ? (
            <div
              className={`gw-feedback${actionFeedback.ok ? ' gw-feedback--ok' : ' gw-feedback--err'}`}
              data-testid="gw-action-feedback"
            >
              <span>{actionFeedback.text}</span>
              <button
                type="button"
                className="gw-btn gw-btn--icon"
                aria-label="Dismiss message"
                onClick={() => setActionFeedback(null)}
              >
                <X size={11} aria-hidden="true" />
              </button>
            </div>
          ) : null}

          <div className={`gw-split${selectedHash ? ' gw-split--with-detail' : ''}`}>
            <div className="gw-graph-scroll">
              {commits.length === 0 ? (
                <InstrumentEmpty
                  icon={<GitCommitHorizontal size={16} />}
                  title={snapshotError ? 'Unable to load Git graph' : 'No commits yet'}
                  hint={
                    snapshotError ||
                    'Commits and branch lanes for this workspace will appear here.'
                  }
                />
              ) : (
                <div className="gw-graph-canvas" style={{ minHeight: `${graphSvgHeight}px` }}>
                  <svg
                    className="gw-graph-svg"
                    width={graphSvgWidth}
                    height={graphSvgHeight}
                    aria-hidden="true"
                    data-testid="gw-graph-svg"
                  >
                    {graphLayout.rows.map((row) =>
                      row.edges.map((edge, idx) => (
                        <path
                          key={`${row.hash}-e-${idx}`}
                          d={buildEdgePath(
                            edge.fromLane,
                            edge.fromRow,
                            edge.toLane,
                            edge.toRow
                          )}
                          className={`gw-edge gw-lane-${edge.colorTokenIndex}${
                            edge.kind === 'merge' ? ' gw-edge--merge' : ''
                          }`}
                        />
                      ))
                    )}
                    {graphLayout.rows.map((row) => {
                      const cx = GRAPH_PAD_X + row.lane * LANE_WIDTH;
                      const cy = row.row * ROW_HEIGHT + ROW_HEIGHT / 2;
                      const commit = commits[row.row];
                      const isMerge = (commit?.parents.length ?? 0) > 1;
                      const isHead = row.refBadges.some((b) => b.kind === 'head');
                      const isSelected = row.hash === selectedHash;
                      return (
                        <g key={row.hash} className={`gw-lane-${row.colorTokenIndex}`}>
                          {(isHead || isSelected) && (
                            <circle cx={cx} cy={cy} r={7} className="gw-node-halo" />
                          )}
                          <circle
                            cx={cx}
                            cy={cy}
                            r={isMerge ? 5 : 4}
                            className={`gw-node${isMerge ? ' gw-node--merge' : ''}${
                              isHead ? ' gw-node--head' : ''
                            }`}
                          />
                          {isMerge && <circle cx={cx} cy={cy} r={2} className="gw-node-core" />}
                        </g>
                      );
                    })}
                  </svg>

                  <div
                    className="gw-commit-list"
                    style={{ paddingLeft: `${graphSvgWidth + 4}px` }}
                    data-testid="gw-commit-list"
                  >
                    {commits.map((commit) => {
                      const rowLayout = layoutByHash.get(commit.hash);
                      const isSelected = commit.hash === selectedHash;
                      return (
                        <button
                          key={commit.hash}
                          type="button"
                          className={`gw-commit-row${isSelected ? ' gw-commit-row--selected' : ''}`}
                          style={{ height: `${ROW_HEIGHT}px` }}
                          onClick={() => void handleSelectCommit(commit)}
                          data-testid={`gw-commit-row-${commit.shortHash}`}
                        >
                          <div className="gw-commit-row__top">
                            <span className="gw-commit-row__subject" title={commit.subject}>
                              {commit.subject}
                            </span>
                            <span className="gw-commit-row__time">{commit.relativeTime}</span>
                          </div>
                          <div className="gw-commit-row__meta">
                            <span className="gw-hash-pill">{commit.shortHash}</span>
                            <span className="gw-commit-row__author">{commit.author}</span>
                            {rowLayout?.refBadges.map(renderRefBadge)}
                          </div>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {selectedHash ? (
              <GitCommitDetailPane
                selectedHash={selectedHash}
                fallbackShortHash={selectedCommit?.shortHash}
                fallbackSubject={selectedCommit?.subject}
                detail={commitDetail}
                loading={detailLoading}
                error={detailError}
                onClose={() => {
                  setSelectedHash(null);
                  setCommitDetail(null);
                  setDetailError(null);
                }}
                onPublishPatchToDiffs={handlePublishPatchToDiffs}
              />
            ) : null}
          </div>
        </div>
      ) : (
        <div className="gw-pr-scroll">
          <GitWorkbenchPrPane
            activeTab={activeTab}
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
