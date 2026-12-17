import { isTauriEnvironment } from '../../../lib/ipc/core';
import {
  appLifecycleGetSettings,
  type AppLifecycleSettings,
} from '../../../lib/ipc/appLifecycle';
import {
  listHarnessBackups,
  normalizeHarnessProfile,
  planHarness,
  runHarnessDoctor,
  type BackupManifest,
  type HarnessDoctorReport,
  type HarnessPlan,
  type HarnessProfile,
} from '../../../lib/ipc/harness';
import {
  DEFAULT_KITE_CORE_MODULES,
  DEFAULT_PLUGIN_RUNTIME_SETTINGS,
  getPluginRuntimeSettings,
  listInstalledPlugins,
  listKiteCoreModules,
  type KiteCoreModuleDto,
  type PluginRecordDto,
  type PluginRuntimeSettings,
} from '../../../lib/ipc/pluginRuntime';
import {
  getRemoteGatewayStatus,
  listRemoteDevices,
  type RemoteGatewayStatus,
  type RemotePairedDevice,
  type RemoteTailscaleStatus,
} from '../../../lib/ipc/remote';
import {
  remoteSyncPolicyGet,
  type RemoteSyncPolicy,
} from '../../../lib/ipc/remoteSyncPolicy';
import type {
  ConnectionSummary,
  CredentialStatusItem,
  DetectedCliAccount,
} from '../../../lib/ipc';

export const SETTINGS_HYDRATION_TTL_MS = 45_000;
const QUOTAS_TAB_SWR_KEY = 'kite_quotas_tab_swr_v1';

export interface QuotasTabSwrCache {
  cliAccounts?: DetectedCliAccount[];
  verifiedConnections?: ConnectionSummary[];
  vaultCredentials?: Record<string, CredentialStatusItem>;
}

