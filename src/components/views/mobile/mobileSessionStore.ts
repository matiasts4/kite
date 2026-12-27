/**
 * Shared reactive session store for Kite Code's native Mobile Emulator.
 * Allows moving or splitting the Mobile panel across RightDock and Center Workbench
 * without detaching, rebooting, or losing the live stream state.
 */

import { useSyncExternalStore } from 'react';
import {
  DEFAULT_MOBILE_EMULATOR_SETTINGS,
  attachMobileEmulator,
  detachMobileEmulator,
  getMobileEmulatorAvailability,
  getMobileEmulatorSettings,
  listMobileEmulatorDevices,
  saveMobileEmulatorSettings,
  shutdownMobileEmulator,
  type MobileAttachResult,
  type MobileAvailability,
  type MobileDeviceInfo,
  type MobileEmulatorSettings,
  type MobileFrameMode,
} from '../../../lib/ipc/mobileEmulator';
import { isTauriEnvironment } from '../../../lib/ipc/core';

export interface MobileSessionState {
  availability: MobileAvailability | null;
  devices: MobileDeviceInfo[];
  settings: MobileEmulatorSettings;
  selectedDeviceId: string | null;
  activeSession: MobileAttachResult | null;
  connecting: boolean;
  refreshing: boolean;
  error: string | null;
  streamLostReason: string | null;
  lastActionNotice: string | null;
}

const INITIAL_STATE: MobileSessionState = {
  availability: null,
  devices: [],
  settings: DEFAULT_MOBILE_EMULATOR_SETTINGS,
  selectedDeviceId: null,
  activeSession: null,
  connecting: false,
  refreshing: false,
  error: null,
  streamLostReason: null,
  lastActionNotice: null,
};

let state: MobileSessionState = INITIAL_STATE;
const listeners = new Set<() => void>();
let noticeTimer: ReturnType<typeof setTimeout> | null = null;

function emit(): void {
  for (const listener of listeners) {
    listener();
  }
}

function patch(partial: Partial<MobileSessionState>): void {
  state = { ...state, ...partial };
  emit();
}

export function getMobileSessionState(): MobileSessionState {
  return state;
}

export function subscribeMobileSession(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useMobileSessionStore(): MobileSessionState {
  return useSyncExternalStore(
    subscribeMobileSession,
    getMobileSessionState,
    getMobileSessionState
  );
}

export function showMobileNotice(message: string | null, durationMs = 3200): void {
  if (noticeTimer) {
    clearTimeout(noticeTimer);
    noticeTimer = null;
  }
  patch({ lastActionNotice: message });
  if (message && durationMs > 0) {
    noticeTimer = setTimeout(() => {
      noticeTimer = null;
      patch({ lastActionNotice: null });
    }, durationMs);
  }
}

export function setSelectedMobileDevice(deviceId: string | null): void {
  patch({ selectedDeviceId: deviceId, error: null });
}

export function markMobileStreamLost(reason: string): void {
  if (!state.activeSession) return;
  patch({
    activeSession: null,
    streamLostReason: reason || 'Device video stream disconnected.',
  });
}

export async function refreshMobileEnvironment(): Promise<MobileSessionState> {
  if (!isTauriEnvironment()) {
    return state;
  }
  patch({ refreshing: true, error: null });
  try {
    const [availability, devices, settings] = await Promise.all([
      getMobileEmulatorAvailability(),
      listMobileEmulatorDevices(),
      getMobileEmulatorSettings().catch(() => state.settings),
    ]);
    let selectedDeviceId = state.selectedDeviceId;
    if (
      !selectedDeviceId ||
      !devices.some((d) => d.id === selectedDeviceId || d.avdName === selectedDeviceId)
    ) {
      const online = devices.find((d) => d.state === 'online');
      const preferredId =
        settings.openingMode === 'specific'
          ? settings.defaultDeviceId
          : settings.lastUsedDeviceId;
      const preferred = preferredId
        ? devices.find((d) => d.id === preferredId || d.avdName === preferredId)
        : undefined;
      selectedDeviceId =
        online?.id ?? preferred?.id ?? devices.find((d) => d.isAvailable)?.id ?? null;
    }
    patch({
      availability,
      devices,
      settings,
      selectedDeviceId,
      refreshing: false,
    });
    return state;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    patch({ refreshing: false, error: message });
    return state;
  }
}

export async function connectMobileDevice(
  deviceOrAvd?: string | null,
  options?: { coldBoot?: boolean }
): Promise<MobileAttachResult | null> {
  if (!isTauriEnvironment()) return null;
  const target = deviceOrAvd ?? state.selectedDeviceId;
  patch({
    connecting: true,
    error: null,
    streamLostReason: null,
    ...(target ? { selectedDeviceId: target } : {}),
  });
  try {
    const result = await attachMobileEmulator({
      deviceOrAvd: target ?? null,
      coldBoot: options?.coldBoot ?? false,
    });
    patch({
      activeSession: result,
      selectedDeviceId: result.serial,
      connecting: false,
      error: null,
      streamLostReason: null,
    });
    // Refresh device inventory asynchronously so online status & API level stay current.
    void listMobileEmulatorDevices()
      .then((devices) => patch({ devices }))
      .catch(() => {});
    return result;
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    patch({ connecting: false, error: message });
    return null;
  }
}

export async function disconnectMobileStream(): Promise<void> {
  const serial = state.activeSession?.serial;
  patch({ activeSession: null, streamLostReason: null });
  if (serial && isTauriEnvironment()) {
    try {
      await detachMobileEmulator(serial);
    } catch {
      // Detach failure is non-fatal once local stream state is cleared.
    }
  }
}

export async function powerOffMobileDevice(serialOverride?: string): Promise<void> {
  const serial = serialOverride ?? state.activeSession?.serial;
  if (!serial || !isTauriEnvironment()) return;
  patch({ connecting: true, error: null });
  try {
    await shutdownMobileEmulator(serial);
    patch({
      activeSession: state.activeSession?.serial === serial ? null : state.activeSession,
      connecting: false,
      streamLostReason: null,
    });
    showMobileNotice(`Powered off ${serial}`);
    await refreshMobileEnvironment();
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    patch({ connecting: false, error: message });
  }
}

export async function toggleMobileFrameMode(nextMode?: MobileFrameMode): Promise<void> {
  const resolved: MobileFrameMode =
    nextMode ?? (state.settings.frameMode === 'bezel' ? 'frameless' : 'bezel');
  const nextSettings: MobileEmulatorSettings = {
    ...state.settings,
    frameMode: resolved,
  };
  patch({ settings: nextSettings });
  if (isTauriEnvironment()) {
    try {
      const saved = await saveMobileEmulatorSettings(nextSettings);
      patch({ settings: saved });
    } catch (err) {
      console.warn('[MobileEmulator] Failed persisting frameMode:', err);
    }
  }
}

export function resetMobileSessionStoreForTests(): void {
  if (noticeTimer) {
    clearTimeout(noticeTimer);
    noticeTimer = null;
  }
  state = INITIAL_STATE;
  emit();
}
