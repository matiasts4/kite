import { useCallback, useEffect, useSyncExternalStore } from 'react';
import { invokeCommand, isTauriEnvironment } from './ipc';
import { QUOTA_PREFS_CHANGED_EVENT, readQuotaPreferences } from './quota/quotaManager';
import { resolveEnabledProviderIds } from './quota/types';
import type {
  AgentUpdatePreferences,
  AgentUpdatesSummary,
  AgentUpdateAdvisory,
  ToolJobProgress,
} from '../types/agentUpdates';

export type {
  AgentUpdatePreferences,
  AgentUpdatesSummary,
  AgentUpdateAdvisory,
  ToolJobProgress,
};

export const AGENT_UPDATES_CHANGED_EVENT = 'kite:agent-updates-changed';
export const AGENT_TOOL_JOB_EVENT = 'kite:agent-tool-job-changed';
export const AGENT_AVAILABILITY_CHANGED_EVENT = 'kite:agent-availability-changed';
export const AGENT_UPDATE_PREFS_STORAGE_KEY = 'kite_agent_update_preferences_v1';
export const AGENT_UPDATE_PREFS_CHANGED_EVENT = 'kite:agent-update-preferences-changed';
export const AGENT_UPDATES_AUTO_CHECK_COOLDOWN_MS = 60_000;
export const AGENT_UPDATES_INITIAL_DELAY_MS = 1500;
export const AGENT_UPDATES_PERIODIC_INTERVAL_MS = 60 * 60 * 1000;

export const UPDATE_SUPPORTED_ENGINES = new Set<string>([
  'antigravity',
  'claude',
  'codex',
  'grok',
  'opencode',
  'gemini',
  'kimi',
  'copilot',
  'cursor',
  'droid',
]);

export const DEFAULT_AGENT_UPDATE_PREFERENCES: AgentUpdatePreferences = {
  autoUpdate: false,
  disabledEngines: [],
};

const TOOL_JOB_ENGINE_ALIASES: Record<string, string> = {
  'claude-code': 'claude',
  'open-code': 'opencode',
  'github-copilot': 'copilot',
  'cursor-agent': 'cursor',
  agy: 'antigravity',
  'kimi-code': 'kimi',
  qwen: 'qwen-code',
  auggie: 'aug',
  augment: 'aug',
  'oh-my-pi': 'omp',
  kilocode: 'kilo',
  'kilo-code': 'kilo',
  'code-buddy': 'codebuddy',
  'pi-cli': 'pi',
  'pi-coding-agent': 'pi',
  gentle: 'gentle-shell',
  gentleshell: 'gentle-shell',
  'gentle-pi': 'gentle-shell',
  deepseek: 'deep-seek',
  qodercli: 'qoder',
};

export function normalizeToolJobEngineId(engine: string): string {
  const norm = engine.trim().toLowerCase();
  return TOOL_JOB_ENGINE_ALIASES[norm] || norm;
}

export function isUpdateSupportedEngine(engine: string): boolean {
  return UPDATE_SUPPORTED_ENGINES.has(normalizeToolJobEngineId(engine));
}

export function getToolJobForEngine(
  activeJobs: Record<string, ToolJobProgress> | undefined,
  engine: string,
): ToolJobProgress | undefined {
  if (!activeJobs) return undefined;
  const canonical = normalizeToolJobEngineId(engine);
  return activeJobs[canonical] ?? activeJobs[engine];
}

function normalizeEngineList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== 'string') continue;
    const canonical = normalizeToolJobEngineId(item);
    if (!canonical || seen.has(canonical)) continue;
    seen.add(canonical);
    out.push(canonical);
  }
  out.sort();
  return out;
}

