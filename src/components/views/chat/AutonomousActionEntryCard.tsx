import React, { useEffect, useState } from 'react';
import { RotateCcw } from 'lucide-react';
import { undoAutonomousAction } from '../../../lib/ipc/chat';
import { CheckIcon } from './ChatIcons';
import type { AutonomousActionLedgerEntry } from './types';

export interface AutonomousActionEntryCardProps {
  entry: AutonomousActionLedgerEntry;
  threadId?: string;
  undoneOverride?: boolean;
  onUndo?: (entryId: string, checkpointRef?: string | null) => void | Promise<void>;
  onUndone?: (entryId: string, checkpointRef?: string | null) => void;
}

/** Displays one autonomous D1 action with its autonomy deciding layer ("why") and one-click Undo. */
export const AutonomousActionEntryCard: React.FC<AutonomousActionEntryCardProps> = ({
  entry,
  threadId,
  undoneOverride = false,
  onUndo,
  onUndone,
}) => {
  const [busy, setBusy] = useState(false);
  const [localUndone, setLocalUndone] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    setLocalUndone(false);
    setErrorMsg(null);
  }, [entry.id, entry.undone]);

  const isUndone = Boolean(entry.undone) || undoneOverride || localUndone;

  const handleUndo = async () => {
    if (busy || isUndone) return;
    setBusy(true);
    setErrorMsg(null);
    try {
      if (onUndo) {
        await onUndo(entry.id, entry.checkpointRef);
      } else if (threadId) {
        const res = await undoAutonomousAction(threadId, entry.id, entry.checkpointRef);
        if (!res?.restored || res.error) {
          throw new Error(res?.error || 'Could not undo autonomous action.');
        }
      } else {
        throw new Error('Thread id is unavailable for undo.');
      }
      setLocalUndone(true);
      onUndone?.(entry.id, entry.checkpointRef);
    } catch (err: unknown) {
      const msg =
        err instanceof Error && err.message.trim()
          ? err.message
          : typeof err === 'string' && err.trim()
            ? err
            : 'Could not undo autonomous action.';
      console.warn('[AutonomousActionEntryCard] Undo failed:', err);
      setErrorMsg(msg);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="chat-autonomous-ledger__item"
      data-testid="autonomous-action-entry"
      data-entry-id={entry.id}
    >
      <div className="chat-autonomous-ledger__row">
        <div className="chat-autonomous-ledger__main">
          <span className="chat-autonomous-ledger__summary">{entry.actionSummary}</span>
          <span
            className="chat-autonomous-ledger__why"
            title={entry.why.decidingLayer}
          >
            {entry.why.decidingLabel}
          </span>
          {entry.why.reason ? (
            <span className="chat-autonomous-ledger__reason">{entry.why.reason}</span>
          ) : null}
        </div>
        {isUndone ? (
          <span className="chat-autonomous-ledger__undone">
            <CheckIcon size={11} />
            <span>Undone</span>
          </span>
        ) : entry.undoable ? (
          <button
            type="button"
            className="chat-autonomous-ledger__undo-btn"
            disabled={busy}
            onClick={() => void handleUndo()}
          >
            <RotateCcw size={11} aria-hidden="true" />
            <span>{busy ? 'Undoing…' : 'Undo'}</span>
          </button>
        ) : null}
      </div>
      {errorMsg ? (
        <p className="chat-autonomous-ledger__error" role="alert">
          {errorMsg}
        </p>
      ) : null}
    </div>
  );
};
