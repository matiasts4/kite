import React, { useCallback, useEffect, useState } from 'react';
import {
  getWorkspaceBackendStatus,
  pruneWorkspaceSlots,
  setWorkspaceBackend,
  type KiteSpaceStrategy,
  type WorkspaceBackendKind,
  type WorkspaceBackendStatus,
} from '../../../lib/ipc/workspaceBackend';
import { SegmentedIndicator } from '../../ui/SegmentedIndicator';
import { RefreshCwIcon, TrashIcon } from './icons';
import './workspace-backend.css';

interface WorkspaceBackendSectionProps {
  workspacePath?: string | null;
}

const BACKEND_OPTIONS: Array<{
  id: WorkspaceBackendKind;
  label: string;
  description: string;
}> = [
  {
    id: 'native_git',
    label: 'Native Git',
    description: 'Classic Git worktrees (git worktree add). Default zero-setup workflow.',
  },
  {
    id: 'kite_space',
    label: 'KiteSpace',
    description:
      'Open-standard isolated slots (CoW / Warm Pool), atomic ref-commit landing, and Levels 0-2 Peer Awareness.',
  },
];

function formatStrategyLabel(strategy: KiteSpaceStrategy): string {
  switch (strategy) {
    case 'cow-reflink':
      return 'CoW Reflink';
    case 'overlayfs':
      return 'OverlayFS';
    case 'warm-pool':
      return 'Warm Slot Pool';
    case 'plain-worktree':
      return 'Plain Worktree';
    default:
      return strategy;
  }
}

