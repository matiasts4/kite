import { useEffect, useId, useSyncExternalStore } from 'react';
import { setBrowserGlobalOcclusion } from './ipc/browser';

const activeTokens = new Set<string>();
const listeners = new Set<() => void>();
let lastPushedOccluded = false;

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function syncNativeOcclusion(): void {
  const next = activeTokens.size > 0;
  if (next === lastPushedOccluded) return;
  lastPushedOccluded = next;
  if (typeof setBrowserGlobalOcclusion === 'function') {
    Promise.resolve(setBrowserGlobalOcclusion(next)).catch((err) => {
      console.warn('[browserOcclusion] Failed to sync global occlusion:', err);
    });
  }
}

/** Acquires a global browser occlusion lease while a floating overlay/popover is open. */
export function acquireBrowserOcclusion(token: string): () => void {
  if (!token) return () => {};
  const hadAny = activeTokens.size > 0;
  activeTokens.add(token);
  syncNativeOcclusion();
  if (!hadAny && activeTokens.size > 0) {
    emit();
  }
  return () => releaseBrowserOcclusion(token);
}

/** Releases a global browser occlusion lease and restores native WebView2 bounds when none remain. */
export function releaseBrowserOcclusion(token: string): void {
  if (!token || !activeTokens.delete(token)) return;
  syncNativeOcclusion();
  if (activeTokens.size === 0) {
    emit();
  }
}

export function isBrowserGloballyOccluded(): boolean {
  return activeTokens.size > 0;
}

export function subscribeBrowserOcclusion(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** Hooks a popover, modal, dialog, or menu into the global WebView2 occlusion coordinator. */
export function useBrowserOverlayOcclusion(active: boolean, prefix = 'overlay'): void {
  const id = useId();
  const token = `${prefix}:${id}`;
  useEffect(() => {
    if (!active) return undefined;
    acquireBrowserOcclusion(token);
    return () => {
      releaseBrowserOcclusion(token);
    };
  }, [active, token]);
}

export function useIsBrowserOccluded(): boolean {
  return useSyncExternalStore(
    subscribeBrowserOcclusion,
    isBrowserGloballyOccluded,
    () => false
  );
}

export function resetBrowserOcclusionForTests(): void {
  activeTokens.clear();
  lastPushedOccluded = false;
  emit();
}
