import React, { useEffect, useRef, useState } from 'react';
import {
  appLifecycleGetSettings,
  appLifecycleUpdateSettings,
  type AppLifecycleSettings,
  type CloseBehavior,
  type UpdateAppLifecycleSettingsArgs,
} from '../../../lib/ipc/appLifecycle';
import { SegmentedIndicator } from '../../ui/SegmentedIndicator';
import {
  areSettingsSnapshotsEqual,
  bumpBackgroundLifecycleEpoch,
  getBackgroundLifecycleCache,
  getBackgroundLifecycleEpoch,
  loadBackgroundLifecycleSnapshot,
  setBackgroundLifecycleCache,
} from './settingsHydrationCache';

const DEFAULT_SETTINGS: AppLifecycleSettings = {
  closeBehavior: 'ask',
  launchDaemonOnLogin: false,
  pauseOnBattery: true,
  throttleWhenHidden: true,
};

const CLOSE_OPTIONS: Array<{ value: CloseBehavior; label: string }> = [
  { value: 'tray', label: 'Hide to Tray' },
  { value: 'ask', label: 'Ask' },
  { value: 'quit', label: 'Quit' },
];

export const BackgroundLifecycleCard: React.FC = () => {
  const [settings, setSettings] = useState<AppLifecycleSettings>(
    () => getBackgroundLifecycleCache() ?? DEFAULT_SETTINGS
  );
  const [loading, setLoading] = useState(() => getBackgroundLifecycleCache() === null);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const settingsRef = useRef(settings);
  settingsRef.current = settings;

  useEffect(() => {
    let active = true;
    const startEpoch = getBackgroundLifecycleEpoch();
    void loadBackgroundLifecycleSnapshot({
      force: true,
      fetcher: appLifecycleGetSettings,
    })
      .then(({ settings: res }) => {
        if (!active) return;
        if (startEpoch !== getBackgroundLifecycleEpoch()) return;
        if (!areSettingsSnapshotsEqual(settingsRef.current, res)) {
          setSettings(res);
        }
        setError(null);
      })
      .catch((err: unknown) => {
        if (active && getBackgroundLifecycleCache() === null) {
          const msg = err instanceof Error ? err.message : 'Failed to load lifecycle settings.';
          if (!/running in a web browser/i.test(msg)) {
            setError(msg);
          }
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, []);

  const applyPatch = async (patch: UpdateAppLifecycleSettingsArgs) => {
    if (saving) return;
    bumpBackgroundLifecycleEpoch();
    const prev = settings;
    const optimistic = { ...prev, ...patch };
    setSettings(optimistic);
    setSaving(true);
    setError(null);
    try {
      const updated = await appLifecycleUpdateSettings(patch);
      setBackgroundLifecycleCache(updated);
      setSettings(updated);
    } catch (err: unknown) {
      setSettings(prev);
      setError(err instanceof Error ? err.message : 'Failed to update lifecycle settings.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <section className="settings-group" data-testid="background-lifecycle-card">
      <h2 className="settings-group__title">Background &amp; Window Lifecycle</h2>
      {error && (
        <div className="remote-ws__alert" data-testid="background-lifecycle-error" role="alert">
          {error}
        </div>
      )}
      <div className="ui-card">
        <div className="ui-card__row settings-row">
          <div className="settings-row__copy">
            <h3 className="settings-row__title">Close button behavior</h3>
            <p>Choose what happens when closing the main desktop window.</p>
          </div>
          <div className="settings-row__control">
            <fieldset aria-label="Close button behavior" className="ui-segmented">
              {CLOSE_OPTIONS.map((opt) => {
                const selected = settings.closeBehavior === opt.value;
                return (
                  <button
                    aria-pressed={selected}
                    className="ui-segmented__item"
                    data-testid={`lifecycle-close-${opt.value}`}
                    disabled={loading || saving}
                    key={opt.value}
                    onClick={() => void applyPatch({ closeBehavior: opt.value })}
                    type="button"
                  >
                    {selected && <SegmentedIndicator group="settings-background-close" />}
                    <span>{opt.label}</span>
                  </button>
                );
              })}
            </fieldset>
          </div>
        </div>

        <div className="ui-card__row settings-row">
          <div className="settings-row__copy">
            <h3 className="settings-row__title">Start background daemon on login</h3>
            <p>Launch the background agent daemon automatically when you sign in.</p>
          </div>
          <div className="settings-row__control">
            <button
              aria-checked={settings.launchDaemonOnLogin}
              aria-label="Start background daemon on login"
              className="ui-switch"
              data-testid="lifecycle-daemon-login-switch"
              disabled={loading || saving}
              onClick={() =>
                void applyPatch({ launchDaemonOnLogin: !settings.launchDaemonOnLogin })
              }
              role="switch"
              type="button"
            >
              <span aria-hidden="true" className="ui-switch__knob" />
            </button>
          </div>
        </div>

        <div className="ui-card__row settings-row">
          <div className="settings-row__copy">
            <h3 className="settings-row__title">Throttle animations &amp; polling when hidden</h3>
            <p>Reduce CPU and GPU usage while the window is minimized or in the tray.</p>
          </div>
          <div className="settings-row__control">
            <button
              aria-checked={settings.throttleWhenHidden}
              aria-label="Throttle animations and polling when hidden"
              className="ui-switch"
              data-testid="lifecycle-throttle-hidden-switch"
              disabled={loading || saving}
              onClick={() =>
                void applyPatch({ throttleWhenHidden: !settings.throttleWhenHidden })
              }
              role="switch"
              type="button"
            >
              <span aria-hidden="true" className="ui-switch__knob" />
            </button>
          </div>
        </div>

        <div className="ui-card__row settings-row">
          <div className="settings-row__copy">
            <h3 className="settings-row__title">Pause animations on battery saver</h3>
            <p>Pause non-essential background animations when battery saver is active.</p>
          </div>
          <div className="settings-row__control">
            <button
              aria-checked={settings.pauseOnBattery}
              aria-label="Pause animations on battery saver"
              className="ui-switch"
              data-testid="lifecycle-pause-battery-switch"
              disabled={loading || saving}
              onClick={() => void applyPatch({ pauseOnBattery: !settings.pauseOnBattery })}
              role="switch"
              type="button"
            >
              <span aria-hidden="true" className="ui-switch__knob" />
            </button>
          </div>
        </div>
      </div>
    </section>
  );
};