export function readAgentUpdatePreferences(): AgentUpdatePreferences {
  if (typeof window === 'undefined') {
    return {
      autoUpdate: DEFAULT_AGENT_UPDATE_PREFERENCES.autoUpdate,
      disabledEngines: [],
    };
  }
  try {
    const raw = localStorage.getItem(AGENT_UPDATE_PREFS_STORAGE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw);
      return {
        autoUpdate: Boolean(parsed?.autoUpdate),
        disabledEngines: normalizeEngineList(parsed?.disabledEngines),
      };
    }
  } catch {
    /* ignore malformed storage */
  }
  return {
    autoUpdate: DEFAULT_AGENT_UPDATE_PREFERENCES.autoUpdate,
    disabledEngines: [],
  };
}

function writePreferencesToStorage(prefs: AgentUpdatePreferences): boolean {
  if (typeof window === 'undefined') return false;
  try {
    const serialized = JSON.stringify(prefs);
    if (localStorage.getItem(AGENT_UPDATE_PREFS_STORAGE_KEY) === serialized) {
      return false;
    }
    localStorage.setItem(AGENT_UPDATE_PREFS_STORAGE_KEY, serialized);
    return true;
  } catch {
    return false;
  }
}

function readConfiguredProviderIds(): string[] {
  return resolveEnabledProviderIds(readQuotaPreferences());
}

/**
 * Resolves the canonical CLI engines currently tracked for update checks:
 * every provider configured in Settings -> Accounts & Providers whose
 * per-provider update-detection toggle has not been switched off.
 */
export function resolveTrackedUpdateEngines(
  prefs: AgentUpdatePreferences = readAgentUpdatePreferences(),
  enabledProviders: string[] = readConfiguredProviderIds(),
): string[] {
  const disabled = new Set(prefs.disabledEngines.map(normalizeToolJobEngineId));
  const seen = new Set<string>();
  const tracked: string[] = [];
  for (const rawId of enabledProviders) {
    const canonical = normalizeToolJobEngineId(rawId);
    if (!canonical || !UPDATE_SUPPORTED_ENGINES.has(canonical)) continue;
    if (disabled.has(canonical) || seen.has(canonical)) continue;
    seen.add(canonical);
    tracked.push(canonical);
  }
  tracked.sort();
  return tracked;
}

export function isEngineUpdateDetectionEnabled(
  engine: string,
  prefs: AgentUpdatePreferences = readAgentUpdatePreferences(),
): boolean {
  const canonical = normalizeToolJobEngineId(engine);
  return !prefs.disabledEngines.includes(canonical);
}

export function isEngineTrackedForUpdates(
  engine: string,
  prefs: AgentUpdatePreferences = readAgentUpdatePreferences(),
  enabledProviders: string[] = readConfiguredProviderIds(),
): boolean {
  const canonical = normalizeToolJobEngineId(engine);
  return resolveTrackedUpdateEngines(prefs, enabledProviders).includes(canonical);
}

export function projectSummaryForTrackedEngines(
  raw: AgentUpdatesSummary,
  trackedEngines: string[],
): AgentUpdatesSummary {
  const trackedSet = new Set(trackedEngines.map(normalizeToolJobEngineId));
  const advisories: Record<string, AgentUpdateAdvisory> = {};
  let outdatedCount = 0;

  for (const [key, adv] of Object.entries(raw.advisories || {})) {
    const canonical = normalizeToolJobEngineId(adv.engine || key);
    const isTracked = trackedSet.has(canonical);
    if (!isTracked && adv.state === 'outdated') {
      advisories[key] = {
        ...adv,
        state: 'up_to_date',
        latestVersion: null,
      };
    } else {
      advisories[key] = adv;
      if (isTracked && adv.state === 'outdated') {
        outdatedCount += 1;
      }
    }
  }

  return {
    ...raw,
    outdatedCount,
    advisories,
  };
}

interface AgentUpdatesSnapshot {
  summary: AgentUpdatesSummary | null;
  activeJobs: Record<string, ToolJobProgress>;
  isChecking: boolean;
  preferences: AgentUpdatePreferences;
  trackedEngines: string[];
}