export const WorkspaceBackendSection: React.FC<WorkspaceBackendSectionProps> = ({
  workspacePath = null,
}) => {
  const [status, setStatus] = useState<WorkspaceBackendStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [pruning, setPruning] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const loadStatus = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const next = await getWorkspaceBackendStatus(workspacePath);
      if (next) {
        setStatus(next);
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to inspect workspace backend';
      console.warn('[WorkspaceBackendSection] loadStatus failed:', err);
      setError(msg);
    } finally {
      setLoading(false);
    }
  }, [workspacePath]);

  useEffect(() => {
    void loadStatus();
  }, [loadStatus]);

  const handleSelectBackend = async (nextBackend: WorkspaceBackendKind) => {
    const currentConfigured = status?.configuredBackend ?? 'native_git';
    if (saving || nextBackend === currentConfigured) return;
    setSaving(true);
    setError(null);
    setNotice(null);
    try {
      const updated = await setWorkspaceBackend(nextBackend, workspacePath);
      if (updated) {
        setStatus(updated);
      }
      setNotice(
        nextBackend === 'kite_space'
          ? 'KiteSpace enabled for new subagents, swarms, campaigns, and routines.'
          : 'Switched back to Native Git worktrees.',
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to update workspace backend';
      console.warn('[WorkspaceBackendSection] setWorkspaceBackend failed:', err);
      setError(msg);
    } finally {
      setSaving(false);
    }
  };

  const handlePruneSlots = async () => {
    if (pruning) return;
    setPruning(true);
    setError(null);
    setNotice(null);
    try {
      const res = await pruneWorkspaceSlots(workspacePath);
      if (res) {
        setStatus(res.status);
        const { staleTransactionsMarked, slotsRemoved, slotsRecycled } = res.prune;
        const total = staleTransactionsMarked + slotsRemoved + slotsRecycled;
        setNotice(
          total > 0
            ? `Pruned ${slotsRemoved} slot(s), recycled ${slotsRecycled}, marked ${staleTransactionsMarked} stale.`
            : 'Workspace slot pool is already clean.',
        );
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Failed to prune workspace slots';
      console.warn('[WorkspaceBackendSection] pruneWorkspaceSlots failed:', err);
      setError(msg);
    } finally {
      setPruning(false);
    }
  };

  const configuredBackend: WorkspaceBackendKind = status?.configuredBackend ?? 'native_git';
  const activeBackend: WorkspaceBackendKind = status?.activeBackend ?? configuredBackend;
  const activeOption =
    BACKEND_OPTIONS.find((o) => o.id === configuredBackend) ?? BACKEND_OPTIONS[0];
  const probe = status?.probe ?? null;
  const pool = status?.poolStatus ?? null;
  const prunableSlots =
    (pool?.warm ?? 0) + (pool?.dirty ?? 0) + (pool?.broken ?? 0) + (status?.initialized ? 1 : 0);

  return (
    <section
      className="settings-group"
      aria-labelledby="settings-subagents-workspace-backend-title"
      data-testid="workspace-backend-section"
    >
      <h2 id="settings-subagents-workspace-backend-title" className="settings-group__title">
        Workspace Isolation Engine
      </h2>
      <div className="ui-card">
        <div className="ui-card__row settings-row">
          <div className="settings-row__copy">
            <h3 className="settings-row__title">Execution Backend</h3>
            <p>{activeOption.description}</p>
            <div className="workspace-backend__meta">
              <span
                className={`workspace-backend__pill${
                  activeBackend === 'kite_space' ? ' workspace-backend__pill--active' : ''
                }`}
                data-testid="workspace-backend-active-badge"
              >
                Active: {activeBackend === 'kite_space' ? 'KiteSpace' : 'Native Git'}
              </span>
              {status?.envOverride && (
                <span
                  className="workspace-backend__pill workspace-backend__pill--warn"
                  data-testid="workspace-backend-env-override"
                >
                  Env override: KITE_WORKSPACE_BACKEND={status.envOverride}
                </span>
              )}
            </div>
            {notice && (
              <p className="settings-note" data-testid="workspace-backend-notice">
                {notice}
              </p>
            )}
            {error && (
              <p className="workspace-backend__error" role="alert">
                {error}
              </p>
            )}
          </div>

          <div className="settings-row__control">
            <fieldset aria-label="Workspace Execution Backend" className="ui-segmented">
              {BACKEND_OPTIONS.map((opt) => {
                const active = configuredBackend === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    aria-pressed={active}
                    className="ui-segmented__item"
                    data-testid={`workspace-backend-option-${opt.id}`}
                    disabled={saving}
                    onClick={() => void handleSelectBackend(opt.id)}
                  >
                    {active && <SegmentedIndicator group="settings-workspace-backend" />}
                    <span>{opt.label}</span>
                  </button>
                );
              })}
            </fieldset>
          </div>
        </div>

        <div className="ui-card__row settings-row">
          <div className="settings-row__copy">
            <h3 className="settings-row__title">Host Capabilities &amp; Warm Pool</h3>
            {loading && !probe ? (
              <p>Probing repository filesystem capabilities…</p>
            ) : probe ? (
              <>
                <p title={probe.stateDir}>
                  Detected on <span className="workspace-backend__mono">{probe.repoRoot}</span>
                </p>
                <div className="workspace-backend__meta" data-testid="workspace-backend-probe">
                  <span className="workspace-backend__pill workspace-backend__pill--accent">
                    Strategy: {formatStrategyLabel(probe.recommendedStrategy)}
                  </span>
                  <span className="workspace-backend__pill">
                    FS: {probe.filesystem} · {probe.os}
                  </span>
                  {probe.packageManagers.length > 0 && (
                    <span className="workspace-backend__pill">
                      Deps: {probe.packageManagers.join(', ')}
                    </span>
                  )}
                  <span className="workspace-backend__pill">
                    Active tx: {probe.activeTransactions}
                  </span>
                  <span className="workspace-backend__pill">
                    Slots: {pool?.warm ?? probe.warmSlots} warm / {pool?.leased ?? 0} leased
                    {(pool?.dirty ?? 0) > 0 ? ` / ${pool?.dirty} dirty` : ''}
                  </span>
                </div>
              </>
            ) : status?.probeError ? (
              <p className="workspace-backend__error">{status.probeError}</p>
            ) : (
              <p>Open a Git repository workspace to inspect CoW and Warm Pool capabilities.</p>
            )}
          </div>

          <div className="settings-row__control workspace-backend__actions">
            <button
              type="button"
              className="workspace-backend__btn"
              data-testid="workspace-backend-refresh-btn"
              disabled={loading || pruning}
              onClick={() => void loadStatus()}
            >
              <RefreshCwIcon size={13} />
              <span>Refresh</span>
            </button>
            <button
              type="button"
              className="workspace-backend__btn"
              data-testid="workspace-backend-prune-btn"
              disabled={pruning || loading || prunableSlots === 0}
              onClick={() => void handlePruneSlots()}
            >
              <TrashIcon size={13} />
              <span>Prune slots</span>
            </button>
          </div>
        </div>
      </div>
    </section>
  );
};
