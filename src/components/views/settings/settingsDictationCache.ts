import { translate } from '../../../lib/i18n';
import { settingsCoreMessages } from '../../../lib/i18n/messages/settingsCore';
import { invokeCommand } from '../../../lib/ipc';
import { listAudioInputDevices } from '../../../lib/operator/voice/zedVoice';
import type {
  DictationAvailability,
  DictationDeviceList,
  DictationInputDevice,
  DictationSettings,
} from './types';

export const DEFAULT_DICTATION_AVAILABILITY: DictationAvailability = {
  state: 'unavailable',
  canRequestPermission: false,
  canStart: false,
  guidance: translate(settingsCoreMessages, 'voiceNoLocalEngineGuidance'),
  localEngines: [],
};

export const DEFAULT_DICTATION_SETTINGS: DictationSettings = {
  schemaVersion: 1,
  mode: 'local',
  localEngine: null,
  language: 'auto',
  deviceId: null,
  cuesEnabled: true,
  shortcut: { kind: 'standard' },
};

export interface DictationCacheState {
  loaded: boolean;
  availability: DictationAvailability;
  settings: DictationSettings;
  devices: DictationInputDevice[];
}

let dictationCache: DictationCacheState = {
  loaded: false,
  availability: DEFAULT_DICTATION_AVAILABILITY,
  settings: DEFAULT_DICTATION_SETTINGS,
  devices: [],
};

let dictationLoadInFlight: Promise<DictationCacheState> | null = null;

export function getDictationCache(): DictationCacheState {
  return dictationCache;
}

export function patchDictationCache(patch: Partial<DictationCacheState>): void {
  dictationCache = { ...dictationCache, ...patch };
}

/** Clears cached dictation state so tests or callers can force fresh Voice IPC discovery. */
export function resetSettingsDictationCache(): void {
  dictationCache = {
    loaded: false,
    availability: DEFAULT_DICTATION_AVAILABILITY,
    settings: DEFAULT_DICTATION_SETTINGS,
    devices: [],
  };
  dictationLoadInFlight = null;
}

export async function loadDictationSnapshot(): Promise<DictationCacheState> {
  if (dictationCache.loaded) return dictationCache;
  if (dictationLoadInFlight) return dictationLoadInFlight;

  dictationLoadInFlight = (async () => {
    let nextAvailability = dictationCache.availability;
    let nextSettings = dictationCache.settings;
    let nextDevices = dictationCache.devices;

    const [availRes, settingsRes, devicesRes] = await Promise.allSettled([
      invokeCommand<DictationAvailability>('read_dictation_availability', {
        supportedSchemaVersion: 1,
      }),
      invokeCommand<DictationSettings>('read_dictation_settings', {
        supportedSchemaVersion: 1,
      }),
      invokeCommand<DictationDeviceList>('list_dictation_input_devices', {
        supportedSchemaVersion: 1,
      }),
    ]);

    if (availRes.status === 'fulfilled' && availRes.value) {
      nextAvailability = availRes.value;
    } else if (availRes.status === 'rejected') {
      console.warn('[SettingsView] Error reading dictation availability:', availRes.reason);
    }

    if (settingsRes.status === 'fulfilled' && settingsRes.value) {
      nextSettings = settingsRes.value;
    } else if (settingsRes.status === 'rejected') {
      console.warn('[SettingsView] Error reading dictation settings:', settingsRes.reason);
    }

    if (
      devicesRes.status === 'fulfilled' &&
      devicesRes.value &&
      devicesRes.value.devices &&
      devicesRes.value.devices.length > 0
    ) {
      nextDevices = devicesRes.value.devices;
      if (devicesRes.value.selectedId) {
        nextSettings = { ...nextSettings, deviceId: devicesRes.value.selectedId };
      }
    } else if (devicesRes.status === 'rejected') {
      console.warn('[SettingsView] Error listing dictation devices:', devicesRes.reason);
    } else {
      try {
        const browserDevices = await listAudioInputDevices();
        if (browserDevices.length > 0) {
          nextDevices = browserDevices.map((d) => ({
            id: d.deviceId,
            name: d.label,
            isBluetooth: /bluetooth/i.test(d.label),
          }));
          const savedMic = localStorage.getItem('kite_selected_mic_device_id');
          if (savedMic && savedMic !== 'automatic') {
            nextSettings = { ...nextSettings, deviceId: savedMic };
          }
        }
      } catch (err) {
        console.warn('[SettingsView] Error listing dictation devices:', err);
      }
    }

    dictationCache = {
      loaded: true,
      availability: nextAvailability,
      settings: nextSettings,
      devices: nextDevices,
    };
    return dictationCache;
  })().finally(() => {
    dictationLoadInFlight = null;
  });

  return dictationLoadInFlight;
}
