import React, { useMemo } from 'react';
import { FileDiff, FolderOpen, LayoutGrid, TerminalSquare } from 'lucide-react';
import { openPanelInRegion } from '../../lib/panels/panelCommands';
import { useModHostSlice } from '../../lib/mods/useModHostSlice';
import { openLayoutsSettings, type LayoutBandBaseProps } from './layoutComposerTypes';
import './calm-inbox.css';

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
    activeThread?.status === 'error'
      ? 'error'
      : activeThread?.pendingApproval ||
          activeThread?.pendingUserInput ||
          activeThread?.status === 'waiting'
        ? 'warn'
        : activeThread?.status === 'running'
          ? 'accent'
          : activeThread?.unread
            ? 'ok'
            : 'neutral';

  const statusText =
    statusTone === 'error'
      ? 'Error'
      : statusTone === 'warn'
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
      className="lsc-threads-head ci-threads-head"
      data-testid="layout-band-threads-header"
    >
      <div className="lsc-threads-head__crumbs">
        <span className={`ci-threads-head__status ci-threads-head__status--${statusTone}`}>
          <span className="lsc-threads-head__dot" aria-hidden="true" />
          <span>{statusText}</span>
        </span>
        <span className="ci-header__divider" aria-hidden="true" />
        <span className="ci-threads-head__summary">
          {inboxCounts.needsYou > 0
            ? `${inboxCounts.needsYou} ${inboxCounts.needsYou === 1 ? 'needs' : 'need'} you · `
            : ''}
          {inboxCounts.working} active · {inboxCounts.total} threads
        </span>
      </div>

      <div className="lsc-threads-head__actions">
        <button
          className="ci-drawer-btn"
          data-testid="threads-header-terminal-btn"
          onClick={openTerminalDrawer}
          title="Open terminal in bottom drawer"
          type="button"
        >
          <TerminalSquare size={14} strokeWidth={1.5} aria-hidden="true" />
          <span>Terminal</span>
        </button>
        <button
          className="ci-drawer-btn"
          data-testid="threads-header-files-btn"
          onClick={() => openDockSurface('files')}
          title="Open files panel on right"
          type="button"
        >
          <FolderOpen size={14} strokeWidth={1.5} aria-hidden="true" />
          <span>Files</span>
        </button>
        <button
          aria-pressed={Boolean(rightDockOpen)}
          className="ci-drawer-btn"
          data-testid="threads-header-diffs-btn"
          onClick={() => {
            if (rightDockOpen && onToggleRightDock) {
              onToggleRightDock();
            } else {
              openDockSurface('diffs');
            }
          }}
          title="Toggle diff review panel"
          type="button"
        >
          <FileDiff size={14} strokeWidth={1.5} aria-hidden="true" />
          <span>Diffs</span>
          {gitSlice.changedCount > 0 ? (
            <span className="ci-drawer-btn__count">{gitSlice.changedCount}</span>
          ) : null}
        </button>
        <button
          aria-label="Layouts & Mods"
          className="ci-icon-btn"
          data-testid="layout-open-settings-btn"
          onClick={openLayoutsSettings}
          title="Switch layout or open Layouts & Mods"
          type="button"
        >
          <LayoutGrid size={14} strokeWidth={1.5} aria-hidden="true" />
        </button>
      </div>
    </header>
  );
};
