import { useSyncExternalStore } from 'react';

export type SidebarAgentVisibilityMode = 'auto' | 'pinned-only';

export const SIDEBAR_AGENT_VISIBILITY_STORAGE_KEY = 'kite:sidebar-agent-visibility-mode';
export const SIDEBAR_HIDDEN_AGENTS_STORAGE_KEY = 'kite:sidebar-hidden-agent-ids';
export const SIDEBAR_AGENT_PREFS_CHANGED_EVENT = 'kite:sidebar-agent-prefs-changed';

export interface SidebarAgentPrefsSnapshot {
  visibilityMode: SidebarAgentVisibilityMode;
  hiddenIds: readonly string[];
  hiddenSet: ReadonlySet<string>;
}

const EMPTY_IDS: readonly string[] = Object.freeze([]);
const EMPTY_SET: ReadonlySet<string> = new Set<string>();
const DEFAULT_SNAPSHOT: SidebarAgentPrefsSnapshot = Object.freeze({
  visibilityMode: 'auto',
  hiddenIds: EMPTY_IDS,
  hiddenSet: EMPTY_SET,
});

let cachedKey = '';
let cachedSnapshot: SidebarAgentPrefsSnapshot = DEFAULT_SNAPSHOT;

function normalizeVisibilityMode(raw: unknown): SidebarAgentVisibilityMode {
  return raw === 'pinned-only' ? 'pinned-only' : 'auto';
}

function normalizeHiddenIds(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const trimmed = item.trim();
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    out.push(trimmed);
  }
  return out;
}

export function readSidebarAgentVisibilityMode(): SidebarAgentVisibilityMode {
  if (typeof window === 'undefined') return 'auto';
  try {
    return normalizeVisibilityMode(window.localStorage.getItem(SIDEBAR_AGENT_VISIBILITY_STORAGE_KEY));
  } catch {
    return 'auto';
  }
}

export function readHiddenSidebarAgentIds(): string[] {
  if (typeof window === 'undefined') return [];
  try {
    const raw = window.localStorage.getItem(SIDEBAR_HIDDEN_AGENTS_STORAGE_KEY);
    if (!raw) return [];
    return normalizeHiddenIds(JSON.parse(raw));
  } catch {
    return [];
  }
}

function notifySidebarAgentPrefsChanged(): void {
  if (typeof window === 'undefined') return;
  window.dispatchEvent(new CustomEvent(SIDEBAR_AGENT_PREFS_CHANGED_EVENT));
}

export function writeSidebarAgentVisibilityMode(mode: SidebarAgentVisibilityMode): void {
  const normalized = normalizeVisibilityMode(mode);
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(SIDEBAR_AGENT_VISIBILITY_STORAGE_KEY, normalized);
    } catch {
      // Ignore storage failures in restricted contexts.
    }
    notifySidebarAgentPrefsChanged();
  }
}

export function writeHiddenSidebarAgentIds(ids: readonly string[]): void {
  const normalized = normalizeHiddenIds([...ids]);
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(
        SIDEBAR_HIDDEN_AGENTS_STORAGE_KEY,
        JSON.stringify(normalized),
      );
    } catch {
      // Ignore storage failures in restricted contexts.
    }
    notifySidebarAgentPrefsChanged();
  }
}

export function setSidebarAgentHidden(agentId: string, hidden: boolean): void {
  const trimmed = agentId.trim();
  if (!trimmed) return;
  const current = readHiddenSidebarAgentIds();
  const exists = current.includes(trimmed);
  if (hidden && exists) return;
  if (!hidden && !exists) return;
  const next = hidden
    ? [...current, trimmed]
    : current.filter((id) => id !== trimmed);
  writeHiddenSidebarAgentIds(next);
}

export function unhideAllSidebarAgents(): void {
  if (readHiddenSidebarAgentIds().length === 0) return;
  writeHiddenSidebarAgentIds([]);
}

function getSidebarAgentPrefsSnapshot(): SidebarAgentPrefsSnapshot {
  if (typeof window === 'undefined') return DEFAULT_SNAPSHOT;
  const visibilityMode = readSidebarAgentVisibilityMode();
  const hiddenIds = readHiddenSidebarAgentIds();
  const nextKey = `${visibilityMode}|${hiddenIds.join('\u0000')}`;
  if (cachedKey === nextKey && cachedSnapshot !== null) {
    return cachedSnapshot;
  }
  cachedKey = nextKey;
  if (visibilityMode === 'auto' && hiddenIds.length === 0) {
    cachedSnapshot = DEFAULT_SNAPSHOT;
  } else {
    const frozenIds = Object.freeze([...hiddenIds]);
    cachedSnapshot = Object.freeze({
      visibilityMode,
      hiddenIds: frozenIds,
      hiddenSet: new Set(frozenIds),
    });
  }
  return cachedSnapshot;
}

function getServerSnapshot(): SidebarAgentPrefsSnapshot {
  return DEFAULT_SNAPSHOT;
}

function subscribeSidebarAgentPrefs(onStoreChange: () => void): () => void {
  if (typeof window === 'undefined') return () => {};
  const onStorage = (e: StorageEvent) => {
    if (
      !e.key ||
      e.key === SIDEBAR_AGENT_VISIBILITY_STORAGE_KEY ||
      e.key === SIDEBAR_HIDDEN_AGENTS_STORAGE_KEY
    ) {
      onStoreChange();
    }
  };
  window.addEventListener(SIDEBAR_AGENT_PREFS_CHANGED_EVENT, onStoreChange);
  window.addEventListener('storage', onStorage);
  return () => {
    window.removeEventListener(SIDEBAR_AGENT_PREFS_CHANGED_EVENT, onStoreChange);
    window.removeEventListener('storage', onStorage);
  };
}

export function useSidebarAgentPrefs(): SidebarAgentPrefsSnapshot {
  return useSyncExternalStore(
    subscribeSidebarAgentPrefs,
    getSidebarAgentPrefsSnapshot,
    getServerSnapshot,
  );
}
