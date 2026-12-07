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
        text: `Analiza el commit \`${shortHash}\` ("${subject}") y dime qué módulos impacta y si hay algún riesgo.`,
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
              Historial
            </button>
          )}
        </div>
        <div className="hum-summary-row">
          <span className="hum-summary-pill hum-tone--accent">↑{ahead} ↓{behind}</span>
          <span className={`hum-summary-pill ${dirtyCount > 0 ? 'hum-tone--warn' : 'hum-tone--ok'}`}>
            {dirtyCount > 0 ? `${dirtyCount} cambios` : 'Limpio'}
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
              <span>Diffs</span>
            </button>
            <button
              aria-label="Actualizar historial Git"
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
        subtitle={`${branch} · ${worktrees.length || git.worktrees.length || 1} worktree(s)`}
        title="Historial y Ramas Git"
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
          {dirtyCount > 0 ? `${dirtyCount} archivos modificados` : 'Árbol limpio'}
        </span>
      </div>

      <div className="hum-body">
        {showWorktrees && worktrees.length > 1 && (
          <div className="imv3-subbox">
            <span className="imv3-subbox__label">Worktrees activos ({worktrees.length})</span>
            <div className="imv3-chip-wrap">
              {worktrees.map((wt) => (
                <span key={wt.path} className="hum-badge hum-tone--accent">
                  {wt.branch || 'detached'}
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
                  ? `${git.modifiedFiles.length} cambios activos en ${branch}. Abre un repo Git local para ver el grafo de commits.`
                  : 'Sin commits recientes en el workspace seleccionado.'}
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
                        aria-label={`Analizar commit ${commit.shortHash}`}
                        className="imv3-inline-action"
                        onClick={() => handleAskCommit(commit.shortHash, commit.subject)}
                        type="button"
                      >
                        <MessageSquarePlus aria-hidden="true" size={11} />
                        <span>Analizar</span>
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