let rawSummary: AgentUpdatesSummary | null = null;
let cachedSummary: AgentUpdatesSummary | null = null;
let cachedActiveJobs: Record<string, ToolJobProgress> = {};
let cachedIsChecking = false;
let cachedPreferences: AgentUpdatePreferences = readAgentUpdatePreferences();
let cachedEnabledProviders: string[] = readConfiguredProviderIds();
let cachedTrackedEngines: string[] = resolveTrackedUpdateEngines(
  cachedPreferences,
  cachedEnabledProviders,
);
let lastFetchedAtMs = 0;
let lastFetchedTrackedKey = '';
let inFlightFetch: Promise<AgentUpdatesSummary> | null = null;
let queuedForcedFetch: Promise<AgentUpdatesSummary> | null = null;
let subscriberCount = 0;
let autoCheckTimer: number | null = null;
let periodicCheckTimer: number | null = null;
let quotaListenerRegistered = false;
const autoAttemptedVersions = new Map<string, string>();

let snapshot: AgentUpdatesSnapshot = {
  summary: cachedSummary,
  activeJobs: cachedActiveJobs,
  isChecking: cachedIsChecking,
  preferences: cachedPreferences,
  trackedEngines: cachedTrackedEngines,
};

const listeners = new Set<(summary: AgentUpdatesSummary) => void>();
const jobListeners = new Set<(job: ToolJobProgress) => void>();
const storeListeners = new Set<() => void>();

function recomputeDerivedState() {
  cachedTrackedEngines = resolveTrackedUpdateEngines(cachedPreferences, cachedEnabledProviders);
  cachedSummary = rawSummary
    ? projectSummaryForTrackedEngines(rawSummary, cachedTrackedEngines)
    : null;
}

function emitSnapshot() {
  snapshot = {
    summary: cachedSummary,
    activeJobs: cachedActiveJobs,
    isChecking: cachedIsChecking,
    preferences: cachedPreferences,
    trackedEngines: cachedTrackedEngines,
  };
  for (const fn of storeListeners) {
    try {
      fn();
    } catch {
      /* ignore */
    }
  }
}

function subscribeStore(listener: () => void): () => void {
  storeListeners.add(listener);
  return () => {
    storeListeners.delete(listener);
  };
}

function getStoreSnapshot(): AgentUpdatesSnapshot {
  return snapshot;
}

function syncExternalPreferences(): boolean {
  const nextPrefs = readAgentUpdatePreferences();
  const nextEnabled = readConfiguredProviderIds();
  const prefsChanged =
    nextPrefs.autoUpdate !== cachedPreferences.autoUpdate ||
    nextPrefs.disabledEngines.join(',') !== cachedPreferences.disabledEngines.join(',');
  const enabledChanged = nextEnabled.join(',') !== cachedEnabledProviders.join(',');
  if (!prefsChanged && !enabledChanged) {
    return false;
  }
  cachedPreferences = nextPrefs;
  cachedEnabledProviders = nextEnabled;
  recomputeDerivedState();
  return true;
}

function maybeRunAutoUpdates(summary: AgentUpdatesSummary | null) {
  if (!summary || !cachedPreferences.autoUpdate) return;
  const trackedSet = new Set(cachedTrackedEngines);
  if (trackedSet.size === 0) return;

  for (const adv of Object.values(summary.advisories || {})) {
    const engine = normalizeToolJobEngineId(adv.engine);
    if (!trackedSet.has(engine)) continue;
    if (adv.state !== 'outdated' || !adv.latestVersion) continue;
    const activeJob = cachedActiveJobs[engine];
    if (activeJob?.status === 'running') continue;
    if (autoAttemptedVersions.get(engine) === adv.latestVersion) continue;

    autoAttemptedVersions.set(engine, adv.latestVersion);
    void triggerAgentToolJob(engine, 'update').catch((err) => {
      console.warn(`[agentUpdates] Auto-update failed to start for ${engine}:`, err);
    });
  }
}

