export interface FilesNavHistoryEntry {
  kind: 'file' | 'folder';
  workspaceId: string;
  entryId: string;
  relativePath: string;
  displayName: string;
}

export interface FilesNavHistoryState {
  entries: FilesNavHistoryEntry[];
  index: number;
}

export const MAX_FILES_NAV_HISTORY = 50;

export const EMPTY_FILES_NAV_HISTORY: FilesNavHistoryState = {
  entries: [],
  index: -1,
};

function isSameNavTarget(a: FilesNavHistoryEntry, b: FilesNavHistoryEntry): boolean {
  return (
    a.kind === b.kind &&
    a.workspaceId === b.workspaceId &&
    (a.entryId === b.entryId || a.relativePath === b.relativePath)
  );
}

export function pushNavHistory(
  state: FilesNavHistoryState,
  entry: FilesNavHistoryEntry
): FilesNavHistoryState {
  const current = state.index >= 0 ? state.entries[state.index] : null;
  if (current && isSameNavTarget(current, entry)) {
    return state;
  }

  const base = state.index >= 0 ? state.entries.slice(0, state.index + 1) : [];
  const nextEntries = [...base, entry];
  if (nextEntries.length > MAX_FILES_NAV_HISTORY) {
    nextEntries.splice(0, nextEntries.length - MAX_FILES_NAV_HISTORY);
  }
  return {
    entries: nextEntries,
    index: nextEntries.length - 1,
  };
}

export function stepNavHistory(
  state: FilesNavHistoryState,
  delta: -1 | 1
): { state: FilesNavHistoryState; target: FilesNavHistoryEntry | null } {
  const nextIndex = state.index + delta;
  if (nextIndex < 0 || nextIndex >= state.entries.length) {
    return { state, target: null };
  }
  return {
    state: {
      entries: state.entries,
      index: nextIndex,
    },
    target: state.entries[nextIndex],
  };
}

export function canGoBack(state: FilesNavHistoryState): boolean {
  return state.index > 0;
}

export function canGoForward(state: FilesNavHistoryState): boolean {
  return state.index >= 0 && state.index < state.entries.length - 1;
}

export function peekBackTarget(state: FilesNavHistoryState): FilesNavHistoryEntry | null {
  return state.index > 0 ? state.entries[state.index - 1] ?? null : null;
}

export function peekForwardTarget(state: FilesNavHistoryState): FilesNavHistoryEntry | null {
  return state.index >= 0 && state.index < state.entries.length - 1
    ? state.entries[state.index + 1] ?? null
    : null;
}

export function pruneDeletedFromNavHistory(
  state: FilesNavHistoryState,
  deletedEntryId: string,
  deletedRelativePath: string
): FilesNavHistoryState {
  if (state.entries.length === 0) return state;
  const deduped: FilesNavHistoryEntry[] = [];
  let newIndex = -1;

  for (let i = 0; i < state.entries.length; i += 1) {
    const item = state.entries[i];
    const matchesDeleted =
      item.entryId === deletedEntryId ||
      item.relativePath === deletedRelativePath ||
      (deletedRelativePath !== '' && item.relativePath.startsWith(`${deletedRelativePath}/`));
    if (matchesDeleted) {
      continue;
    }
    const prev = deduped[deduped.length - 1];
    if (!prev || !isSameNavTarget(prev, item)) {
      deduped.push(item);
    }
    if (i <= state.index) {
      newIndex = deduped.length - 1;
    }
  }

  if (deduped.length === 0) {
    return EMPTY_FILES_NAV_HISTORY;
  }
  const clampedIndex = Math.max(0, Math.min(newIndex, deduped.length - 1));
  return {
    entries: deduped,
    index: clampedIndex,
  };
}

export function rebindRenamedInNavHistory(
  state: FilesNavHistoryState,
  oldRelativePath: string,
  newRelativePath: string,
  newEntryId: string,
  newDisplayName: string
): FilesNavHistoryState {
  if (state.entries.length === 0) return state;
  let changed = false;
  const nextEntries = state.entries.map((item) => {
    if (item.relativePath === oldRelativePath) {
      changed = true;
      return {
        ...item,
        entryId: newEntryId,
        relativePath: newRelativePath,
        displayName: newDisplayName,
      };
    }
    if (oldRelativePath !== '' && item.relativePath.startsWith(`${oldRelativePath}/`)) {
      changed = true;
      const suffix = item.relativePath.slice(oldRelativePath.length + 1);
      return {
        ...item,
        relativePath: `${newRelativePath}/${suffix}`,
      };
    }
    return item;
  });

  return changed ? { entries: nextEntries, index: state.index } : state;
}
