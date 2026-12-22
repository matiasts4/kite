export type LinkOpenMode = 'split' | 'tab';
export type BrowserHostLocation = 'right-dock' | 'center-workbench';

export interface RouterTabRecord {
  tabId: string;
  surfaceId: string;
  url: string;
  title: string;
  host: BrowserHostLocation;
  pinned?: boolean;
  active?: boolean;
  lastActiveAtMs: number;
  isCapturing?: boolean;
  isLocked?: boolean;
  scrollX?: number;
  scrollY?: number;
  freezeFrameSrc?: string | null;
}

export interface LinkClickModifiers {
  shiftKey?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  platform?: 'mac' | 'win' | 'linux';
}

export interface LinkRouteInput {
  url: string;
  openLinksAs: LinkOpenMode;
  tabs: readonly RouterTabRecord[];
  modifiers?: LinkClickModifiers;
  preferredHost?: BrowserHostLocation;
}

export type LinkRouteDecision =
  | {
      action: 'reuse';
      targetTabId: string;
      targetSurfaceId: string;
      targetHost: BrowserHostLocation;
      mode: LinkOpenMode;
      inverted: boolean;
      matchedUrl: string;
    }
  | {
      action: 'open';
      url: string;
      mode: LinkOpenMode;
      inverted: boolean;
      targetHost: BrowserHostLocation;
    }
  | {
      action: 'reject';
      reason: string;
    };

export interface SurfaceMoveInput {
  surfaceId: string;
  tabId: string;
  fromHost: BrowserHostLocation;
  toHost: BrowserHostLocation;
  requestedAtMs?: number;
}

export interface SurfaceMoveDescriptor {
  transferId: string;
  surfaceId: string;
  tabId: string;
  fromHost: BrowserHostLocation;
  toHost: BrowserHostLocation;
  reloadRequired: false;
  preserveDomState: true;
  requestedAtMs: number;
}

export interface MemorySaverConfig {
  enabled: boolean;
  idleTimeoutMs: number;
  minTimeoutMs: number;
  maxTimeoutMs: number;
}

export interface DiscardedSurfaceSnapshot {
  surfaceId: string;
  tabId: string;
  url: string;
  title: string;
  freezeFrameSrc: string | null;
  scrollX: number;
  scrollY: number;
  discardedAtMs: number;
}

export interface MemorySaverState {
  config: MemorySaverConfig;
  discarded: Record<string, DiscardedSurfaceSnapshot>;
}

const ALLOWED_PROTOCOLS = new Set(['http:', 'https:', 'about:', 'file:']);

export const DEFAULT_MEMORY_SAVER_CONFIG: MemorySaverConfig = {
  enabled: true,
  idleTimeoutMs: 15 * 60 * 1000,
  minTimeoutMs: 30 * 1000,
  maxTimeoutMs: 4 * 60 * 60 * 1000,
};

export function invertLinkOpenMode(mode: LinkOpenMode): LinkOpenMode {
  return mode === 'split' ? 'tab' : 'split';
}

export function isLinkModeInvertCombo(modifiers: LinkClickModifiers = {}): boolean {
  if (!modifiers.shiftKey) return false;
  if (modifiers.platform === 'mac') {
    return Boolean(modifiers.metaKey);
  }
  return Boolean(modifiers.ctrlKey);
}

function validateRoutableUrl(rawUrl: string): { ok: true; url: string } | { ok: false; reason: string } {
  const trimmed = rawUrl.trim();
  if (!trimmed) {
    return { ok: false, reason: 'URL cannot be empty.' };
  }
  try {
    const parsed = new URL(trimmed);
    if (!ALLOWED_PROTOCOLS.has(parsed.protocol)) {
      return { ok: false, reason: `Unsupported URL protocol: ${parsed.protocol}` };
    }
    return { ok: true, url: trimmed };
  } catch {
    return { ok: false, reason: 'Invalid URL format.' };
  }
}

export function resolveLinkRoute(input: LinkRouteInput): LinkRouteDecision {
  const validated = validateRoutableUrl(input.url);
  if (!validated.ok) {
    return { action: 'reject', reason: validated.reason };
  }

  const inverted = isLinkModeInvertCombo(input.modifiers);
  const mode = inverted ? invertLinkOpenMode(input.openLinksAs) : input.openLinksAs;
  const preferredHost = input.preferredHost ?? 'center-workbench';

  // Exact-URL reuse avoids spawning duplicate live WebView2 surfaces.
  const exactMatches = input.tabs.filter((tab) => tab.url.trim() === validated.url);
  if (exactMatches.length > 0) {
    const preferredMatch = exactMatches.find((tab) => tab.host === preferredHost);
    const chosen = preferredMatch ?? exactMatches[0]!;
    return {
      action: 'reuse',
      targetTabId: chosen.tabId,
      targetSurfaceId: chosen.surfaceId,
      targetHost: chosen.host,
      mode,
      inverted,
      matchedUrl: validated.url,
    };
  }

  return {
    action: 'open',
    url: validated.url,
    mode,
    inverted,
    targetHost: preferredHost,
  };
}

