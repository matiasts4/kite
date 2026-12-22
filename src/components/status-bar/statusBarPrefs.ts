import { useCallback, useEffect, useState } from 'react';

export const STATUS_BAR_PREFS_STORAGE_KEY = 'kite:status-bar-prefs.v1';
export const STATUS_BAR_PREFS_CHANGED_EVENT = 'kite:status-bar-prefs-changed';

export interface StatusBarPrefs {
  visible: boolean;
  showQuotas: boolean;
  showMods: boolean;
  showContextRing: boolean;
  showHosts: boolean;
  showResources: boolean;
  showUpdates: boolean;
}

export const DEFAULT_STATUS_BAR_PREFS: StatusBarPrefs = {
  visible: true,
  showQuotas: true,
  showMods: true,
  showContextRing: true,
  showHosts: true,
  showResources: true,
  showUpdates: true,
};

function sanitizeStatusBarPrefs(raw: unknown): StatusBarPrefs {
  if (!raw || typeof raw !== 'object') {
    return { ...DEFAULT_STATUS_BAR_PREFS };
  }
  const obj = raw as Record<string, unknown>;
  return {
    visible: typeof obj.visible === 'boolean' ? obj.visible : DEFAULT_STATUS_BAR_PREFS.visible,
    showQuotas:
      typeof obj.showQuotas === 'boolean' ? obj.showQuotas : DEFAULT_STATUS_BAR_PREFS.showQuotas,
    showMods: typeof obj.showMods === 'boolean' ? obj.showMods : DEFAULT_STATUS_BAR_PREFS.showMods,
    showContextRing:
      typeof obj.showContextRing === 'boolean'
        ? obj.showContextRing
        : DEFAULT_STATUS_BAR_PREFS.showContextRing,
    showHosts:
      typeof obj.showHosts === 'boolean' ? obj.showHosts : DEFAULT_STATUS_BAR_PREFS.showHosts,
    showResources:
      typeof obj.showResources === 'boolean'
        ? obj.showResources
        : DEFAULT_STATUS_BAR_PREFS.showResources,
    showUpdates:
      typeof obj.showUpdates === 'boolean' ? obj.showUpdates : DEFAULT_STATUS_BAR_PREFS.showUpdates,
  };
}

export function readStatusBarPrefs(): StatusBarPrefs {
  if (typeof window === 'undefined') {
    return { ...DEFAULT_STATUS_BAR_PREFS };
  }
  try {
    const stored = window.localStorage.getItem(STATUS_BAR_PREFS_STORAGE_KEY);
    if (!stored) {
      return { ...DEFAULT_STATUS_BAR_PREFS };
    }
    return sanitizeStatusBarPrefs(JSON.parse(stored));
  } catch {
    return { ...DEFAULT_STATUS_BAR_PREFS };
  }
}

export function saveStatusBarPrefs(patch: Partial<StatusBarPrefs>): StatusBarPrefs {
  const current = readStatusBarPrefs();
  const next = sanitizeStatusBarPrefs({ ...current, ...patch });

  if (typeof window !== 'undefined') {
    try {
      const serialized = JSON.stringify(next);
      const existing = window.localStorage.getItem(STATUS_BAR_PREFS_STORAGE_KEY);
      if (existing !== serialized) {
        window.localStorage.setItem(STATUS_BAR_PREFS_STORAGE_KEY, serialized);
        window.dispatchEvent(
          new CustomEvent<StatusBarPrefs>(STATUS_BAR_PREFS_CHANGED_EVENT, { detail: next })
        );
      }
    } catch {
      // Ignore storage quota or private-mode restrictions.
    }
  }

  return next;
}

export function useStatusBarPrefs(): [
  StatusBarPrefs,
  (patch: Partial<StatusBarPrefs>) => StatusBarPrefs,
] {
  const [prefs, setPrefs] = useState<StatusBarPrefs>(() => readStatusBarPrefs());

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;

    const handleCustomChange = (event: Event) => {
      const customEvent = event as CustomEvent<StatusBarPrefs>;
      if (customEvent.detail) {
        setPrefs(sanitizeStatusBarPrefs(customEvent.detail));
      } else {
        setPrefs(readStatusBarPrefs());
      }
    };

    const handleStorageChange = (event: StorageEvent) => {
      if (event.key === STATUS_BAR_PREFS_STORAGE_KEY) {
        setPrefs(readStatusBarPrefs());
      }
    };

    window.addEventListener(STATUS_BAR_PREFS_CHANGED_EVENT, handleCustomChange);
    window.addEventListener('storage', handleStorageChange);
    return () => {
      window.removeEventListener(STATUS_BAR_PREFS_CHANGED_EVENT, handleCustomChange);
      window.removeEventListener('storage', handleStorageChange);
    };
  }, []);

  const updatePrefs = useCallback((patch: Partial<StatusBarPrefs>) => {
    const next = saveStatusBarPrefs(patch);
    setPrefs(next);
    return next;
  }, []);

  return [prefs, updatePrefs];
}