export function readQuotasTabSwrCache(): QuotasTabSwrCache {
  if (typeof window === 'undefined') return {};
  try {
    const raw = localStorage.getItem(QUOTAS_TAB_SWR_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

export function patchQuotasTabSwrCache(patch: Partial<QuotasTabSwrCache>): void {
  if (typeof window === 'undefined') return;
  try {
    const next = { ...readQuotasTabSwrCache(), ...patch };
    const serialized = JSON.stringify(next);
    if (localStorage.getItem(QUOTAS_TAB_SWR_KEY) !== serialized) {
      localStorage.setItem(QUOTAS_TAB_SWR_KEY, serialized);
    }
  } catch {
    /* ignore storage errors */
  }
}

/**
 * Deterministic JSON-signature equality check for Settings snapshots.
 * Used by silent background revalidation to avoid redundant React state updates
 * when IPC returns identical data.
 */
export function areSettingsSnapshotsEqual<T>(a: T, b: T): boolean {
  if (Object.is(a, b)) return true;
  if (a == null || b == null) return false;
  if (typeof a !== typeof b) return false;
  try {
    return JSON.stringify(a) === JSON.stringify(b);
  } catch {
    return false;
  }
}

interface CacheEntry<T> {
  data: T;
  fetchedAtMs: number;
}

function isFresh(entry: CacheEntry<unknown> | null, ttlMs = SETTINGS_HYDRATION_TTL_MS): boolean {
  if (!entry) return false;
  return Date.now() - entry.fetchedAtMs < ttlMs;
}

// ---------------------------------------------------------------------------
// 1. Harness Cache
// ---------------------------------------------------------------------------

export interface HarnessHydrationSnapshot {
  cwd: string | null;
  doctor: HarnessDoctorReport | null;
  plan: HarnessPlan | null;
  backups: BackupManifest[];
  profile: HarnessProfile;
  includeGuardrails: boolean;
}

let harnessEntry: CacheEntry<HarnessHydrationSnapshot> | null = null;
let harnessInFlight: Promise<HarnessHydrationSnapshot> | null = null;
let harnessEpoch = 0;

export function getHarnessHydrationCache(cwd: string | null = null): HarnessHydrationSnapshot | null {
  if (!harnessEntry) return null;
  if (harnessEntry.data.cwd !== cwd) return null;
  return harnessEntry.data;
}

export function setHarnessHydrationCache(snapshot: HarnessHydrationSnapshot): void {
  harnessEntry = { data: snapshot, fetchedAtMs: Date.now() };
}

export function getHarnessMutationEpoch(): number {
  return harnessEpoch;
}

export function bumpHarnessMutationEpoch(): number {
  harnessEpoch += 1;
  return harnessEpoch;
}

export async function loadHarnessHydrationSnapshot(options?: {
  cwd?: string | null;
  profile?: HarnessProfile;
  includeGuardrails?: boolean;
  force?: boolean;
  fetchDoctor?: (cwd?: string | null) => Promise<HarnessDoctorReport>;
  fetchPlan?: (opts: {
    profile: HarnessProfile;
    includePermissionGuardrails: boolean;
  }) => Promise<HarnessPlan>;
  fetchBackups?: () => Promise<BackupManifest[]>;
}): Promise<{ snapshot: HarnessHydrationSnapshot; epoch: number }> {
  const cwd = options?.cwd ?? null;
  const force = Boolean(options?.force);
  const existing = getHarnessHydrationCache(cwd);
  const targetProfile = normalizeHarnessProfile(
    options?.profile ?? existing?.profile ?? 'balanced'
  );
  const includeGuardrails = options?.includeGuardrails ?? existing?.includeGuardrails ?? false;

  if (!force && existing && isFresh(harnessEntry)) {
    return { snapshot: existing, epoch: harnessEpoch };
  }

  if (!force && harnessInFlight) {
    const snapshot = await harnessInFlight;
    return { snapshot, epoch: harnessEpoch };
  }

  const fetchDoctor = options?.fetchDoctor ?? runHarnessDoctor;
  const fetchPlan = options?.fetchPlan ?? planHarness;
  const fetchBackups = options?.fetchBackups ?? listHarnessBackups;

  const task = (async (): Promise<HarnessHydrationSnapshot> => {
    const [doctor, plan, backups] = await Promise.all([
      fetchDoctor(cwd),
      fetchPlan({ profile: targetProfile, includePermissionGuardrails: includeGuardrails }),
      fetchBackups(),
    ]);
    const nextSnapshot: HarnessHydrationSnapshot = {
      cwd,
      doctor,
      plan,
      backups,
      profile: normalizeHarnessProfile(plan?.profile ?? targetProfile),
      includeGuardrails,
    };
    setHarnessHydrationCache(nextSnapshot);
    return nextSnapshot;
  })();

  harnessInFlight = task;
  try {
    const snapshot = await task;
    return { snapshot, epoch: harnessEpoch };
  } finally {
    if (harnessInFlight === task) {
      harnessInFlight = null;
    }
  }
}

// ---------------------------------------------------------------------------
// 2. Background Lifecycle Cache
// ---------------------------------------------------------------------------

let lifecycleEntry: CacheEntry<AppLifecycleSettings> | null = null;
let lifecycleInFlight: Promise<AppLifecycleSettings> | null = null;
let lifecycleEpoch = 0;

export function getBackgroundLifecycleCache(): AppLifecycleSettings | null {
  return lifecycleEntry?.data ?? null;
}

export function setBackgroundLifecycleCache(settings: AppLifecycleSettings): void {
  lifecycleEntry = { data: settings, fetchedAtMs: Date.now() };
}

export function getBackgroundLifecycleEpoch(): number {
  return lifecycleEpoch;
}

export function bumpBackgroundLifecycleEpoch(): number {
  lifecycleEpoch += 1;
  return lifecycleEpoch;
}

export async function loadBackgroundLifecycleSnapshot(options?: {
  force?: boolean;
  fetcher?: () => Promise<AppLifecycleSettings>;
}): Promise<{ settings: AppLifecycleSettings; epoch: number }> {
  const force = Boolean(options?.force);
  if (!force && lifecycleEntry && isFresh(lifecycleEntry)) {
    return { settings: lifecycleEntry.data, epoch: lifecycleEpoch };
  }
  if (!force && lifecycleInFlight) {
    const settings = await lifecycleInFlight;
    return { settings, epoch: lifecycleEpoch };
  }

  const fetcher = options?.fetcher ?? appLifecycleGetSettings;
  const task = (async (): Promise<AppLifecycleSettings> => {
    const res = await fetcher();
    setBackgroundLifecycleCache(res);
    return res;
  })();

  lifecycleInFlight = task;
  try {
    const settings = await task;
    return { settings, epoch: lifecycleEpoch };
  } finally {
    if (lifecycleInFlight === task) {
      lifecycleInFlight = null;
    }
  }
}

// ---------------------------------------------------------------------------
// 3. Remote Tab (Gateway + Tailscale + Paired Devices) Cache
// ---------------------------------------------------------------------------

export interface RemoteTabHydrationSnapshot {
  status: RemoteGatewayStatus;
  tailscaleStatus: RemoteTailscaleStatus | null;
  devices: RemotePairedDevice[];
}

let remoteTabEntry: CacheEntry<RemoteTabHydrationSnapshot> | null = null;
let remoteTabInFlight: Promise<RemoteTabHydrationSnapshot> | null = null;
let remoteTabEpoch = 0;

export function getRemoteTabHydrationCache(): RemoteTabHydrationSnapshot | null {
  return remoteTabEntry?.data ?? null;
}

export function setRemoteTabHydrationCache(snapshot: RemoteTabHydrationSnapshot): void {
  remoteTabEntry = { data: snapshot, fetchedAtMs: Date.now() };
}

export function getRemoteTabEpoch(): number {
  return remoteTabEpoch;
}

export function bumpRemoteTabEpoch(): number {
  remoteTabEpoch += 1;
  return remoteTabEpoch;
}

export async function loadRemoteTabSnapshot(options?: {
  force?: boolean;
  fetchGatewayStatus?: () => Promise<RemoteGatewayStatus>;
  fetchDevices?: () => Promise<RemotePairedDevice[]>;
}): Promise<{ snapshot: RemoteTabHydrationSnapshot; epoch: number }> {
  const force = Boolean(options?.force);
  if (!force && remoteTabEntry && isFresh(remoteTabEntry)) {
    return { snapshot: remoteTabEntry.data, epoch: remoteTabEpoch };
  }
  if (!force && remoteTabInFlight) {
    const snapshot = await remoteTabInFlight;
    return { snapshot, epoch: remoteTabEpoch };
  }

  const fetchGatewayStatus = options?.fetchGatewayStatus ?? getRemoteGatewayStatus;
  const fetchDevices = options?.fetchDevices ?? listRemoteDevices;

  const task = (async (): Promise<RemoteTabHydrationSnapshot> => {
    const [status, devices] = await Promise.all([fetchGatewayStatus(), fetchDevices()]);
    const snapshot: RemoteTabHydrationSnapshot = {
      status,
      tailscaleStatus: status.tailscale ?? null,
      devices,
    };
    setRemoteTabHydrationCache(snapshot);
    return snapshot;
  })();

  remoteTabInFlight = task;
  try {
    const snapshot = await task;
    return { snapshot, epoch: remoteTabEpoch };
  } finally {
    if (remoteTabInFlight === task) {
      remoteTabInFlight = null;
    }
  }
}

// ---------------------------------------------------------------------------
// 4. Remote Sync Policy Cache (keyed by nodeId, defaulting to 'local')
// ---------------------------------------------------------------------------

const DEFAULT_SYNC_POLICY_KEY = 'local';
const remoteSyncPolicyEntries = new Map<string, CacheEntry<RemoteSyncPolicy>>();
const remoteSyncPolicyInFlight = new Map<string, Promise<RemoteSyncPolicy>>();
const remoteSyncPolicyEpochs = new Map<string, number>();

export function getRemoteSyncPolicyCache(nodeId = DEFAULT_SYNC_POLICY_KEY): RemoteSyncPolicy | null {
  return remoteSyncPolicyEntries.get(nodeId)?.data ?? null;
}

export function setRemoteSyncPolicyCache(
  policy: RemoteSyncPolicy,
  nodeId = DEFAULT_SYNC_POLICY_KEY
): void {
  remoteSyncPolicyEntries.set(nodeId, { data: policy, fetchedAtMs: Date.now() });
}

export function getRemoteSyncPolicyEpoch(nodeId = DEFAULT_SYNC_POLICY_KEY): number {
  return remoteSyncPolicyEpochs.get(nodeId) ?? 0;
}

export function bumpRemoteSyncPolicyEpoch(nodeId = DEFAULT_SYNC_POLICY_KEY): number {
  const next = (remoteSyncPolicyEpochs.get(nodeId) ?? 0) + 1;
  remoteSyncPolicyEpochs.set(nodeId, next);
  return next;
}

export async function loadRemoteSyncPolicySnapshot(options?: {
  nodeId?: string;
  force?: boolean;
  fetcher?: () => Promise<RemoteSyncPolicy>;
}): Promise<{ policy: RemoteSyncPolicy; epoch: number }> {
  const nodeId = options?.nodeId ?? DEFAULT_SYNC_POLICY_KEY;
  const force = Boolean(options?.force);
  const existing = remoteSyncPolicyEntries.get(nodeId) ?? null;
  const epoch = getRemoteSyncPolicyEpoch(nodeId);

  if (!force && existing && isFresh(existing)) {
    return { policy: existing.data, epoch };
  }

  const pending = remoteSyncPolicyInFlight.get(nodeId);
  if (!force && pending) {
    const policy = await pending;
    return { policy, epoch: getRemoteSyncPolicyEpoch(nodeId) };
  }

  const fetcher = options?.fetcher ?? remoteSyncPolicyGet;
  const task = (async (): Promise<RemoteSyncPolicy> => {
    const policy = await fetcher();
    setRemoteSyncPolicyCache(policy, nodeId);
    return policy;
  })();

  remoteSyncPolicyInFlight.set(nodeId, task);
  try {
    const policy = await task;
    return { policy, epoch: getRemoteSyncPolicyEpoch(nodeId) };
  } finally {
    if (remoteSyncPolicyInFlight.get(nodeId) === task) {
      remoteSyncPolicyInFlight.delete(nodeId);
    }
  }
}

// ---------------------------------------------------------------------------
// 5. Embedded PluginsView Cache
// ---------------------------------------------------------------------------

export interface PluginsHydrationSnapshot {
  plugins: PluginRecordDto[];
  settings: PluginRuntimeSettings;
  coreModules: KiteCoreModuleDto[];
}

let pluginsEntry: CacheEntry<PluginsHydrationSnapshot> | null = null;
let pluginsInFlight: Promise<PluginsHydrationSnapshot> | null = null;

export function getPluginsHydrationCache(): PluginsHydrationSnapshot | null {
  return pluginsEntry?.data ?? null;
}

export function setPluginsHydrationCache(snapshot: PluginsHydrationSnapshot): void {
  pluginsEntry = { data: snapshot, fetchedAtMs: Date.now() };
}

export async function loadPluginsHydrationSnapshot(options?: {
  force?: boolean;
}): Promise<PluginsHydrationSnapshot> {
  const force = Boolean(options?.force);
  if (!force && pluginsEntry && isFresh(pluginsEntry)) {
    return pluginsEntry.data;
  }
  if (!force && pluginsInFlight) {
    return pluginsInFlight;
  }

  const task = (async (): Promise<PluginsHydrationSnapshot> => {
    const [pluginsRes, settingsRes, coreRes] = await Promise.allSettled([
      listInstalledPlugins({}),
      getPluginRuntimeSettings(),
      listKiteCoreModules(),
    ]);

    const prev = pluginsEntry?.data;
    const snapshot: PluginsHydrationSnapshot = {
      plugins:
        pluginsRes.status === 'fulfilled' && Array.isArray(pluginsRes.value)
          ? pluginsRes.value
          : prev?.plugins ?? [],
      settings:
        settingsRes.status === 'fulfilled' && settingsRes.value
          ? settingsRes.value
          : prev?.settings ?? DEFAULT_PLUGIN_RUNTIME_SETTINGS,
      coreModules:
        coreRes.status === 'fulfilled' && Array.isArray(coreRes.value) && coreRes.value.length > 0
          ? coreRes.value
          : prev?.coreModules ?? [...DEFAULT_KITE_CORE_MODULES],
    };
    setPluginsHydrationCache(snapshot);
    return snapshot;
  })();

  pluginsInFlight = task;
  try {
    return await task;
  } finally {
    if (pluginsInFlight === task) {
      pluginsInFlight = null;
    }
  }
}

// ---------------------------------------------------------------------------
// 6. Global Settings Prewarm Coordinator & Test Reset
// ---------------------------------------------------------------------------

const externalPrewarmers = new Set<() => Promise<unknown>>();
let lastPrewarmAtMs = 0;
let prewarmInFlight: Promise<void> | null = null;

/**
 * Allows other Settings sections (e.g. ModelPricingSection, ContextEconomySection, BrowserTab)
 * to register lightweight prewarmers without introducing circular imports.
 */
export function registerSettingsPrewarmer(fn: () => Promise<unknown>): () => void {
  externalPrewarmers.add(fn);
  return () => {
    externalPrewarmers.delete(fn);
  };
}

/**
 * Non-blocking background prewarm of all cached Settings data slices.
 * Runs only in Tauri environments, fail-open, deduped, and throttled.
 */
export function prewarmSettingsData(options?: { force?: boolean }): Promise<void> {
  if (!isTauriEnvironment()) return Promise.resolve();

  const force = Boolean(options?.force);
  const now = Date.now();
  if (!force && prewarmInFlight) return prewarmInFlight;
  if (!force && now - lastPrewarmAtMs < SETTINGS_HYDRATION_TTL_MS) {
    return Promise.resolve();
  }

  lastPrewarmAtMs = now;
  const run = Promise.allSettled([
    loadHarnessHydrationSnapshot({ force }),
    loadBackgroundLifecycleSnapshot({ force }),
    loadRemoteTabSnapshot({ force }),
    loadRemoteSyncPolicySnapshot({ force }),
    loadPluginsHydrationSnapshot({ force }),
    import('./ModelPricingSection').then((m) => m.prewarmModelPricingCache()),
    import('./ContextEconomySection').then((m) => m.prewarmContextEconomyCache()),
    import('./BrowserTab').then((m) => m.prewarmBrowserPolicyCache()),
    ...Array.from(externalPrewarmers, (fn) => fn()),
  ]).then(() => undefined);

  prewarmInFlight = run.finally(() => {
    if (prewarmInFlight === run) {
      prewarmInFlight = null;
    }
  });

  return prewarmInFlight;
}

/**
 * Resets all module-level Settings hydration caches, epochs, and in-flight promises.
 * Intended for unit tests so cache state never leaks across test cases.
 */
export function resetAllSettingsHydrationCachesForTest(): void {
  harnessEntry = null;
  harnessInFlight = null;
  harnessEpoch = 0;

  lifecycleEntry = null;
  lifecycleInFlight = null;
  lifecycleEpoch = 0;

  remoteTabEntry = null;
  remoteTabInFlight = null;
  remoteTabEpoch = 0;

  remoteSyncPolicyEntries.clear();
  remoteSyncPolicyInFlight.clear();
  remoteSyncPolicyEpochs.clear();

  pluginsEntry = null;
  pluginsInFlight = null;

  lastPrewarmAtMs = 0;
  prewarmInFlight = null;
}
