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
import {
  getMobileEmulatorAvailability,
  getMobileEmulatorSettings,
  listMobileEmulatorDevices,
  type MobileAvailability,
  type MobileDeviceInfo,
  type MobileEmulatorSettings,
} from '../../../lib/ipc/mobileEmulator';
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
// 5. Mobile Emulator Settings & Diagnostics Cache
// ---------------------------------------------------------------------------

export interface MobileEmulatorHydrationSnapshot {
  availability: MobileAvailability;
  devices: MobileDeviceInfo[];
  settings: MobileEmulatorSettings;
}

let mobileEmulatorEntry: CacheEntry<MobileEmulatorHydrationSnapshot> | null = null;
let mobileEmulatorInFlight: Promise<MobileEmulatorHydrationSnapshot> | null = null;
let mobileEmulatorEpoch = 0;

export function getMobileEmulatorHydrationCache(): MobileEmulatorHydrationSnapshot | null {
  return mobileEmulatorEntry?.data ?? null;
}

export function setMobileEmulatorHydrationCache(snapshot: MobileEmulatorHydrationSnapshot): void {
  mobileEmulatorEntry = { data: snapshot, fetchedAtMs: Date.now() };
}

export function getMobileEmulatorEpoch(): number {
  return mobileEmulatorEpoch;
}

export function bumpMobileEmulatorEpoch(): number {
  mobileEmulatorEpoch += 1;
  return mobileEmulatorEpoch;
}

export async function loadMobileEmulatorSnapshot(options?: {
  force?: boolean;
  fetchAvailability?: () => Promise<MobileAvailability>;
  fetchDevices?: () => Promise<MobileDeviceInfo[]>;
  fetchSettings?: () => Promise<MobileEmulatorSettings>;
}): Promise<{ snapshot: MobileEmulatorHydrationSnapshot; epoch: number }> {
  const force = Boolean(options?.force);
  if (!force && mobileEmulatorEntry && isFresh(mobileEmulatorEntry)) {
    return { snapshot: mobileEmulatorEntry.data, epoch: mobileEmulatorEpoch };
  }
  if (!force && mobileEmulatorInFlight) {
    const snapshot = await mobileEmulatorInFlight;
    return { snapshot, epoch: mobileEmulatorEpoch };
  }

  const fetchAvailability = options?.fetchAvailability ?? getMobileEmulatorAvailability;
  const fetchDevices = options?.fetchDevices ?? listMobileEmulatorDevices;
  const fetchSettings = options?.fetchSettings ?? getMobileEmulatorSettings;

  const task = (async (): Promise<MobileEmulatorHydrationSnapshot> => {
    const [availability, devices, settings] = await Promise.all([
      fetchAvailability(),
      fetchDevices(),
      fetchSettings(),
    ]);
    const snapshot: MobileEmulatorHydrationSnapshot = {
      availability,
      devices,
      settings,
    };
    setMobileEmulatorHydrationCache(snapshot);
    return snapshot;
  })();

  mobileEmulatorInFlight = task;
  try {
    const snapshot = await task;
    return { snapshot, epoch: mobileEmulatorEpoch };
  } finally {
    if (mobileEmulatorInFlight === task) {
      mobileEmulatorInFlight = null;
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
    loadMobileEmulatorSnapshot({ force }),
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

  mobileEmulatorEntry = null;
  mobileEmulatorInFlight = null;
  mobileEmulatorEpoch = 0;

  lastPrewarmAtMs = 0;
  prewarmInFlight = null;
}
