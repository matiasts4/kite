import { useCallback, useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { listen } from '@tauri-apps/api/event';

import packageInfo from '../../package.json';

export interface UpdateError {
  code: string;
  message: string;
  detail: string;
}

export type UpdaterState =
  | { status: 'idle' }
  | { status: 'checking' }
  | { status: 'uptodate' }
  | { status: 'available'; version: string; notes?: string | null }
  | {
      status: 'downloading';
      percent: number | null;
      version?: string | null;
      notes?: string | null;
    }
  | { status: 'ready'; version?: string | null; notes?: string | null }
  | { status: 'error'; error: UpdateError; version?: string | null; notes?: string | null };

export interface UpdateInfo {
  available: boolean;
  current_version?: string;
  version?: string | null;
  notes?: string | null;
  date?: string | null;
}

export const CURRENT_APP_VERSION = packageInfo.version || '0.1.4';

const asError = (e: unknown): UpdateError => {
  if (e && typeof e === 'object' && 'code' in e && 'message' in e) return e as UpdateError;
  const detail = String(e);
  return { code: 'unknown', message: 'Error desconocido al actualizar.', detail };
};

const inTauri = () => typeof window !== 'undefined' && '__TAURI_INTERNALS__' in window;

// ============================================================================
// Singleton Reactive Store across components (Sidebar, UpdateDetailCard, Settings)
// ============================================================================

let globalState: UpdaterState = { status: 'idle' };
let globalCurrentVersion: string = CURRENT_APP_VERSION;
const listeners = new Set<() => void>();

function notify() {
  listeners.forEach((listener) => listener());
}

function setGlobalState(nextState: UpdaterState | ((prev: UpdaterState) => UpdaterState)) {
  const resolved = typeof nextState === 'function' ? nextState(globalState) : nextState;
  if (resolved === globalState) return;
  globalState = resolved;
  notify();
}

function setGlobalVersion(v: string) {
  if (v && v !== globalCurrentVersion) {
    globalCurrentVersion = v;
    notify();
  }
}

let teardownListeners: (() => void) | null = null;
let lastCheckTimestamp = 0;

function getUpdateMeta(state: UpdaterState): { version?: string | null; notes?: string | null } {
  if (
    state.status === 'available' ||
    state.status === 'downloading' ||
    state.status === 'ready' ||
    state.status === 'error'
  ) {
    return {
      version: state.version ?? null,
      notes: state.notes ?? null,
    };
  }
  return {};
}

/**
 * Checks for updates in the background without clearing the UI with a full loading spinner.
 * Throttled to at most once every 20 seconds. Automatically called on window focus,
 * visibility change, and component mount so newer consecutive releases immediately supersede
 * older pending versions.
 */
export async function checkSilently(): Promise<UpdateInfo | undefined> {
  if (!inTauri()) return;
  const now = Date.now();
  if (now - lastCheckTimestamp < 20_000) return;
  if (globalState.status === 'downloading') return;
  lastCheckTimestamp = now;

  try {
    const info = await invoke<UpdateInfo>('updater_check');
    if (info.current_version) setGlobalVersion(info.current_version);

    if (info.available && info.version) {
      setGlobalState((prev) => {
        if (prev.status === 'downloading') return prev;
        if (prev.status === 'ready' && prev.version && info.version === prev.version) {
          return prev;
        }
        return {
          status: 'available',
          version: info.version!,
          notes: info.notes ?? null,
        };
      });
    } else if (!info.available) {
      setGlobalState((prev) =>
        prev.status === 'available' || prev.status === 'ready' ? { status: 'uptodate' } : prev
      );
    }
    return info;
  } catch {
    // Silent background check fails quietly without disrupting the user
  }
}

function setupTauriListeners(): () => void {
  if (!inTauri()) return () => {};

  let disposed = false;
  let focusTimer: ReturnType<typeof setTimeout> | null = null;
  const unlistenFns: Array<() => void> = [];

  // Immediately query active runtime binary version
  invoke<string>('get_app_version')
    .then((ver) => {
      if (!disposed && ver) setGlobalVersion(ver);
    })
    .catch(() => {});

  const registerListener = <T,>(
    event: string,
    handler: (event: { payload: T }) => void
  ) => {
    Promise.resolve(listen<T>(event, handler))
      .then((unlisten) => {
        if (typeof unlisten !== 'function') return;
        if (disposed) {
          unlisten();
        } else {
          unlistenFns.push(unlisten);
        }
      })
      .catch(() => {});
  };

  registerListener<UpdateInfo>('updater://available', (e) => {
    if (e.payload.current_version) setGlobalVersion(e.payload.current_version);
    setGlobalState((prev) => {
      if (prev.status === 'downloading') return prev;
      if (prev.status === 'ready' && prev.version && e.payload.version === prev.version) {
        return prev;
      }
      return {
        status: 'available',
        version: e.payload.version ?? '',
        notes: e.payload.notes ?? null,
      };
    });
  });

  registerListener<UpdateInfo>('updater://uptodate', (e) => {
    if (e.payload.current_version) setGlobalVersion(e.payload.current_version);
    setGlobalState((prev) => (prev.status === 'downloading' ? prev : { status: 'uptodate' }));
  });

  registerListener<{ downloaded: number; total?: number | null }>('updater://progress', (e) => {
    const { downloaded, total } = e.payload;
    setGlobalState((prev) => ({
      status: 'downloading',
      percent: total ? Math.round((downloaded / total) * 100) : null,
      ...getUpdateMeta(prev),
    }));
  });

  registerListener<void>('updater://ready', () => {
    setGlobalState((prev) => ({
      status: 'ready',
      ...getUpdateMeta(prev),
    }));
  });

  const scheduleFocusCheck = () => {
    if (disposed) return;
    if (focusTimer) clearTimeout(focusTimer);
    // Defer focus check by 2.5s so window activation, rendering and memory unpaging complete smoothly
    focusTimer = setTimeout(() => {
      focusTimer = null;
      if (!disposed) {
        void checkSilently();
      }
    }, 2500);
  };

  const handleVisibilityChange = () => {
    if (typeof document !== 'undefined' && document.visibilityState === 'visible') {
      scheduleFocusCheck();
    }
  };

  if (typeof window !== 'undefined') {
    window.addEventListener('focus', scheduleFocusCheck);
  }
  if (typeof document !== 'undefined') {
    document.addEventListener('visibilitychange', handleVisibilityChange);
  }

  return () => {
    disposed = true;
    if (focusTimer) {
      clearTimeout(focusTimer);
      focusTimer = null;
    }
    if (typeof window !== 'undefined') {
      window.removeEventListener('focus', scheduleFocusCheck);
    }
    if (typeof document !== 'undefined') {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    }
    while (unlistenFns.length > 0) {
      const unlisten = unlistenFns.pop();
      try {
        unlisten?.();
      } catch {
        // Ignore cleanup errors on unmount
      }
    }
  };
}

/** Reset singleton updater store & listeners (intended for unit tests). */
export function resetAppUpdaterForTests(): void {
  if (teardownListeners) {
    const teardown = teardownListeners;
    teardownListeners = null;
    teardown();
  }
  listeners.clear();
  globalState = { status: 'idle' };
  globalCurrentVersion = CURRENT_APP_VERSION;
  lastCheckTimestamp = 0;
}

/** Drives the Rust updater commands (src-tauri/src/updater.rs) with a synchronized global store. */
export function useAppUpdater() {
  const [state, setState] = useState<UpdaterState>(globalState);
  const [currentVersion, setCurrentVersion] = useState<string>(globalCurrentVersion);

  useEffect(() => {
    const update = () => {
      setState(globalState);
      setCurrentVersion(globalCurrentVersion);
    };
    listeners.add(update);
    if (!teardownListeners) {
      teardownListeners = setupTauriListeners();
    }
    // Defer initial check by 3.5s so startup renders cleanly without feed requests
    const timer = setTimeout(() => {
      void checkSilently();
    }, 3500);
    update();
    return () => {
      clearTimeout(timer);
      listeners.delete(update);
      if (listeners.size === 0 && teardownListeners) {
        const teardown = teardownListeners;
        teardownListeners = null;
        teardown();
      }
    };
  }, []);

  const check = useCallback(async (): Promise<UpdateInfo | undefined> => {
    if (!inTauri()) return;
    setGlobalState({ status: 'checking' });
    try {
      const info = await invoke<UpdateInfo>('updater_check');
      if (info.current_version) setGlobalVersion(info.current_version);
      if (info.available) {
        setGlobalState({
          status: 'available',
          version: info.version ?? '',
          notes: info.notes ?? null,
        });
      } else {
        setGlobalState({ status: 'uptodate' });
      }
      return info;
    } catch (e) {
      const err = asError(e);
      setGlobalState({ status: 'error', error: err });
      throw err;
    }
  }, []);

  const install = useCallback(async () => {
    setGlobalState((prev) => ({
      status: 'downloading',
      percent: null,
      ...getUpdateMeta(prev),
    }));
    try {
      await invoke('updater_install');
    } catch (e) {
      setGlobalState((prev) => ({
        status: 'error',
        error: asError(e),
        ...getUpdateMeta(prev),
      }));
    }
  }, []);

  const restart = useCallback(() => invoke('updater_restart'), []);

  /** One-click update: downloads, installs, and reloads the app. */
  const updateAndRestart = useCallback(async () => {
    setGlobalState((prev) => ({
      status: 'downloading',
      percent: null,
      ...getUpdateMeta(prev),
    }));
    try {
      await invoke('updater_update_and_restart');
    } catch (e) {
      setGlobalState((prev) => ({
        status: 'error',
        error: asError(e),
        ...getUpdateMeta(prev),
      }));
    }
  }, []);

  const clearError = useCallback(() => setGlobalState({ status: 'idle' }), []);

  return {
    state,
    currentVersion,
    isAvailable: state.status === 'available',
    isDownloading: state.status === 'downloading',
    isReady: state.status === 'ready',
    check,
    install,
    restart,
    updateAndRestart,
    clearError,
  };
}
