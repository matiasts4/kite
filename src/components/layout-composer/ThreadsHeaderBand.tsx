import React, { useMemo } from 'react';
import { FileDiff, FolderOpen, LayoutGrid, TerminalSquare } from 'lucide-react';
import { openPanelInRegion } from '../../lib/panels/panelCommands';
import { useModHostSlice } from '../../lib/mods/useModHostSlice';
import { openLayoutsSettings, type LayoutBandBaseProps } from './layoutComposerTypes';

export interface ThreadsHeaderBandProps extends LayoutBandBaseProps {
  onToggleRightDock?: () => void;
  rightDockOpen?: boolean;
}

export const ThreadsHeaderBand: React.FC<ThreadsHeaderBandProps> = ({
  threads,
  selectedThreadId,
  onToggleRightDock,
  rightDockOpen,
}) => {
  const gitSlice = useModHostSlice('git');

  const activeThread = useMemo(
    () => threads.find((t) => t.id === selectedThreadId) ?? null,
    [threads, selectedThreadId]
  );

  const inboxCounts = useMemo(() => {
    let needsYou = 0;
    let working = 0;
    for (const thread of threads) {
      if (
        thread.pendingApproval ||
        thread.pendingUserInput ||
        thread.status === 'waiting' ||
        thread.status === 'error'
      ) {
        needsYou += 1;
      } else if (thread.status === 'running') {
        working += 1;
      }
    }
    return { needsYou, working, total: threads.length };
  }, [threads]);

  const statusTone =
    activeThread?.pendingApproval ||
    activeThread?.pendingUserInput ||
    activeThread?.status === 'waiting' ||
    activeThread?.status === 'error'
      ? 'danger'
      : activeThread?.status === 'running'
        ? 'accent'
        : activeThread?.unread
          ? 'ok'
          : 'neutral';

  const statusText =
    statusTone === 'danger'
      ? 'Needs you'
      : statusTone === 'accent'
        ? 'Working'
        : statusTone === 'ok'
          ? 'Ready'
          : 'Settled';

  const openDockSurface = (panelId: 'diffs' | 'files') => {
    openPanelInRegion(panelId, 'right-dock', { source: 'threads-header' });
  };

  const openTerminalDrawer = () => {
    openPanelInRegion('terminal', 'bottom-drawer', { source: 'threads-header' });
  };

  return (
    <header
      aria-label="Thread triage tools"
      className="lsc-threads-head"
      data-testid="layout-band-threads-header"
    >
      <div className="lsc-threads-head__crumbs">
        <span className={`lsc-threads-head__status lsc-threads-head__status--${statusTone}`}>
          <span className="lsc-threads-head__dot" aria-hidden="true" />
          <span>{statusText}</span>
        </span>
        <span className="lsc-threads-head__divider" aria-hidden="true" />
        <span className="lsc-threads-head__summary">
          {inboxCounts.needsYou > 0 ? `${inboxCounts.needsYou} need you · ` : ''}
          {inboxCounts.working} active · {inboxCounts.total} threads
        </span>
      </div>

      <div className="lsc-threads-head__actions">
        <button
          className="lsc-action-btn"
          data-testid="threads-header-terminal-btn"
          onClick={openTerminalDrawer}
          title="Open Terminal in bottom drawer"
          type="button"
        >
          <TerminalSquare size={12} aria-hidden="true" />
          <span>Terminal</span>
        </button>
        <button
          className="lsc-action-btn"
          data-testid="threads-header-files-btn"
          onClick={() => openDockSurface('files')}
          title="Open Files panel on right"
          type="button"
        >
          <FolderOpen size={12} aria-hidden="true" />
          <span>Files</span>
        </button>
        <button
          aria-pressed={Boolean(rightDockOpen)}
          className={`lsc-action-btn${rightDockOpen ? ' lsc-action-btn--active' : ''}`}
          data-testid="threads-header-diffs-btn"
          onClick={() => {
            if (rightDockOpen && onToggleRightDock) {
              onToggleRightDock();
            } else {
              openDockSurface('diffs');
            }
          }}
          title="Toggle Diff review panel"
          type="button"
        >
          <FileDiff size={12} aria-hidden="true" />
          <span>Diffs{gitSlice.changedCount > 0 ? ` (${gitSlice.changedCount})` : ''}</span>
        </button>
        <button
          aria-label="Layouts & Mods"
          className="lsc-icon-btn"
          data-testid="layout-open-settings-btn"
          onClick={openLayoutsSettings}
          title="Switch layout or open Layouts & Mods"
          type="button"
        >
          <LayoutGrid size={12} aria-hidden="true" />
        </button>
      </div>
    </header>
  );
};
