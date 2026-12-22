// Kite Code — Live Stage Snapshot Store
// Tracks what is currently visible on screen (view, overlays, ThreadGrid splits, selected agent, RightDock)
// so Argos always knows the live application stage before planning UI navigation or splits.

import { THREAD_GRID_CHANGED_EVENT, type ThreadGridChangedDetail } from '../../threadSplitNav';

export interface StageOpenThreadEntry {
  id: string;
  title: string;
}

export interface LiveStageSnapshot {
  workMode: 'chat' | 'code' | 'agent';
  threadSurface: 'thread' | 'agent';
  activeOverlay: 'none' | 'settings' | 'routines' | 'campaigns' | 'marketplace';
  selectedThreadId: string | null;
  selectedThreadTitle?: string | null;
  selectedAgentId: string | null;
  selectedAgentName?: string | null;
  openThreadIds: string[];
  openThreads?: StageOpenThreadEntry[];
  focusedThreadId: string | null;
  splitPaneCount: number;
  sidebarVisible?: boolean;
  rightDockVisible: boolean;
  rightDockScopeKey: string | null;
  rightDockTabs: string[];
  rightDockActiveTab: string | null;
  browserUrl?: string | null;
  browserSurfaceId?: string | null;
  browserTitle?: string | null;
  browserAgentControlled?: boolean;
  browserTakeoverRequested?: boolean;
  browserActiveStepLabel?: string | null;
  updatedAt: number;
}

const DEFAULT_STAGE_SNAPSHOT: LiveStageSnapshot = {
  workMode: 'chat',
  threadSurface: 'thread',
  activeOverlay: 'none',
  selectedThreadId: null,
  selectedThreadTitle: null,
  selectedAgentId: null,
  selectedAgentName: null,
  openThreadIds: [],
  openThreads: [],
  focusedThreadId: null,
  splitPaneCount: 1,
  sidebarVisible: true,
  rightDockVisible: false,
  rightDockScopeKey: null,
  rightDockTabs: [],
  rightDockActiveTab: null,
  browserUrl: null,
  browserSurfaceId: null,
  browserTitle: null,
  browserAgentControlled: false,
  browserTakeoverRequested: false,
  browserActiveStepLabel: null,
  updatedAt: 0,
};

let currentStageSnapshot: LiveStageSnapshot = { ...DEFAULT_STAGE_SNAPSHOT };
const listeners = new Set<() => void>();
let gridListenerAttached = false;

function arraysEqual(a: readonly string[], b: readonly string[]): boolean {
  if (a === b) return true;
  if (a.length !== b.length) return false;
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function openThreadsEqual(
  a?: readonly StageOpenThreadEntry[],
  b?: readonly StageOpenThreadEntry[]
): boolean {
  const left = a ?? [];
  const right = b ?? [];
  if (left.length !== right.length) return false;
  for (let i = 0; i < left.length; i += 1) {
    if (left[i].id !== right[i].id || left[i].title !== right[i].title) {
      return false;
    }
  }
  return true;
}

function snapshotsEqual(a: LiveStageSnapshot, b: LiveStageSnapshot): boolean {
  return (
    a.workMode === b.workMode &&
    a.threadSurface === b.threadSurface &&
    a.activeOverlay === b.activeOverlay &&
    a.selectedThreadId === b.selectedThreadId &&
    (a.selectedThreadTitle ?? null) === (b.selectedThreadTitle ?? null) &&
    a.selectedAgentId === b.selectedAgentId &&
    (a.selectedAgentName ?? null) === (b.selectedAgentName ?? null) &&
    a.focusedThreadId === b.focusedThreadId &&
    a.splitPaneCount === b.splitPaneCount &&
    (a.sidebarVisible ?? true) === (b.sidebarVisible ?? true) &&
    a.rightDockVisible === b.rightDockVisible &&
    a.rightDockScopeKey === b.rightDockScopeKey &&
    a.rightDockActiveTab === b.rightDockActiveTab &&
    (a.browserUrl ?? null) === (b.browserUrl ?? null) &&
    (a.browserSurfaceId ?? null) === (b.browserSurfaceId ?? null) &&
    (a.browserTitle ?? null) === (b.browserTitle ?? null) &&
    Boolean(a.browserAgentControlled) === Boolean(b.browserAgentControlled) &&
    Boolean(a.browserTakeoverRequested) === Boolean(b.browserTakeoverRequested) &&
    (a.browserActiveStepLabel ?? null) === (b.browserActiveStepLabel ?? null) &&
    arraysEqual(a.openThreadIds, b.openThreadIds) &&
    openThreadsEqual(a.openThreads, b.openThreads) &&
    arraysEqual(a.rightDockTabs, b.rightDockTabs)
  );
}

function ensureThreadGridListener(): void {
  if (gridListenerAttached || typeof window === 'undefined') return;
  gridListenerAttached = true;
  window.addEventListener(THREAD_GRID_CHANGED_EVENT, (event: Event) => {
    const detail = (event as CustomEvent<ThreadGridChangedDetail | undefined>).detail;
    if (!detail) return;
    const openThreadIds = Array.isArray(detail.openThreadIds)
      ? detail.openThreadIds.filter((id): id is string => typeof id === 'string' && id.trim().length > 0)
      : [];
    const splitPaneCount =
      typeof detail.visiblePaneCount === 'number' && Number.isFinite(detail.visiblePaneCount)
        ? Math.max(1, detail.visiblePaneCount)
        : Math.max(1, openThreadIds.length);
    publishStageSnapshot({
      openThreadIds,
      focusedThreadId: detail.focusedThreadId ?? null,
      splitPaneCount,
    });
  });
}

export function publishStageSnapshot(patch: Partial<LiveStageSnapshot>): LiveStageSnapshot {
  ensureThreadGridListener();
  const candidate: LiveStageSnapshot = {
    ...currentStageSnapshot,
    ...patch,
    openThreadIds: patch.openThreadIds ? [...patch.openThreadIds] : currentStageSnapshot.openThreadIds,
    openThreads: patch.openThreads
      ? patch.openThreads.map((entry) => ({ id: entry.id, title: entry.title }))
      : currentStageSnapshot.openThreads,
    rightDockTabs: patch.rightDockTabs ? [...patch.rightDockTabs] : currentStageSnapshot.rightDockTabs,
    updatedAt: Date.now(),
  };
  if (snapshotsEqual(currentStageSnapshot, candidate)) {
    return currentStageSnapshot;
  }
  currentStageSnapshot = candidate;
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // Isolate subscriber exceptions so stage updates remain reliable
    }
  }
  return currentStageSnapshot;
}

