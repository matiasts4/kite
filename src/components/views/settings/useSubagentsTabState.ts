import { useCallback, useEffect, useRef, useState } from 'react';
import {
  DEFAULT_RUNTIME_RESOURCE_SETTINGS,
  deleteSubagentRole,
  getAutonomyGateDiagnostics,
  getRuntimeTransportMetrics,
  getSubagentSettings,
  getWorkspaceAutonomyPolicies,
  listChatProviderModels,
  listWorkspaces,
  saveRuntimeResourceSettings,
  saveSubagentRole,
  saveSubagentSettings,
  setWorkspaceRoutineAutoCommit,
  type AutonomyGateDiagnostics,
  type ChatProviderModelOption,
  type DiscoveredSubagentProvider,
  type GlobalDefaultAccessMode,
  type RuntimeResourceSettings,
  type SaveSubagentRoleInput,
  type SubagentOverridePolicy,
  type SubagentRoleRecord,
  type SubagentSettings,
  type SubagentStackEntry,
  type WorkspaceAutonomyPolicyStore,
} from '../../../lib/ipc/chat';
import {
  DEFAULT_FREE_LANE_BUDGET_CONFIG,
  getFreeLaneBudget,
  setFreeLaneBudget,
  type FreeLaneBudgetSnapshot,
} from '../../../lib/ipc/mandates';
import type { Workspace } from '../../../types';
import { BROWSER_DELEGATION_INHERIT_SENTINEL } from './BrowserDelegationRow';
import { translate, type AppLocale } from '../../../lib/i18n';
import { settingsRuntimeMessages } from '../../../lib/i18n/messages/settingsRuntime';

export const DEFAULT_EFFORT_LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh'];
export const CUSTOM_MODEL_SENTINEL = '__custom__';
export const AUTO_SENTINEL = '__auto__';
export const HEAVY_PROCESS_LIMIT_OPTIONS = [1, 2, 4, 6, 8] as const;

export interface RoleDraft {
  editingExisting: boolean;
  scope: 'global' | 'workspace';
  slug: string;
  command: string;
  description: string;
  provider: string;
  model: string;
  effort: string;
  workspace: string;
  body: string;
}

export function emptyRoleDraft(defaultScope: 'global' | 'workspace'): RoleDraft {
  return {
    editingExisting: false,
    scope: defaultScope,
    slug: '',
    command: '',
    description: '',
    provider: '',
    model: '',
    effort: '',
    workspace: '',
    body: '',
  };
}

export function providerStatusLabel(state: string, locale?: AppLocale): string {
  if (state === 'ready') return translate(settingsRuntimeMessages, 'commonReady', undefined, locale);
  if (state === 'missing-binary') return translate(settingsRuntimeMessages, 'subagentsStatusMissingCli', undefined, locale);
  if (state === 'signed-out') return translate(settingsRuntimeMessages, 'subagentsStatusSignedOut', undefined, locale);
  return state;
}

export function entryKey(entry: Pick<SubagentStackEntry, 'provider' | 'model'>): string {
  return `${entry.provider}::${entry.model.toLowerCase()}`;
}

function pickPreferredBuilderProvider(
  settings: SubagentSettings | undefined,
  providers: DiscoveredSubagentProvider[]
): string {
  if (providers.length === 0) return '';
  const hasProvider = (id: string | null | undefined) =>
    Boolean(id && providers.some((p) => p.provider === id));
  if (hasProvider(settings?.defaultDelegation?.provider)) {
    return settings!.defaultDelegation!.provider;
  }
  const firstEnabledStack = settings?.stack.find((e) => e.enabled && hasProvider(e.provider));
  if (firstEnabledStack) return firstEnabledStack.provider;
  const firstReady = providers.find((p) => p.state === 'ready');
  return firstReady?.provider ?? providers[0].provider;
}

interface CachedSubagentSnapshot {
  settings: SubagentSettings;
  providers: DiscoveredSubagentProvider[];
  roles: SubagentRoleRecord[];
  workspacePath: string | null;
}

const PROVIDERS_REFRESH_THROTTLE_MS = 60_000;

