import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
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
import { SelectMenu, type SelectMenuRow } from '../../ui/SelectMenu';
import { SegmentedIndicator } from '../../ui/SegmentedIndicator';
import { BrandLogo, getEngineDisplayName } from '../agents/engineMetadata';
import {
  BROWSER_DELEGATION_INHERIT_SENTINEL,
  BrowserDelegationRow,
} from './BrowserDelegationRow';
import { PlusIcon, RefreshCwIcon, TrashIcon } from './icons';
import { translate, useMessages, type AppLocale } from '../../../lib/i18n';
import { settingsRuntimeMessages } from '../../../lib/i18n/messages/settingsRuntime';

const DEFAULT_EFFORT_LEVELS = ['minimal', 'low', 'medium', 'high', 'xhigh'];
const CUSTOM_MODEL_SENTINEL = '__custom__';
const AUTO_SENTINEL = '__auto__';
const HEAVY_PROCESS_LIMIT_OPTIONS = [1, 2, 4, 6, 8] as const;

interface RoleDraft {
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

function emptyRoleDraft(defaultScope: 'global' | 'workspace'): RoleDraft {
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

function providerStatusLabel(state: string, locale?: AppLocale): string {
  if (state === 'ready') return translate(settingsRuntimeMessages, 'commonReady', undefined, locale);
  if (state === 'missing-binary') return translate(settingsRuntimeMessages, 'subagentsStatusMissingCli', undefined, locale);
  if (state === 'signed-out') return translate(settingsRuntimeMessages, 'subagentsStatusSignedOut', undefined, locale);
  return state;
}

function entryKey(entry: Pick<SubagentStackEntry, 'provider' | 'model'>): string {
  return `${entry.provider}::${entry.model.toLowerCase()}`;
}

interface CachedSubagentSnapshot {
  settings: SubagentSettings;
  providers: DiscoveredSubagentProvider[];
  roles: SubagentRoleRecord[];
  workspacePath: string | null;
}

let cachedSnapshot: CachedSubagentSnapshot | null = null;
let cachedRuntimeSettings: RuntimeResourceSettings | null = null;
let cachedWorkspaces: Workspace[] | null = null;
let cachedWorkspacePolicies: WorkspaceAutonomyPolicyStore | null = null;
let cachedGateDiagnostics: AutonomyGateDiagnostics | null = null;
let cachedFreeLaneBudget: FreeLaneBudgetSnapshot | null = null;
const cachedModelsByProvider = new Map<string, ChatProviderModelOption[]>();

export function resetSubagentsTabCacheForTest(): void {
  cachedSnapshot = null;
  cachedRuntimeSettings = null;
  cachedWorkspaces = null;
  cachedWorkspacePolicies = null;
  cachedGateDiagnostics = null;
  cachedFreeLaneBudget = null;
  cachedModelsByProvider.clear();
}

export const SubagentsTab: React.FC = () => {
  const { locale, t } = useMessages(settingsRuntimeMessages);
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
  const [error, setError] = useState<string | null>(null);

  const [selectedProvider, setSelectedProvider] = useState(() => {
    const initialProviders = cachedSnapshot?.providers ?? [];
    const firstReady = initialProviders.find((p) => p.state === 'ready');
    return firstReady?.provider ?? initialProviders[0]?.provider ?? 'grok';
  });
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
      setSelectedProvider((prev) => {
        if (snap.providers.some((p) => p.provider === prev)) return prev;
        const firstReady = snap.providers.find((p) => p.state === 'ready');
        return firstReady?.provider ?? snap.providers[0]?.provider ?? prev;
      });
    },
    []
  );

