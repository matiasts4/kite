import { useEffect, useRef, useState } from 'react';
import {
  recordShelfUndo,
  shelfPlacement,
  SHELF_UNDO_MS,
  undoShelf,
  type ShelfAction,
  type ShelfUndo,
} from '../../views/chat/threadInteraction';
import { asShelfThread, type RosterThread } from './threadRosterHelpers';

export function useThreadRosterUndo(params: {
  listedThreads: RosterThread[];
  onTogglePinThread?: (id: string, pinned: boolean) => void;
  onArchiveThread?: (id: string) => void;
  onDeleteThread?: (id: string) => void;
  onRestoreThread?: (id: string) => void;
}) {
  const {
    listedThreads,
    onTogglePinThread,
    onArchiveThread,
    onDeleteThread,
    onRestoreThread,
  } = params;

  const [shelfUndo, setShelfUndo] = useState<ShelfUndo | null>(null);
  const undoRef = useRef<ShelfUndo | null>(null);

  const rememberUndo = (action: ShelfAction, thread: RosterThread) => {
    const now = Date.now();
    const placement = shelfPlacement(
      listedThreads.map((item) => asShelfThread(item, now)),
      thread.id,
      now,
    );
    if (!placement) return;
    const next = recordShelfUndo(action, thread.id, placement, now);
    undoRef.current = next;
    setShelfUndo(next);
  };

  const runUndo = () => {
    const current = undoRef.current;
    const previous = undoShelf(current, Date.now());
    undoRef.current = null;
    setShelfUndo(null);
    if (!current || !previous) return;
    if (current.action === 'Archive') {
      onRestoreThread?.(current.threadId);
      if (previous.shelf === 'pinned') onTogglePinThread?.(current.threadId, true);
      return;
    }
    if (current.action === 'Pin' || current.action === 'Unpin') {
      onTogglePinThread?.(current.threadId, previous.shelf === 'pinned');
    }
  };

  useEffect(() => {
    if (!shelfUndo) return;
    const timer = window.setTimeout(() => {
      undoRef.current = null;
      setShelfUndo(null);
    }, SHELF_UNDO_MS);
    const onKey = (event: KeyboardEvent) => {
      if (event.shiftKey || event.altKey) return;
      if (!(event.ctrlKey || event.metaKey)) return;
      if (event.key.toLowerCase() !== 'z') return;
      event.preventDefault();
      runUndo();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      window.clearTimeout(timer);
      window.removeEventListener('keydown', onKey);
    };
  }, [shelfUndo]);

  const changePin = (thread: RosterThread, pinned: boolean) => {
    if (!onTogglePinThread) return;
    rememberUndo(pinned ? 'Pin' : 'Unpin', thread);
    onTogglePinThread(thread.id, pinned);
  };

  const archiveThread = (thread: RosterThread) => {
    if (!onArchiveThread && !onDeleteThread) return;
    rememberUndo('Archive', thread);
    if (onArchiveThread) onArchiveThread(thread.id);
    else onDeleteThread?.(thread.id);
  };

  return {
    shelfUndo,
    runUndo,
    changePin,
    archiveThread,
  };
}
