import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  FileDiff,
  FolderGit2,
  GitBranch,
  GitCommitHorizontal,
  MessageSquarePlus,
  RefreshCw,
} from 'lucide-react';
import {
  listGitTimelineSnapshot,
  type GitTimelineSnapshotDto,
} from '../../../lib/ipc/workspaceMods';
import { useMessages } from '../../../lib/i18n';
import { modsSecondaryAndArgosUiMessages } from '../../../lib/i18n/messages/modsSecondaryAndArgosUi';
import { dispatchModIntent } from '../../../lib/mods/modIntentDispatcher';
import type { ModRendererProps } from '../../../lib/mods/modRendererRegistry';
import { useModHostSlice } from '../../../lib/mods/useModHostSlice';
import { PanelHeader, PanelShell } from '../../ui/PanelPrimitives';
import './high-utility-mods.css';
import './interactive-mods-v3.css';

function resolveWorkspacePath(worktrees: ReadonlyArray<{ path: string; isMain?: boolean }>): string | null {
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
    // ignore
  }
  return null;
}

export const GitTimelineMod: React.FC<ModRendererProps> = ({
  region,
  slot,
  config,
  onAction,
  onOpenInDock,
}) => {
  const { t } = useMessages(modsSecondaryAndArgosUiMessages);
  const git = useModHostSlice('git');
  const workspacePath = useMemo(() => resolveWorkspacePath(git.worktrees), [git.worktrees]);
  const commitLimit = typeof config?.commitLimit === 'number' ? config.commitLimit : 16;
  const showWorktrees = config?.showWorktrees !== false;

  const [snapshot, setSnapshot] = useState<GitTimelineSnapshotDto | null>(null);
  const [loading, setLoading] = useState(false);

  const loadSnapshot = useCallback(async () => {
    if (!workspacePath) {
      setSnapshot(null);
      return;
    }
    setLoading(true);
    try {
      const res = await listGitTimelineSnapshot(workspacePath, commitLimit);
      setSnapshot(res);
    } catch {
      setSnapshot(null);
    } finally {
      setLoading(false);
    }
  }, [workspacePath, commitLimit]);

  useEffect(() => {
    void loadSnapshot();
  }, [loadSnapshot]);

  const branch = snapshot?.branch || git.branch || 'main';
  const ahead = snapshot?.ahead ?? git.ahead ?? 0;
  const behind = snapshot?.behind ?? git.behind ?? 0;
  const dirtyCount = snapshot?.dirtyCount ?? git.changedCount ?? 0;
  const commits = snapshot?.commits ?? [];
  const worktrees = snapshot?.worktrees ?? [];

  const intentOpts = {
    explicitUserGesture: true,
    sourceModId: 'git-timeline',
    onLegacyAction: onAction,
  } as const;

  const handleOpenDiffs = () => dispatchModIntent('panel.open:diffs', intentOpts);
  const handleAskCommit = (shortHash: string, subject: string) =>
    dispatchModIntent(
      {
        type: 'prompt.insert',
        text: t('gitTimelineAnalyzePrompt', { hash: shortHash, subject }),
      },
      intentOpts
    );

  if (slot === 'workspace-row.badge') {
    return (
      <span className="imv3-row-badge" data-testid="git-timeline-row-badge">
        <GitBranch aria-hidden="true" size={10} />
        <span>{branch}</span>
        {ahead > 0 && <span>↑{ahead}</span>}
        {dirtyCount > 0 && <span>· {dirtyCount}M</span>}
      </span>
    );
  }

  if (region === 'sidebar' || slot === 'sidebar.mod-dock') {
    return (
      <div className="imv3-sidebar-card" data-testid="git-timeline-sidebar">
        <div className="imv3-sidebar-head">
          <span className="imv3-sidebar-title">
            <GitBranch aria-hidden="true" size={12} />
            <span className="hum-mono">{branch}</span>
          </span>
          {onOpenInDock && (
            <button className="imv3-link-btn" onClick={onOpenInDock} type="button">
              {t('gitTimelineHistoryLink')}
            </button>
          )}
        </div>
        <div className="hum-summary-row">
          <span className="hum-summary-pill hum-tone--accent">↑{ahead} ↓{behind}</span>
          <span className={`hum-summary-pill ${dirtyCount > 0 ? 'hum-tone--warn' : 'hum-tone--ok'}`}>
            {dirtyCount > 0 ? t('gitTimelineChangesCount', { count: dirtyCount }) : t('gitTimelineClean')}
          </span>
        </div>
        {commits.slice(0, 2).map((commit) => (
          <div key={commit.hash} className="imv3-sidebar-row">
            <span className="imv3-commit-dot" aria-hidden="true" />
            <span className="imv3-row-label">{commit.subject}</span>
            <span className="hum-clock">{commit.shortHash}</span>
          </div>
        ))}
      </div>
    );
  }

  return (
    <PanelShell className="hum-panel" data-testid="git-timeline-dock">
      <PanelHeader
        actions={
          <div className="imv3-head-actions">
            <button className="hum-btn" onClick={handleOpenDiffs} type="button">
              <FileDiff aria-hidden="true" size={12} />
              <span>{t('gitTimelineDiffsBtn')}</span>
            </button>
            <button
              aria-label={t('gitTimelineRefreshAria')}
              className="hum-btn"
              disabled={loading}
              onClick={() => void loadSnapshot()}
              type="button"
            >
              <RefreshCw aria-hidden="true" size={12} />
            </button>
          </div>
        }
        icon={<FolderGit2 size={15} />}
        subtitle={t('gitTimelineSubtitle', {
          branch,
          count: worktrees.length || git.worktrees.length || 1,
        })}
        title={t('gitTimelineTitle')}
      />

      <div className="hum-summary-row">
        <span className="hum-summary-pill hum-tone--accent">
          <GitBranch aria-hidden="true" size={11} />
          <span>{branch}</span>
        </span>
        <span className="hum-summary-pill hum-tone--neutral">
          <ArrowUp aria-hidden="true" size={10} /> {ahead} · <ArrowDown aria-hidden="true" size={10} /> {behind}
        </span>
        <span className={`hum-summary-pill ${dirtyCount > 0 ? 'hum-tone--warn' : 'hum-tone--ok'}`}>
          {dirtyCount > 0
            ? t('gitTimelineModifiedFilesCount', { count: dirtyCount })
            : t('gitTimelineCleanTree')}
        </span>
      </div>

      <div className="hum-body">
        {showWorktrees && worktrees.length > 1 && (
          <div className="imv3-subbox">
            <span className="imv3-subbox__label">
              {t('gitTimelineActiveWorktrees', { count: worktrees.length })}
            </span>
            <div className="imv3-chip-wrap">
              {worktrees.map((wt) => (
                <span key={wt.path} className="hum-badge hum-tone--accent">
                  {wt.branch || t('gitTimelineDetached')}
                </span>
              ))}
            </div>
          </div>
        )}

        <ol className="imv3-timeline" data-testid="git-timeline-commits">
          {commits.length === 0 ? (
            <li className="imv3-empty-line">
              <GitCommitHorizontal aria-hidden="true" size={14} />
              <span>
                {git.modifiedFiles.length > 0
                  ? t('gitTimelineEmptyWithChanges', { count: git.modifiedFiles.length, branch })
                  : t('gitTimelineEmptyNoCommits')}
              </span>
            </li>
          ) : (
            commits.map((commit, index) => {
              const isMerge = commit.parents.length > 1;
              return (
                <li key={commit.hash} className="imv3-commit-row">
                  <div className="imv3-commit-rail" aria-hidden="true">
                    <span
                      className={`imv3-commit-node${index === 0 ? ' imv3-commit-node--head' : isMerge ? ' imv3-commit-node--merge' : ''}`}
                    />
                    {index < commits.length - 1 && <span className="imv3-commit-stem" />}
                  </div>
                  <div className="imv3-commit-card">
                    <div className="imv3-commit-top">
                      <span className="imv3-commit-subject" title={commit.subject}>
                        {commit.subject}
                      </span>
                      <span className="hum-clock">{commit.relativeTime}</span>
                    </div>
                    <div className="imv3-commit-meta">
                      <span className="imv3-hash-pill">{commit.shortHash}</span>
                      <span>{commit.author}</span>
                      {commit.refs.slice(0, 2).map((refName) => (
                        <span key={refName} className="hum-badge hum-tone--accent">
                          {refName}
                        </span>
                      ))}
                      <button
                        aria-label={t('gitTimelineAnalyzeAria', { hash: commit.shortHash })}
                        className="imv3-inline-action"
                        onClick={() => handleAskCommit(commit.shortHash, commit.subject)}
                        type="button"
                      >
                        <MessageSquarePlus aria-hidden="true" size={11} />
                        <span>{t('gitTimelineAnalyzeBtn')}</span>
                      </button>
                    </div>
                  </div>
                </li>
              );
            })
          )}
        </ol>
      </div>
    </PanelShell>
  );
};
