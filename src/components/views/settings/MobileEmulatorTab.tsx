import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  DEFAULT_MOBILE_EMULATOR_SETTINGS,
  saveMobileEmulatorSettings,
  type MobileAvailability,
  type MobileDeviceInfo,
  type MobileEmulatorSettings,
  type MobileFrameMode,
  type MobileOpeningMode,
  type MobilePerformancePreset,
} from '../../../lib/ipc/mobileEmulator';
import { isTauriEnvironment } from '../../../lib/ipc/core';
import { useMessages } from '../../../lib/i18n';
import { settingsRuntimeMessages } from '../../../lib/i18n/messages/settingsRuntime';
import { SelectMenu } from '../../ui/SelectMenu';
import { SegmentedIndicator } from '../../ui/SegmentedIndicator';
import { RefreshCwIcon } from './icons';
import {
  areSettingsSnapshotsEqual,
  bumpMobileEmulatorEpoch,
  getMobileEmulatorEpoch,
  getMobileEmulatorHydrationCache,
  loadMobileEmulatorSnapshot,
  setMobileEmulatorHydrationCache,
} from './settingsHydrationCache';

export const MobileEmulatorTab: React.FC = () => {
  const { t } = useMessages(settingsRuntimeMessages);
  const initialCache = getMobileEmulatorHydrationCache();
  const [settings, setSettings] = useState<MobileEmulatorSettings>(
    () => initialCache?.settings ?? DEFAULT_MOBILE_EMULATOR_SETTINGS
  );
  const [availability, setAvailability] = useState<MobileAvailability | null>(
    () => initialCache?.availability ?? null
  );
  const [devices, setDevices] = useState<MobileDeviceInfo[]>(() => initialCache?.devices ?? []);
  const [loading, setLoading] = useState(() => initialCache === null);
  const [refreshing, setRefreshing] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const availabilityRef = useRef(availability);
  availabilityRef.current = availability;
  const devicesRef = useRef(devices);
  devicesRef.current = devices;

  const applySnapshot = useCallback(
    (snapshot: {
      availability: MobileAvailability;
      devices: MobileDeviceInfo[];
      settings: MobileEmulatorSettings;
    }) => {
      if (!areSettingsSnapshotsEqual(availabilityRef.current, snapshot.availability)) {
        setAvailability(snapshot.availability);
      }
      if (!areSettingsSnapshotsEqual(devicesRef.current, snapshot.devices)) {
        setDevices(snapshot.devices);
      }
      if (!areSettingsSnapshotsEqual(settingsRef.current, snapshot.settings)) {
        setSettings(snapshot.settings);
      }
    },
    []
  );

  const load = useCallback(
    async (forceRefresh = false) => {
      if (!isTauriEnvironment()) {
        setLoading(false);
        return;
      }
      if (forceRefresh) {
        setRefreshing(true);
      } else if (getMobileEmulatorHydrationCache() === null) {
        setLoading(true);
      }
      setError(null);
      const startEpoch = getMobileEmulatorEpoch();
      try {
        const { snapshot } = await loadMobileEmulatorSnapshot({ force: forceRefresh });
        if (startEpoch !== getMobileEmulatorEpoch()) return;
        applySnapshot(snapshot);
      } catch (err) {
        console.warn('[MobileEmulatorTab] Failed to load mobile emulator state:', err);
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    [applySnapshot]
  );

  useEffect(() => {
    let active = true;
    if (!isTauriEnvironment()) {
      setLoading(false);
      return;
    }
    const startEpoch = getMobileEmulatorEpoch();
    void loadMobileEmulatorSnapshot({ force: true })
      .then(({ snapshot }) => {
        if (!active) return;
        if (startEpoch !== getMobileEmulatorEpoch()) return;
        applySnapshot(snapshot);
        setError(null);
      })
      .catch((err) => {
        console.warn('[MobileEmulatorTab] Failed to hydrate mobile emulator state:', err);
        if (active && getMobileEmulatorHydrationCache() === null) {
          setError(err instanceof Error ? err.message : String(err));
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [applySnapshot]);

  const updateSettings = useCallback(async (patch: Partial<MobileEmulatorSettings>) => {
    const previous = settingsRef.current;
    const next: MobileEmulatorSettings = { ...previous, ...patch };
    setSettings(next);
    if (!isTauriEnvironment()) return;
    bumpMobileEmulatorEpoch();
    setSaving(true);
    setError(null);
    try {
      const saved = await saveMobileEmulatorSettings(next);
      setSettings(saved);
      const cached = getMobileEmulatorHydrationCache();
      if (cached) {
        setMobileEmulatorHydrationCache({
          ...cached,
          settings: saved,
        });
      }
    } catch (err) {
      console.warn('[MobileEmulatorTab] Failed to save mobile emulator settings:', err);
      setSettings(previous);
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSaving(false);
    }
  }, []);

  const openingOptions = useMemo<
    Array<{ id: MobileOpeningMode; label: string; description: string }>
  >(
    () => [
      {
        id: 'last-used',
        label: t('mobileEmulatorOpeningLastUsedLabel'),
        description: t('mobileEmulatorOpeningLastUsedDesc'),
      },
      {
        id: 'ask',
        label: t('mobileEmulatorOpeningAskLabel'),
        description: t('mobileEmulatorOpeningAskDesc'),
      },
      {
        id: 'specific',
        label: t('mobileEmulatorOpeningSpecificLabel'),
        description: t('mobileEmulatorOpeningSpecificDesc'),
      },
    ],
    [t]
  );

  const frameOptions = useMemo<
    Array<{ id: MobileFrameMode; label: string; description: string }>
  >(
    () => [
      {
        id: 'bezel',
        label: t('mobileEmulatorFrameBezelLabel'),
        description: t('mobileEmulatorFrameBezelDesc'),
      },
      {
        id: 'frameless',
        label: t('mobileEmulatorFrameFramelessLabel'),
        description: t('mobileEmulatorFrameFramelessDesc'),
      },
    ],
    [t]
  );

  const presetOptions = useMemo<
    Array<{ id: MobilePerformancePreset; label: string; description: string }>
  >(
    () => [
      {
        id: 'lite',
        label: t('mobileEmulatorPresetLiteLabel'),
        description: t('mobileEmulatorPresetLiteDesc'),
      },
      {
        id: 'balanced',
        label: t('mobileEmulatorPresetBalancedLabel'),
        description: t('mobileEmulatorPresetBalancedDesc'),
      },
      {
        id: 'crisp',
        label: t('mobileEmulatorPresetCrispLabel'),
        description: t('mobileEmulatorPresetCrispDesc'),
      },
    ],
    [t]
  );

  const activeOpening =
    openingOptions.find((opt) => opt.id === settings.openingMode) ?? openingOptions[0];
  const activeFrame =
    frameOptions.find((opt) => opt.id === settings.frameMode) ?? frameOptions[0];
  const activePreset =
    presetOptions.find((opt) => opt.id === settings.performancePreset) ?? presetOptions[1];

  const deviceRows = useMemo(
    () =>
      devices.map((dev) => ({
        id: dev.avdName ?? dev.id,
        title: dev.name,
        detail: dev.state,
        selected: (dev.avdName ?? dev.id) === (settings.defaultDeviceId ?? ''),
      })),
    [devices, settings.defaultDeviceId]
  );

  const runtimeSummary = useMemo(() => {
    if (loading && !availability) {
      return t('mobileEmulatorCheckingSdk');
    }
    if (availability?.adbFound) {
      const parts = [
        t('mobileEmulatorAdbDetected'),
        availability.emulatorFound ? t('mobileEmulatorHeadlessReady') : t('mobileEmulatorUsbOnly'),
        availability.scrcpyCached ? t('mobileEmulatorScrcpyCached') : t('mobileEmulatorScrcpyAuto'),
      ];
      return parts.join(' · ');
    }
    return availability?.message || t('mobileEmulatorSdkNotFound');
  }, [availability, loading, t]);

  return (
    <div className="application-settings__tab-body" data-testid="settings-mobile-emulator-tab">
      {error ? (
        <div className="settings-banner settings-banner--error" role="alert">
          <span>{error}</span>
          <button type="button" className="ghost-button" onClick={() => setError(null)}>
            {t('commonDismiss')}
          </button>
        </div>
      ) : null}

      <section className="settings-group" aria-labelledby="settings-mobile-sdk-title">
        <h2 id="settings-mobile-sdk-title" className="settings-group__title">
          {t('mobileEmulatorEnvGroupTitle')}
        </h2>
        <div className="ui-card">
          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('mobileEmulatorRuntimeTitle')}</h3>
              <p>{runtimeSummary}</p>
            </div>
            <div className="settings-row__control">
              <button
                type="button"
                className="secondary-button settings-action-btn"
                disabled={loading || refreshing}
                onClick={() => void load(true)}
              >
                <RefreshCwIcon className={refreshing ? 'animate-spin' : undefined} size={12} />
                <span>{t('mobileEmulatorRefresh')}</span>
              </button>
            </div>
          </div>

          {availability?.sdkRoot ? (
            <div className="ui-card__row settings-row">
              <div className="settings-row__copy">
                <h3 className="settings-row__title">{t('mobileEmulatorSdkPathTitle')}</h3>
                <p>
                  <code className="settings-code-value" title={availability.sdkRoot}>
                    {availability.sdkRoot}
                  </code>
                </p>
              </div>
            </div>
          ) : null}
        </div>
      </section>

      <section className="settings-group" aria-labelledby="settings-mobile-launch-title">
        <h2 id="settings-mobile-launch-title" className="settings-group__title">
          {t('mobileEmulatorLaunchGroupTitle')}
        </h2>
        <div className="ui-card">
          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('mobileEmulatorOpeningTitle')}</h3>
              <p>{activeOpening.description}</p>
            </div>
            <div className="settings-row__control">
              <fieldset aria-label={t('mobileEmulatorOpeningTitle')} className="ui-segmented">
                {openingOptions.map((opt) => {
                  const selected = settings.openingMode === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      data-testid={`mobile-opening-${opt.id}`}
                      aria-pressed={selected}
                      className="ui-segmented__item"
                      disabled={saving}
                      onClick={() => void updateSettings({ openingMode: opt.id })}
                    >
                      {selected && <SegmentedIndicator group="settings-mobile-opening" />}
                      <span>{opt.label}</span>
                    </button>
                  );
                })}
              </fieldset>
            </div>
          </div>

          {settings.openingMode === 'specific' ? (
            <div className="ui-card__row settings-row" data-testid="mobile-default-device-row">
              <div className="settings-row__copy">
                <h3 className="settings-row__title">{t('mobileEmulatorDefaultDeviceTitle')}</h3>
                <p>{t('mobileEmulatorDefaultDeviceDesc')}</p>
              </div>
              <div className="settings-row__control settings-row__control--menu">
                <SelectMenu
                  label={t('mobileEmulatorDefaultDeviceTitle')}
                  variant="field"
                  className="settings-select"
                  value={settings.defaultDeviceId ?? ''}
                  rows={deviceRows}
                  disabled={saving}
                  triggerLabel={
                    settings.defaultDeviceId || t('mobileEmulatorDefaultDevicePlaceholder')
                  }
                  emptyLabel={t('mobileEmulatorNoDevices')}
                  onSelect={(id) => void updateSettings({ defaultDeviceId: id || null })}
                />
              </div>
            </div>
          ) : null}

          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('mobileEmulatorFrameTitle')}</h3>
              <p>{activeFrame.description}</p>
            </div>
            <div className="settings-row__control">
              <fieldset aria-label={t('mobileEmulatorFrameTitle')} className="ui-segmented">
                {frameOptions.map((opt) => {
                  const selected = settings.frameMode === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      data-testid={`mobile-frame-${opt.id}`}
                      aria-pressed={selected}
                      className="ui-segmented__item"
                      disabled={saving}
                      onClick={() => void updateSettings({ frameMode: opt.id })}
                    >
                      {selected && <SegmentedIndicator group="settings-mobile-frame" />}
                      <span>{opt.label}</span>
                    </button>
                  );
                })}
              </fieldset>
            </div>
          </div>
        </div>
      </section>

      <section className="settings-group" aria-labelledby="settings-mobile-perf-title">
        <h2 id="settings-mobile-perf-title" className="settings-group__title">
          {t('mobileEmulatorPerfGroupTitle')}
        </h2>
        <div className="ui-card">
          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('mobileEmulatorProfileTitle')}</h3>
              <p>{activePreset.description}</p>
            </div>
            <div className="settings-row__control">
              <fieldset aria-label={t('mobileEmulatorProfileTitle')} className="ui-segmented">
                {presetOptions.map((opt) => {
                  const selected = settings.performancePreset === opt.id;
                  return (
                    <button
                      key={opt.id}
                      type="button"
                      data-testid={`mobile-preset-${opt.id}`}
                      title={opt.description}
                      aria-pressed={selected}
                      className="ui-segmented__item"
                      disabled={saving}
                      onClick={() => void updateSettings({ performancePreset: opt.id })}
                    >
                      {selected && <SegmentedIndicator group="settings-mobile-preset" />}
                      <span>{opt.label}</span>
                    </button>
                  );
                })}
              </fieldset>
            </div>
          </div>

          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('mobileEmulatorClipboardTitle')}</h3>
              <p>{t('mobileEmulatorClipboardDesc')}</p>
            </div>
            <div className="settings-row__control">
              <button
                type="button"
                role="switch"
                aria-checked={settings.clipboardAutosync}
                aria-label={t('mobileEmulatorClipboardTitle')}
                data-testid="mobile-clipboard-switch"
                className="ui-switch"
                disabled={saving}
                onClick={() =>
                  void updateSettings({ clipboardAutosync: !settings.clipboardAutosync })
                }
              >
                <span aria-hidden="true" className="ui-switch__knob" />
              </button>
            </div>
          </div>

          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('mobileEmulatorShutdownTitle')}</h3>
              <p>{t('mobileEmulatorShutdownDesc')}</p>
            </div>
            <div className="settings-row__control">
              <button
                type="button"
                role="switch"
                aria-checked={settings.shutdownOwnedAvdsOnQuit}
                aria-label={t('mobileEmulatorShutdownTitle')}
                data-testid="mobile-shutdown-avds-switch"
                className="ui-switch"
                disabled={saving}
                onClick={() =>
                  void updateSettings({
                    shutdownOwnedAvdsOnQuit: !settings.shutdownOwnedAvdsOnQuit,
                  })
                }
              >
                <span aria-hidden="true" className="ui-switch__knob" />
              </button>
            </div>
          </div>

          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('mobileEmulatorMultiTitle')}</h3>
              <p>{t('mobileEmulatorMultiDesc')}</p>
            </div>
            <div className="settings-row__control">
              <button
                type="button"
                role="switch"
                aria-checked={settings.allowMultipleEmulators}
                aria-label={t('mobileEmulatorMultiTitle')}
                data-testid="mobile-multiple-emulators-switch"
                className="ui-switch"
                disabled={saving}
                onClick={() =>
                  void updateSettings({
                    allowMultipleEmulators: !settings.allowMultipleEmulators,
                  })
                }
              >
                <span aria-hidden="true" className="ui-switch__knob" />
              </button>
            </div>
          </div>
        </div>
      </section>
    </div>
  );
};