  useEffect(() => {
    let active = true;
    if (cachedSnapshot === null) {
      setLoading(true);
    }
    getSubagentSettings()
      .then((snap) => {
        if (!active) return;
        applySnapshot(snap);
        setError(null);
      })
      .catch((err) => {
        if (!active) return;
        setError(err instanceof Error ? err.message : translate(settingsRuntimeMessages, 'subagentsLoadError'));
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
  }, [applySnapshot]);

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
      setSaving(true);
      setError(null);
      setAppliedAccessStatus(null);
      try {
        const snap = await saveSubagentSettings(next, {
          workspacePath,
          ...(opts?.applyAccessModeToExisting ? { applyAccessModeToExisting: true } : {}),
        });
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
      } catch (err) {
        setError(err instanceof Error ? err.message : translate(settingsRuntimeMessages, 'subagentsSaveError'));
      } finally {
        setSaving(false);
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

  const gateDiagnosticSummary = useMemo(() => {
    if (!gateDiagnostics) return null;
    const askEntries = Object.entries(gateDiagnostics.asksByLayer).filter(([, count]) => count > 0);
    const clampEntries = Object.entries(gateDiagnostics.providerClampsByProvider).filter(
      ([, count]) => count > 0
    );
    const totalAsks = askEntries.reduce((sum, [, count]) => sum + count, 0);
    const totalClamps = clampEntries.reduce((sum, [, count]) => sum + count, 0);
    if (totalAsks === 0 && totalClamps === 0) return null;
    return { askEntries, clampEntries, totalAsks, totalClamps };
  }, [gateDiagnostics]);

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
      setError(t('subagentsRoleSlugRequired'));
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
      setError(err instanceof Error ? err.message : translate(settingsRuntimeMessages, 'subagentsRoleSaveError'));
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
      setError(err instanceof Error ? err.message : translate(settingsRuntimeMessages, 'subagentsRoleDeleteError'));
    } finally {
      setSaving(false);
    }
  };

  const policyOptions = useMemo<
    Array<{
      id: SubagentOverridePolicy;
      label: string;
      description: string;
    }>
  >(
    () => [
      {
        id: 'allow',
        label: t('commonAllow'),
        description: t('subagentsPolicyAllowDesc'),
      },
      {
        id: 'ask',
        label: t('subagentsPolicyAskLabel'),
        description: t('subagentsPolicyAskDesc'),
      },
      {
        id: 'strict',
        label: t('subagentsPolicyStrictLabel'),
        description: t('subagentsPolicyStrictDesc'),
      },
    ],
    [t]
  );

  const accessModeOptions = useMemo<
    Array<{
      id: GlobalDefaultAccessMode;
      label: string;
      description: string;
    }>
  >(
    () => [
      {
        id: 'fullAccess',
        label: t('subagentsAccessFullLabel'),
        description: t('subagentsAccessFullDesc'),
      },
      {
        id: 'acceptEdits',
        label: t('subagentsAccessAcceptEditsLabel'),
        description: t('subagentsAccessAcceptEditsDesc'),
      },
      {
        id: 'readOnly',
        label: t('subagentsAccessReadOnlyLabel'),
        description: t('subagentsAccessReadOnlyDesc'),
      },
    ],
    [t]
  );

  const providerRows: SelectMenuRow[] = useMemo(
    () =>
      providers.map((p) => ({
        id: p.provider,
        title: getEngineDisplayName(p.provider),
        detail: `${providerStatusLabel(p.state, locale)}${
          p.modelCount > 0 ? ` · ${t('subagentsProviderModelsCount', { status: '', count: p.modelCount }).replace(/^ · /, '')}` : ''
        }`,
        badge: providerStatusLabel(p.state, locale),
        engine: p.provider,
      })),
    [providers, locale, t]
  );

  const buildEffortRows = useCallback(
    (modelMeta: ChatProviderModelOption | null): SelectMenuRow[] => {
      const explicitlyNoEffort = modelMeta?.supportsEffort === false;
      const levels = explicitlyNoEffort
        ? []
        : modelMeta?.effortLevels && modelMeta.effortLevels.length > 0
          ? modelMeta.effortLevels
          : DEFAULT_EFFORT_LEVELS;
      return [
        {
          id: AUTO_SENTINEL,
          title: t('subagentsEffortProviderDefault'),
          detail: t('subagentsEffortProviderDefaultDesc'),
        },
        ...levels.map((level) => ({ id: level, title: level })),
      ];
    },
    [t]
  );

  const selectedModelMeta = useMemo(
    () => providerModels.find((m) => m.id === selectedModel) ?? null,
    [providerModels, selectedModel]
  );

  const effortOptions = useMemo(
    () => buildEffortRows(selectedModelMeta),
    [buildEffortRows, selectedModelMeta]
  );

  useEffect(() => {
    if (
      selectedEffort !== AUTO_SENTINEL &&
      !effortOptions.some((option) => option.id === selectedEffort)
    ) {
      setSelectedEffort(AUTO_SENTINEL);
    }
  }, [effortOptions, selectedEffort]);

  const modelRows: SelectMenuRow[] = useMemo(() => {
    const rows: SelectMenuRow[] = providerModels.map((m) => ({
      id: m.id,
      title: m.label || m.name || m.id,
      detail: m.name && m.name !== m.id ? m.id : undefined,
      badge: m.defaultEffort
        ? t('subagentsModelDefaultEffortBadge', { effort: m.defaultEffort })
        : undefined,
    }));
    rows.push({
      id: CUSTOM_MODEL_SENTINEL,
      title: t('subagentsCustomModelTitle'),
      detail: t('subagentsCustomModelDetail'),
      ruleBefore: rows.length > 0,
    });
    return rows;
  }, [providerModels, t]);

  const defaultDelegationRows: SelectMenuRow[] = useMemo(() => {
    const rows: SelectMenuRow[] = [
      {
        id: AUTO_SENTINEL,
        title: t('commonAutomatic'),
        detail: t('subagentsAutoDesc'),
      },
    ];
    for (const entry of settings.stack.filter((s) => s.enabled)) {
      rows.push({
        id: `${entry.provider}::${entry.model}`,
        title: `${getEngineDisplayName(entry.provider)} · ${entry.model}`,
        detail: entry.effort
          ? t('browserDelegationEffortDetail', { effort: entry.effort })
          : t('browserDelegationStackDetail'),
        badge: 'Stack',
        engine: entry.provider,
      });
    }
    if (settings.stack.length === 0) {
      const existingKeys = new Set(rows.map((r) => r.id.toLowerCase()));
      for (const p of providers) {
        for (const sample of p.sampleModels) {
          const key = `${p.provider}::${sample}`;
          if (existingKeys.has(key.toLowerCase())) continue;
          rows.push({
            id: key,
            title: `${getEngineDisplayName(p.provider)} · ${sample}`,
            detail: t('subagentsConnectedStatus', {
              status: providerStatusLabel(p.state, locale).toLowerCase(),
            }),
            engine: p.provider,
          });
        }
      }
    }
    return rows;
  }, [settings.stack, providers, locale, t]);

  const activeDefaultValue = settings.defaultDelegation
    ? `${settings.defaultDelegation.provider}::${settings.defaultDelegation.model}`
    : AUTO_SENTINEL;

  const activeDefaultLabel = settings.defaultDelegation
    ? `${getEngineDisplayName(settings.defaultDelegation.provider)} · ${settings.defaultDelegation.model}`
    : t('commonAutomatic');

  const orchestratorProviderRows: SelectMenuRow[] = useMemo(
    () => [
      {
        id: AUTO_SENTINEL,
        title: t('commonAutomatic'),
        detail: t('subagentsOrchestratorAutoDesc'),
      },
      ...providers.map((p) => ({
        id: p.provider,
        title: getEngineDisplayName(p.provider),
        detail: providerStatusLabel(p.state, locale),
        engine: p.provider,
      })),
    ],
    [providers, locale, t]
  );

  const activeOrchestratorModelValue =
    settings.defaultOrchestrator?.provider === orchestratorProvider
      ? settings.defaultOrchestrator.model
      : '';

  const orchestratorModelRows: SelectMenuRow[] = useMemo(() => {
    const rows: SelectMenuRow[] = orchestratorModels.map((m) => ({
      id: m.id,
      title: m.label || m.name || m.id,
      detail: m.name && m.name !== m.id ? m.id : undefined,
      badge: m.defaultEffort
        ? t('subagentsModelDefaultEffortBadge', { effort: m.defaultEffort })
        : undefined,
    }));
    if (
      activeOrchestratorModelValue &&
      !rows.some((r) => r.id.toLowerCase() === activeOrchestratorModelValue.toLowerCase())
    ) {
      rows.unshift({
        id: activeOrchestratorModelValue,
        title: activeOrchestratorModelValue,
      });
    }
    return rows;
  }, [orchestratorModels, activeOrchestratorModelValue, t]);

  const selectedOrchestratorModelMeta = useMemo(
    () => orchestratorModels.find((m) => m.id === activeOrchestratorModelValue) ?? null,
    [orchestratorModels, activeOrchestratorModelValue]
  );

  const orchestratorEffortRows = useMemo(
    () => buildEffortRows(selectedOrchestratorModelMeta),
    [buildEffortRows, selectedOrchestratorModelMeta]
  );

  const activeOrchestratorModelLabel = loadingOrchestratorModels
    ? t('subagentsLoadingModels')
    : selectedOrchestratorModelMeta?.label ||
      selectedOrchestratorModelMeta?.name ||
      activeOrchestratorModelValue ||
      t('subagentsChooseModel');

  const activePolicyMeta =
    policyOptions.find((opt) => opt.id === settings.overridePolicy) ?? policyOptions[0];

  const activeAccessMeta =
    accessModeOptions.find((opt) => opt.id === activeAccessMode) ?? accessModeOptions[0];

  const roleProviderRows: SelectMenuRow[] = useMemo(
    () => [
      {
        id: AUTO_SENTINEL,
        title: t('subagentsRoleProviderInherit'),
        detail: t('subagentsRoleProviderInheritDesc'),
      },
      ...providers.map((p) => ({
        id: p.provider,
        title: getEngineDisplayName(p.provider),
        detail: providerStatusLabel(p.state, locale),
        engine: p.provider,
      })),
    ],
    [providers, locale, t]
  );

  const roleWorkspaceRows: SelectMenuRow[] = useMemo(
    () => [
      {
        id: AUTO_SENTINEL,
        title: t('subagentsRoleWorkspaceDefault'),
        detail: t('subagentsRoleWorkspaceDefaultDesc'),
      },
      { id: 'inherit', title: 'inherit', detail: t('subagentsRoleWorkspaceInheritDesc') },
      { id: 'share', title: 'share', detail: t('subagentsRoleWorkspaceShareDesc') },
      { id: 'branch', title: 'branch', detail: t('subagentsRoleWorkspaceBranchDesc') },
    ],
    [t]
  );

  const roleEffortRows: SelectMenuRow[] = useMemo(
    () => [
      {
        id: AUTO_SENTINEL,
        title: t('subagentsRoleEffortDefault'),
        detail: t('subagentsRoleEffortDefaultDesc'),
      },
      ...DEFAULT_EFFORT_LEVELS.map((level) => ({ id: level, title: level })),
    ],
    [t]
  );

  return (
    <>
      {error && (
        <div className="subagent-settings__error" role="alert">
          <span>{error}</span>
          <button
            type="button"
            className="ghost-button subagent-settings__dismiss"
            onClick={() => setError(null)}
          >
            {t('commonDismiss')}
          </button>
        </div>
      )}

      {/* 1. Override Policy & Default Lightweight Delegation */}
      <section className="settings-group" aria-labelledby="settings-subagents-policy-title">
        <h2 id="settings-subagents-policy-title" className="settings-group__title">
          {t('subagentsPolicyGroupTitle')}
        </h2>
        <div className="ui-card">
          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('subagentsStackOverrideTitle')}</h3>
              <p>{activePolicyMeta.description}</p>
            </div>
            <div className="settings-row__control">
              <fieldset aria-label={t('subagentsStackOverrideTitle')} className="ui-segmented">
                {policyOptions.map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    aria-pressed={settings.overridePolicy === option.id}
                    className="ui-segmented__item"
                    disabled={saving || loading}
                    onClick={() => handlePolicyChange(option.id)}
                  >
                    {settings.overridePolicy === option.id && (
                      <SegmentedIndicator group="settings-subagents-policy" />
                    )}
                    <span>{option.label}</span>
                  </button>
                ))}
              </fieldset>
            </div>
          </div>

          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('subagentsDefaultAccessTitle')}</h3>
              <p>{activeAccessMeta.description}</p>
              {appliedAccessStatus && (
                <p className="settings-note">{appliedAccessStatus}</p>
              )}
            </div>
            <div className="settings-row__control subagent-settings__access-controls">
              <fieldset aria-label={t('subagentsDefaultAccessTitle')} className="ui-segmented">
                {accessModeOptions.map((option) => (
                  <button
                    key={option.id}
                    type="button"
                    aria-pressed={activeAccessMode === option.id}
                    className="ui-segmented__item"
                    disabled={saving || loading}
                    onClick={() => handleAccessModeChange(option.id)}
                  >
                    {activeAccessMode === option.id && (
                      <SegmentedIndicator group="settings-subagents-access-mode" />
                    )}
                    <span>{option.label}</span>
                  </button>
                ))}
              </fieldset>
              <button
                type="button"
                className="ghost-button"
                disabled={saving || loading}
                onClick={handleApplyAccessModeToExisting}
              >
                {t('subagentsApplyAccessExistingBtn')}
              </button>
            </div>
          </div>

          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('subagentsDefaultModelTitle')}</h3>
              <p>{t('subagentsDefaultModelDesc')}</p>
            </div>
            <div className="settings-row__control settings-row__control--menu">
              <SelectMenu
                label={t('subagentsDefaultModelTitle')}
                variant="field"
                className="settings-select"
                searchable
                value={activeDefaultValue}
                triggerLabel={activeDefaultLabel}
                triggerEngine={settings.defaultDelegation?.provider}
                rows={defaultDelegationRows}
                disabled={saving || loading}
                onSelect={handleDefaultDelegationSelect}
              />
            </div>
          </div>

          <BrowserDelegationRow
            settings={settings}
            providers={providers}
            disabled={saving || loading}
            onSelect={handleBrowserDelegationSelect}
          />

          <div className="ui-card__row settings-row settings-row--stacked">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('subagentsOrchestratorTitle')}</h3>
              <p>{t('subagentsOrchestratorDesc')}</p>
            </div>
            <div className="subagent-settings__builder">
              <div
                className={
                  orchestratorProvider === AUTO_SENTINEL
                    ? 'subagent-settings__builder-field subagent-settings__builder-field--compact'
                    : 'subagent-settings__builder-field'
                }
              >
                <SelectMenu
                  label={t('subagentsOrchestratorProviderLabel')}
                  variant="field"
                  className="settings-select"
                  value={orchestratorProvider}
                  triggerEngine={
                    orchestratorProvider === AUTO_SENTINEL ? undefined : orchestratorProvider
                  }
                  triggerLabel={
                    orchestratorProvider === AUTO_SENTINEL
                      ? t('commonAutomatic')
                      : getEngineDisplayName(orchestratorProvider)
                  }
                  rows={orchestratorProviderRows}
                  disabled={saving || loading}
                  onSelect={handleOrchestratorProviderSelect}
                />
              </div>

              {orchestratorProvider !== AUTO_SENTINEL && (
                <div className="subagent-settings__builder-field subagent-settings__builder-field--wide">
                  <SelectMenu
                    label={t('subagentsOrchestratorModelLabel')}
                    variant="field"
                    className="settings-select"
                    searchable
                    value={activeOrchestratorModelValue}
                    triggerLabel={activeOrchestratorModelLabel}
                    rows={orchestratorModelRows}
                    disabled={saving || loading}
                    onSelect={handleOrchestratorModelSelect}
                  />
                </div>
              )}

              {orchestratorProvider !== AUTO_SENTINEL &&
                Boolean(activeOrchestratorModelValue) &&
                orchestratorEffortRows.length > 1 && (
                  <div className="subagent-settings__builder-field">
                    <SelectMenu
                      label={t('subagentsOrchestratorEffortLabel')}
                      variant="field"
                      className="settings-select"
                      value={settings.defaultOrchestrator?.effort || AUTO_SENTINEL}
                      triggerLabel={
                        settings.defaultOrchestrator?.effort
                          ? t('subagentsEffortValue', { effort: settings.defaultOrchestrator.effort })
                          : t('subagentsEffortDefaultValue')
                      }
                      rows={orchestratorEffortRows}
                      disabled={saving || loading}
                      onSelect={handleOrchestratorEffortSelect}
                    />
                  </div>
                )}
            </div>
          </div>
        </div>
      </section>

      {/* 1b. Per-Workspace Routine Local Commit & Merge Opt-In */}
      <section
        className="settings-group"
        aria-labelledby="settings-subagents-workspace-autonomy-title"
      >
        <h2
          id="settings-subagents-workspace-autonomy-title"
          className="settings-group__title"
        >
          {t('subagentsWorkspaceAutoCommitGroupTitle')}
        </h2>
        <div className="ui-card">
          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <p>{t('subagentsWorkspaceAutoCommitDesc')}</p>
            </div>
          </div>

          {workspaces.length === 0 ? (
            <div className="ui-card__row settings-row">
              <div className="settings-row__copy">
                <p>{t('subagentsWorkspaceAutoCommitEmpty')}</p>
              </div>
            </div>
          ) : (
            workspaces.map((ws) => {
              const enabled = Boolean(
                workspacePolicies.workspaces[ws.id]?.allowRoutineAutoLocalCommitMerge
              );
              const isBusy = savingWorkspaceId !== null;
              return (
                <div key={ws.id} className="ui-card__row settings-row">
                  <div className="settings-row__copy">
                    <h3 className="settings-row__title">
                      <span>{ws.displayName || ws.id}</span>
                      {!ws.available && (
                        <span className="subagent-settings__chip">
                          {t('subagentsWorkspaceUnavailableBadge')}
                        </span>
                      )}
                    </h3>
                    <p>
                      {enabled
                        ? t('subagentsWorkspaceAutoCommitEnabled')
                        : t('subagentsWorkspaceAutoCommitDisabled')}
                    </p>
                  </div>
                  <div className="settings-row__control">
                    <button
                      type="button"
                      role="switch"
                      aria-checked={enabled}
                      aria-label={t('subagentsWorkspaceAutoCommitToggleAria', {
                        name: ws.displayName || ws.id,
                      })}
                      data-testid={`workspace-auto-commit-toggle-${ws.id}`}
                      className="ui-switch"
                      disabled={isBusy}
                      onClick={() => void handleToggleWorkspaceAutoCommit(ws.id, !enabled)}
                    >
                      <span aria-hidden="true" className="ui-switch__knob" />
                    </button>
                  </div>
                </div>
              );
            })
          )}

          {gateDiagnosticSummary && (
            <div
              className="ui-card__row settings-row settings-row--stacked"
              data-testid="autonomy-gate-diagnostics"
            >
              <div className="subagent-settings__section-head">
                <h3 className="settings-row__title">{t('subagentsGateDiagnosticsTitle')}</h3>
                <span className="subagent-settings__hint">
                  {t('subagentsGateDiagnosticsSummary', {
                    asks: gateDiagnosticSummary.totalAsks,
                    clamps: gateDiagnosticSummary.totalClamps,
                  })}
                </span>
              </div>
              <div className="subagent-settings__builder">
                {gateDiagnosticSummary.askEntries.map(([layer, count]) => (
                  <span key={`ask-${layer}`} className="subagent-settings__chip">
                    {t('subagentsGateDiagnosticsAskChip', {
                      layer: layer.replace(/_/g, ' '),
                      count,
                    })}
                  </span>
                ))}
                {gateDiagnosticSummary.clampEntries.map(([provider, count]) => (
                  <span key={`clamp-${provider}`} className="subagent-settings__chip">
                    {t('subagentsGateDiagnosticsClampChip', { provider, count })}
                  </span>
                ))}
              </div>
            </div>
          )}
        </div>
      </section>

      {/* 2. Curated Model Stack */}
      <section className="settings-group" aria-labelledby="settings-subagents-stack-title">
        <div className="subagent-settings__section-head">
          <h2 id="settings-subagents-stack-title" className="settings-group__title">
            {t('subagentsStackGroupTitle', {
              count: settings.stack.filter((s) => s.enabled).length,
            })}
          </h2>
          <span className="subagent-settings__hint">
            {t('subagentsStackHint')}
          </span>
        </div>

        <div className="ui-card">
          {settings.stack.length === 0 ? (
            <div className="ui-card__row settings-row">
              <div className="settings-row__copy">
                <h3 className="settings-row__title">{t('subagentsStackEmptyTitle')}</h3>
                <p>{t('subagentsStackEmptyDesc')}</p>
              </div>
            </div>
          ) : (
            settings.stack.map((entry, idx) => (
              <div key={`${entry.provider}:${entry.model}`} className="ui-card__row settings-row">
                <div className="settings-row__copy">
                  <h3 className="settings-row__title">
                    <BrandLogo engine={entry.provider} size={14} />
                    <span>{getEngineDisplayName(entry.provider)}</span>
                    <code className="subagent-settings__code">{entry.model}</code>
                    {entry.effort && (
                      <span className="subagent-settings__chip">{entry.effort}</span>
                    )}
                  </h3>
                  <p>
                    {t('subagentsStackEntryProvider', { provider: entry.provider })}
                    {entry.enabled
                      ? t('subagentsStackEntryActive')
                      : t('subagentsStackEntryPaused')}
                  </p>
                </div>
                <div className="settings-row__control">
                  <button
                    type="button"
                    role="switch"
                    aria-checked={entry.enabled}
                    aria-label={t('subagentsToggleEntryAria', {
                      provider: entry.provider,
                      model: entry.model,
                    })}
                    className="ui-switch"
                    disabled={saving}
                    onClick={() => handleToggleEntry(idx)}
                  >
                    <span aria-hidden="true" className="ui-switch__knob" />
                  </button>
                  <button
                    type="button"
                    className="ghost-button subagent-settings__icon-btn"
                    aria-label={t('subagentsRemoveEntryAria', {
                      provider: entry.provider,
                      model: entry.model,
                    })}
                    title={t('subagentsRemoveFromStackTitle')}
                    disabled={saving}
                    onClick={() => handleRemoveEntry(idx)}
                  >
                    <TrashIcon size={14} />
                  </button>
                </div>
              </div>
            ))
          )}

          <div className="ui-card__row settings-row settings-row--stacked">
            <div className="subagent-settings__builder">
              <div className="subagent-settings__builder-field">
                <SelectMenu
                  label={t('subagentsProviderLabel')}
                  variant="field"
                  className="settings-select"
                  value={selectedProvider}
                  triggerEngine={selectedProvider}
                  triggerLabel={getEngineDisplayName(selectedProvider)}
                  rows={providerRows}
                  disabled={saving}
                  onSelect={(id) => {
                    setSelectedProvider(id);
                    setCustomModel('');
                    setSelectedEffort(AUTO_SENTINEL);
                  }}
                />
              </div>

              <div className="subagent-settings__builder-field subagent-settings__builder-field--wide">
                <SelectMenu
                  label={t('subagentsModelLabel')}
                  variant="field"
                  className="settings-select"
                  searchable
                  value={selectedModel}
                  triggerLabel={
                    loadingModels
                      ? t('subagentsLoadingModels')
                      : selectedModel === CUSTOM_MODEL_SENTINEL
                        ? customModel.trim() || t('subagentsCustomModelTitle')
                        : selectedModelMeta?.label ||
                          selectedModelMeta?.name ||
                          selectedModel
                  }
                  rows={modelRows}
                  disabled={saving}
                  onSelect={(id) => setSelectedModel(id)}
                />
              </div>

              <button
                type="button"
                className="ghost-button subagent-settings__icon-btn"
                aria-label={t('subagentsRefreshModelsAria')}
                title={t('subagentsRefreshModelsTitle')}
                disabled={loadingModels || saving}
                onClick={() => void fetchModelsForProvider(selectedProvider, true)}
              >
                <RefreshCwIcon size={13} />
              </button>

              <div className="subagent-settings__builder-field">
                <SelectMenu
                  label={t('subagentsEffortLabel')}
                  variant="field"
                  className="settings-select"
                  value={selectedEffort}
                  triggerLabel={
                    selectedEffort === AUTO_SENTINEL
                      ? t('subagentsEffortDefaultValue')
                      : t('subagentsEffortValue', { effort: selectedEffort })
                  }
                  rows={effortOptions}
                  disabled={saving}
                  onSelect={(id) => setSelectedEffort(id)}
                />
              </div>

              <button
                type="button"
                className="primary-button subagent-settings__add-btn"
                disabled={!resolvedModelInput || saving}
                onClick={handleAddStackEntry}
              >
                <PlusIcon size={13} />
                <span>{t('subagentsAddToStack')}</span>
              </button>
            </div>

            {selectedModel === CUSTOM_MODEL_SENTINEL && (
              <div className="subagent-settings__custom-row">
                <input
                  type="text"
                  className="ui-field subagent-settings__input"
                  aria-label={t('subagentsCustomModelAria')}
                  placeholder={t('subagentsCustomModelPlaceholder', {
                    provider: getEngineDisplayName(selectedProvider),
                  })}
                  value={customModel}
                  onChange={(e) => setCustomModel(e.target.value)}
                />
              </div>
            )}
          </div>
        </div>
      </section>

      {/* 3. Role Profiles (.md) */}
      <section className="settings-group" aria-labelledby="settings-subagents-roles-title">
        <div className="subagent-settings__section-head">
          <h2 id="settings-subagents-roles-title" className="settings-group__title">
            {t('subagentsRolesGroupTitle', { count: roles.length })}
          </h2>
          {!roleDraft && (
            <button
              type="button"
              className="secondary-button subagent-settings__new-role-btn"
              onClick={() => setRoleDraft(emptyRoleDraft(workspacePath ? 'workspace' : 'global'))}
            >
              <PlusIcon size={13} />
              <span>{t('subagentsNewRole')}</span>
            </button>
          )}
        </div>

        {roleDraft && (
          <div className="ui-card">
            <div className="ui-card__row settings-row settings-row--stacked">
              <div className="subagent-settings__role-form">
                <div className="subagent-settings__role-row">
                  <div className="subagent-settings__field-group">
                    <label className="subagent-settings__label" htmlFor="role-slug-input">
                      {t('subagentsRoleSlugLabel')}
                    </label>
                    <input
                      id="role-slug-input"
                      type="text"
                      className="ui-field subagent-settings__input"
                      placeholder="fast-reviewer"
                      value={roleDraft.slug}
                      disabled={roleDraft.editingExisting || saving}
                      onChange={(e) =>
                        setRoleDraft((prev) => (prev ? { ...prev, slug: e.target.value } : prev))
                      }
                    />
                  </div>

                  <div className="subagent-settings__field-group">
                    <span className="subagent-settings__label">{t('subagentsRoleScopeLabel')}</span>
                    <fieldset aria-label={t('subagentsRoleScopeAria')} className="ui-segmented">
                      <button
                        type="button"
                        className="ui-segmented__item"
                        aria-pressed={roleDraft.scope === 'global'}
                        disabled={roleDraft.editingExisting || saving}
                        onClick={() =>
                          setRoleDraft((prev) => (prev ? { ...prev, scope: 'global' } : prev))
                        }
                      >
                        {roleDraft.scope === 'global' && (
                          <SegmentedIndicator group="settings-subagents-role-scope" />
                        )}
                        <span>{t('subagentsRoleScopeGlobal')}</span>
                      </button>
                      <button
                        type="button"
                        className="ui-segmented__item"
                        aria-pressed={roleDraft.scope === 'workspace'}
                        disabled={roleDraft.editingExisting || !workspacePath || saving}
                        title={
                          workspacePath
                            ? t('subagentsRoleScopeWorkspaceSaveTitle', { workspacePath })
                            : t('subagentsRoleScopeWorkspaceMissingTitle')
                        }
                        onClick={() =>
                          setRoleDraft((prev) => (prev ? { ...prev, scope: 'workspace' } : prev))
                        }
                      >
                        {roleDraft.scope === 'workspace' && (
                          <SegmentedIndicator group="settings-subagents-role-scope" />
                        )}
                        <span>{t('subagentsRoleScopeWorkspace')}</span>
                      </button>
                    </fieldset>
                  </div>
                </div>

                <div className="subagent-settings__role-row">
                  <div className="subagent-settings__field-group">
                    <span className="subagent-settings__label">{t('subagentsProviderLabel')}</span>
                    <SelectMenu
                      label={t('subagentsRoleProviderLabel')}
                      variant="field"
                      className="settings-select"
                      value={roleDraft.provider || AUTO_SENTINEL}
                      triggerLabel={
                        roleDraft.provider
                          ? getEngineDisplayName(roleDraft.provider)
                          : t('subagentsRoleProviderInherit')
                      }
                      triggerEngine={roleDraft.provider || undefined}
                      rows={roleProviderRows}
                      disabled={saving}
                      onSelect={(id) =>
                        setRoleDraft((prev) =>
                          prev
                            ? {
                                ...prev,
                                provider: id === AUTO_SENTINEL ? '' : id,
                                command:
                                  id === AUTO_SENTINEL
                                    ? prev.command === prev.provider || prev.command === 'auto'
                                      ? ''
                                      : prev.command
                                    : !prev.command ||
                                        prev.command === prev.provider ||
                                        prev.command === 'auto'
                                      ? id
                                      : prev.command,
                              }
                            : prev
                        )
                      }
                    />
                  </div>

                  <div className="subagent-settings__field-group">
                    <label className="subagent-settings__label" htmlFor="role-command-input">
                      {t('subagentsRoleCommandLabel')}
                    </label>
                    <input
                      id="role-command-input"
                      type="text"
                      className="ui-field subagent-settings__input"
                      placeholder={roleDraft.provider || t('subagentsRoleCommandPlaceholder')}
                      value={roleDraft.command === 'auto' && !roleDraft.provider ? '' : roleDraft.command}
                      disabled={saving}
                      onChange={(e) =>
                        setRoleDraft((prev) => (prev ? { ...prev, command: e.target.value } : prev))
                      }
                    />
                  </div>

                  <div className="subagent-settings__field-group">
                    <label className="subagent-settings__label" htmlFor="role-model-input">
                      {t('subagentsRoleModelLabel')}
                    </label>
                    <input
                      id="role-model-input"
                      type="text"
                      className="ui-field subagent-settings__input"
                      placeholder={t('subagentsRoleModelPlaceholder')}
                      value={roleDraft.model}
                      disabled={saving}
                      onChange={(e) =>
                        setRoleDraft((prev) => (prev ? { ...prev, model: e.target.value } : prev))
                      }
                    />
                  </div>

                  <div className="subagent-settings__field-group">
                    <span className="subagent-settings__label">{t('subagentsEffortLabel')}</span>
                    <SelectMenu
                      label={t('subagentsRoleEffortLabel')}
                      variant="field"
                      className="settings-select"
                      value={roleDraft.effort || AUTO_SENTINEL}
                      triggerLabel={roleDraft.effort || t('commonDefault')}
                      rows={roleEffortRows}
                      disabled={saving}
                      onSelect={(id) =>
                        setRoleDraft((prev) =>
                          prev ? { ...prev, effort: id === AUTO_SENTINEL ? '' : id } : prev
                        )
                      }
                    />
                  </div>

                  <div className="subagent-settings__field-group">
                    <span className="subagent-settings__label">{t('subagentsRoleWorkspaceModeLabel')}</span>
                    <SelectMenu
                      label={t('subagentsRoleWorkspaceModeAria')}
                      variant="field"
                      className="settings-select"
                      value={roleDraft.workspace || AUTO_SENTINEL}
                      triggerLabel={roleDraft.workspace || 'inherit'}
                      rows={roleWorkspaceRows}
                      disabled={saving}
                      onSelect={(id) =>
                        setRoleDraft((prev) =>
                          prev ? { ...prev, workspace: id === AUTO_SENTINEL ? '' : id } : prev
                        )
                      }
                    />
                  </div>
                </div>

                <div className="subagent-settings__field-group">
                  <label className="subagent-settings__label" htmlFor="role-desc-input">
                    {t('subagentsRoleDescLabel')}
                  </label>
                  <input
                    id="role-desc-input"
                    type="text"
                    className="ui-field subagent-settings__input"
                    placeholder={t('subagentsRoleDescPlaceholder')}
                    value={roleDraft.description}
                    disabled={saving}
                    onChange={(e) =>
                      setRoleDraft((prev) =>
                        prev ? { ...prev, description: e.target.value } : prev
                      )
                    }
                  />
                </div>

                <div className="subagent-settings__field-group">
                  <label className="subagent-settings__label" htmlFor="role-body-input">
                    {t('subagentsRoleBodyLabel')}
                  </label>
                  <textarea
                    id="role-body-input"
                    rows={4}
                    className="ui-field ui-field--area subagent-settings__textarea"
                    placeholder={t('subagentsRoleBodyPlaceholder')}
                    value={roleDraft.body}
                    disabled={saving}
                    onChange={(e) =>
                      setRoleDraft((prev) => (prev ? { ...prev, body: e.target.value } : prev))
                    }
                  />
                </div>

                <div className="subagent-settings__role-actions">
                  <button
                    type="button"
                    className="secondary-button"
                    disabled={saving}
                    onClick={() => setRoleDraft(null)}
                  >
                    {t('commonCancel')}
                  </button>
                  <button
                    type="button"
                    className="primary-button"
                    disabled={saving || !roleDraft.slug.trim()}
                    onClick={() => void handleSaveRoleDraft()}
                  >
                    {t('subagentsSaveRole')}
                  </button>
                </div>
              </div>
            </div>
          </div>
        )}

        <div className="ui-card">
          {roles.length === 0 ? (
            <div className="ui-card__row settings-row">
              <div className="settings-row__copy">
                <h3 className="settings-row__title">{t('subagentsRolesEmptyTitle')}</h3>
                <p>{t('subagentsRolesEmptyDesc')}</p>
              </div>
            </div>
          ) : (
            roles.map((role) => (
              <div key={`${role.scope}:${role.slug}`} className="ui-card__row settings-row">
                <div className="settings-row__copy">
                  <h3 className="settings-row__title">
                    {role.provider && <BrandLogo engine={role.provider} size={14} />}
                    <code className="subagent-settings__code">{role.slug}</code>
                    <span className="subagent-settings__chip">{role.scope}</span>
                    {role.model && <span className="subagent-settings__chip">{role.model}</span>}
                    {role.workspace && (
                      <span className="subagent-settings__chip">{role.workspace}</span>
                    )}
                  </h3>
                  <p>
                    {role.description || role.body || role.path}
                  </p>
                </div>
                <div className="settings-row__control">
                  <button
                    type="button"
                    className="secondary-button subagent-settings__role-btn"
                    disabled={saving}
                    onClick={() =>
                      setRoleDraft({
                        editingExisting: true,
                        scope: role.scope === 'workspace' ? 'workspace' : 'global',
                        slug: role.slug,
                        command: role.command,
                        description: role.description ?? '',
                        provider: role.provider ?? '',
                        model: role.model ?? '',
                        effort: role.effort ?? '',
                        workspace: role.workspace ?? '',
                        body: role.body ?? '',
                      })
                    }
                  >
                    {t('commonEdit')}
                  </button>
                  <button
                    type="button"
                    className="ghost-button subagent-settings__icon-btn"
                    aria-label={t('subagentsDeleteRoleAria', { slug: role.slug })}
                    title={t('subagentsDeleteRoleTitle')}
                    disabled={saving}
                    onClick={() => void handleDeleteRole(role)}
                  >
                    <TrashIcon size={14} />
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      </section>

      {/* 4. Runtime Execution Engine & Resource Controls */}
      <section className="settings-group" aria-labelledby="settings-subagents-runtime-title">
        <h2 id="settings-subagents-runtime-title" className="settings-group__title">
          {t('subagentsRuntimeGroupTitle')}
        </h2>
        <div className="ui-card">
          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">
                {t('subagentsFastLaneTitle')}
              </h3>
              <p>{t('subagentsFastLaneDesc')}</p>
            </div>
            <div className="settings-row__control">
              <button
                type="button"
                role="switch"
                aria-checked={runtimeSettings.fastLaneEnabled}
                aria-label={t('subagentsFastLaneTitle')}
                className="ui-switch"
                disabled={savingRuntime}
                onClick={() =>
                  void persistRuntimeSettings({
                    ...runtimeSettings,
                    fastLaneEnabled: !runtimeSettings.fastLaneEnabled,
                  })
                }
              >
                <span aria-hidden="true" className="ui-switch__knob" />
              </button>
            </div>
          </div>

          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('subagentsMcpHubTitle')}</h3>
              <p>{t('subagentsMcpHubDesc')}</p>
            </div>
            <div className="settings-row__control">
              <button
                type="button"
                role="switch"
                aria-checked={runtimeSettings.mcpHttpHubEnabled}
                aria-label={t('subagentsMcpHubTitle')}
                className="ui-switch"
                disabled={savingRuntime}
                onClick={() =>
                  void persistRuntimeSettings({
                    ...runtimeSettings,
                    mcpHttpHubEnabled: !runtimeSettings.mcpHttpHubEnabled,
                  })
                }
              >
                <span aria-hidden="true" className="ui-switch__knob" />
              </button>
            </div>
          </div>

          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">{t('subagentsHeavyLimitTitle')}</h3>
              <p>{t('subagentsHeavyLimitDesc')}</p>
            </div>
            <div className="settings-row__control">
              <fieldset
                aria-label={t('subagentsHeavyLimitTitle')}
                className="ui-segmented"
              >
                {HEAVY_PROCESS_LIMIT_OPTIONS.map((limit) => {
                  const active = runtimeSettings.maxHeavyProcesses === limit;
                  return (
                    <button
                      key={limit}
                      type="button"
                      aria-pressed={active}
                      className="ui-segmented__item"
                      style={{ minWidth: '42px' }}
                      disabled={savingRuntime}
                      onClick={() => {
                        if (limit === runtimeSettings.maxHeavyProcesses) return;
                        void persistRuntimeSettings({
                          ...runtimeSettings,
                          maxHeavyProcesses: limit,
                        });
                      }}
                    >
                      {active && <SegmentedIndicator group="settings-subagents-heavy-limit" />}
                      <span>{limit}</span>
                    </button>
                  );
                })}
              </fieldset>
            </div>
          </div>
        </div>
      </section>

      {/* 5. Free-Lane Daily Budget */}
      <section className="settings-group" aria-labelledby="settings-subagents-free-budget-title">
        <h2 id="settings-subagents-free-budget-title" className="settings-group__title">
          Free-Lane Daily Budget
        </h2>
        <div className="ui-card">
          <div className="ui-card__row settings-row">
            <div className="settings-row__copy">
              <h3 className="settings-row__title">Automatic housekeeping cap</h3>
              <p>
                Small, reversible housekeeping runs without authorization within this daily cap.
                Larger or costlier work is proposed as a mandate.
              </p>
              {freeLaneBudget && (
                <p className="settings-note" data-testid="free-lane-budget-summary">
                  Today ({freeLaneBudget.today.dateUtc}):{' '}
                  {freeLaneBudget.today.spentTokens.toLocaleString('en-US')} /{' '}
                  {freeLaneBudget.config.dailyTokens.toLocaleString('en-US')} tok ·{' '}
                  {freeLaneBudget.today.spentMinutes} / {freeLaneBudget.config.dailyMinutes} min · $
                  {freeLaneBudget.today.spentUsd.toFixed(2)} / $
                  {freeLaneBudget.config.dailyUsd.toFixed(2)}
                </p>
              )}
              {freeBudgetStatus && <p className="settings-note">{freeBudgetStatus}</p>}
            </div>
          </div>

          <div className="ui-card__row settings-row">
            <div className="subagent-settings__role-form">
              <div className="subagent-settings__role-row">
                <div className="subagent-settings__field-group">
                  <label className="subagent-settings__label" htmlFor="free-lane-daily-tokens">
                    Daily tokens
                  </label>
                  <input
                    id="free-lane-daily-tokens"
                    type="number"
                    min={0}
                    step={1000}
                    className="ui-field subagent-settings__input"
                    value={freeTokensInput}
                    disabled={savingFreeBudget}
                    onChange={(e) => {
                      freeBudgetEditedRef.current = true;
                      setFreeBudgetStatus(null);
                      setFreeTokensInput(e.target.value);
                    }}
                  />
                </div>

                <div className="subagent-settings__field-group">
                  <label className="subagent-settings__label" htmlFor="free-lane-daily-minutes">
                    Daily minutes
                  </label>
                  <input
                    id="free-lane-daily-minutes"
                    type="number"
                    min={0}
                    step={5}
                    className="ui-field subagent-settings__input"
                    value={freeMinutesInput}
                    disabled={savingFreeBudget}
                    onChange={(e) => {
                      freeBudgetEditedRef.current = true;
                      setFreeBudgetStatus(null);
                      setFreeMinutesInput(e.target.value);
                    }}
                  />
                </div>

                <div className="subagent-settings__field-group">
                  <label className="subagent-settings__label" htmlFor="free-lane-daily-usd">
                    Daily USD ($)
                  </label>
                  <input
                    id="free-lane-daily-usd"
                    type="number"
                    min={0}
                    step={0.25}
                    className="ui-field subagent-settings__input"
                    value={freeUsdInput}
                    disabled={savingFreeBudget}
                    onChange={(e) => {
                      freeBudgetEditedRef.current = true;
                      setFreeBudgetStatus(null);
                      setFreeUsdInput(e.target.value);
                    }}
                  />
                </div>
              </div>

              <div className="subagent-settings__role-actions">
                <button
                  type="button"
                  className="primary-button"
                  disabled={savingFreeBudget}
                  onClick={async () => {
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
                      setError(
                        err instanceof Error
                          ? err.message
                          : 'Failed to save free-lane daily budget.'
                      );
                    } finally {
                      setSavingFreeBudget(false);
                    }
                  }}
                >
                  Save Free-Lane Budget
                </button>
              </div>
            </div>
          </div>
        </div>
      </section>
    </>
  );
};
