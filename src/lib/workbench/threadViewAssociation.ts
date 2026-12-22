import { useSyncExternalStore } from 'react';

export const THREAD_VIEW_ASSOCIATION_STORAGE_KEY = 'kite.workbench.thread-views.v1';

interface StoredThreadViewAssociations {
  schemaVersion: 1;
  /** Map of canonical anchor thread ID -> array of >= 2 associated thread IDs (including anchor). */
  groups: Record<string, string[]>;
}

export interface DisassociateThreadResult {
  previousAnchor: string;
  nextAnchor: string | null;
  anchorChanged: boolean;
  previousScopeId: string;
  nextScopeId: string | null;
}

export interface RebindThreadAssociationResult {
  previousAnchor: string;
  nextAnchor: string;
  anchorChanged: boolean;
  previousScopeId: string;
  nextScopeId: string;
}

const groupsByAnchor = new Map<string, Set<string>>();
const anchorByThread = new Map<string, string>();
const listeners = new Set<() => void>();

let hydrated = false;
let version = 0;

function readStorage(): string | null {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return null;
  try {
    return localStorage.getItem(THREAD_VIEW_ASSOCIATION_STORAGE_KEY);
  } catch {
    return null;
  }
}

function writeStorage(payload: StoredThreadViewAssociations | null): void {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return;
  try {
    if (!payload || Object.keys(payload.groups).length === 0) {
      localStorage.removeItem(THREAD_VIEW_ASSOCIATION_STORAGE_KEY);
    } else {
      localStorage.setItem(THREAD_VIEW_ASSOCIATION_STORAGE_KEY, JSON.stringify(payload));
    }
  } catch {
    // Storage may be unavailable or full; in-memory state stays authoritative.
  }
}

function rebuildReverseIndex(): void {
  anchorByThread.clear();
  for (const [anchor, members] of groupsByAnchor.entries()) {
    if (members.size < 2) {
      groupsByAnchor.delete(anchor);
      continue;
    }
    members.add(anchor);
    for (const id of members) {
      anchorByThread.set(id, anchor);
    }
  }
}

function ensureHydrated(): void {
  if (hydrated) return;
  hydrated = true;
  const raw = readStorage();
  if (!raw) return;
  try {
    const parsed = JSON.parse(raw) as Partial<StoredThreadViewAssociations>;
    if (!parsed || typeof parsed.groups !== 'object' || !parsed.groups) return;
    for (const [rawAnchor, rawMembers] of Object.entries(parsed.groups)) {
      const anchor = normalizeThreadViewId(rawAnchor);
      if (!Array.isArray(rawMembers)) continue;
      const members = new Set<string>([anchor]);
      for (const item of rawMembers) {
        if (typeof item === 'string' && item.trim()) {
          members.add(normalizeThreadViewId(item));
        }
      }
      if (members.size >= 2) {
        groupsByAnchor.set(anchor, members);
      }
    }
    rebuildReverseIndex();
  } catch {
    groupsByAnchor.clear();
    anchorByThread.clear();
  }
}

function persistAndNotify(): void {
  const serialized: Record<string, string[]> = {};
  for (const [anchor, members] of groupsByAnchor.entries()) {
    if (members.size >= 2) {
      serialized[anchor] = Array.from(members);
    }
  }
  writeStorage(
    Object.keys(serialized).length > 0
      ? { schemaVersion: 1, groups: serialized }
      : null,
  );
  version += 1;
  for (const listener of listeners) {
    listener();
  }
}

/**
 * Normalizes a thread ID for workbench/dock view scoping.
 * Empty, null, undefined, and `'draft'` map to `'none'` to align with `resolveDockScopeKey('chat', null)`.
 */
export function normalizeThreadViewId(threadId: string | null | undefined): string {
  const trimmed = typeof threadId === 'string' ? threadId.trim() : '';
  if (!trimmed || trimmed === 'draft' || trimmed === 'none') {
    return 'none';
  }
  return trimmed;
}

export function scopeIdForThreadAnchor(anchor: string | null | undefined): string {
  const normalized = normalizeThreadViewId(anchor);
  return `thread:${normalized}`;
}

/**
 * Resolves the canonical view anchor thread ID for a thread.
 * Returns `null` for an unassociated `'none'`/draft view so `resolveDockScopeKey('chat', null)` yields `'thread:none'`.
 */
