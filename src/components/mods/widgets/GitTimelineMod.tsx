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
import { pickLocale, useMessages } from '../../../lib/i18n';
import { modsSecondaryAndArgosUiMessages } from '../../../lib/i18n/messages/modsSecondaryAndArgosUi';
import { dispatchModIntent } from '../../../lib/mods/modIntentDispatcher';
import type { ModRendererProps } from '../../../lib/mods/modRendererRegistry';
import { useModHostSlice } from '../../../lib/mods/useModHostSlice';
import { PanelHeader, PanelShell } from '../../ui/PanelPrimitives';
import './git-timeline-mod.css';

function formatFileStatusCode(status?: string): 'M' | 'A' | 'D' | 'R' {
  const normalized = (status ?? '').toLowerCase();
  if (normalized === 'added' || normalized === 'untracked' || normalized === 'a' || normalized === '?') return 'A';
  if (normalized === 'deleted' || normalized === 'd') return 'D';
  if (normalized === 'renamed' || normalized === 'r') return 'R';
  return 'M';
}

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
  onOpenFile,
  onOpenInDock,
}) => {
  const { t, locale } = useMessages(modsSecondaryAndArgosUiMessages);
  const git = useModHostSlice('git');
  const workspacePath = useMemo(() => resolveWorkspacePath(git.worktrees), [git.worktrees]);
  const commitLimit = typeof config?.commitLimit === 'number' ? config.commitLimit : 16;
  const showWorktrees = config?.showWorktrees !== false;

  const [snapshot, setSnapshot] = useState<GitTimelineSnapshotDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [activeWorktreeBranch, setActiveWorktreeBranch] = useState<string | null>(null);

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
  const handleOpenFile = (path: string) => {
    if (onOpenFile) {
      onOpenFile(path);
      return;
    }
    dispatchModIntent({ type: 'file.open', path }, intentOpts);
  };
  const handleAskReviewDirty = () => {
    const fileList = git.modifiedFiles.slice(0, 6).map((f) => f.path).join(', ');
    dispatchModIntent(
      {
        type: 'prompt.insert',
        text: pickLocale(
          {
            en: `Review the dirty changes on branch ${branch}${fileList ? ` (${fileList})` : ''} and flag any regressions.`,
            es: `Revisa los cambios pendientes en la rama ${branch}${fileList ? ` (${fileList})` : ''} y detecta posibles regresiones.`,
          },
          locale
        ),
      },
      intentOpts
    );
  };
  const handleAskCommit = (shortHash: string, subject: string) =>
    dispatchModIntent(
      {
        type: 'prompt.insert',
        text: t('gitTimelineAnalyzePrompt', { hash: shortHash, subject }),
      },
      intentOpts
    );

  if (region === 'status-bar') {
    return (
      <button
        type="button"
        className="gt-status-chip"
        data-testid="git-timeline-statusbar"
        onClick={() =>
          onOpenInDock
            ? onOpenInDock()
            : dispatchModIntent({ type: 'mod.openDock', modId: 'git-timeline' }, intentOpts)
        }
        title={t('gitTimelineSubtitle', {
          branch,
          count: worktrees.length || git.worktrees.length || 1,
        })}
      >
        <GitBranch aria-hidden="true" size={11} />
        <span>{branch}</span>
        {(ahead > 0 || behind > 0) && (
          <span className={ahead > 0 ? 'gt-status-chip__ahead' : undefined}>
            {ahead > 0 ? `↑${ahead}` : ''}
            {behind > 0 ? `↓${behind}` : ''}
          </span>
        )}
        {dirtyCount > 0 && <span className="gt-status-chip__dirty">{dirtyCount}M</span>}
      </button>
    );
  }

  if (slot === 'workspace-row.badge') {
    return (
      <span className="gt-row-badge" data-testid="git-timeline-row-badge">
        <GitBranch aria-hidden="true" size={10} />
        <span>{branch}</span>
        {ahead > 0 && <span>↑{ahead}</span>}
        {dirtyCount > 0 && <span>· {dirtyCount}M</span>}
      </span>
    );
  }

  if (region === 'sidebar' || slot === 'sidebar.mod-dock') {
    return (
      <div className="gt-sidebar-card" data-testid="git-timeline-sidebar">
        <div className="gt-sidebar-head">
          <span className="gt-sidebar-title">
            <GitBranch aria-hidden="true" size={12} />
            <span className="gt-sidebar-branch">{branch}</span>
          </span>
          {onOpenInDock && (
            <button className="gt-link-btn" onClick={onOpenInDock} type="button">
              {t('gitTimelineHistoryLink')}
            </button>
          )}
        </div>
        <div className="gt-sidebar-meta">
          <span>↑{ahead} ↓{behind}</span>
          <span aria-hidden="true">·</span>
          <span className={`gt-dot ${dirtyCount > 0 ? 'gt-dot--warn' : 'gt-dot--ok'}`} aria-hidden="true" />
          <span>
            {dirtyCount > 0 ? t('gitTimelineChangesCount', { count: dirtyCount }) : t('gitTimelineClean')}
          </span>
        </div>
        {commits.length > 0 && (
          <div className="gt-sidebar-commits">
            {commits.slice(0, 2).map((commit) => (
              <div key={commit.hash} className="gt-sidebar-row">
                <span className="gt-sidebar-dot" aria-hidden="true" />
                <span className="gt-sidebar-subject" title={commit.subject}>{commit.subject}</span>
                <span className="gt-sidebar-hash">{commit.shortHash}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    );
  }

  const visibleDirtyFiles = git.modifiedFiles.slice(0, 4);
  const hiddenDirtyCount = Math.max(0, git.modifiedFiles.length - visibleDirtyFiles.length);

  return (
    <PanelShell className="gt-panel" data-testid="git-timeline-dock">
      <PanelHeader
        compact
        actions={
          <div className="gt-head-actions">
            <button className="gt-btn" onClick={handleOpenDiffs} type="button">
              <FileDiff aria-hidden="true" size={12} />
              <span>{t('gitTimelineDiffsBtn')}</span>
            </button>
            <button
              aria-label={t('gitTimelineRefreshAria')}
              className="gt-btn gt-btn--icon"
              disabled={loading}
              onClick={() => void loadSnapshot()}
              type="button"
            >
              <RefreshCw aria-hidden="true" size={12} />
            </button>
          </div>
        }
        icon={<FolderGit2 size={14} />}
        subtitle={t('gitTimelineSubtitle', {
          branch,
          count: worktrees.length || git.worktrees.length || 1,
        })}
        title={t('gitTimelineTitle')}
      />

      <div className="gt-branch-strip">
        <div className="gt-branch-strip__left">
          <GitBranch aria-hidden="true" size={12} className="gt-branch-strip__icon" />
          <span className="gt-branch-strip__name" title={branch}>{branch}</span>
        </div>
        <div className="gt-branch-strip__right">
          <span className="gt-sync-counter">
            <ArrowUp aria-hidden="true" size={10} />
            <span className={ahead > 0 ? 'gt-sync-val--active' : undefined}>{ahead}</span>
            <ArrowDown aria-hidden="true" size={10} />
            <span className={behind > 0 ? 'gt-sync-val--active' : undefined}>{behind}</span>
          </span>
          <span className="gt-strip-sep" aria-hidden="true" />
          <span className="gt-dirty-summary">
            <span className={`gt-dot ${dirtyCount > 0 ? 'gt-dot--warn' : 'gt-dot--ok'}`} aria-hidden="true" />
            <span>
              {dirtyCount > 0
                ? t('gitTimelineModifiedFilesCount', { count: dirtyCount })
                : t('gitTimelineCleanTree')}
            </span>
          </span>
        </div>
      </div>

      <div className="gt-body">
        {((showWorktrees && (worktrees.length > 0 || git.worktrees.length > 0)) || git.modifiedFiles.length > 0) && (
          <div className="gt-worktrees-card" data-testid="git-timeline-worktrees-dirty">
            <div className="gt-worktrees-card__head">
              <span className="gt-worktrees-card__title">
                {pickLocale(
                  {
                    en: `Worktrees (${worktrees.length || git.worktrees.length || 1}) · Dirty (${git.modifiedFiles.length})`,
                    es: `Worktrees (${worktrees.length || git.worktrees.length || 1}) · Dirty (${git.modifiedFiles.length})`,
                  },
                  locale
                )}
              </span>
              {git.modifiedFiles.length > 0 && (
                <button
                  className="gt-review-btn"
                  data-testid="git-timeline-ask-review-btn"
                  onClick={handleAskReviewDirty}
                  type="button"
                >
                  <MessageSquarePlus aria-hidden="true" size={11} />
                  <span>{pickLocale({ en: 'Review dirty', es: 'Revisar dirty' }, locale)}</span>
                </button>
              )}
            </div>

            {showWorktrees && (worktrees.length > 0 ? worktrees : git.worktrees).length > 0 && (
              <div className="gt-wt-tabs">
                {(worktrees.length > 0 ? worktrees : git.worktrees).map((wt) => {
                  const wtBranch = wt.branch || t('gitTimelineDetached');
                  const isActiveWt = activeWorktreeBranch
                    ? activeWorktreeBranch === wtBranch
                    : ('isMain' in wt && Boolean(wt.isMain)) || wtBranch === branch;
                  return (
                    <button
                      key={wt.path}
                      type="button"
                      className={`gt-wt-chip${isActiveWt ? ' gt-wt-chip--active' : ''}`}
                      onClick={() => setActiveWorktreeBranch(wtBranch)}
                      title={wt.path}
                    >
                      <GitBranch aria-hidden="true" size={10} />
                      <span>{wtBranch}</span>
                    </button>
                  );
                })}
              </div>
            )}

            {visibleDirtyFiles.length > 0 && (
              <div className="gt-dirty-list" data-testid="git-timeline-dirty-files">
                {visibleDirtyFiles.map((file) => {
                  const code = formatFileStatusCode(file.status);
                  const hasStats = file.insertions !== undefined || file.deletions !== undefined;
                  return (
                    <button
                      key={file.path}
                      className="gt-dirty-row"
                      onClick={() => handleOpenFile(file.path)}
                      title={file.path}
                      type="button"
                    >
                      <span className={`gt-file-status gt-file-status--${code}`} aria-hidden="true">
                        {code}
                      </span>
                      <span className="gt-dirty-path">{file.path}</span>
                      {hasStats && (
                        <span className="gt-diff-stats">
                          <span className="gt-diff-add">+{file.insertions ?? 0}</span>
                          <span className="gt-diff-del">-{file.deletions ?? 0}</span>
                        </span>
                      )}
                    </button>
                  );
                })}
                {hiddenDirtyCount > 0 && (
                  <span className="gt-dirty-more">
                    {pickLocale(
                      { en: `+${hiddenDirtyCount} more`, es: `+${hiddenDirtyCount} más` },
                      locale
                    )}
                  </span>
                )}
              </div>
            )}
          </div>
        )}

        <ol className="gt-timeline" data-testid="git-timeline-commits">
          {commits.length === 0 ? (
            <li className="gt-empty-line">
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
                <li key={commit.hash} className="gt-commit-row">
                  <div className="gt-commit-rail" aria-hidden="true">
                    <span
                      className={`gt-commit-node${index === 0 ? ' gt-commit-node--head' : isMerge ? ' gt-commit-node--merge' : ''}`}
                    />
                    {index < commits.length - 1 && <span className="gt-commit-stem" />}
                  </div>
                  <div className="gt-commit-card">
                    <div className="gt-commit-top">
                      <span className="gt-commit-subject" title={commit.subject}>
                        {commit.subject}
                      </span>
                      <span className="gt-commit-time">{commit.relativeTime}</span>
                    </div>
                    <div className="gt-commit-meta">
                      <span className="gt-hash-pill">{commit.shortHash}</span>
                      <span className="gt-commit-author">{commit.author}</span>
                      {commit.refs.slice(0, 2).map((refName) => {
                        const isHeadRef = refName.includes('HEAD');
                        return (
                          <span
                            key={refName}
                            className={`gt-ref-badge${isHeadRef ? ' gt-ref-badge--head' : ''}`}
                            title={refName}
                          >
                            {refName}
                          </span>
                        );
                      })}
                      <button
                        aria-label={t('gitTimelineAnalyzeAria', { hash: commit.shortHash })}
                        className="gt-analyze-btn"
                        onClick={() => handleAskCommit(commit.shortHash, commit.subject)}
                        title={t('gitTimelineAnalyzeBtn')}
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
