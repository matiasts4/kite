import { invokeFlatCommand } from './core';

export type MobileOpeningMode = 'last-used' | 'ask' | 'specific';
export type MobileFrameMode = 'bezel' | 'frameless';
export type MobilePerformancePreset = 'lite' | 'balanced' | 'crisp';
export type MobilePlatformKind = 'android' | 'ios';
export type MobileDeviceKind = 'avd' | 'physical' | 'emulator';
export type MobileDeviceState = 'online' | 'shutdown' | 'offline' | 'unauthorized' | 'booting';
export type MobileOrientation =
  | 'portrait'
  | 'landscape_left'
  | 'portrait_upside_down'
  | 'landscape_right';

export interface MobileDeviceInfo {
  id: string;
  name: string;
  platform: MobilePlatformKind;
  kind: MobileDeviceKind;
  state: MobileDeviceState;
  isAvailable: boolean;
  serial?: string | null;
  avdName?: string | null;
  model?: string | null;
  apiLevel?: number | null;
  androidVersion?: string | null;
  ownedByKite: boolean;
}

export interface MobileAvailability {
  androidSdkFound: boolean;
  adbFound: boolean;
  emulatorFound: boolean;
  scrcpyCached: boolean;
  sdkRoot?: string | null;
  adbPath?: string | null;
  emulatorPath?: string | null;
  message?: string | null;
  iosSupported: boolean;
}

export interface MobileEmulatorSettings {
  openingMode: MobileOpeningMode;
  defaultDeviceId?: string | null;
  lastUsedDeviceId?: string | null;
  frameMode: MobileFrameMode;
  performancePreset: MobilePerformancePreset;
  clipboardAutosync: boolean;
  shutdownOwnedAvdsOnQuit: boolean;
  allowMultipleEmulators: boolean;
}

export interface MobileAttachResult {
  serial: string;
  deviceId: string;
  displayName: string;
  platform: MobilePlatformKind;
  wsUrl: string;
  streamKey: string;
  width: number;
  height: number;
  codecId: string;
  uhidKeyboard: boolean;
  ownedByKite: boolean;
  reusedStream: boolean;
}

export interface MobileGesturePoint {
  kind: 'begin' | 'move' | 'end';
  x: number;
  y: number;
}

export interface MobileActionResponse {
  ok: boolean;
  action: string;
  serial?: string | null;
  via?: string | null;
  message?: string | null;
  dataBase64?: string | null;
  filePath?: string | null;
  width?: number | null;
  height?: number | null;
}

export const DEFAULT_MOBILE_EMULATOR_SETTINGS: MobileEmulatorSettings = {
  openingMode: 'last-used',
  defaultDeviceId: null,
  lastUsedDeviceId: null,
  frameMode: 'bezel',
  performancePreset: 'balanced',
  clipboardAutosync: true,
  shutdownOwnedAvdsOnQuit: true,
  allowMultipleEmulators: false,
};

export async function getMobileEmulatorAvailability(): Promise<MobileAvailability> {
  return invokeFlatCommand<MobileAvailability>('mobile_emulator_availability');
}

export async function listMobileEmulatorDevices(): Promise<MobileDeviceInfo[]> {
  return invokeFlatCommand<MobileDeviceInfo[]>('mobile_emulator_list_devices');
}

export async function attachMobileEmulator(params?: {
  deviceOrAvd?: string | null;
  coldBoot?: boolean;
}): Promise<MobileAttachResult> {
  return invokeFlatCommand<MobileAttachResult>('mobile_emulator_attach', {
    deviceOrAvd: params?.deviceOrAvd ?? null,
    coldBoot: params?.coldBoot ?? false,
  });
}

export async function detachMobileEmulator(serial: string): Promise<boolean> {
  return invokeFlatCommand<boolean>('mobile_emulator_detach', { serial });
}

export async function shutdownMobileEmulator(serial: string): Promise<boolean> {
  return invokeFlatCommand<boolean>('mobile_emulator_shutdown', { serial });
}

export async function runMobileEmulatorAction(
  serial: string,
  action: string,
  payload?: Record<string, unknown>
): Promise<MobileActionResponse> {
  return invokeFlatCommand<MobileActionResponse>('mobile_emulator_action', {
    serial,
    action,
    payload: payload ?? {},
  });
}

export async function getMobileEmulatorSettings(): Promise<MobileEmulatorSettings> {
  return invokeFlatCommand<MobileEmulatorSettings>('mobile_emulator_get_settings');
}

export async function saveMobileEmulatorSettings(
  settings: MobileEmulatorSettings
): Promise<MobileEmulatorSettings> {
  return invokeFlatCommand<MobileEmulatorSettings>('mobile_emulator_save_settings', { settings });
}