let transferSequence = 0;

export function buildSurfaceMoveDescriptor(
  input: SurfaceMoveInput
): SurfaceMoveDescriptor | null {
  const surfaceId = input.surfaceId.trim();
  const tabId = input.tabId.trim();
  if (!surfaceId || !tabId) return null;
  if (input.fromHost === input.toHost) return null;

  const requestedAtMs =
    typeof input.requestedAtMs === 'number' && Number.isFinite(input.requestedAtMs)
      ? Math.round(input.requestedAtMs)
      : Date.now();
  transferSequence += 1;

  return {
    transferId: `move-${surfaceId}-${requestedAtMs}-${transferSequence}`,
    surfaceId,
    tabId,
    fromHost: input.fromHost,
    toHost: input.toHost,
    reloadRequired: false,
    preserveDomState: true,
    requestedAtMs,
  };
}

export function clampIdleTimeoutMs(
  timeoutMs: number,
  bounds: Pick<MemorySaverConfig, 'minTimeoutMs' | 'maxTimeoutMs'> = DEFAULT_MEMORY_SAVER_CONFIG
): number {
  if (!Number.isFinite(timeoutMs)) return DEFAULT_MEMORY_SAVER_CONFIG.idleTimeoutMs;
  return Math.min(bounds.maxTimeoutMs, Math.max(bounds.minTimeoutMs, Math.round(timeoutMs)));
}

export function createMemorySaverState(
  overrides: Partial<MemorySaverConfig> = {}
): MemorySaverState {
  const minTimeoutMs = overrides.minTimeoutMs ?? DEFAULT_MEMORY_SAVER_CONFIG.minTimeoutMs;
  const maxTimeoutMs = overrides.maxTimeoutMs ?? DEFAULT_MEMORY_SAVER_CONFIG.maxTimeoutMs;
  const idleTimeoutMs = clampIdleTimeoutMs(
    overrides.idleTimeoutMs ?? DEFAULT_MEMORY_SAVER_CONFIG.idleTimeoutMs,
    { minTimeoutMs, maxTimeoutMs }
  );

  return {
    config: {
      enabled: overrides.enabled ?? DEFAULT_MEMORY_SAVER_CONFIG.enabled,
      idleTimeoutMs,
      minTimeoutMs,
      maxTimeoutMs,
    },
    discarded: {},
  };
}

export function evaluateMemorySaverCandidates(
  tabs: readonly RouterTabRecord[],
  state: MemorySaverState,
  nowMs: number
): RouterTabRecord[] {
  if (!state.config.enabled || !Number.isFinite(nowMs)) return [];

  return tabs
    .filter((tab) => {
      if (state.discarded[tab.surfaceId]) return false;
      if (tab.active || tab.pinned || tab.isCapturing || tab.isLocked) return false;
      if (!Number.isFinite(tab.lastActiveAtMs)) return false;
      return nowMs - tab.lastActiveAtMs >= state.config.idleTimeoutMs;
    })
    .sort((a, b) => a.lastActiveAtMs - b.lastActiveAtMs);
}

export function discardSurface(
  state: MemorySaverState,
  tab: RouterTabRecord,
  nowMs: number
): MemorySaverState {
  if (tab.active || tab.pinned || tab.isCapturing || tab.isLocked) return state;

  const snapshot: DiscardedSurfaceSnapshot = {
    surfaceId: tab.surfaceId,
    tabId: tab.tabId,
    url: tab.url,
    title: tab.title,
    freezeFrameSrc: tab.freezeFrameSrc ?? null,
    scrollX: Number.isFinite(tab.scrollX) ? Math.max(0, Math.round(tab.scrollX!)) : 0,
    scrollY: Number.isFinite(tab.scrollY) ? Math.max(0, Math.round(tab.scrollY!)) : 0,
    discardedAtMs: Math.round(nowMs),
  };

  return {
    ...state,
    discarded: {
      ...state.discarded,
      [tab.surfaceId]: snapshot,
    },
  };
}

export function restoreSurface(
  state: MemorySaverState,
  surfaceId: string
): { state: MemorySaverState; snapshot: DiscardedSurfaceSnapshot | null } {
  const snapshot = state.discarded[surfaceId] ?? null;
  if (!snapshot) return { state, snapshot: null };

  const { [surfaceId]: _removed, ...rest } = state.discarded;
  return {
    state: {
      ...state,
      discarded: rest,
    },
    snapshot,
  };
}
