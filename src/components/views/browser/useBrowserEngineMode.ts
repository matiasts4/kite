import { useCallback, useEffect, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import type { BrowserEngineMode, BrowserEngineStatus } from '../../../types';
import * as ipc from '../../../lib/ipc';

export interface UseBrowserEngineModeResult {
  engineMode: BrowserEngineMode;
  engineStatus: BrowserEngineStatus | null;
  switchingEngine: boolean;
  switchEngine: (mode: BrowserEngineMode) => Promise<void>;
}

function readOptionalIpc<T>(name: string): T | null {
  try {
    const fn = (ipc as Record<string, unknown>)[name];
    return typeof fn === 'function' ? (fn as T) : null;
  } catch {
    return null;
  }
}

/**
 * Tracks the active embedded browser engine (`webview2` | `blood` | `disabled`)
 * and lets `BrowserView` switch engines cleanly without brittle test mock coupling.
 */
export function useBrowserEngineMode(): UseBrowserEngineModeResult {
  const [engineStatus, setEngineStatus] = useState<BrowserEngineStatus | null>(null);
  const [switchingEngine, setSwitchingEngine] = useState<boolean>(false);

  useEffect(() => {
    const isTauriFn = readOptionalIpc<() => boolean>('isTauriEnvironment');
    const isTauri = Boolean(isTauriFn?.());
    const getStatusFn = readOptionalIpc<
      () => Promise<{ ok?: boolean; status?: BrowserEngineStatus }>
    >('getBrowserEngineStatus');
    let active = true;

    if (isTauri && getStatusFn) {
      void getStatusFn()
        .then((res) => {
          if (active && res?.status) setEngineStatus(res.status);
        })
        .catch(() => {
          /* Ignore partial test mocks or pre-ready bootstrap */
        });
    }

    if (!isTauri) return () => { active = false; };

    let unlisten: (() => void) | null = null;
    void Promise.resolve()
      .then(() =>
        listen<BrowserEngineStatus>('browser:engine-changed', (event) => {
          if (active && event.payload) {
            setEngineStatus(event.payload);
          }
        })
      )
      .then((fn) => {
        if (!active) fn();
        else unlisten = fn;
      })
      .catch(() => {
        /* Non-Tauri jsdom test environments without __TAURI_INTERNALS__ */
      });

    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  const switchEngine = useCallback(async (mode: BrowserEngineMode) => {
    const setModeFn = readOptionalIpc<
      (params: { engineMode: BrowserEngineMode }) => Promise<{ status?: BrowserEngineStatus }>
    >('setBrowserEngineMode');
    if (!setModeFn) return;
    setSwitchingEngine(true);
    try {
      const res = await setModeFn({ engineMode: mode });
      if (res?.status) setEngineStatus(res.status);
    } finally {
      setSwitchingEngine(false);
    }
  }, []);

  return {
    engineMode: engineStatus?.engineMode ?? 'webview2',
    engineStatus,
    switchingEngine,
    switchEngine,
  };
}