export function saveAgentUpdatePreferences(
  patch: Partial<AgentUpdatePreferences>,
): AgentUpdatePreferences {
  const current = readAgentUpdatePreferences();
  const next: AgentUpdatePreferences = {
    autoUpdate:
      typeof patch.autoUpdate === 'boolean' ? patch.autoUpdate : current.autoUpdate,
    disabledEngines:
      patch.disabledEngines !== undefined
        ? normalizeEngineList(patch.disabledEngines)
        : current.disabledEngines,
  };

  const prevTrackedSet = new Set(cachedTrackedEngines);
  const turnedAutoUpdateOn = !current.autoUpdate && next.autoUpdate;

  cachedPreferences = next;
  cachedEnabledProviders = readConfiguredProviderIds();
  recomputeDerivedState();

  const changed = writePreferencesToStorage(next);
  emitSnapshot();

  if (changed && typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent<AgentUpdatePreferences>(AGENT_UPDATE_PREFS_CHANGED_EVENT, {
        detail: next,
      }),
    );
  }

  if (turnedAutoUpdateOn) {
    autoAttemptedVersions.clear();
    maybeRunAutoUpdates(cachedSummary);
  }

  const gainedTrackedEngine = cachedTrackedEngines.some((id) => !prevTrackedSet.has(id));
  if (gainedTrackedEngine && (subscriberCount > 0 || rawSummary !== null)) {
    void fetchAgentUpdatesSummary(false).catch(() => undefined);
  }

  return next;
}

export function setAutoUpdateEnabled(enabled: boolean): AgentUpdatePreferences {
  return saveAgentUpdatePreferences({ autoUpdate: enabled });
}

export function setEngineUpdateTracking(
  engine: string,
  enabled: boolean,
): AgentUpdatePreferences {
  const canonical = normalizeToolJobEngineId(engine);
  const current = readAgentUpdatePreferences();
  const nextDisabled = new Set(current.disabledEngines);
  if (enabled) {
    nextDisabled.delete(canonical);
  } else if (canonical) {
    nextDisabled.add(canonical);
  }
  return saveAgentUpdatePreferences({
    disabledEngines: Array.from(nextDisabled),
  });
}

function handleQuotaPrefsChanged() {
  const prevTrackedSet = new Set(cachedTrackedEngines);
  cachedEnabledProviders = readConfiguredProviderIds();
  recomputeDerivedState();
  emitSnapshot();

  const gainedTrackedEngine = cachedTrackedEngines.some((id) => !prevTrackedSet.has(id));
  if (gainedTrackedEngine && (subscriberCount > 0 || rawSummary !== null)) {
    void fetchAgentUpdatesSummary(false).catch(() => undefined);
  }
}

function ensureQuotaListener() {
  if (quotaListenerRegistered || typeof window === 'undefined') return;
  quotaListenerRegistered = true;
  window.addEventListener(QUOTA_PREFS_CHANGED_EVENT, handleQuotaPrefsChanged);
}

function teardownQuotaListener() {
  if (!quotaListenerRegistered || typeof window === 'undefined') return;
  quotaListenerRegistered = false;
  window.removeEventListener(QUOTA_PREFS_CHANGED_EVENT, handleQuotaPrefsChanged);
}

