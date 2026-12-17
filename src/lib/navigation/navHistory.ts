import { useCallback, useEffect, useRef, useState } from 'react';

export type NavHistoryKind = 'thread' | 'agent' | 'workspace' | 'code';

export interface NavHistoryEntry {
  kind: NavHistoryKind;
  id: string;
  workspaceId?: string | null;
  label?: string;
  ts: number;
}

export interface NavHistoryState {
  entries: NavHistoryEntry[];
  index: number;
}

export const MAX_NAV_HISTORY_ENTRIES = 50;

export function createNavHistoryState(initial?: NavHistoryEntry): NavHistoryState {
  if (!initial) {
    return { entries: [], index: -1 };
  }
  return { entries: [initial], index: 0 };
}

export function isSameNavTarget(a: NavHistoryEntry, b: NavHistoryEntry): boolean {
  return (
    a.kind === b.kind &&
    a.id === b.id &&
    (a.workspaceId ?? null) === (b.workspaceId ?? null)
  );
}

export function canGoBack(state: NavHistoryState): boolean {
  return state.index > 0 && state.entries.length > 1;
}

export function canGoForward(state: NavHistoryState): boolean {
  return state.index >= 0 && state.index < state.entries.length - 1;
}

export function pushNavEntry(
  state: NavHistoryState,
  entry: Omit<NavHistoryEntry, 'ts'> & { ts?: number },
  maxEntries: number = MAX_NAV_HISTORY_ENTRIES
): NavHistoryState {
  const normalized: NavHistoryEntry = {
    kind: entry.kind,
    id: entry.id,
    ...(entry.workspaceId !== undefined ? { workspaceId: entry.workspaceId } : {}),
    ...(entry.label !== undefined ? { label: entry.label } : {}),
    ts: entry.ts ?? Date.now(),
  };

  const current = state.index >= 0 ? state.entries[state.index] : undefined;
  if (current && isSameNavTarget(current, normalized)) {
    return state;
  }

  const limit = Math.max(1, Math.floor(maxEntries));
  const prefix = state.index >= 0 ? state.entries.slice(0, state.index + 1) : [];
  const nextEntries = [...prefix, normalized];
  const bounded =
    nextEntries.length > limit ? nextEntries.slice(nextEntries.length - limit) : nextEntries;

  return {
    entries: bounded,
    index: bounded.length - 1,
  };
}

export function goBack(state: NavHistoryState): {
  state: NavHistoryState;
  entry: NavHistoryEntry | null;
} {
  if (!canGoBack(state)) {
    return { state, entry: null };
  }
  const nextIndex = state.index - 1;
  return {
    state: {
      entries: state.entries,
      index: nextIndex,
    },
    entry: state.entries[nextIndex] ?? null,
  };
}

export function goForward(state: NavHistoryState): {
  state: NavHistoryState;
  entry: NavHistoryEntry | null;
} {
  if (!canGoForward(state)) {
    return { state, entry: null };
  }
  const nextIndex = state.index + 1;
  return {
    state: {
      entries: state.entries,
      index: nextIndex,
    },
    entry: state.entries[nextIndex] ?? null,
  };
}

function isEditableKeyboardTarget(target: EventTarget | null): boolean {
  if (!target || typeof HTMLElement === 'undefined') return false;
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') {
    return true;
  }
  return Boolean(target.isContentEditable);
}

export interface UseNavigationHistoryOptions {
  maxEntries?: number;
  enableKeyboard?: boolean;
}

export interface UseNavigationHistoryResult {
  state: NavHistoryState;
  currentEntry: NavHistoryEntry | null;
  canBack: boolean;
  canForward: boolean;
  push: (entry: Omit<NavHistoryEntry, 'ts'> & { ts?: number }) => void;
  back: () => NavHistoryEntry | null;
  forward: () => NavHistoryEntry | null;
  clear: () => void;
}

/**
 * Manages bounded back/forward navigation history and binds global Alt+ArrowLeft / Alt+ArrowRight
 * shortcuts while avoiding interference with editable text inputs.
 */
export function useNavigationHistory(
  onNavigate: (entry: NavHistoryEntry) => void,
  opts?: UseNavigationHistoryOptions
): UseNavigationHistoryResult {
  const maxEntries = opts?.maxEntries ?? MAX_NAV_HISTORY_ENTRIES;
  const enableKeyboard = opts?.enableKeyboard ?? true;

  const [state, setState] = useState<NavHistoryState>(() => createNavHistoryState());
  const stateRef = useRef<NavHistoryState>(state);
  stateRef.current = state;

  const onNavigateRef = useRef(onNavigate);
  onNavigateRef.current = onNavigate;

  const push = useCallback(
    (entry: Omit<NavHistoryEntry, 'ts'> & { ts?: number }) => {
      const next = pushNavEntry(stateRef.current, entry, maxEntries);
      stateRef.current = next;
      setState(next);
    },
    [maxEntries]
  );

  const back = useCallback((): NavHistoryEntry | null => {
    const result = goBack(stateRef.current);
    if (!result.entry) return null;
    stateRef.current = result.state;
    setState(result.state);
    onNavigateRef.current(result.entry);
    return result.entry;
  }, []);

  const forward = useCallback((): NavHistoryEntry | null => {
    const result = goForward(stateRef.current);
    if (!result.entry) return null;
    stateRef.current = result.state;
    setState(result.state);
    onNavigateRef.current(result.entry);
    return result.entry;
  }, []);

  const clear = useCallback(() => {
    const empty = createNavHistoryState();
    stateRef.current = empty;
    setState(empty);
  }, []);

  useEffect(() => {
    if (!enableKeyboard || typeof window === 'undefined') return undefined;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented) return;
      if (!event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      if (isEditableKeyboardTarget(event.target)) return;

      event.preventDefault();
      if (event.key === 'ArrowLeft') {
        back();
      } else {
        forward();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [enableKeyboard, back, forward]);

  const currentEntry = state.index >= 0 ? (state.entries[state.index] ?? null) : null;

  return {
    state,
    currentEntry,
    canBack: canGoBack(state),
    canForward: canGoForward(state),
    push,
    back,
    forward,
    clear,
  };
}
