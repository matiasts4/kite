import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  areSettingsSnapshotsEqual,
  bumpBackgroundLifecycleEpoch,
  bumpHarnessMutationEpoch,
  bumpMobileEmulatorEpoch,
  bumpRemoteSyncPolicyEpoch,
  bumpRemoteTabEpoch,
  getBackgroundLifecycleCache,
  getBackgroundLifecycleEpoch,
  getHarnessHydrationCache,
  getHarnessMutationEpoch,
  getMobileEmulatorEpoch,
  getMobileEmulatorHydrationCache,
  getRemoteSyncPolicyCache,
  getRemoteSyncPolicyEpoch,
  getRemoteTabEpoch,
  getRemoteTabHydrationCache,
  loadBackgroundLifecycleSnapshot,
  loadHarnessHydrationSnapshot,
  loadMobileEmulatorSnapshot,
  loadRemoteSyncPolicySnapshot,
  loadRemoteTabSnapshot,
  prewarmSettingsData,
  registerSettingsPrewarmer,
  resetAllSettingsHydrationCachesForTest,
  setBackgroundLifecycleCache,
  setRemoteSyncPolicyCache,
} from './settingsHydrationCache';
import type { AppLifecycleSettings } from '../../../lib/ipc/appLifecycle';
import type { RemoteSyncPolicy } from '../../../lib/ipc/remoteSyncPolicy';

