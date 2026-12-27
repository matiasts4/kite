import React, { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeftRight,
  Flame,
  Layers,
  Plus,
  RefreshCw,
  Terminal,
  Trash2,
} from 'lucide-react';
import { useMessages } from '../../../lib/i18n';
import { modsSecondaryAndArgosUiMessages } from '../../../lib/i18n/messages/modsSecondaryAndArgosUi';
import {
  abortWorkspaceSpace,
  beginWorkspaceSpace,
  inspectWorkspaceSpaceDiff,
  landWorkspaceSpace,
  pruneWorkspaceSlots,
  setWorkspaceBackend,
  warmWorkspaceSlots,
  type KiteSpaceStrategy,
  type WorkspaceBackendKind,
  type WorkspaceSpaceItem,
} from '../../../lib/ipc/workspaceBackend';
import { dispatchModIntent } from '../../../lib/mods/modIntentDispatcher';
import type { ModRendererProps } from '../../../lib/mods/modRendererRegistry';
import type { ModTone } from '../../../lib/mods/modTypes';
import { useModHostSlice } from '../../../lib/mods/useModHostSlice';
import { PanelHeader, PanelShell } from '../../ui/PanelPrimitives';
import { KiteSpaceSpaceCard } from './KiteSpaceSpaceCard';
import {
  refreshKiteSpaceSpaces,
  setKiteSpaceSpacesSnapshot,
  useKiteSpaceSpacesSnapshot,
} from './kiteSpaceSpacesStore';
import { isWindowVisiblyActive, subscribeWindowResume } from '../../app/windowVisibility';
import './high-utility-mods.css';
import '../titlebar-mod-pills.css';
import './kite-space-spaces.css';

const IDLE_REFRESH_MS = 18_000;

function formatStrategyLabel(strategy?: KiteSpaceStrategy | null): string {
  switch (strategy) {
    case 'warm-pool':
      return 'Warm Pool';
    case 'cow-reflink':
      return 'CoW Reflink';
    case 'overlayfs':
      return 'OverlayFS';
    case 'plain-worktree':
      return 'Worktree';
    default:
      return '';
  }
}