async function runFetchSummary(forceRefresh: boolean): Promise<AgentUpdatesSummary> {
  syncExternalPreferences();
  const trackedEngines = [...cachedTrackedEngines];
  const trackedKey = trackedEngines.join(',');

  cachedIsChecking = true;
  emitSnapshot();

  try {
    if (!isTauriEnvironment()) {
      // Mock summary in web browser mode for testing & preview
      const now = Date.now();
      const mock: AgentUpdatesSummary = {
        totalSupported: 8,
        installedCount: 4,
        outdatedCount: 2,
        advisories: {
          antigravity: {
            engine: 'antigravity',
            displayName: 'Antigravity',
            state: 'outdated',
            currentVersion: '1.4.5',
            latestVersion: '1.4.12',
            updateCommand: 'agy update',
            installCommand: 'irm https://antigravity.google/cli/install.ps1 | iex',
            binaryPath: 'C:\\Users\\User\\AppData\\Local\\agy\\bin\\agy.exe',
            checkedAtUnixMs: now,
          },
          codex: {
            engine: 'codex',
            displayName: 'Codex',
            state: 'outdated',
            currentVersion: '0.164.0',
            latestVersion: '0.166.0',
            updateCommand: 'codex update',
            installCommand: 'irm https://chatgpt.com/codex/install.ps1 | iex',
            binaryPath: 'C:\\Users\\User\\AppData\\Local\\Programs\\OpenAI\\Codex\\bin\\codex.exe',
            checkedAtUnixMs: now,
          },
          grok: {
            engine: 'grok',
            displayName: 'Grok Build',
            state: 'up_to_date',
            currentVersion: '1.0.70',
            latestVersion: '1.0.70',
            updateCommand: 'grok update',
            installCommand: 'irm https://x.ai/cli/install.ps1 | iex',
            binaryPath: 'C:\\Users\\User\\.grok\\bin\\grok.exe',
            checkedAtUnixMs: now,
          },
          claude: {
            engine: 'claude',
            displayName: 'Claude Code',
            state: 'not_installed',
            currentVersion: null,
            latestVersion: '2.1.316',
            updateCommand: 'claude update',
            installCommand: 'irm https://claude.ai/install.ps1 | iex',
            binaryPath: null,
            checkedAtUnixMs: now,
          },
        },
        lastCheckedUnixMs: now,
      };
      rawSummary = mock;
      lastFetchedAtMs = now;
      lastFetchedTrackedKey = trackedKey;
      recomputeDerivedState();
      const projected = cachedSummary!;
      notifySummary(projected);
      maybeRunAutoUpdates(projected);
      return projected;
    }

    const summary = await invokeCommand<AgentUpdatesSummary>('get_agent_updates_summary', {
      forceRefresh,
      trackedEngines,
    });
    if (summary && typeof summary === 'object') {
      rawSummary = summary;
      lastFetchedAtMs = Date.now();
      lastFetchedTrackedKey = trackedKey;
      recomputeDerivedState();
      const projected = cachedSummary!;
      notifySummary(projected);
      maybeRunAutoUpdates(projected);
      return projected;
    }
    if (cachedSummary) {
      return cachedSummary;
    }
    return summary;
  } catch (err) {
    console.warn('[agentUpdates] Failed to fetch agent updates summary:', err);
    if (cachedSummary) return cachedSummary;
    throw err;
  } finally {
    cachedIsChecking = false;
    emitSnapshot();
  }
}

export function fetchAgentUpdatesSummary(forceRefresh = false): Promise<AgentUpdatesSummary> {
  if (inFlightFetch) {
    if (!forceRefresh) {
      return inFlightFetch;
    }
    if (!queuedForcedFetch) {
      const runQueued = () => {
        queuedForcedFetch = null;
        return fetchAgentUpdatesSummary(true);
      };
      queuedForcedFetch = inFlightFetch.then(runQueued, runQueued);
    }
    return queuedForcedFetch;
  }

  let current!: Promise<AgentUpdatesSummary>;
  current = runFetchSummary(forceRefresh).then(
    (res) => {
      if (inFlightFetch === current) {
        inFlightFetch = null;
      }
      return res;
    },
    (err) => {
      if (inFlightFetch === current) {
        inFlightFetch = null;
      }
      throw err;
    }
  );
  inFlightFetch = current;
  return current;
}

