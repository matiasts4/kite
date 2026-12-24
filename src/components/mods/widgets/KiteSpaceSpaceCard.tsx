import React from 'react';
import {
  Check,
  FileDiff,
  MessageSquare,
  Terminal,
  Trash2,
  X,
} from 'lucide-react';
import type { WorkspaceSpaceItem } from '../../../lib/ipc/workspaceBackend';
import type { ModTone } from '../../../lib/mods/modTypes';

export interface KiteSpaceCardCopy {
  openChat: string;
  openTerminal: string;
  diff: string;
  land: string;
  discard: string;
  confirmDiscard: string;
  confirmYes: string;
  needsAction: string;
  clean: string;
  noDiff: string;
  filesChanged: (n: number) => string;
}

export interface KiteSpaceSpaceCardProps {
  space: WorkspaceSpaceItem;
  copy: KiteSpaceCardCopy;
  isBusy: boolean;
  isDiffOpen: boolean;
  diffContent?: string;
  isConfirmingDiscard: boolean;
  onOpenChat: (threadId: string) => void;
  onOpenTerminal: (workspacePath: string) => void;
  onToggleDiff: (space: WorkspaceSpaceItem) => void;
  onLand: (space: WorkspaceSpaceItem) => void;
  onDiscard: (space: WorkspaceSpaceItem, confirmedDirty: boolean) => void;
  onCancelDiscard: () => void;
}

export const KiteSpaceSpaceCard: React.FC<KiteSpaceSpaceCardProps> = ({
  space,
  copy,
  isBusy,
  isDiffOpen,
  diffContent,
  isConfirmingDiscard,
  onOpenChat,
  onOpenTerminal,
  onToggleDiff,
  onLand,
  onDiscard,
  onCancelDiscard,
}) => {
  const statusTone: ModTone =
    space.overlapSeverity === 'conflict_likely'
      ? 'danger'
      : space.needsAction || space.overlapSeverity === 'advisory'
        ? 'warn'
        : space.dirtyCount > 0
          ? 'accent'
          : 'ok';

  return (
    <li
      className={`ks-space-card${space.needsAction ? ' ks-space-card--needs-action' : ''}`}
      data-testid={`kitespace-space-row-${space.txId}`}
    >
      <div className="ks-space-card__head">
        <div className="ks-space-card__identity">
          <span className="ks-space-card__intent" title={space.intent}>
            {space.intent}
          </span>
          <div className="ks-space-card__sub">
            <span>@{space.agentId}</span>
            <span>·</span>
            <span>{space.txId}</span>
            <span>·</span>
            <span>
              {space.dirtyCount > 0 ? copy.filesChanged(space.dirtyCount) : copy.clean}
            </span>
          </div>
        </div>
        <span className={`hum-badge hum-tone--${statusTone}`}>
          {space.needsAction ? copy.needsAction : space.state}
        </span>
      </div>

      {space.topPaths.length > 0 || space.publicDeltas.length > 0 ? (
        <div className="ks-space-card__files">
          {space.topPaths.slice(0, 3).map((fp) => (
            <span key={fp} className="hum-badge hum-tone--neutral hum-mono">
              {fp}
            </span>
          ))}
          {space.publicDeltas.slice(0, 2).map((delta) => (
            <span key={delta} className="hum-badge hum-tone--warn hum-mono">
              {delta}
            </span>
          ))}
        </div>
      ) : null}

      {isConfirmingDiscard ? (
        <div
          className="ks-confirm-strip"
          data-testid={`kitespace-space-confirm-discard-${space.txId}`}
        >
          <span>{copy.confirmDiscard}</span>
          <div className="ks-space-card__action-group">
            <button
              type="button"
              className="hum-btn hum-btn--deny"
              data-testid={`kitespace-space-confirm-discard-yes-${space.txId}`}
              disabled={isBusy}
              onClick={() => onDiscard(space, true)}
            >
              {copy.confirmYes}
            </button>
            <button
              type="button"
              className="hum-btn hum-btn--ghost"
              disabled={isBusy}
              onClick={onCancelDiscard}
            >
              <X size={12} aria-hidden="true" />
            </button>
          </div>
        </div>
      ) : (
        <div className="ks-space-card__actions">
          <div className="ks-space-card__action-group">
            {space.linkedThreadId ? (
              <button
                type="button"
                className="hum-btn"
                data-testid={`kitespace-space-open-chat-${space.txId}`}
                onClick={() => onOpenChat(space.linkedThreadId!)}
              >
                <MessageSquare size={12} aria-hidden="true" />
                <span>{copy.openChat}</span>
              </button>
            ) : null}
            {space.workspacePath ? (
              <button
                type="button"
                className="hum-btn"
                data-testid={`kitespace-space-open-terminal-${space.txId}`}
                onClick={() => onOpenTerminal(space.workspacePath!)}
              >
                <Terminal size={12} aria-hidden="true" />
                <span>{copy.openTerminal}</span>
              </button>
            ) : null}
            <button
              type="button"
              className="hum-btn"
              data-testid={`kitespace-space-diff-${space.txId}`}
              disabled={isBusy}
              onClick={() => onToggleDiff(space)}
            >
              <FileDiff size={12} aria-hidden="true" />
              <span>{copy.diff}</span>
            </button>
          </div>

          <div className="ks-space-card__action-group">
            {space.dirtyCount > 0 ? (
              <button
                type="button"
                className="hum-btn hum-btn--approve"
                data-testid={`kitespace-space-land-${space.txId}`}
                disabled={isBusy}
                onClick={() => onLand(space)}
              >
                <Check size={12} aria-hidden="true" />
                <span>{copy.land}</span>
              </button>
            ) : null}
            <button
              type="button"
              className="hum-btn hum-btn--deny"
              data-testid={`kitespace-space-discard-${space.txId}`}
              disabled={isBusy}
              onClick={() => onDiscard(space, false)}
            >
              <Trash2 size={12} aria-hidden="true" />
              <span>{copy.discard}</span>
            </button>
          </div>
        </div>
      )}

      {isDiffOpen ? (
        <div
          className="ks-diff-drawer"
          data-testid={`kitespace-space-diff-drawer-${space.txId}`}
        >
          <pre className="ks-diff-pre">
            {diffContent?.trim() ? diffContent : copy.noDiff}
          </pre>
        </div>
      ) : null}
    </li>
  );
};