describe('settingsHydrationCache', () => {
  beforeEach(() => {
    resetAllSettingsHydrationCachesForTest();
    delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete (window as unknown as { __TAURI_INTERNALS__?: unknown }).__TAURI_INTERNALS__;
  });

  it('reuses warm snapshot within TTL and resets cleanly', async () => {
    const base: AppLifecycleSettings = {
      closeBehavior: 'ask',
      launchDaemonOnLogin: false,
      pauseOnBattery: true,
      throttleWhenHidden: true,
    };
    const fetcher = vi.fn().mockResolvedValue(base);

    const first = await loadBackgroundLifecycleSnapshot({ fetcher });
    expect(first.settings).toEqual(base);
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(getBackgroundLifecycleCache()).toEqual(base);

    const second = await loadBackgroundLifecycleSnapshot({ fetcher });
    expect(second.settings).toEqual(base);
    expect(fetcher).toHaveBeenCalledTimes(1);

    resetAllSettingsHydrationCachesForTest();
    expect(getBackgroundLifecycleCache()).toBeNull();
  });

  it('deduplicates concurrent in-flight fetches', async () => {
    let resolvePolicy!: (val: RemoteSyncPolicy) => void;
    const fetcher = vi.fn(
      () =>
        new Promise<RemoteSyncPolicy>((resolve) => {
          resolvePolicy = resolve;
        })
    );

    const p1 = loadRemoteSyncPolicySnapshot({ fetcher });
    const p2 = loadRemoteSyncPolicySnapshot({ fetcher });
    expect(fetcher).toHaveBeenCalledTimes(1);

    const policy: RemoteSyncPolicy = {
      remoteControlEnabled: true,
      autoConnectRemoteNodes: true,
      backgroundContextSync: false,
      backgroundMemorySync: false,
      migratedFromExisting: false,
    };
    resolvePolicy(policy);

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1.policy).toEqual(policy);
    expect(r2.policy).toEqual(policy);
    expect(getRemoteSyncPolicyCache()).toEqual(policy);
  });

  it('detects structural equality for silent diffed updates', () => {
    expect(
      areSettingsSnapshotsEqual(
        { a: 1, b: ['x', 'y'] },
        { a: 1, b: ['x', 'y'] }
      )
    ).toBe(true);
    expect(
      areSettingsSnapshotsEqual(
        { a: 1, b: ['x', 'y'] },
        { a: 1, b: ['x', 'z'] }
      )
    ).toBe(false);
    expect(areSettingsSnapshotsEqual(null, { a: 1 })).toBe(false);
  });

  it('tracks monotonic mutation epochs so stale fetches never overwrite newer user saves', async () => {
    let resolveFetch!: (val: AppLifecycleSettings) => void;
    const fetcher = vi.fn(
      () =>
        new Promise<AppLifecycleSettings>((resolve) => {
          resolveFetch = resolve;
        })
    );

    const startEpoch = getBackgroundLifecycleEpoch();
    const pending = loadBackgroundLifecycleSnapshot({ force: true, fetcher });

    // User toggles a setting while the background refresh is still in flight
    const userSaved: AppLifecycleSettings = {
      closeBehavior: 'quit',
      launchDaemonOnLogin: true,
      pauseOnBattery: false,
      throttleWhenHidden: false,
    };
    bumpBackgroundLifecycleEpoch();
    setBackgroundLifecycleCache(userSaved);

    // Late refresh resolves with older server state
    resolveFetch({
      closeBehavior: 'ask',
      launchDaemonOnLogin: false,
      pauseOnBattery: true,
      throttleWhenHidden: true,
    });
    const result = await pending;

    // Epoch mismatch tells the caller to ignore the stale refresh
    expect(result.epoch).not.toBe(startEpoch);
    expect(getBackgroundLifecycleEpoch()).toBeGreaterThan(startEpoch);
  });

  it('supports per-node RemoteSyncPolicy epochs and Harness/RemoteTab epochs', async () => {
    const pEpoch = getRemoteSyncPolicyEpoch('node-1');
    expect(bumpRemoteSyncPolicyEpoch('node-1')).toBe(pEpoch + 1);
    setRemoteSyncPolicyCache(
      {
        remoteControlEnabled: true,
        autoConnectRemoteNodes: false,
        backgroundContextSync: true,
        backgroundMemorySync: true,
        migratedFromExisting: false,
      },
      'node-1'
    );
    expect(getRemoteSyncPolicyCache('node-1')?.remoteControlEnabled).toBe(true);
    expect(getRemoteSyncPolicyCache('node-2')).toBeNull();

    const hEpoch = getHarnessMutationEpoch();
    expect(bumpHarnessMutationEpoch()).toBe(hEpoch + 1);
    const rEpoch = getRemoteTabEpoch();
    expect(bumpRemoteTabEpoch()).toBe(rEpoch + 1);

    await loadHarnessHydrationSnapshot({
      cwd: '/repo',
      fetchDoctor: async () => ({ ok: true, detectedHosts: [], ruleBudgets: [], checks: [] }),
      fetchPlan: async () => ({
        detectedHosts: [],
        targetHosts: [],
        profile: 'balanced',
        replaceExternalMemory: false,
        actions: [],
        ruleBudgets: [],
        createCount: 0,
        updateCount: 0,
        disableCount: 0,
        skipCount: 0,
        hasChanges: false,
        warnings: [],
      }),
      fetchBackups: async () => [],
    });
    expect(getHarnessHydrationCache('/repo')?.profile).toBe('balanced');
    expect(getHarnessHydrationCache('/other')).toBeNull();

    await loadRemoteTabSnapshot({
      fetchGatewayStatus: async () => ({
        enabled: false,
        running: false,
        port: 17420,
        bindMode: 'lan',
        autoStart: false,
        publicUrl: null,
        tailscaleMode: 'off',
        connectedClients: 0,
        mobileUpdate: {
          available: false,
          feedDir: '',
          versionName: null,
          versionCode: null,
          filename: null,
          sha256: null,
          sizeBytes: null,
          releaseNotes: null,
          publishedAtUnixMs: null,
          downloadPath: '/mobile/app/latest.apk',
        },
      }),
      fetchDevices: async () => [],
    });
    expect(getRemoteTabHydrationCache()?.status.port).toBe(17420);

    const mEpoch = getMobileEmulatorEpoch();
    expect(bumpMobileEmulatorEpoch()).toBe(mEpoch + 1);
    await loadMobileEmulatorSnapshot({
      fetchAvailability: async () => ({
        androidSdkFound: true,
        adbFound: true,
        emulatorFound: true,
        scrcpyCached: true,
        sdkRoot: 'C:\\Android\\Sdk',
        iosSupported: false,
      }),
      fetchDevices: async () => [],
      fetchSettings: async () => ({
        openingMode: 'last-used',
        defaultDeviceId: null,
        lastUsedDeviceId: null,
        frameMode: 'bezel',
        performancePreset: 'balanced',
        clipboardAutosync: true,
        shutdownOwnedAvdsOnQuit: true,
        allowMultipleEmulators: false,
      }),
    });
    expect(getMobileEmulatorHydrationCache()?.availability.sdkRoot).toBe('C:\\Android\\Sdk');
  });

  it('prewarms registered prewarmers only in Tauri environments and throttles repeats', async () => {
    const customPrewarmer = vi.fn().mockResolvedValue(undefined);
    const unregister = registerSettingsPrewarmer(customPrewarmer);

    await prewarmSettingsData();
    expect(customPrewarmer).not.toHaveBeenCalled();

    (window as unknown as { __TAURI_INTERNALS__?: Record<string, unknown> }).__TAURI_INTERNALS__ =
      {};
    await prewarmSettingsData();
    expect(customPrewarmer).toHaveBeenCalledTimes(1);

    await prewarmSettingsData();
    expect(customPrewarmer).toHaveBeenCalledTimes(1);

    unregister();
  });
});