export async function triggerAgentToolJob(
  engine: string,
  action: 'update' | 'install' = 'update'
): Promise<ToolJobProgress> {
  const canonicalEngine = normalizeToolJobEngineId(engine);
  if (!isTauriEnvironment()) {
    const mockJob: ToolJobProgress = {
      jobId: 'mock-job-' + Date.now(),
      engine: canonicalEngine,
      action,
      status: 'succeeded',
      percent: 100,
      lastLine: `Completed ${action} successfully`,
      startedAtUnixMs: Date.now(),
      finishedAtUnixMs: Date.now() + 500,
    };
    notifyJob(mockJob);
    return mockJob;
  }

  void ensureTauriEventListeners();
  const job = await invokeCommand<ToolJobProgress>('start_agent_tool_job', {
    engine: canonicalEngine,
    action,
  });
  if (job && typeof job === 'object' && job.engine) {
    const existing = cachedActiveJobs[job.engine];
    const existingIsTerminalForSameJob =
      existing?.jobId === job.jobId &&
      (existing.status === 'succeeded' ||
        existing.status === 'failed' ||
        existing.status === 'cancelled');
    if (!existingIsTerminalForSameJob) {
      notifyJob(job);
    }
  }
  return job;
}

function notifySummary(summary: AgentUpdatesSummary) {
  emitSnapshot();
  for (const fn of listeners) {
    try {
      fn(summary);
    } catch {
      /* ignore */
    }
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent<AgentUpdatesSummary>(AGENT_UPDATES_CHANGED_EVENT, { detail: summary })
    );
  }
}

function notifyJob(job: ToolJobProgress) {
  cachedActiveJobs = { ...cachedActiveJobs, [job.engine]: job };
  emitSnapshot();
  for (const fn of jobListeners) {
    try {
      fn(job);
    } catch {
      /* ignore */
    }
  }
  if (typeof window !== 'undefined') {
    window.dispatchEvent(
      new CustomEvent<ToolJobProgress>(AGENT_TOOL_JOB_EVENT, { detail: job })
    );
  }
  if (job.status === 'succeeded') {
    // Coalesced singleton refresh when any tool job completes.
    void fetchAgentUpdatesSummary(true).catch(() => undefined);
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new CustomEvent('kite:accounts-changed'));
      window.dispatchEvent(new CustomEvent(AGENT_AVAILABILITY_CHANGED_EVENT));
    }
  }
}

// Global Tauri IPC event listener setup (runs once)
let tauriEventsRegistered = false;
async function ensureTauriEventListeners() {
  if (tauriEventsRegistered || !isTauriEnvironment()) return;
  tauriEventsRegistered = true;
  try {
    const { listen } = await import('@tauri-apps/api/event');
    await listen<ToolJobProgress>('agent:tool-job-changed', (event) => {
      if (event.payload) {
        notifyJob(event.payload);
      }
    });
    await listen<AgentUpdatesSummary>('agent:updates-summary-changed', (event) => {
      if (event.payload) {
        rawSummary = event.payload;
        lastFetchedAtMs = Date.now();
        syncExternalPreferences();
        const projected = cachedSummary!;
        notifySummary(projected);
        maybeRunAutoUpdates(projected);
      }
    });
    await listen<unknown>('agent:availability-changed', (event) => {
      if (typeof window !== 'undefined') {
        window.dispatchEvent(
          new CustomEvent(AGENT_AVAILABILITY_CHANGED_EVENT, { detail: event.payload })
        );
      }
    });
  } catch {
    /* ignore */
  }
}

function shouldSkipAutoCheck(): boolean {
  const currentTrackedKey = resolveTrackedUpdateEngines(
    readAgentUpdatePreferences(),
    readConfiguredProviderIds(),
  ).join(',');
  return (
    cachedSummary !== null &&
    lastFetchedAtMs > 0 &&
    lastFetchedTrackedKey === currentTrackedKey &&
    Date.now() - lastFetchedAtMs < AGENT_UPDATES_AUTO_CHECK_COOLDOWN_MS
  );
}

