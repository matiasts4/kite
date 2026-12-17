import React, { useEffect, useRef, useState } from 'react';
import { listen, type UnlistenFn } from '@tauri-apps/api/event';
import { isTauriEnvironment } from '../../../lib/ipc/core';
import {
  remoteSyncPolicyGet,
  remoteSyncPolicySet,
  type RemoteSyncPolicy,
  type UpdateRemoteSyncPolicyArgs,
} from '../../../lib/ipc/remoteSyncPolicy';
import {
  areSettingsSnapshotsEqual,
  bumpRemoteSyncPolicyEpoch,
  getRemoteSyncPolicyCache,
  getRemoteSyncPolicyEpoch,
  loadRemoteSyncPolicySnapshot,
  setRemoteSyncPolicyCache,
} from './settingsHydrationCache';

const DEFAULT_POLICY: RemoteSyncPolicy = {
  remoteControlEnabled: false,
  autoConnectRemoteNodes: false,
  backgroundContextSync: false,
  backgroundMemorySync: false,
  migratedFromExisting: false,
};

type PolicyToggleKey = keyof UpdateRemoteSyncPolicyArgs;

export const RemoteSyncControlsCard: React.FC = () => {
  const [policy, setPolicy] = useState<RemoteSyncPolicy>(
    () => getRemoteSyncPolicyCache() ?? DEFAULT_POLICY
  );
  const [loading, setLoading] = useState(() => getRemoteSyncPolicyCache() === null);
  const [savingKey, setSavingKey] = useState<PolicyToggleKey | null>(null);
  const [error, setError] = useState<string | null>(null);
  const policyRef = useRef(policy);
  policyRef.current = policy;

  useEffect(() => {
    let active = true;
    let unlisten: UnlistenFn | null = null;
    const startEpoch = getRemoteSyncPolicyEpoch();
    void loadRemoteSyncPolicySnapshot({
      force: true,
      fetcher: remoteSyncPolicyGet,
    })
      .then(({ policy: res }) => {
        if (!active) return;
        if (startEpoch !== getRemoteSyncPolicyEpoch()) return;
        if (!areSettingsSnapshotsEqual(policyRef.current, res)) {
          setPolicy(res);
        }
        setError(null);
      })
      .catch((err: unknown) => {
        if (active && getRemoteSyncPolicyCache() === null) {
          const msg = err instanceof Error ? err.message : 'Failed to load remote sync policy.';
          if (!/running in a web browser/i.test(msg)) {
            setError(msg);
          }
        }
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    if (isTauriEnvironment()) {
      void listen<{ remoteControlEnabled?: boolean }>('kite:remote-control-changed', (e) => {
        if (active && typeof e.payload?.remoteControlEnabled === 'boolean') {
          bumpRemoteSyncPolicyEpoch();
          setPolicy((prev) => {
            const next = { ...prev, remoteControlEnabled: e.payload.remoteControlEnabled! };
            setRemoteSyncPolicyCache(next);
            return next;
          });
        }
      })
        .then((fn) => {
          if (!active) fn();
          else unlisten = fn;
        })
        .catch((err) => { console.warn('[RemoteSyncControlsCard] event listen failed:', err); });
    }
    return () => {
      active = false;
      unlisten?.();
    };
  }, []);

  const handleToggle = async (key: PolicyToggleKey) => {
    if (savingKey !== null) return;
    bumpRemoteSyncPolicyEpoch();
    const prev = policy;
    const nextValue = !prev[key];
    const optimistic: RemoteSyncPolicy = { ...prev, [key]: nextValue };
    setPolicy(optimistic);
    setSavingKey(key);
    setError(null);
    try {
      const updated = await remoteSyncPolicySet({ [key]: nextValue });
      setRemoteSyncPolicyCache(updated);
      setPolicy(updated);
    } catch (err: unknown) {
      setPolicy(prev);
      setError(err instanceof Error ? err.message : 'Failed to update remote sync policy.');
    } finally {
      setSavingKey(null);
    }
  };

  const granularDisabled = loading || !policy.remoteControlEnabled;

  return (
    <section className="settings-group" data-testid="remote-sync-controls-card">
      <h2 className="settings-group__title">Remote Control &amp; Background Sync</h2>
      {error && (
        <div className="remote-ws__alert" data-testid="remote-sync-error" role="alert">
          {error}
        </div>
      )}
      <div className="ui-card">
        <div className="ui-card__row settings-row">
          <div className="settings-row__copy">
            <h3 className="settings-row__title">
              Remote Control{' '}
              <span className="secondary-button" data-testid="remote-sync-status-badge">
                {policy.remoteControlEnabled ? 'Always On' : 'Paused'}
              </span>
            </h3>
            <p>Allow remote nodes and background sync services to stay active.</p>
          </div>
          <div className="settings-row__control">
            <button
              aria-checked={policy.remoteControlEnabled}
              aria-label="Remote Control"
              className="ui-switch"
              data-testid="remote-sync-master-switch"
              disabled={loading || savingKey !== null}
              onClick={() => void handleToggle('remoteControlEnabled')}
              role="switch"
              type="button"
            >
              <span aria-hidden="true" className="ui-switch__knob" />
            </button>
          </div>
        </div>

        <div className="ui-card__row settings-row">
          <div className="settings-row__copy">
            <h3 className="settings-row__title">Auto-Connect Remote Nodes</h3>
            <p>Reconnect paired remote nodes automatically when available.</p>
          </div>
          <div className="settings-row__control">
            <button
              aria-checked={policy.autoConnectRemoteNodes}
              aria-label="Auto-Connect Remote Nodes"
              className="ui-switch"
              data-testid="remote-sync-autoconnect-switch"
              disabled={granularDisabled || savingKey !== null}
              onClick={() => void handleToggle('autoConnectRemoteNodes')}
              role="switch"
              type="button"
            >
              <span aria-hidden="true" className="ui-switch__knob" />
            </button>
          </div>
        </div>

        <div className="ui-card__row settings-row">
          <div className="settings-row__copy">
            <h3 className="settings-row__title">Background Context Sync</h3>
            <p>Keep workspace context mirrors synchronized in the background.</p>
          </div>
          <div className="settings-row__control">
            <button
              aria-checked={policy.backgroundContextSync}
              aria-label="Background Context Sync"
              className="ui-switch"
              data-testid="remote-sync-context-switch"
              disabled={granularDisabled || savingKey !== null}
              onClick={() => void handleToggle('backgroundContextSync')}
              role="switch"
              type="button"
            >
              <span aria-hidden="true" className="ui-switch__knob" />
            </button>
          </div>
        </div>

        <div className="ui-card__row settings-row">
          <div className="settings-row__copy">
            <h3 className="settings-row__title">Background Memory Sync</h3>
            <p>Synchronize project memory across connected nodes while idle.</p>
          </div>
          <div className="settings-row__control">
            <button
              aria-checked={policy.backgroundMemorySync}
              aria-label="Background Memory Sync"
              className="ui-switch"
              data-testid="remote-sync-memory-switch"
              disabled={granularDisabled || savingKey !== null}
              onClick={() => void handleToggle('backgroundMemorySync')}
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
