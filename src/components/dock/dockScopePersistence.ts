import {
  STORAGE_KEY_BROWSER,
  STORAGE_KEY_TABS,
  loadInitialTabs,
  persistTabs,
  persistWidth,
} from './dockConfig';
import {
  DEFAULT_BOTTOM_DRAWER_HEIGHT_PX,
  DEFAULT_DOCK_WIDTH,
  DEFAULT_SIDE_DOCK_SPLIT,
  STORAGE_KEY_DOCK_SCOPES,
  STORAGE_KEY_VISIBLE,
  sanitizeScopeState,
  type DockScopeKey,
  type DockScopeState,
  type StoredScopesPayload,
} from './dockScopeHelpers';

export interface StorageFingerprint {
  scopes: string | null;
  tabs: string | null;
  browser: string | null;
  visible: string | null;
}

export interface HydratedPreLayoutSnapshot {
  activeLayoutId: string;
  scopes: Map<DockScopeKey, DockScopeState | null>;
}

export function getStorageLength(): number {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return -1;
  try {
    return localStorage.length;
  } catch {
    return -1;
  }
}

export function readStorageItem(key: string): string | null {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return null;
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

export function writeStorageItem(key: string, value: string): void {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return;
  try {
    localStorage.setItem(key, value);
  } catch {
    // Storage can be full or unavailable.
  }
}

export function captureStorageFingerprint(): StorageFingerprint {
  return {
    scopes: readStorageItem(STORAGE_KEY_DOCK_SCOPES),
    tabs: readStorageItem(STORAGE_KEY_TABS),
    browser: readStorageItem(STORAGE_KEY_BROWSER),
    visible: readStorageItem(STORAGE_KEY_VISIBLE),
  };
}

export function sameStorageFingerprint(a: StorageFingerprint | null, b: StorageFingerprint): boolean {
  return (
    a !== null &&
    a.scopes === b.scopes &&
    a.tabs === b.tabs &&
    a.browser === b.browser &&
    a.visible === b.visible
  );
}

function loadRawLegacyWidth(): number {
  const raw = readStorageItem(STORAGE_KEY_BROWSER);
  if (raw) {
    try {
      const parsed = JSON.parse(raw);
      if (typeof parsed?.width === 'number' && Number.isFinite(parsed.width)) {
        return Math.round(parsed.width);
      }
    } catch {
      // Ignore corrupt legacy width payload.
    }
  }
  return DEFAULT_DOCK_WIDTH;
}

export function hydrateLegacyCodeScope(): DockScopeState {
  const { tabs, activeTabId } = loadInitialTabs();
  const visible = readStorageItem(STORAGE_KEY_VISIBLE) === 'true';
  const width = loadRawLegacyWidth();
  return {
    visible,
    tabs,
    activeTabId,
    width,
    widthRatio: null,
    bottomDrawerVisibility: 'closed',
    bottomDrawerHeightPx: DEFAULT_BOTTOM_DRAWER_HEIGHT_PX,
    bottomDrawerTabs: [],
    bottomDrawerActiveTabId: null,
    sideDockSplit: { ...DEFAULT_SIDE_DOCK_SPLIT },
    updatedAt: 0,
  };
}

function isValidStoredScopeKey(key: string): key is DockScopeKey {
  if (key === 'code' || key.startsWith('thread:')) return true;
  if (key.startsWith('space:')) return key.slice('space:'.length).trim().length > 0;
  return false;
}

export function parseStoredScopesPayload(rawScopes: string | null): {
  scopes: Map<DockScopeKey, DockScopeState>;
  preLayoutSnapshot: HydratedPreLayoutSnapshot | null;
} {
  const scopes = new Map<DockScopeKey, DockScopeState>();
  let preLayoutSnapshot: HydratedPreLayoutSnapshot | null = null;

  if (rawScopes) {
    try {
      const parsed = JSON.parse(rawScopes) as StoredScopesPayload;
      if (parsed && parsed.scopes && typeof parsed.scopes === 'object') {
        for (const [key, rawValue] of Object.entries(parsed.scopes)) {
          if (!isValidStoredScopeKey(key)) continue;
          const sanitized = sanitizeScopeState(rawValue);
          if (sanitized) scopes.set(key, sanitized);
        }
      }
      const rawSnap = parsed?.preLayoutSnapshot;
      if (
        rawSnap &&
        typeof rawSnap.activeLayoutId === 'string' &&
        rawSnap.activeLayoutId.trim().length > 0 &&
        rawSnap.scopes &&
        typeof rawSnap.scopes === 'object'
      ) {
        const hydratedSnap = new Map<DockScopeKey, DockScopeState | null>();
        for (const [key, rawValue] of Object.entries(rawSnap.scopes)) {
          if (!isValidStoredScopeKey(key)) continue;
          if (rawValue === null) {
            hydratedSnap.set(key, null);
          } else {
            const sanitized = sanitizeScopeState(rawValue);
            if (sanitized) hydratedSnap.set(key, sanitized);
          }
        }
        if (hydratedSnap.size > 0) {
          preLayoutSnapshot = {
            activeLayoutId: rawSnap.activeLayoutId.trim(),
            scopes: hydratedSnap,
          };
        }
      }
    } catch {
      // Ignore corrupt storage payload and rebuild cleanly.
    }
  }

  return { scopes, preLayoutSnapshot };
}

export function writeScopesPayload(
  scopesMap: ReadonlyMap<DockScopeKey, DockScopeState>,
  preLayoutSnapshot: HydratedPreLayoutSnapshot | null,
  mirroredCodeScope?: DockScopeState
): void {
  const serializedScopes: Record<string, DockScopeState> = {};
  for (const [key, value] of scopesMap.entries()) {
    serializedScopes[key] = value;
  }
  const payload: StoredScopesPayload = {
    schemaVersion: 1,
    scopes: serializedScopes,
  };
  if (preLayoutSnapshot && preLayoutSnapshot.scopes.size > 0) {
    const serializedSnap: Record<string, DockScopeState | null> = {};
    for (const [key, value] of preLayoutSnapshot.scopes.entries()) {
      serializedSnap[key] = value;
    }
    payload.preLayoutSnapshot = {
      activeLayoutId: preLayoutSnapshot.activeLayoutId,
      scopes: serializedSnap,
    };
  }
  writeStorageItem(STORAGE_KEY_DOCK_SCOPES, JSON.stringify(payload));

  if (mirroredCodeScope) {
    writeStorageItem(STORAGE_KEY_VISIBLE, String(mirroredCodeScope.visible));
    persistTabs(mirroredCodeScope.tabs, mirroredCodeScope.activeTabId);
    persistWidth(mirroredCodeScope.width);
  }
}

export function cleanupScopeFilesStorage(scopeKey: DockScopeKey): void {
  if (typeof window === 'undefined' || typeof localStorage === 'undefined') return;
  try {
    const filesPrefix = `kite.files.viewState.${scopeKey}.`;
    const keysToRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key && key.startsWith(filesPrefix)) {
        keysToRemove.push(key);
      }
    }
    for (const key of keysToRemove) {
      localStorage.removeItem(key);
    }
  } catch {
    // Ignore storage cleanup errors.
  }
}