function formatError(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function quoteTerminalCdCommand(targetPath: string): string {
  const escaped = targetPath.replace(/'/g, "''");
  return `cd '${escaped}'`;
}

export const KiteSpaceSpacesMod: React.FC<ModRendererProps> = ({
  region,
  slot,
  workspaceId,
  onOpenInDock,
}) => {
  const { locale } = useMessages(modsSecondaryAndArgosUiMessages);
  const git = useModHostSlice('git');
  const session = useModHostSlice('session');
  const snapshot = useKiteSpaceSpacesSnapshot();

  const [intentInput, setIntentInput] = useState('');
  const [refreshing, setRefreshing] = useState(false);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; danger?: boolean } | null>(null);
  const [expandedDiffTxId, setExpandedDiffTxId] = useState<string | null>(null);
  const [diffByTx, setDiffByTx] = useState<Record<string, { content: string; truncated: boolean }>>({});
  const [confirmDiscardTxId, setConfirmDiscardTxId] = useState<string | null>(null);

  const workspacePath = useMemo(() => {
    const main = git.worktrees.find((w) => w.isMain && w.path.trim());
    if (main) return main.path.trim();
    const first = git.worktrees.find((w) => w.path.trim());
    return first ? first.path.trim() : null;
  }, [git.worktrees]);

  const effectiveWorkspaceId = workspaceId ?? session.workspaceId ?? git.workspaceId ?? null;

  const loadSpaces = useCallback(async () => {
    setRefreshing(true);
    try {
      await refreshKiteSpaceSpaces(workspacePath);
    } finally {
      setRefreshing(false);
    }
  }, [workspacePath]);

  useEffect(() => {
    if (isWindowVisiblyActive()) {
      void loadSpaces();
    }
    const poll = () => {
      if (!isWindowVisiblyActive()) return;
      void loadSpaces();
    };
    const timer = window.setInterval(poll, IDLE_REFRESH_MS);
    const unsubResume = subscribeWindowResume(poll);
    return () => {
      window.clearInterval(timer);
      unsubResume();
    };
  }, [loadSpaces]);

  const data = snapshot.data;
  const activeBackend: WorkspaceBackendKind = data?.activeBackend ?? 'native_git';
  const isKiteSpace = activeBackend === 'kite_space';
  const backendLabel = isKiteSpace ? 'KiteSpace' : 'Native Git';
  const strategyLabel = formatStrategyLabel(data?.probe?.recommendedStrategy);
  const warmCount = data?.poolStatus?.warm ?? data?.probe?.warmSlots ?? 0;
  const leasedCount = data?.poolStatus?.leased ?? 0;
  const dirtyPoolCount = data?.poolStatus?.dirty ?? 0;
  const spaces = data?.spaces ?? [];
  const overlaps = spaces.length >= 2 ? (data?.overlaps ?? []) : [];
  const hasConflictLikely = overlaps.some(
    (o) => o.severity === 'conflict_likely' || o.symbolConflicts.length > 0,
  );
  const hasNeedsAction = spaces.some((s) => s.needsAction) || dirtyPoolCount > 0;

  const tone: ModTone =
    snapshot.error || hasConflictLikely
      ? 'danger'
      : hasNeedsAction || overlaps.length > 0
        ? 'warn'
        : isKiteSpace
          ? 'ok'
          : 'neutral';

  const isEs = locale === 'es';
  const copy = {
    title: isEs ? 'Espacios' : 'Spaces',
    intentPlaceholder: isEs ? 'Objetivo del espacio aislado' : 'Isolated space intent',
    newChat: isEs ? 'Chat' : 'Chat',
    newTerminal: isEs ? 'Terminal' : 'Terminal',
    warmBtn: isEs ? 'Warm +2' : 'Warm +2',
    pruneBtn: isEs ? 'Prune' : 'Prune',
    switchBackend: isKiteSpace
      ? isEs
        ? 'Native Git'
        : 'Native Git'
      : 'KiteSpace',
    refreshAria: isEs ? 'Actualizar espacios' : 'Refresh spaces',
    emptyTitle: isEs
      ? 'Sin espacios aislados activos'
      : 'No active isolated spaces',
    emptyHint: isEs
      ? 'Crea un espacio para abrir un Chat o Terminal aislado del checkout principal y luego aterrizar o descartar.'
      : 'Create a space to open an isolated Chat or Terminal, then inspect diff, land, or discard cleanly.',
    openChat: isEs ? 'Chat' : 'Chat',
    openTerminal: isEs ? 'Terminal' : 'Terminal',
    diff: isEs ? 'Diff' : 'Diff',
    land: isEs ? 'Land' : 'Land',
    discard: isEs ? 'Descartar' : 'Discard',
    confirmDiscard: isEs
      ? 'Tiene cambios sin aterrizar. ¿Descartar y reciclar?'
      : 'Unmerged edits present. Discard and recycle?',
    confirmYes: isEs ? 'Sí, descartar' : 'Discard',
    cancel: isEs ? 'Cancelar' : 'Cancel',
    needsAction: isEs ? 'Sin aterrizar' : 'Unmerged',
    clean: isEs ? 'Limpio' : 'Clean',
    filesChanged: (n: number) =>
      isEs ? `${n} ${n === 1 ? 'archivo' : 'archivos'}` : `${n} ${n === 1 ? 'file' : 'files'}`,
    conflictBanner: (n: number) =>
      isEs
        ? `${n} ${n === 1 ? 'conflicto entre espacios' : 'conflictos entre espacios'}`
        : `${n} ${n === 1 ? 'peer overlap' : 'peer overlaps'}`,
    noDiff: isEs ? 'Sin cambios respecto a la base.' : 'No file changes vs base.',
    warmedNotice: (n: number) =>
      isEs ? `${n} slots pre-calentados en el pool` : `Warmed ${n} slots in pool`,
    prunedNotice: (recycled: number, removed: number) =>
      isEs
        ? `Prune listo: ${recycled} reciclados, ${removed} eliminados`
        : `Pruned: ${recycled} recycled, ${removed} removed`,
    landedNotice: (n: number, recycled: boolean) =>
      isEs
        ? `Aterrizado (${n} archivos)${recycled ? ' · slot reciclado' : ''}`
        : `Landed ${n} file(s)${recycled ? ' · slot recycled' : ''}`,
    discardedNotice: (recycled: boolean) =>
      isEs
        ? recycled
          ? 'Espacio descartado y slot reciclado'
          : 'Espacio descartado'
        : recycled
          ? 'Space discarded and slot recycled'
          : 'Space discarded',
    createdNotice: (reused: boolean) =>
      isEs
        ? reused
          ? 'Espacio abierto desde warm-pool'
          : 'Espacio aislado creado'
        : reused
          ? 'Space leased from warm pool'
          : 'Isolated space created',
  };

  const isBusy = refreshing || busyAction !== null;

  const openSpaceTerminal = useCallback((spacePath: string) => {
    dispatchModIntent('panel.open:terminal', {
      explicitUserGesture: true,
      sourceModId: 'kitespace-spaces',
    });
    if (typeof window !== 'undefined') {
      window.dispatchEvent(
        new CustomEvent('kite:terminal-run-command', {
          detail: {
            command: quoteTerminalCdCommand(spacePath),
            workspacePath: spacePath,
          },
        }),
      );
    }
  }, []);

  const handleCreateSpace = async (mode: 'chat' | 'terminal') => {
    setBusyAction(`create:${mode}`);
    setNotice(null);
    try {
      const res = await beginWorkspaceSpace({
        workspacePath,
        workspaceId: effectiveWorkspaceId,
        intent: intentInput.trim() || (mode === 'chat' ? 'Solo Space Chat' : 'Solo Space Terminal'),
        mode,
      });
      if (!res?.ok) return;
      setIntentInput('');
      setNotice({ text: copy.createdNotice(res.space.reusedWarmSlot) });
      if (mode === 'chat' && res.threadId) {
        dispatchModIntent(
          { type: 'thread.focus', threadId: res.threadId },
          { explicitUserGesture: true, sourceModId: 'kitespace-spaces' },
        );
      } else if (mode === 'terminal' && res.space.workspacePath) {
        openSpaceTerminal(res.space.workspacePath);
      }
      await refreshKiteSpaceSpaces(workspacePath);
    } catch (err) {
      setNotice({ text: formatError(err), danger: true });
    } finally {
      setBusyAction(null);
    }
  };

  const handleWarmPool = async () => {
    setBusyAction('warm');
    setNotice(null);
    try {
      const res = await warmWorkspaceSlots(workspacePath, 2);
      if (res?.ok) {
        setNotice({ text: copy.warmedNotice(res.warmedCount) });
        await refreshKiteSpaceSpaces(workspacePath);
      }
    } catch (err) {
      setNotice({ text: formatError(err), danger: true });
    } finally {
      setBusyAction(null);
    }
  };

  const handlePrune = async () => {
    setBusyAction('prune');
    setNotice(null);
    try {
      const res = await pruneWorkspaceSlots(workspacePath);
      if (res?.ok) {
        setNotice({ text: copy.prunedNotice(res.prune.slotsRecycled, res.prune.slotsRemoved) });
        await refreshKiteSpaceSpaces(workspacePath);
      }
    } catch (err) {
      setNotice({ text: formatError(err), danger: true });
    } finally {
      setBusyAction(null);
    }
  };

  const handleToggleBackend = async () => {
    setBusyAction('backend');
    setNotice(null);
    try {
      const next: WorkspaceBackendKind = isKiteSpace ? 'native_git' : 'kite_space';
      const updated = await setWorkspaceBackend(next, workspacePath);
      if (updated) {
        setKiteSpaceSpacesSnapshot({
          data: data
            ? {
                ...data,
                activeBackend: updated.activeBackend,
                configuredBackend: updated.configuredBackend,
                poolStatus: updated.poolStatus ?? data.poolStatus,
                probe: updated.probe ?? data.probe,
              }
            : null,
          error: updated.probeError ?? null,
        });
        await refreshKiteSpaceSpaces(workspacePath);
      }
    } catch (err) {
      setNotice({ text: formatError(err), danger: true });
    } finally {
      setBusyAction(null);
    }
  };

  const handleToggleDiff = async (space: WorkspaceSpaceItem) => {
    if (expandedDiffTxId === space.txId) {
      setExpandedDiffTxId(null);
      return;
    }
    setExpandedDiffTxId(space.txId);
    setBusyAction(`diff:${space.txId}`);
    try {
      const res = await inspectWorkspaceSpaceDiff({
        txId: space.txId,
        workspacePath,
        mode: 'diff',
      });
      if (res?.ok) {
        setDiffByTx((prev) => ({
          ...prev,
          [space.txId]: {
            content: res.inspect.content,
            truncated: res.inspect.truncated,
          },
        }));
      }
    } catch (err) {
      setNotice({ text: formatError(err), danger: true });
    } finally {
      setBusyAction(null);
    }
  };

  const handleLand = async (space: WorkspaceSpaceItem) => {
    setBusyAction(`land:${space.txId}`);
    setNotice(null);
    try {
      const res = await landWorkspaceSpace({
        txId: space.txId,
        workspacePath,
        mode: 'apply-working-tree',
      });
      if (!res) return;
      if (res.conflict || !res.ok) {
        setNotice({ text: res.error || 'Land conflict — space preserved', danger: true });
      } else {
        setExpandedDiffTxId((prev) => (prev === space.txId ? null : prev));
        setConfirmDiscardTxId((prev) => (prev === space.txId ? null : prev));
        setNotice({
          text: copy.landedNotice(
            res.landed?.filesChanged.length ?? 0,
            Boolean(res.landed?.slotRecycled),
          ),
        });
      }
      await refreshKiteSpaceSpaces(workspacePath);
    } catch (err) {
      setNotice({ text: formatError(err), danger: true });
    } finally {
      setBusyAction(null);
    }
  };

  const handleDiscard = async (space: WorkspaceSpaceItem, confirmedDirty: boolean) => {
    if (space.dirtyCount > 0 && !confirmedDirty) {
      setConfirmDiscardTxId(space.txId);
      return;
    }
    setBusyAction(`discard:${space.txId}`);
    setNotice(null);
    try {
      const res = await abortWorkspaceSpace({
        txId: space.txId,
        workspacePath,
        discardDirty: confirmedDirty || space.dirtyCount === 0,
      });
      if (!res) return;
      if (res.dirtyBlocked) {
        setConfirmDiscardTxId(space.txId);
        return;
      }
      setConfirmDiscardTxId(null);
      setExpandedDiffTxId((prev) => (prev === space.txId ? null : prev));
      setNotice({ text: copy.discardedNotice(Boolean(res.aborted?.slotRecycled)) });
      await refreshKiteSpaceSpaces(workspacePath);
    } catch (err) {
      setNotice({ text: formatError(err), danger: true });
    } finally {
      setBusyAction(null);
    }
  };

  if (region === 'status-bar' && slot !== 'titlebar.pill') {
    return (
      <button
        type="button"
        className={`hum-status-chip hum-tone--${tone}`}
        data-testid="kitespace-spaces-statusbar"
        onClick={onOpenInDock ?? (() => void loadSpaces())}
        title={`${copy.title} · ${backendLabel} · ${warmCount}w / ${spaces.length} active`}
      >
        <span className="hum-dot" aria-hidden="true" />
        <span>
          {copy.title} {warmCount}w/{spaces.length}a
          {overlaps.length > 0 ? ` · ${overlaps.length}!` : ''}
        </span>
      </button>
    );
  }

  const body = (
    <div className="ks-spaces" data-testid="kitespace-spaces-content">
      {/* Compact Pool Bar */}
      <div className="ks-pool-bar" data-testid="kitespace-spaces-pool-bar">
        <div className="ks-pool-bar__meta">
          <span
            className={`hum-badge hum-tone--${isKiteSpace ? 'ok' : 'neutral'}`}
            data-testid="kitespace-spaces-backend-badge"
          >
            {backendLabel}
            {strategyLabel ? ` · ${strategyLabel}` : ''}
          </span>
          <span className="ks-pool-bar__counts" data-testid="kitespace-spaces-counts">
            <span>{warmCount}w</span>
            <span>·</span>
            <span>{leasedCount}l</span>
            {dirtyPoolCount > 0 ? (
              <>
                <span>·</span>
                <span className="hum-tone--warn">{dirtyPoolCount}d</span>
              </>
            ) : null}
          </span>
        </div>

        <div className="ks-pool-bar__actions">
          <button
            type="button"
            className="hum-btn"
            data-testid="kitespace-spaces-warm-btn"
            disabled={isBusy}
            onClick={() => void handleWarmPool()}
            title={copy.warmBtn}
          >
            <Flame size={12} aria-hidden="true" />
            <span>{copy.warmBtn}</span>
          </button>
          <button
            type="button"
            className="hum-btn"
            data-testid="kitespace-spaces-prune-btn"
            disabled={isBusy}
            onClick={() => void handlePrune()}
            title={copy.pruneBtn}
          >
            <Trash2 size={12} aria-hidden="true" />
            <span>{copy.pruneBtn}</span>
          </button>
          <button
            type="button"
            className="hum-btn hum-btn--ghost"
            data-testid="kitespace-spaces-toggle-backend-btn"
            disabled={isBusy}
            onClick={() => void handleToggleBackend()}
            title={copy.switchBackend}
          >
            <ArrowLeftRight size={12} aria-hidden="true" />
            <span>{copy.switchBackend}</span>
          </button>
          <button
            type="button"
            className="hum-icon-btn"
            data-testid="kitespace-spaces-refresh-btn"
            aria-label={copy.refreshAria}
            disabled={isBusy}
            onClick={() => void loadSpaces()}
          >
            <RefreshCw size={12} className={refreshing ? 'tp-spin' : undefined} aria-hidden="true" />
          </button>
        </div>
      </div>

      {/* 1-click New Isolated Space */}
      <div className="ks-create-row" data-testid="kitespace-spaces-create-row">
        <input
          type="text"
          className="ks-create-input"
          data-testid="kitespace-spaces-intent-input"
          placeholder={copy.intentPlaceholder}
          value={intentInput}
          disabled={isBusy}
          onChange={(e) => setIntentInput(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === 'Enter' && !isBusy) {
              void handleCreateSpace('chat');
            }
          }}
        />
        <button
          type="button"
          className="hum-btn hum-btn--accent"
          data-testid="kitespace-spaces-new-chat-btn"
          disabled={isBusy}
          onClick={() => void handleCreateSpace('chat')}
        >
          <Plus size={12} aria-hidden="true" />
          <span>{copy.newChat}</span>
        </button>
        <button
          type="button"
          className="hum-btn"
          data-testid="kitespace-spaces-new-terminal-btn"
          disabled={isBusy}
          onClick={() => void handleCreateSpace('terminal')}
        >
          <Terminal size={12} aria-hidden="true" />
          <span>{copy.newTerminal}</span>
        </button>
      </div>

      {/* Contextual Inline Peer Conflict Banner (only shown when >= 2 spaces overlap) */}
      {overlaps.length > 0 ? (
        <div
          className={`ks-conflict-banner${hasConflictLikely ? '' : ' ks-conflict-banner--advisory'}`}
          role="alert"
          data-testid="kitespace-spaces-conflict-banner"
        >
          <div className="ks-conflict-banner__head">
            <span className="ks-conflict-banner__head-left">
              <AlertTriangle size={12} aria-hidden="true" />
              <span>{copy.conflictBanner(overlaps.length)}</span>
            </span>
            <span className={`hum-badge hum-tone--${hasConflictLikely ? 'danger' : 'warn'}`}>
              {hasConflictLikely ? 'conflict likely' : 'advisory'}
            </span>
          </div>
          <div className="ks-conflict-banner__items">
            {overlaps.slice(0, 4).map((ov) => (
              <React.Fragment key={ov.txId}>
                {ov.symbolConflicts.slice(0, 2).map((sc, idx) => (
                  <span
                    key={`sym-${ov.txId}-${idx}`}
                    className="hum-badge hum-tone--danger hum-mono"
                    data-testid="kitespace-spaces-symbol-conflict"
                  >
                    {sc}
                  </span>
                ))}
                {ov.pathOverlaps.slice(0, 2).map((po, idx) => (
                  <span key={`path-${ov.txId}-${idx}`} className="hum-badge hum-tone--warn hum-mono">
                    {po.path} ↔ @{po.peerAgentId}
                  </span>
                ))}
              </React.Fragment>
            ))}
          </div>
        </div>
      ) : null}

      {notice ? (
        <div
          className={`ks-notice${notice.danger ? ' ks-notice--danger' : ''}`}
          role={notice.danger ? 'alert' : 'status'}
          data-testid="kitespace-spaces-notice"
        >
          {notice.text}
        </div>
      ) : null}

      {snapshot.error ? (
        <div className="ks-notice ks-notice--danger" role="alert" data-testid="kitespace-spaces-error">
          {snapshot.error}
        </div>
      ) : null}

      {/* Actionable Spaces List */}
      {spaces.length === 0 ? (
        <div className="ks-empty" data-testid="kitespace-spaces-empty">
          <strong>{copy.emptyTitle}</strong>
          <span>{copy.emptyHint}</span>
        </div>
      ) : (
        <ul className="hum-list" aria-label={copy.title} data-testid="kitespace-spaces-list">
          {spaces.map((space) => (
            <KiteSpaceSpaceCard
              key={space.txId}
              space={space}
              copy={copy}
              isBusy={isBusy}
              isDiffOpen={expandedDiffTxId === space.txId}
              diffContent={diffByTx[space.txId]?.content}
              isConfirmingDiscard={confirmDiscardTxId === space.txId}
              onOpenChat={(tid) =>
                dispatchModIntent(
                  { type: 'thread.focus', threadId: tid },
                  { explicitUserGesture: true, sourceModId: 'kitespace-spaces' },
                )
              }
              onOpenTerminal={openSpaceTerminal}
              onToggleDiff={(sp) => void handleToggleDiff(sp)}
              onLand={(sp) => void handleLand(sp)}
              onDiscard={(sp, confirmed) => void handleDiscard(sp, confirmed)}
              onCancelDiscard={() => setConfirmDiscardTxId(null)}
            />
          ))}
        </ul>
      )}
    </div>
  );

  if (slot === 'titlebar.pill') {
    return body;
  }

  if (region === 'sidebar' || slot === 'sidebar.mod-dock') {
    return (
      <section
        className="hum-sidebar-card"
        data-testid="kitespace-spaces-sidebar"
        aria-label={copy.title}
      >
        <div className="hum-sidebar-head">
          <button
            type="button"
            className="hum-sidebar-title-btn"
            onClick={onOpenInDock ?? (() => void loadSpaces())}
          >
            <Layers size={13} aria-hidden="true" />
            <span className="hum-sidebar-title-text">{copy.title}</span>
          </button>
          <span className={`hum-badge hum-tone--${tone}`}>
            {warmCount}w / {spaces.length}a
          </span>
        </div>
        {body}
      </section>
    );
  }

  return (
    <PanelShell surface="nested" padded className="hum-panel" data-testid="kitespace-spaces-dock">
      <PanelHeader
        compact
        icon={<Layers size={14} aria-hidden="true" />}
        title={copy.title}
        subtitle={`${backendLabel}${strategyLabel ? ` · ${strategyLabel}` : ''} · ${warmCount}w / ${spaces.length}a`}
      />
      <div className="hum-body">{body}</div>
    </PanelShell>
  );
};

export default KiteSpaceSpacesMod;
