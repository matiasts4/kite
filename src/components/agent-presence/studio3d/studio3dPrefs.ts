import { useSyncExternalStore } from 'react';

export type Studio3DQualityMode = 'off' | 'eco' | 'balanced' | 'auto';

export const STUDIO3D_QUALITY_MODES: readonly Studio3DQualityMode[] = [
  'off',
  'eco',
  'balanced',
  'auto',
];

export interface Studio3DQualityProfile {
  readonly mode: Studio3DQualityMode;
  readonly targetFps: number;
  readonly minDpr: number;
  readonly maxDpr: number;
  readonly allowLiveHero: boolean;
  readonly allow3D: boolean;
}

export const STUDIO3D_QUALITY_PROFILES: Readonly<
  Record<Studio3DQualityMode, Studio3DQualityProfile>
> = {
  off: {
    mode: 'off',
    targetFps: 0,
    minDpr: 1.0,
    maxDpr: 1.0,
    allowLiveHero: false,
    allow3D: false,
  },
  auto: {
    mode: 'auto',
    targetFps: 60,
    minDpr: 1.5,
    maxDpr: 2.0,
    allowLiveHero: true,
    allow3D: true,
  },
  balanced: {
    mode: 'balanced',
    targetFps: 45,
    minDpr: 1.25,
    maxDpr: 1.5,
    allowLiveHero: true,
    allow3D: true,
  },
  eco: {
    mode: 'eco',
    targetFps: 30,
    minDpr: 1.0,
    maxDpr: 1.25,
    allowLiveHero: false,
    allow3D: true,
  },
};

export interface Studio3DPrefsState {
  readonly qualityMode: Studio3DQualityMode;
  readonly perfHudVisible: boolean;
}

export const STUDIO3D_PREFS_STORAGE_KEY = 'kite:studio3d-prefs';
export const STUDIO3D_PREFS_CHANGE_EVENT = 'kite:studio3d-prefs-changed';

const DEFAULT_PREFS: Studio3DPrefsState = {
  qualityMode: 'off',
  perfHudVisible: false,
};

const listeners = new Set<() => void>();
let initialized = false;
let cachedPrefs: Studio3DPrefsState = DEFAULT_PREFS;

function isValidQualityMode(raw: unknown): raw is Studio3DQualityMode {
  return raw === 'off' || raw === 'auto' || raw === 'balanced' || raw === 'eco';
}

function readPrefsFromStorage(): Studio3DPrefsState {
  if (typeof window === 'undefined') return DEFAULT_PREFS;
  try {
    const raw = window.localStorage.getItem(STUDIO3D_PREFS_STORAGE_KEY);
    if (!raw) return DEFAULT_PREFS;
    const parsed = JSON.parse(raw) as Record<string, unknown>;
    if (!parsed || typeof parsed !== 'object') return DEFAULT_PREFS;
    return {
      qualityMode: isValidQualityMode(parsed.qualityMode)
        ? parsed.qualityMode
        : DEFAULT_PREFS.qualityMode,
      perfHudVisible:
        typeof parsed.perfHudVisible === 'boolean'
          ? parsed.perfHudVisible
          : DEFAULT_PREFS.perfHudVisible,
    };
  } catch {
    return DEFAULT_PREFS;
  }
}

function ensureInitialized(): void {
  if (initialized) return;
  initialized = true;
  cachedPrefs = readPrefsFromStorage();
}

function emitChange(): void {
  for (const listener of listeners) {
    try {
      listener();
    } catch {
      // Never allow a subscriber failure to block preference updates
    }
  }
  if (typeof window !== 'undefined') {
    try {
      window.dispatchEvent(
        new CustomEvent<Studio3DPrefsState>(STUDIO3D_PREFS_CHANGE_EVENT, {
          detail: cachedPrefs,
        })
      );
    } catch {
      // Ignore in restricted environments
    }
  }
}

function writePrefs(next: Studio3DPrefsState): void {
  ensureInitialized();
  if (
    next.qualityMode === cachedPrefs.qualityMode &&
    next.perfHudVisible === cachedPrefs.perfHudVisible
  ) {
    return;
  }
  cachedPrefs = next;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(STUDIO3D_PREFS_STORAGE_KEY, JSON.stringify(next));
    } catch {
      // Ignore storage quota errors
    }
  }
  emitChange();
}

export function getStudio3DPrefs(): Studio3DPrefsState {
  ensureInitialized();
  return cachedPrefs;
}

export function getStudio3DQualityProfile(
  mode: Studio3DQualityMode = getStudio3DPrefs().qualityMode
): Studio3DQualityProfile {
  return STUDIO3D_QUALITY_PROFILES[mode] ?? STUDIO3D_QUALITY_PROFILES.off;
}

export function isStudio3DEnabled(
  mode: Studio3DQualityMode = getStudio3DPrefs().qualityMode
): boolean {
  return getStudio3DQualityProfile(mode).allow3D;
}

export function setStudio3DQualityMode(qualityMode: Studio3DQualityMode): void {
  ensureInitialized();
  writePrefs({ ...cachedPrefs, qualityMode });
}

export function setStudio3DPerfHudVisible(perfHudVisible: boolean): void {
  ensureInitialized();
  writePrefs({ ...cachedPrefs, perfHudVisible });
}

export function toggleStudio3DPerfHud(): boolean {
  ensureInitialized();
  const next = !cachedPrefs.perfHudVisible;
  writePrefs({ ...cachedPrefs, perfHudVisible: next });
  return next;
}

export function subscribeStudio3DPrefs(listener: () => void): () => void {
  ensureInitialized();
  listeners.add(listener);
  if (typeof window === 'undefined') {
    return () => {
      listeners.delete(listener);
    };
  }
  const onStorage = (ev: StorageEvent) => {
    if (!ev.key || ev.key === STUDIO3D_PREFS_STORAGE_KEY) {
      cachedPrefs = readPrefsFromStorage();
      listener();
    }
  };
  window.addEventListener('storage', onStorage);
  return () => {
    listeners.delete(listener);
    window.removeEventListener('storage', onStorage);
  };
}

export function useStudio3DPrefs(): Studio3DPrefsState {
  return useSyncExternalStore(
    subscribeStudio3DPrefs,
    getStudio3DPrefs,
    () => DEFAULT_PREFS
  );
}

export function resetStudio3DPrefsForTests(): void {
  initialized = true;
  cachedPrefs = DEFAULT_PREFS;
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.removeItem(STUDIO3D_PREFS_STORAGE_KEY);
    } catch {
      // Ignore
    }
  }
  emitChange();
}