let cachedSnapshot: CachedSubagentSnapshot | null = null;
let lastProvidersRefreshAtMs = 0;
let cachedRuntimeSettings: RuntimeResourceSettings | null = null;
let cachedWorkspaces: Workspace[] | null = null;
let cachedWorkspacePolicies: WorkspaceAutonomyPolicyStore | null = null;
let cachedGateDiagnostics: AutonomyGateDiagnostics | null = null;
let cachedFreeLaneBudget: FreeLaneBudgetSnapshot | null = null;
const cachedModelsByProvider = new Map<string, ChatProviderModelOption[]>();

export function resetSubagentsTabCacheForTest(): void {
  cachedSnapshot = null;
  lastProvidersRefreshAtMs = 0;
  cachedRuntimeSettings = null;
  cachedWorkspaces = null;
  cachedWorkspacePolicies = null;
  cachedGateDiagnostics = null;
  cachedFreeLaneBudget = null;
  cachedModelsByProvider.clear();
}

export function useSubagentsTabState(
  tRoleSlugRequired: string
) {
  const [settings, setSettings] = useState<SubagentSettings>(
    () =>
      cachedSnapshot?.settings ?? {
        stack: [],
        defaultDelegation: null,
        defaultOrchestrator: null,
        browserDelegation: null,
        overridePolicy: 'ask',
        defaultAccessMode: 'fullAccess',
      }
  );
  const [providers, setProviders] = useState<DiscoveredSubagentProvider[]>(
    () => cachedSnapshot?.providers ?? []
  );
  const [roles, setRoles] = useState<SubagentRoleRecord[]>(() => cachedSnapshot?.roles ?? []);
  const [workspacePath, setWorkspacePath] = useState<string | null>(
    () => cachedSnapshot?.workspacePath ?? null
  );
  const [loading, setLoading] = useState(() => cachedSnapshot === null);
  const [refreshingProviders, setRefreshingProviders] = useState(false);
  const [saving, setSaving] = useState(false);
  const [appliedAccessStatus, setAppliedAccessStatus] = useState<string | null>(null);
  const [runtimeSettings, setRuntimeSettings] = useState<RuntimeResourceSettings>(
    () => cachedRuntimeSettings ?? DEFAULT_RUNTIME_RESOURCE_SETTINGS
  );
  const [savingRuntime, setSavingRuntime] = useState(false);
  const [workspaces, setWorkspaces] = useState<Workspace[]>(() => cachedWorkspaces ?? []);
  const [workspacePolicies, setWorkspacePolicies] = useState<WorkspaceAutonomyPolicyStore>(
    () => cachedWorkspacePolicies ?? { workspaces: {} }
  );
  const [savingWorkspaceId, setSavingWorkspaceId] = useState<string | null>(null);
  const [gateDiagnostics, setGateDiagnostics] = useState<AutonomyGateDiagnostics | null>(
    () => cachedGateDiagnostics
  );
  const [freeLaneBudget, setFreeLaneBudgetState] = useState<FreeLaneBudgetSnapshot | null>(
    () => cachedFreeLaneBudget
  );
  const [freeTokensInput, setFreeTokensInput] = useState<string>(() =>
    String(cachedFreeLaneBudget?.config.dailyTokens ?? DEFAULT_FREE_LANE_BUDGET_CONFIG.dailyTokens)
  );
  const [freeMinutesInput, setFreeMinutesInput] = useState<string>(() =>
    String(cachedFreeLaneBudget?.config.dailyMinutes ?? DEFAULT_FREE_LANE_BUDGET_CONFIG.dailyMinutes)
  );
  const [freeUsdInput, setFreeUsdInput] = useState<string>(() =>
    String(cachedFreeLaneBudget?.config.dailyUsd ?? DEFAULT_FREE_LANE_BUDGET_CONFIG.dailyUsd)
  );
  const [savingFreeBudget, setSavingFreeBudget] = useState(false);
  const [freeBudgetStatus, setFreeBudgetStatus] = useState<string | null>(null);
  const runtimeEditedRef = useRef(false);
  const workspacePoliciesEditedRef = useRef(false);
  const freeBudgetEditedRef = useRef(false);
  const mutationEpochRef = useRef(0);
  const [error, setError] = useState<string | null>(null);

  const [selectedProvider, setSelectedProviderState] = useState(() =>
    pickPreferredBuilderProvider(cachedSnapshot?.settings, cachedSnapshot?.providers ?? [])
  );
  const userSelectedProviderRef = useRef(false);
  const setSelectedProvider = useCallback((provider: string) => {
    userSelectedProviderRef.current = true;
    setSelectedProviderState(provider);
  }, []);
  const [providerModels, setProviderModels] = useState<ChatProviderModelOption[]>(
    () => cachedModelsByProvider.get(selectedProvider) ?? []
  );
  const [loadingModels, setLoadingModels] = useState(false);
  const [selectedModel, setSelectedModel] = useState<string>(
    () => cachedModelsByProvider.get(selectedProvider)?.[0]?.id ?? CUSTOM_MODEL_SENTINEL
  );
  const [customModel, setCustomModel] = useState('');
  const [selectedEffort, setSelectedEffort] = useState<string>(AUTO_SENTINEL);
  const [orchestratorProvider, setOrchestratorProvider] = useState<string>(
    () => cachedSnapshot?.settings.defaultOrchestrator?.provider ?? AUTO_SENTINEL
  );
  const [orchestratorModels, setOrchestratorModels] = useState<ChatProviderModelOption[]>(() => {
    const initialProvider = cachedSnapshot?.settings.defaultOrchestrator?.provider;
    return initialProvider ? (cachedModelsByProvider.get(initialProvider) ?? []) : [];
  });
  const [loadingOrchestratorModels, setLoadingOrchestratorModels] = useState(false);
  const [roleDraft, setRoleDraft] = useState<RoleDraft | null>(null);

  const settingsRef = useRef(settings);
  settingsRef.current = settings;
  const orchestratorProviderRef = useRef(orchestratorProvider);
  orchestratorProviderRef.current = orchestratorProvider;

  const updateSelectedProviderFromList = useCallback(
    (nextProviders: DiscoveredSubagentProvider[], nextSettings?: SubagentSettings) => {
      setSelectedProviderState((prev) => {
        if (userSelectedProviderRef.current && nextProviders.some((p) => p.provider === prev)) {
          return prev;
        }
        const preferred = pickPreferredBuilderProvider(
          nextSettings ?? settingsRef.current,
          nextProviders
        );
        if (preferred) return preferred;
        return nextProviders.some((p) => p.provider === prev) ? prev : '';
      });
    },
    []
  );

  const applySnapshot = useCallback(
    (snap: {
      settings: SubagentSettings;
      providers: DiscoveredSubagentProvider[];
      roles: SubagentRoleRecord[];
      workspacePath?: string | null;
    }) => {
      const normalizedWorkspace = snap.workspacePath ?? null;
      cachedSnapshot = {
        settings: snap.settings,
        providers: snap.providers,
        roles: snap.roles,
        workspacePath: normalizedWorkspace,
      };
      setSettings(snap.settings);
      setProviders(snap.providers);
      setRoles(snap.roles);
      setWorkspacePath(normalizedWorkspace);
      setOrchestratorProvider(snap.settings.defaultOrchestrator?.provider ?? AUTO_SENTINEL);
      updateSelectedProviderFromList(snap.providers, snap.settings);
    },
    [updateSelectedProviderFromList]
  );

  const applyProvidersAndRolesOnly = useCallback(
    (
      nextProviders: DiscoveredSubagentProvider[],
      nextRoles: SubagentRoleRecord[],
      normalizedWorkspace: string | null
    ) => {
      if (cachedSnapshot) {
        cachedSnapshot = {
          ...cachedSnapshot,
          providers: nextProviders,
          roles: nextRoles,
          workspacePath: normalizedWorkspace,
        };
      }
      setProviders(nextProviders);
      setRoles(nextRoles);
      setWorkspacePath(normalizedWorkspace);
      updateSelectedProviderFromList(nextProviders, settingsRef.current);
    },
    [updateSelectedProviderFromList]
  );

  useEffect(() => {
    let active = true;
    if (cachedSnapshot === null) {
      setLoading(true);
    }
    const loadEpoch = mutationEpochRef.current;
    getSubagentSettings({ cachedOnly: true })
      .then((snap) => {
        if (!active) return;
        const normalizedWorkspace = snap.workspacePath ?? null;
        if (mutationEpochRef.current === loadEpoch) {
          applySnapshot(snap);
        } else {
          applyProvidersAndRolesOnly(snap.providers, snap.roles, normalizedWorkspace);
        }
        setError(null);
        if (Date.now() - lastProvidersRefreshAtMs >= PROVIDERS_REFRESH_THROTTLE_MS) {
          setRefreshingProviders(true);
          void getSubagentSettings({ refreshProviders: true })
            .then((refreshed) => {
              if (!active) return;
              lastProvidersRefreshAtMs = Date.now();
              setProviders(refreshed.providers);
              updateSelectedProviderFromList(refreshed.providers);
              if (cachedSnapshot) {
                cachedSnapshot = { ...cachedSnapshot, providers: refreshed.providers };
              }
            })
            .catch((err) => {
              console.warn('[SubagentsTab] Failed to refresh subagent providers:', err);
            })
            .finally(() => {
              if (active) setRefreshingProviders(false);
            });
        }
      })
      .catch((err) => {
        if (!active) return;
        setError(
          err instanceof Error ? err.message : translate(settingsRuntimeMessages, 'subagentsLoadError')
        );
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    void Promise.resolve(getRuntimeTransportMetrics())
      .then((metrics) => {
        if (!active || runtimeEditedRef.current || !metrics?.settings) return;
        cachedRuntimeSettings = metrics.settings;
        setRuntimeSettings(metrics.settings);
      })
      .catch((err) => {
        console.warn('[SubagentsTab] Failed to load runtime transport metrics:', err);
      });
    void Promise.resolve(listWorkspaces())
      .then((list) => {
        if (!active) return;
        cachedWorkspaces = list;
        setWorkspaces(list);
      })
      .catch((err) => {
        console.warn('[SubagentsTab] Failed to list workspaces:', err);
      });
    void Promise.resolve(getWorkspaceAutonomyPolicies())
      .then((store) => {
        if (!active || workspacePoliciesEditedRef.current) return;
        cachedWorkspacePolicies = store;
        setWorkspacePolicies(store);
      })
      .catch((err) => {
        console.warn('[SubagentsTab] Failed to load workspace autonomy policies:', err);
      });
    void Promise.resolve(getAutonomyGateDiagnostics())
      .then((diag) => {
        if (!active) return;
        cachedGateDiagnostics = diag;
        setGateDiagnostics(diag);
      })
      .catch((err) => {
        console.warn('[SubagentsTab] Failed to load autonomy gate diagnostics:', err);
      });
    void Promise.resolve(getFreeLaneBudget())
      .then((snap) => {
        if (!active || !snap?.config) return;
        cachedFreeLaneBudget = snap;
        setFreeLaneBudgetState(snap);
        if (!freeBudgetEditedRef.current) {
          setFreeTokensInput(String(snap.config.dailyTokens));
          setFreeMinutesInput(String(snap.config.dailyMinutes));
          setFreeUsdInput(String(snap.config.dailyUsd));
        }
      })
      .catch((err) => {
        console.warn('[SubagentsTab] Failed to load free-lane daily budget:', err);
      });
    return () => {
      active = false;
    };
  }, [applyProvidersAndRolesOnly, applySnapshot]);

  const loadCatalogModels = useCallback(
    async (provider: string, forceRefresh = false): Promise<ChatProviderModelOption[]> => {
      const cached = cachedModelsByProvider.get(provider);
      if (cached && !forceRefresh) {
        return cached;
      }
      const res = await listChatProviderModels(provider, forceRefresh);
      const list = res.models ?? [];
      cachedModelsByProvider.set(provider, list);
      return list;
    },
    []
  );

  const fetchModelsForProvider = useCallback(
    async (provider: string, forceRefresh = false) => {
      if (!provider) return;
      const cached = cachedModelsByProvider.get(provider);
      if (cached && !forceRefresh) {
        setProviderModels(cached);
        setSelectedModel((prev) =>
          cached.some((m) => m.id === prev) ? prev : (cached[0]?.id ?? CUSTOM_MODEL_SENTINEL)
        );
      } else {
        setLoadingModels(true);
      }
      try {
        const list = await loadCatalogModels(provider, forceRefresh);
        setProviderModels(list);
        setSelectedModel((prev) => {
          if (prev !== CUSTOM_MODEL_SENTINEL && list.some((m) => m.id === prev)) {
            return prev;
          }
          return list.length > 0 ? list[0].id : CUSTOM_MODEL_SENTINEL;
        });
      } catch {
        if (!cached) {
          setProviderModels([]);
          setSelectedModel(CUSTOM_MODEL_SENTINEL);
        }
      } finally {
        setLoadingModels(false);
      }
    },
    [loadCatalogModels]
  );

  useEffect(() => {
    if (!selectedProvider) return;
    void fetchModelsForProvider(selectedProvider, false);
  }, [selectedProvider, fetchModelsForProvider]);

  useEffect(() => {
    if (!orchestratorProvider || orchestratorProvider === AUTO_SENTINEL) {
      setOrchestratorModels([]);
      return;
    }
    let active = true;
    const cached = cachedModelsByProvider.get(orchestratorProvider);
    if (cached) {
      setOrchestratorModels(cached);
    } else {
      setLoadingOrchestratorModels(true);
    }
    void loadCatalogModels(orchestratorProvider, false)
      .then((list) => {
        if (active) setOrchestratorModels(list);
      })
      .catch(() => {
        if (active && !cached) setOrchestratorModels([]);
      })
      .finally(() => {
        if (active) setLoadingOrchestratorModels(false);
      });
    return () => {
      active = false;
    };
  }, [orchestratorProvider, loadCatalogModels]);

  const persistSettings = useCallback(
    async (
      next: SubagentSettings,
      opts?: { applyAccessModeToExisting?: boolean }
    ) => {
      const prevSettings = settingsRef.current;
      const prevOrchestratorProvider = orchestratorProviderRef.current;
      const prevCachedSnapshot = cachedSnapshot;
      const saveEpoch = ++mutationEpochRef.current;

      setSaving(true);
      setError(null);
      setAppliedAccessStatus(null);
      setSettings(next);
      setOrchestratorProvider(next.defaultOrchestrator?.provider ?? AUTO_SENTINEL);
      if (cachedSnapshot) {
        cachedSnapshot = { ...cachedSnapshot, settings: next };
      }

      try {
        const snap = await saveSubagentSettings(next, {
          workspacePath,
          ...(opts?.applyAccessModeToExisting ? { applyAccessModeToExisting: true } : {}),
        });
        if (mutationEpochRef.current === saveEpoch) {
          applySnapshot(snap);
          if (opts?.applyAccessModeToExisting && snap.appliedCounts) {
            setAppliedAccessStatus(
              translate(
                settingsRuntimeMessages,
                'subagentsApplyAccessExistingDone',
                {
                  agents: snap.appliedCounts.agentsUpdated,
                  routines: snap.appliedCounts.routinesUpdated,
                  threads: snap.appliedCounts.threadsUpdated,
                }
              )
            );
          }
          if (typeof window !== 'undefined') {
            window.dispatchEvent(
              new CustomEvent('kite:subagent-settings-changed', { detail: snap.settings })
            );
          }
        }
      } catch (err) {
        if (mutationEpochRef.current === saveEpoch) {
          setSettings(prevSettings);
          setOrchestratorProvider(prevOrchestratorProvider);
          cachedSnapshot = prevCachedSnapshot;
          setError(
            err instanceof Error ? err.message : translate(settingsRuntimeMessages, 'subagentsSaveError')
          );
        }
      } finally {
        if (mutationEpochRef.current === saveEpoch) {
          setSaving(false);
        }
      }
    },
    [applySnapshot, workspacePath]
  );

  const persistRuntimeSettings = useCallback(async (next: RuntimeResourceSettings) => {
    runtimeEditedRef.current = true;
    setSavingRuntime(true);
    setError(null);
    try {
      const saved = await saveRuntimeResourceSettings(next);
      cachedRuntimeSettings = saved;
      setRuntimeSettings(saved);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : translate(settingsRuntimeMessages, 'subagentsRuntimeSaveError')
      );
    } finally {
      setSavingRuntime(false);
    }
  }, []);

  const handlePolicyChange = (policy: SubagentOverridePolicy) => {
    if (policy === settings.overridePolicy || saving) return;
    void persistSettings({ ...settings, overridePolicy: policy });
  };

  const activeAccessMode: GlobalDefaultAccessMode = settings.defaultAccessMode ?? 'fullAccess';

  const handleAccessModeChange = (mode: GlobalDefaultAccessMode) => {
    if (mode === activeAccessMode || saving) return;
    void persistSettings({ ...settings, defaultAccessMode: mode });
  };

  const handleApplyAccessModeToExisting = () => {
    if (saving) return;
    void persistSettings(
      { ...settings, defaultAccessMode: activeAccessMode },
      { applyAccessModeToExisting: true }
    );
  };

  const handleToggleWorkspaceAutoCommit = async (wsId: string, nextEnabled: boolean) => {
    if (savingWorkspaceId) return;
    workspacePoliciesEditedRef.current = true;
    setSavingWorkspaceId(wsId);
    setError(null);
    try {
      const updated = await setWorkspaceRoutineAutoCommit(wsId, nextEnabled);
      cachedWorkspacePolicies = updated;
      setWorkspacePolicies(updated);
    } catch (err) {
      setError(
        err instanceof Error
          ? err.message
          : translate(settingsRuntimeMessages, 'subagentsWorkspaceAutoCommitSaveError')
      );
    } finally {
      setSavingWorkspaceId(null);
    }
  };

  const resolvedModelInput =
    selectedModel === CUSTOM_MODEL_SENTINEL ? customModel.trim() : selectedModel.trim();

  const handleAddStackEntry = () => {
    if (!selectedProvider || !resolvedModelInput || saving) return;
    const effort = selectedEffort === AUTO_SENTINEL ? null : selectedEffort;
    const candidate: SubagentStackEntry = {
      provider: selectedProvider,
      model: resolvedModelInput,
      effort,
      enabled: true,
    };
    const key = entryKey(candidate);
    const existingIdx = settings.stack.findIndex((item) => entryKey(item) === key);
    const wasEmpty = settings.stack.length === 0;
    const nextStack =
      existingIdx >= 0
        ? settings.stack.map((item, idx) => (idx === existingIdx ? { ...candidate } : item))
        : [...settings.stack, candidate];
    setCustomModel('');
    void persistSettings({
      ...settings,
      stack: nextStack,
      defaultDelegation:
        wasEmpty && !settings.defaultDelegation
          ? { provider: candidate.provider, model: candidate.model, effort: candidate.effort ?? null }
          : settings.defaultDelegation,
      overridePolicy:
        wasEmpty && settings.overridePolicy === 'allow' ? 'ask' : settings.overridePolicy,
    });
  };

  const handleToggleEntry = (idx: number) => {
    if (saving) return;
    const target = settings.stack[idx];
    const nextStack = settings.stack.map((entry, i) =>
      i === idx ? { ...entry, enabled: !entry.enabled } : entry
    );
    const disablingDefault =
      target &&
      target.enabled &&
      settings.defaultDelegation &&
      settings.defaultDelegation.provider === target.provider &&
      settings.defaultDelegation.model.toLowerCase() === target.model.toLowerCase();
    const disablingBrowser =
      target &&
      target.enabled &&
      settings.browserDelegation &&
      settings.browserDelegation.provider === target.provider &&
      settings.browserDelegation.model.toLowerCase() === target.model.toLowerCase();
    void persistSettings({
      ...settings,
      stack: nextStack,
      defaultDelegation: disablingDefault ? null : settings.defaultDelegation,
      browserDelegation: disablingBrowser ? null : settings.browserDelegation,
    });
  };

  const handleRemoveEntry = (idx: number) => {
    if (saving) return;
    const removed = settings.stack[idx];
    const nextStack = settings.stack.filter((_, i) => i !== idx);
    const clearDefault =
      removed &&
      settings.defaultDelegation &&
      settings.defaultDelegation.provider === removed.provider &&
      settings.defaultDelegation.model.toLowerCase() === removed.model.toLowerCase();
    const clearBrowser =
      removed &&
      settings.browserDelegation &&
      settings.browserDelegation.provider === removed.provider &&
      settings.browserDelegation.model.toLowerCase() === removed.model.toLowerCase();
    void persistSettings({
      ...settings,
      stack: nextStack,
      defaultDelegation: clearDefault ? null : settings.defaultDelegation,
      browserDelegation: clearBrowser ? null : settings.browserDelegation,
    });
  };

  const handleDefaultDelegationSelect = (id: string) => {
    if (saving) return;
    if (id === AUTO_SENTINEL) {
      void persistSettings({ ...settings, defaultDelegation: null });
      return;
    }
    const splitAt = id.indexOf('::');
    if (splitAt <= 0) return;
    const provider = id.slice(0, splitAt);
    const model = id.slice(splitAt + 2);
    const matchIdx = settings.stack.findIndex(
      (e) => entryKey(e) === id.toLowerCase() || (e.provider === provider && e.model === model)
    );
    const match = matchIdx >= 0 ? settings.stack[matchIdx] : undefined;
    const nextStack =
      matchIdx >= 0
        ? settings.stack.map((entry, idx) =>
            idx === matchIdx ? { ...entry, enabled: true } : entry
          )
        : [
            ...settings.stack,
            {
              provider,
              model,
              effort: null,
              enabled: true,
            },
          ];
    const nextPolicy =
      settings.stack.length === 0 && settings.overridePolicy === 'allow'
        ? 'ask'
        : settings.overridePolicy;
    void persistSettings({
      ...settings,
      stack: nextStack,
      overridePolicy: nextPolicy,
      defaultDelegation: {
        provider,
        model,
        effort: match?.effort ?? null,
      },
    });
  };

  const handleBrowserDelegationSelect = (id: string) => {
    if (saving) return;
    if (id === BROWSER_DELEGATION_INHERIT_SENTINEL) {
      void persistSettings({ ...settings, browserDelegation: null });
      return;
    }
    const splitAt = id.indexOf('::');
    if (splitAt <= 0) return;
    const provider = id.slice(0, splitAt);
    const model = id.slice(splitAt + 2);
    const matchIdx = settings.stack.findIndex(
      (e) => entryKey(e) === id.toLowerCase() || (e.provider === provider && e.model === model)
    );
    const match = matchIdx >= 0 ? settings.stack[matchIdx] : undefined;
    const nextStack =
      matchIdx >= 0
        ? settings.stack.map((entry, idx) =>
            idx === matchIdx ? { ...entry, enabled: true } : entry
          )
        : [
            ...settings.stack,
            {
              provider,
              model,
              effort: null,
              enabled: true,
            },
          ];
    void persistSettings({
      ...settings,
      stack: nextStack,
      browserDelegation: {
        provider,
        model,
        effort: match?.effort ?? null,
      },
    });
  };

  const handleOrchestratorProviderSelect = (providerId: string) => {
    if (saving) return;
    if (providerId === AUTO_SENTINEL) {
      setOrchestratorProvider(AUTO_SENTINEL);
      if (settings.defaultOrchestrator) {
        void persistSettings({ ...settings, defaultOrchestrator: null });
      }
      return;
    }
    setOrchestratorProvider(providerId);
  };

  const handleOrchestratorModelSelect = (modelId: string) => {
    if (saving || !orchestratorProvider || orchestratorProvider === AUTO_SENTINEL) return;
    const meta = orchestratorModels.find((m) => m.id === modelId);
    const prevEffort =
      settings.defaultOrchestrator?.provider === orchestratorProvider
        ? settings.defaultOrchestrator.effort ?? null
        : null;
    const validEffort =
      meta?.supportsEffort === false
        ? null
        : prevEffort && (!meta?.effortLevels?.length || meta.effortLevels.includes(prevEffort))
          ? prevEffort
          : null;
    void persistSettings({
      ...settings,
      defaultOrchestrator: {
        provider: orchestratorProvider,
        model: modelId,
        effort: validEffort,
      },
    });
  };

  const handleOrchestratorEffortSelect = (effortId: string) => {
    if (saving || !settings.defaultOrchestrator) return;
    void persistSettings({
      ...settings,
      defaultOrchestrator: {
        ...settings.defaultOrchestrator,
        effort: effortId === AUTO_SENTINEL ? null : effortId,
      },
    });
  };

  const handleSaveRoleDraft = async () => {
    if (!roleDraft || saving) return;
    const slug = roleDraft.slug.trim();
    if (!slug) {
      setError(tRoleSlugRequired);
      return;
    }
    const provider = roleDraft.provider.trim() || null;
    const command = roleDraft.command.trim() || provider || 'auto';
    setSaving(true);
    setError(null);
    try {
      const payload: SaveSubagentRoleInput = {
        scope: roleDraft.scope,
        slug,
        command,
        description: roleDraft.description.trim() || null,
        provider,
        model: roleDraft.model.trim() || null,
        effort: roleDraft.effort.trim() || null,
        workspace: roleDraft.workspace.trim() || null,
        body: roleDraft.body,
      };
      const res = await saveSubagentRole(payload, { workspacePath });
      setRoles(res.roles);
      setRoleDraft(null);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : translate(settingsRuntimeMessages, 'subagentsRoleSaveError')
      );
    } finally {
      setSaving(false);
    }
  };

  const handleDeleteRole = async (role: SubagentRoleRecord) => {
    if (saving) return;
    setSaving(true);
    setError(null);
    try {
      const next = await deleteSubagentRole(role.scope, role.slug, { workspacePath });
      setRoles(next);
      if (roleDraft && roleDraft.slug === role.slug && roleDraft.scope === role.scope) {
        setRoleDraft(null);
      }
    } catch (err) {
      setError(
        err instanceof Error ? err.message : translate(settingsRuntimeMessages, 'subagentsRoleDeleteError')
      );
    } finally {
      setSaving(false);
    }
  };

  const handleSaveFreeLaneBudget = async () => {
    const dailyTokens = Number(freeTokensInput);
    const dailyMinutes = Number(freeMinutesInput);
    const dailyUsd = Number(freeUsdInput);
    if (
      !Number.isFinite(dailyTokens) ||
      dailyTokens < 0 ||
      !Number.isFinite(dailyMinutes) ||
      dailyMinutes < 0 ||
      !Number.isFinite(dailyUsd) ||
      dailyUsd < 0
    ) {
      setError('Enter valid non-negative numbers for the free-lane daily budget.');
      return;
    }
    setSavingFreeBudget(true);
    setError(null);
    setFreeBudgetStatus(null);
    try {
      const updated = await setFreeLaneBudget({
        dailyTokens: Math.floor(dailyTokens),
        dailyMinutes: Math.floor(dailyMinutes),
        dailyUsd,
      });
      cachedFreeLaneBudget = updated;
      setFreeLaneBudgetState(updated);
      freeBudgetEditedRef.current = false;
      setFreeTokensInput(String(updated.config.dailyTokens));
      setFreeMinutesInput(String(updated.config.dailyMinutes));
      setFreeUsdInput(String(updated.config.dailyUsd));
      setFreeBudgetStatus('Free-lane daily budget saved.');
    } catch (err) {
      console.warn('[SubagentsTab] Failed to save free-lane daily budget:', err);
      setError(err instanceof Error ? err.message : 'Failed to save free-lane daily budget.');
    } finally {
      setSavingFreeBudget(false);
    }
  };

  return {
    settings,
    providers,
    roles,
    workspacePath,
    loading,
    refreshingProviders,
    saving,
    appliedAccessStatus,
    runtimeSettings,
    savingRuntime,
    workspaces,
    workspacePolicies,
    savingWorkspaceId,
    gateDiagnostics,
    freeLaneBudget,
    freeTokensInput,
    freeMinutesInput,
    freeUsdInput,
    savingFreeBudget,
    freeBudgetStatus,
    error,
    setError,
    selectedProvider,
    setSelectedProvider,
    providerModels,
    loadingModels,
    selectedModel,
    setSelectedModel,
    customModel,
    setCustomModel,
    selectedEffort,
    setSelectedEffort,
    orchestratorProvider,
    orchestratorModels,
    loadingOrchestratorModels,
    roleDraft,
    setRoleDraft,
    fetchModelsForProvider,
    persistRuntimeSettings,
    handlePolicyChange,
    activeAccessMode,
    handleAccessModeChange,
    handleApplyAccessModeToExisting,
    handleToggleWorkspaceAutoCommit,
    resolvedModelInput,
    handleAddStackEntry,
    handleToggleEntry,
    handleRemoveEntry,
    handleDefaultDelegationSelect,
    handleBrowserDelegationSelect,
    handleOrchestratorProviderSelect,
    handleOrchestratorModelSelect,
    handleOrchestratorEffortSelect,
    handleSaveRoleDraft,
    handleDeleteRole,
    onFreeTokensChange: (v: string) => {
      freeBudgetEditedRef.current = true;
      setFreeBudgetStatus(null);
      setFreeTokensInput(v);
    },
    onFreeMinutesChange: (v: string) => {
      freeBudgetEditedRef.current = true;
      setFreeBudgetStatus(null);
      setFreeMinutesInput(v);
    },
    onFreeUsdChange: (v: string) => {
      freeBudgetEditedRef.current = true;
      setFreeBudgetStatus(null);
      setFreeUsdInput(v);
    },
    handleSaveFreeLaneBudget,
  };
}
