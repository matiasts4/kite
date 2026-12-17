import { useSyncExternalStore } from 'react';
import type { PowerState } from '../ipc/appLifecycle';

export interface WindowVisibilityState {
  hidden: boolean;
  minimized: boolean;
  focused: boolean;
  powerState: PowerState;
  pauseOnBattery: boolean;
  throttleWhenHidden: boolean;
  throttled: boolean;
  lastResumedAtMs: number | null;
}

type Listener = () => void;

function computeThrottled(
  state: Pick<
    WindowVisibilityState,
    'hidden' | 'minimized' | 'powerState' | 'pauseOnBattery' | 'throttleWhenHidden'
  >
): boolean {
  return (
    (state.throttleWhenHidden && (state.hidden || state.minimized)) ||
    (state.pauseOnBattery && state.powerState === 'saving')
  );
}

function syncDomDataset(throttled: boolean): void {
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.dataset.windowThrottled = throttled ? 'true' : 'false';
  }
}

function createInitialState(): WindowVisibilityState {
  const base = {
    hidden: false,
    minimized: false,
    focused: true,
    powerState: 'plugged' as PowerState,
    pauseOnBattery: true,
    throttleWhenHidden: true,
    lastResumedAtMs: null as number | null,
  };
  return {
    ...base,
    throttled: computeThrottled(base),
  };
}

let currentState: WindowVisibilityState = createInitialState();
const listeners = new Set<Listener>();

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function getWindowVisibilityState(): WindowVisibilityState {
  return currentState;
}

export function subscribeWindowVisibility(listener: Listener): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function setWindowVisibilityState(
  patch: Partial<
    Pick<
      WindowVisibilityState,
      'hidden' | 'minimized' | 'focused' | 'powerState' | 'pauseOnBattery' | 'throttleWhenHidden'
    >
  >
): WindowVisibilityState {
  const normalizedPatch =
    patch.focused === true && patch.hidden === undefined && patch.minimized !== true
      ? { ...patch, hidden: false }
      : patch;
  const nextBase = { ...currentState, ...normalizedPatch };
  const throttled = computeThrottled(nextBase);
  currentState = { ...nextBase, throttled };
  syncDomDataset(throttled);
  emit();
  return currentState;
}

export function markWindowResumed(atMs: number = Date.now()): WindowVisibilityState {
  const nextBase = {
    ...currentState,
    hidden: false,
    minimized: false,
    focused: true,
    lastResumedAtMs: atMs,
  };
  const throttled = computeThrottled(nextBase);
  currentState = { ...nextBase, throttled };
  syncDomDataset(throttled);
  emit();
  return currentState;
}

export function isBackgroundPollingAllowed(): boolean {
  return !currentState.throttled;
}

export function resetWindowVisibilityStore(): void {
  currentState = createInitialState();
  syncDomDataset(currentState.throttled);
  emit();
}

export function useWindowVisibilityStore(): WindowVisibilityState {
  return useSyncExternalStore(
    subscribeWindowVisibility,
    getWindowVisibilityState,
    getWindowVisibilityState
  );
}