export function resolveViewAnchorForThread(threadId: string | null | undefined): string | null {
  ensureHydrated();
  const normalized = normalizeThreadViewId(threadId);
  const mapped = anchorByThread.get(normalized);
  if (mapped) {
    return mapped === 'none' ? null : mapped;
  }
  return normalized === 'none' ? null : normalized;
}

/**
 * Returns the canonical Center Workbench & RightDock scope key (`thread:<anchor>`) for a thread.
 */
export function getWorkbenchScopeIdForThread(threadId: string | null | undefined): string {
  return scopeIdForThreadAnchor(resolveViewAnchorForThread(threadId));
}

export function getAssociatedThreadsForView(threadId: string | null | undefined): string[] {
  ensureHydrated();
  const normalized = normalizeThreadViewId(threadId);
  const anchor = anchorByThread.get(normalized);
  if (!anchor) return [normalized];
  return Array.from(groupsByAnchor.get(anchor) ?? [anchor]);
}

export function areThreadsAssociated(
  a: string | null | undefined,
  b: string | null | undefined,
): boolean {
  return getWorkbenchScopeIdForThread(a) === getWorkbenchScopeIdForThread(b);
}

function detachMemberWithoutNotify(member: string): void {
  const existingAnchor = anchorByThread.get(member);
  if (!existingAnchor) return;
  const members = groupsByAnchor.get(existingAnchor);
  anchorByThread.delete(member);
  if (!members) return;
  members.delete(member);
  if (members.size < 2) {
    groupsByAnchor.delete(existingAnchor);
    for (const remaining of members) {
      anchorByThread.delete(remaining);
    }
    return;
  }
  if (existingAnchor === member) {
    const nextAnchor = Array.from(members)[0];
    groupsByAnchor.delete(existingAnchor);
    groupsByAnchor.set(nextAnchor, members);
    for (const remaining of members) {
      anchorByThread.set(remaining, nextAnchor);
    }
  }
}

/**
 * Explicitly fuses `memberThreadId` into the active view of `targetThreadId`.
 * Each thread belongs to at most one active fused view at a time.
 */
export function associateThreadIntoView(
  targetThreadId: string | null | undefined,
  memberThreadId: string | null | undefined,
): string {
  ensureHydrated();
  const target = normalizeThreadViewId(targetThreadId);
  const member = normalizeThreadViewId(memberThreadId);
  const targetAnchor = anchorByThread.get(target) ?? target;
  if (member === targetAnchor || anchorByThread.get(member) === targetAnchor) {
    return targetAnchor;
  }

  detachMemberWithoutNotify(member);

  const members = groupsByAnchor.get(targetAnchor) ?? new Set<string>([targetAnchor]);
  members.add(targetAnchor);
  members.add(member);
  groupsByAnchor.set(targetAnchor, members);
  anchorByThread.set(targetAnchor, targetAnchor);
  anchorByThread.set(member, targetAnchor);

  persistAndNotify();
  return targetAnchor;
}

/**
 * Symmetrically disassociates a closed thread tab from its workbench view.
 * When the closed thread was the view's anchor and another thread remains open,
 * promotes the first remaining thread to anchor so surviving splits and RightDock stay intact.
 */
