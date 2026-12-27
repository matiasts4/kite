import React, { useSyncExternalStore } from 'react';
import { ArrowDown } from 'lucide-react';

export interface TranscriptPauseChannel {
  getSnapshot: () => boolean;
  setPaused: (paused: boolean) => void;
  subscribe: (listener: () => void) => () => void;
}

/**
 * Isolated per-pane pause channel so scrolling away from or back to the live edge
 * re-renders only `<JumpToLatestButton />` instead of the entire 1,800-line
 * `SingleThreadPaneInner` subtree.
 */
export function createTranscriptPauseChannel(initialPaused = false): TranscriptPauseChannel {
  let paused = initialPaused;
  const listeners = new Set<() => void>();
  return {
    getSnapshot: () => paused,
    setPaused: (next: boolean) => {
      if (paused === next) return;
      paused = next;
      for (const listener of listeners) {
        listener();
      }
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export interface JumpToLatestButtonProps {
  channel: TranscriptPauseChannel;
  label: string;
  onClick: () => void;
}

export const JumpToLatestButton: React.FC<JumpToLatestButtonProps> = React.memo(
  function JumpToLatestButton({ channel, label, onClick }) {
    const paused = useSyncExternalStore(
      channel.subscribe,
      channel.getSnapshot,
      channel.getSnapshot,
    );
    if (!paused) return null;
    return (
      <button
        type="button"
        className="chat-transcript__jump-latest"
        data-testid="thread-jump-latest"
        onClick={onClick}
      >
        <ArrowDown size={13} strokeWidth={2} aria-hidden="true" />
        <span>{label}</span>
      </button>
    );
  },
);