function scheduleSharedAutoCheck() {
  if (typeof window === 'undefined') return;
  if (autoCheckTimer === null && !shouldSkipAutoCheck()) {
    autoCheckTimer = window.setTimeout(() => {
      autoCheckTimer = null;
      if (subscriberCount === 0 || shouldSkipAutoCheck()) return;
      void fetchAgentUpdatesSummary(false).catch(() => undefined);
    }, AGENT_UPDATES_INITIAL_DELAY_MS);
  }
  if (periodicCheckTimer === null) {
    periodicCheckTimer = window.setInterval(() => {
      if (subscriberCount === 0) return;
      void fetchAgentUpdatesSummary(false).catch(() => undefined);
    }, AGENT_UPDATES_PERIODIC_INTERVAL_MS);
  }
}

export function resetAgentUpdatesForTest() {
  if (typeof window !== 'undefined') {
    if (autoCheckTimer !== null) {
      window.clearTimeout(autoCheckTimer);
    }
    if (periodicCheckTimer !== null) {
      window.clearInterval(periodicCheckTimer);
    }
  }
  teardownQuotaListener();
  autoCheckTimer = null;
  periodicCheckTimer = null;
  subscriberCount = 0;
  rawSummary = null;
  cachedSummary = null;
  cachedActiveJobs = {};
  cachedIsChecking = false;
  cachedPreferences = readAgentUpdatePreferences();
  cachedEnabledProviders = readConfiguredProviderIds();
  cachedTrackedEngines = resolveTrackedUpdateEngines(cachedPreferences, cachedEnabledProviders);
  lastFetchedAtMs = 0;
  lastFetchedTrackedKey = '';
  inFlightFetch = null;
  queuedForcedFetch = null;
  tauriEventsRegistered = false;
  autoAttemptedVersions.clear();
  emitSnapshot();
}

/**
 * Hook to consume live agent update advisories, preferences, and background jobs
 * via the shared singleton store.
 */
export function useAgentUpdates() {
  const state = useSyncExternalStore(subscribeStore, getStoreSnapshot, getStoreSnapshot);

  const refresh = useCallback(async (force = false) => {
    try {
      await fetchAgentUpdatesSummary(force);
    } catch {
      /* errors logged in fetchAgentUpdatesSummary */
    }
  }, []);

  const isEngineTracked = useCallback(
    (engine: string) => state.trackedEngines.includes(normalizeToolJobEngineId(engine)),
    [state.trackedEngines],
  );

  const isEngineDetectionEnabled = useCallback(
    (engine: string) =>
      !state.preferences.disabledEngines.includes(normalizeToolJobEngineId(engine)),
    [state.preferences.disabledEngines],
  );

  useEffect(() => {
    subscriberCount += 1;
    if (syncExternalPreferences()) {
      emitSnapshot();
    }
    ensureQuotaListener();
    void ensureTauriEventListeners();
    scheduleSharedAutoCheck();

    return () => {
      subscriberCount = Math.max(0, subscriberCount - 1);
      if (subscriberCount === 0 && typeof window !== 'undefined') {
        if (autoCheckTimer !== null) {
          window.clearTimeout(autoCheckTimer);
          autoCheckTimer = null;
        }
        if (periodicCheckTimer !== null) {
          window.clearInterval(periodicCheckTimer);
          periodicCheckTimer = null;
        }
        teardownQuotaListener();
      }
    };
  }, []);

  return {
    summary: state.summary,
    activeJobs: state.activeJobs,
    isChecking: state.isChecking,
    preferences: state.preferences,
    autoUpdate: state.preferences.autoUpdate,
    trackedEngines: state.trackedEngines,
    isEngineTracked,
    isEngineUpdateDetectionEnabled: isEngineDetectionEnabled,
    setAutoUpdate: setAutoUpdateEnabled,
    setEngineUpdateTracking,
    refresh,
    triggerJob: triggerAgentToolJob,
  };
}