export function disassociateThreadFromView(
  closedThreadId: string | null | undefined,
  remainingThreadIds?: ReadonlyArray<string>,
): DisassociateThreadResult {
  ensureHydrated();
  const closed = normalizeThreadViewId(closedThreadId);
  const previousAnchor = anchorByThread.get(closed) ?? closed;
  const previousScopeId = scopeIdForThreadAnchor(previousAnchor);
  const existingMembers = groupsByAnchor.get(previousAnchor);

  const normalizedRemaining = remainingThreadIds
    ? Array.from(
        new Set(
          remainingThreadIds
            .map((id) => normalizeThreadViewId(id))
            .filter((id) => id !== closed),
        ),
      )
    : existingMembers
      ? Array.from(existingMembers).filter((id) => id !== closed)
      : [];

  if (!existingMembers && normalizedRemaining.length === 0) {
    return {
      previousAnchor,
      nextAnchor: null,
      anchorChanged: false,
      previousScopeId,
      nextScopeId: null,
    };
  }

  if (normalizedRemaining.length === 0) {
    if (existingMembers) {
      for (const id of existingMembers) {
        anchorByThread.delete(id);
      }
      groupsByAnchor.delete(previousAnchor);
      persistAndNotify();
    }
    return {
      previousAnchor,
      nextAnchor: null,
      anchorChanged: false,
      previousScopeId,
      nextScopeId: null,
    };
  }

  anchorByThread.delete(closed);
  if (existingMembers) {
    existingMembers.delete(closed);
  }

  if (closed === previousAnchor) {
    const nextAnchor = normalizedRemaining[0];
    if (existingMembers) {
      for (const id of existingMembers) {
        anchorByThread.delete(id);
      }
      groupsByAnchor.delete(previousAnchor);
    }
    if (normalizedRemaining.length >= 2) {
      const nextSet = new Set<string>(normalizedRemaining);
      groupsByAnchor.set(nextAnchor, nextSet);
      for (const id of nextSet) {
        anchorByThread.set(id, nextAnchor);
      }
    } else {
      anchorByThread.delete(nextAnchor);
    }
    persistAndNotify();
    return {
      previousAnchor,
      nextAnchor,
      anchorChanged: nextAnchor !== previousAnchor,
      previousScopeId,
      nextScopeId: scopeIdForThreadAnchor(nextAnchor),
    };
  }

  // Closed thread was a non-anchor member; previousAnchor survives.
  if (existingMembers) {
    const survivingSet = new Set<string>([previousAnchor, ...normalizedRemaining]);
    if (survivingSet.size < 2) {
      groupsByAnchor.delete(previousAnchor);
      for (const id of survivingSet) {
        anchorByThread.delete(id);
      }
    } else {
      groupsByAnchor.set(previousAnchor, survivingSet);
      for (const id of survivingSet) {
        anchorByThread.set(id, previousAnchor);
      }
    }
    persistAndNotify();
  }

  return {
    previousAnchor,
    nextAnchor: previousAnchor,
    anchorChanged: false,
    previousScopeId,
    nextScopeId: previousScopeId,
  };
}

/**
 * Rebinds an ephemeral draft thread ID to its materialized real thread ID
 * without losing solo scope continuity or fused view membership.
 */
export function rebindThreadAssociation(
  fromThreadId: string | null | undefined,
  toThreadId: string | null | undefined,
): RebindThreadAssociationResult {
  ensureHydrated();
  const from = normalizeThreadViewId(fromThreadId);
  const to = normalizeThreadViewId(toThreadId);
  const previousAnchor = anchorByThread.get(from) ?? from;
  const previousScopeId = scopeIdForThreadAnchor(previousAnchor);

  if (from === to) {
    return {
      previousAnchor,
      nextAnchor: previousAnchor,
      anchorChanged: false,
      previousScopeId,
      nextScopeId: previousScopeId,
    };
  }

  const members = groupsByAnchor.get(previousAnchor);
  if (!members) {
    return {
      previousAnchor: from,
      nextAnchor: to,
      anchorChanged: true,
      previousScopeId: scopeIdForThreadAnchor(from),
      nextScopeId: scopeIdForThreadAnchor(to),
    };
  }

  members.delete(from);
  members.add(to);
  anchorByThread.delete(from);

  if (previousAnchor === from) {
    groupsByAnchor.delete(previousAnchor);
    if (members.size >= 2) {
      groupsByAnchor.set(to, members);
      for (const id of members) {
        anchorByThread.set(id, to);
      }
    } else {
      anchorByThread.delete(to);
    }
    persistAndNotify();
    return {
      previousAnchor,
      nextAnchor: to,
      anchorChanged: true,
      previousScopeId,
      nextScopeId: scopeIdForThreadAnchor(to),
    };
  }

  anchorByThread.set(to, previousAnchor);
  persistAndNotify();
  return {
    previousAnchor,
    nextAnchor: previousAnchor,
    anchorChanged: false,
    previousScopeId,
    nextScopeId: previousScopeId,
  };
}

export function subscribeThreadViewAssociations(listener: () => void): () => void {
  ensureHydrated();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getAssociationVersion(): number {
  ensureHydrated();
  return version;
}

export function useThreadViewAnchor(threadId: string | null | undefined): string | null {
  useSyncExternalStore(
    subscribeThreadViewAssociations,
    getAssociationVersion,
    getAssociationVersion,
  );
  return resolveViewAnchorForThread(threadId);
}

export function resetThreadViewAssociationsForTests(): void {
  groupsByAnchor.clear();
  anchorByThread.clear();
  hydrated = false;
  writeStorage(null);
  version += 1;
  for (const listener of listeners) {
    listener();
  }
}