export function getLiveStageSnapshot(): LiveStageSnapshot {
  ensureThreadGridListener();
  return currentStageSnapshot;
}

export function subscribeStageSnapshot(listener: () => void): () => void {
  ensureThreadGridListener();
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function resetStageSnapshotForTests(): void {
  currentStageSnapshot = { ...DEFAULT_STAGE_SNAPSHOT };
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // Ignore subscriber reset errors in tests
    }
  }
}

function clampInline(text: string | null | undefined, maxChars: number): string {
  const clean = (text || '').replace(/\s+/g, ' ').trim();
  if (!clean) return '';
  if (clean.length <= maxChars) return clean;
  if (maxChars <= 1) return clean.slice(0, maxChars);
  return `${clean.slice(0, maxChars - 1).trimEnd()}…`;
}

/**
 * Formats the live UI stage into a compact `< 70`-token one-liner for planner & Realtime prompts.
 */
export function formatStageSnapshotForPrompt(snap?: LiveStageSnapshot | null): string {
  if (!snap) return '';
  const viewLabel =
    snap.activeOverlay !== 'none'
      ? `${snap.workMode}/${snap.activeOverlay}`
      : snap.workMode === 'chat'
        ? snap.threadSurface === 'agent'
          ? 'agents-chat'
          : 'threads'
        : snap.workMode;

  const parts: string[] = [`vista=${viewLabel}`];

  if (snap.splitPaneCount > 1 || snap.openThreadIds.length > 1) {
    const count = Math.max(snap.splitPaneCount, snap.openThreadIds.length);
    const titleById = new Map<string, string>();
    for (const entry of snap.openThreads || []) {
      if (entry.id && entry.title) {
        titleById.set(entry.id, entry.title);
      }
    }
    const paneLabels = snap.openThreadIds.slice(0, 3).map((id, idx) => {
      const title =
        titleById.get(id) ||
        (id === snap.selectedThreadId ? snap.selectedThreadTitle : null) ||
        id;
      const focusTag = id === snap.focusedThreadId ? '*' : '';
      return `${idx + 1}:"${clampInline(title, 18)}"${focusTag}`;
    });
    if (paneLabels.length > 0) {
      parts.push(`splits=${count}[${paneLabels.join(',')}]`);
    } else {
      const focusLabel = snap.selectedThreadTitle
        ? clampInline(snap.selectedThreadTitle, 28)
        : snap.focusedThreadId || snap.selectedThreadId || 'sin-foco';
      parts.push(`splits=${count}(foco:${focusLabel})`);
    }
  } else if (snap.selectedThreadId || snap.selectedThreadTitle) {
    const label = snap.selectedThreadTitle
      ? clampInline(snap.selectedThreadTitle, 32)
      : snap.selectedThreadId!;
    parts.push(`hilo="${label}"`);
  }

  if (snap.selectedAgentId || snap.selectedAgentName) {
    const agentLabel = clampInline(snap.selectedAgentName || snap.selectedAgentId, 26);
    parts.push(`agente="${agentLabel}"`);
  }

  if (snap.sidebarVisible === false) {
    parts.push('izq=cerrada');
  }

  if (snap.rightDockVisible) {
    const tabPart = snap.rightDockActiveTab || snap.rightDockTabs[0] || 'abierto';
    const extraTabs =
      snap.rightDockTabs.length > 1 ? `[${snap.rightDockTabs.slice(0, 4).join(',')}]` : '';
    parts.push(`dock=${tabPart}${extraTabs}`);
  } else {
    parts.push('dock=cerrado');
  }

  if (snap.browserUrl || snap.browserSurfaceId) {
    const base = snap.browserUrl
      ? clampInline(snap.browserUrl, 40)
      : clampInline(snap.browserSurfaceId, 24);
    const statusTag = snap.browserTakeoverRequested
      ? '[takeover]'
      : snap.browserActiveStepLabel
        ? `[step:${clampInline(snap.browserActiveStepLabel, 18)}]`
        : snap.browserAgentControlled
          ? '[agent-live]'
          : '';
    parts.push(`browser=${base}${statusTag}`);
  }

  const line = parts.join(' | ');
  return line.length <= 240 ? line : `${line.slice(0, 239)}…`;
}
