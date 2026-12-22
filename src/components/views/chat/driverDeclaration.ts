import type {
  DriverDeclaration,
  DriverChoice,
  DriverModelChoice,
  DriverOrchestratorConfig,
  OrchestratorRoleSelection,
  OrchestratorSelection,
} from '../../../lib/session/types';
import { listChatProviders, type ChatProviderDescriptor } from '../../../lib/ipc/chat';
import { formatModelDisplayName } from '../../../lib/modelDisplayName';
import { catalogEmptyMessage } from './catalogEmptyState';
import type { WorkModeOption } from './hooks/useChatAgents';
import {
  AUTOMATIC_MODEL_ID,
  EFFORT_LABELS,
  EFFORT_DETAILS,
  MODE_LABELS,
  PROVIDER_CATALOG,
  mergeProviderCatalog,
  type ChatProvider,
  type EffortChoice,
  type ModelOption,
  type OrchestratorCatalogConfig,
  type ProviderCatalogEntry,
} from './types';

export const AGY_ORCHESTRATOR_PLANNERS = [
  'gemini-4-neon',
  'gemini-4-carbon',
  'gemini-4-argon',
  'claude-opus-5-5',
] as const;

export const AGY_ORCHESTRATOR_EXECUTORS = [
  'gemini-4-hydrogen',
  'gemini-4-neon',
  'claude-sonnet-5-5',
] as const;

export const DEFAULT_AGY_ORCHESTRATOR: {
  planner: OrchestratorRoleSelection;
  executor: OrchestratorRoleSelection;
} = {
  planner: { modelId: 'gemini-4-neon', effort: 'xhigh' },
  executor: { modelId: 'gemini-4-hydrogen', effort: 'xhigh' },
};

const STATIC_AGY_ROLE_META: Record<
  string,
  { name: string; detail: string; effortLevels: string[]; defaultEffort: string }
> = {
  'gemini-4-neon': {
    name: 'Gemini 4 Neon',
    detail: 'Frontier reasoning & agentic coding (Google DeepMind)',
    effortLevels: ['low', 'medium', 'high', 'xhigh'],
    defaultEffort: 'medium',
  },
  'gemini-4-carbon': {
    name: 'Gemini 4 Carbon',
    detail: 'Frontier reasoning & agentic coding (Google DeepMind)',
    effortLevels: ['low', 'medium', 'high', 'xhigh'],
    defaultEffort: 'medium',
  },
  'gemini-4-argon': {
    name: 'Gemini 4 Argon',
    detail: 'Frontier reasoning & agentic coding (Google DeepMind)',
    effortLevels: ['low', 'medium', 'high', 'xhigh'],
    defaultEffort: 'medium',
  },
  'gemini-4-hydrogen': {
    name: 'Gemini 4 Hydrogen',
    detail: 'Fast, capable execution (Google DeepMind)',
    effortLevels: ['low', 'medium', 'high', 'xhigh'],
    defaultEffort: 'medium',
  },
  'claude-opus-5-5': {
    name: 'Claude Opus 5.5',
    detail: 'Frontier reasoning for long-horizon agentic work (Anthropic)',
    effortLevels: ['low', 'medium', 'high'],
    defaultEffort: 'medium',
  },
  'claude-sonnet-5-5': {
    name: 'Claude Sonnet 5.5',
    detail: 'Balanced high-speed coding & design (Anthropic)',
    effortLevels: ['low', 'medium', 'high'],
    defaultEffort: 'medium',
  },
};

export function isAntigravityOrchestratorModel(modelId?: string | null): boolean {
  if (!modelId) return false;
  return modelId.trim().toLowerCase().includes('orchestrator');
}

let liveProviderDescriptors: ChatProviderDescriptor[] = [];
let liveProvidersLoaded = false;
let liveProvidersInFlight: Promise<ChatProviderDescriptor[]> | null = null;
const liveProviderListeners = new Set<() => void>();

function notifyLiveProviderListeners(): void {
  for (const listener of liveProviderListeners) {
    listener();
  }
}

export function getLiveChatProviderDescriptors(): readonly ChatProviderDescriptor[] {
  return liveProviderDescriptors;
}

export function setLiveChatProviderDescriptors(
  descriptors: readonly ChatProviderDescriptor[]
): void {
  liveProviderDescriptors = [...descriptors];
  liveProvidersLoaded = true;
  notifyLiveProviderListeners();
}

export function resetLiveChatProviderRegistry(): void {
  liveProviderDescriptors = [];
  liveProvidersLoaded = false;
  liveProvidersInFlight = null;
}

export function subscribeLiveChatProviders(listener: () => void): () => void {
  liveProviderListeners.add(listener);
  return () => {
    liveProviderListeners.delete(listener);
  };
}

export async function refreshLiveChatProviders(
  force = false
): Promise<ChatProviderDescriptor[]> {
  if (!force && liveProvidersLoaded && liveProviderDescriptors.length > 0) {
    return liveProviderDescriptors;
  }
  if (!force && liveProvidersInFlight) {
    return liveProvidersInFlight;
  }
  const req = listChatProviders()
    .then((descriptors) => {
      if (descriptors.length > 0) {
        liveProviderDescriptors = descriptors;
        liveProvidersLoaded = true;
        notifyLiveProviderListeners();
      }
      return liveProviderDescriptors;
    })
    .finally(() => {
      if (liveProvidersInFlight === req) {
        liveProvidersInFlight = null;
      }
    });
  liveProvidersInFlight = req;
  return req;
}

export function getMergedProviderCatalog(
  descriptors?: readonly ChatProviderDescriptor[]
): Record<ChatProvider, ProviderCatalogEntry> & Record<string, ProviderCatalogEntry> {
  return mergeProviderCatalog(descriptors ?? liveProviderDescriptors, PROVIDER_CATALOG);
}

function providerRows(descriptors?: readonly ChatProviderDescriptor[]): DriverChoice[] {
  const catalog = getMergedProviderCatalog(descriptors);
  return Object.keys(catalog).map((id) => {
    const meta = catalog[id];
    return {
      id,
      label: meta.label,
      detail: meta.vendor,
      engine: meta.engineId ?? id,
    };
  });
}

export interface CatalogDeclarationInput {
  provider: ChatProvider;
  selectedModel?: string | null;
  dynamicModels?: ModelOption[];
  dynamicAgents?: WorkModeOption[];
  liveProviders?: readonly ChatProviderDescriptor[];
  orchestratorConfig?: OrchestratorCatalogConfig | null;
}

export interface ModelEffortInput {
  id: string;
  name?: string;
  label?: string;
  supportsEffort?: boolean;
  effortLevels?: (EffortChoice | string)[];
  defaultEffort?: string | null;
}

export function resolveEffortChoicesForModel(
  model: ModelEffortInput | undefined | null,
  provider?: ChatProvider | string | null,
): { choices: DriverChoice[]; defaultEffort: string } | null {
  if (!model || !model.supportsEffort) {
    return null;
  }

  // 1. If the model explicitly provides effortLevels, format and map them
  if (Array.isArray(model.effortLevels) && model.effortLevels.length > 0) {
    if (model.effortLevels.length < 2) {
      return null;
    }

    const choices: DriverChoice[] = model.effortLevels.map((lvl) => {
      if (typeof lvl === 'string') {
        const key = lvl.toLowerCase();
        const label = EFFORT_LABELS[key] || lvl.charAt(0).toUpperCase() + lvl.slice(1);
        const detail = EFFORT_DETAILS[key] || `${lvl} reasoning effort`;
        return { id: lvl, label, detail };
      }
      const key = lvl.id.toLowerCase();
      const label = lvl.label || EFFORT_LABELS[key] || lvl.id.charAt(0).toUpperCase() + lvl.id.slice(1);
      const detail = lvl.detail || EFFORT_DETAILS[key] || `${lvl.id} reasoning effort`;
      return { id: lvl.id, label, detail };
    });

    const defaultEffort =
      model.defaultEffort && choices.some((c) => c.id === model.defaultEffort)
        ? model.defaultEffort
        : choices.find((c) => c.id === 'medium')?.id ||
          choices.find((c) => c.id === 'low')?.id ||
          choices[0]?.id ||
          'medium';

    return { choices, defaultEffort };
  }

  // 2. Infer appropriate tiers for known models/providers that support effort
  const idLower = (model.id || '').toLowerCase();
  const provLower = (provider || '').toLowerCase();
  let tierIds: string[] = ['low', 'medium', 'high'];

  if (idLower.includes('gemini') || idLower.includes('argon')) {
    tierIds = ['minimal', 'low', 'medium', 'high'];
  } else if (idLower.includes('claude') || idLower.includes('thinking') || provLower === 'claude') {
    tierIds = ['low', 'medium', 'high', 'max'];
  } else if (
    provLower === 'codex' ||
    provLower === 'grok' ||
    idLower.includes('o1') ||
    idLower.includes('o3') ||
    idLower.includes('o4') ||
    idLower.includes('gpt-5') ||
    idLower.includes('reasoning')
  ) {
    tierIds = ['low', 'medium', 'high', 'xhigh'];
  } else if (idLower.includes('deepseek') || idLower.includes('r1')) {
    tierIds = ['low', 'medium', 'high', 'max'];
  } else if (provLower === 'pi') {
    tierIds = ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'];
  }

  const choices: DriverChoice[] = tierIds.map((id) => ({
    id,
    label: EFFORT_LABELS[id] || id.charAt(0).toUpperCase() + id.slice(1),
    detail: EFFORT_DETAILS[id] || `${id} reasoning effort`,
  }));

  const defaultEffort = choices.find((c) => c.id === 'medium')?.id || choices[0]?.id || 'medium';
  return { choices, defaultEffort };
}

const PROVIDER_DEFAULT_EFFORT_PROFILES: Partial<
  Record<ChatProvider, { tiers: readonly string[]; defaultEffort: string }>
> = {
  codex: { tiers: ['low', 'medium', 'high', 'xhigh'], defaultEffort: 'medium' },
  pi: { tiers: ['off', 'minimal', 'low', 'medium', 'high', 'xhigh'], defaultEffort: 'medium' },
};

function resolveProviderDefaultEffortChoices(
  provider: ChatProvider,
): { choices: DriverChoice[]; defaultEffort: string } | null {
  const profile = PROVIDER_DEFAULT_EFFORT_PROFILES[provider];
  if (!profile || profile.tiers.length < 2) return null;
  const choices: DriverChoice[] = profile.tiers.map((id) => ({
    id,
    label: EFFORT_LABELS[id] || id.charAt(0).toUpperCase() + id.slice(1),
    detail: EFFORT_DETAILS[id] || `${id} reasoning effort`,
  }));
  return { choices, defaultEffort: profile.defaultEffort };
}

const EFFORT_LEVEL_RANK: Record<string, number> = {
  none: 0,
  off: 0,
  minimal: 1,
  min: 1,
  low: 2,
  medium: 3,
  med: 3,
  high: 4,
  xhigh: 5,
  'x-high': 5,
  'extra-high': 5,
  extra_high: 5,
  'extra high': 5,
  'very-high': 5,
  'very high': 5,
  extra: 5,
  overthinking: 6,
  overthink: 6,
  max: 7,
  maximum: 7,
  ultra: 8,
};

/**
 * Reconciles a candidate effort level against a model's advertised capabilities.
 * Returns `null` when the model does not support reasoning effort, preserves exact
 * supported levels, and clamps out-of-range levels to the nearest advertised tier.
 */
export function reconcileEffortForModel(
  model: ModelEffortInput | undefined | null,
  effort: string | null | undefined
): string | null {
  const resolved = resolveEffortChoicesForModel(model);
  if (!resolved || resolved.choices.length < 2) {
    return null;
  }
  const trimmed = typeof effort === 'string' ? effort.trim() : '';
  if (!trimmed) {
    return null;
  }
  const lower = trimmed.toLowerCase();
  const exact = resolved.choices.find((choice) => choice.id.toLowerCase() === lower);
  if (exact) {
    return exact.id;
  }
  const targetRank = EFFORT_LEVEL_RANK[lower];
  if (targetRank === undefined) {
    return resolved.defaultEffort;
  }
  let best = resolved.choices[0];
  let bestDist = Math.abs((EFFORT_LEVEL_RANK[best.id.toLowerCase()] ?? 3) - targetRank);
  for (let i = 1; i < resolved.choices.length; i += 1) {
    const candidate = resolved.choices[i];
    const dist = Math.abs((EFFORT_LEVEL_RANK[candidate.id.toLowerCase()] ?? 3) - targetRank);
    if (dist < bestDist) {
      best = candidate;
      bestDist = dist;
    }
  }
  return best.id;
}

/**
 * Transitional declaration built from the static provider catalog the app
 * already ships. The composer no longer reads that catalog: it renders this
 * value exactly like a declaration a live session will supply later.
 *
 * `sessionMode` is `oneShot` because the current runtime starts one command per
 * send. A driver that can hold a process open declares `persistent` instead.
 */
function toDriverModelChoice(model: ModelOption): DriverModelChoice {
  return {
    id: model.id,
    label: formatModelDisplayName(model.name || model.id),
    detail: model.description,
    supportsEffort: model.supportsEffort,
    effortLevels: model.effortLevels,
    defaultEffort: model.defaultEffort,
  };
}

function buildRoleChoices(
  allowlist: readonly string[],
  configuredRows: ModelOption[] | undefined,
  sourceModels: ModelOption[]
): DriverModelChoice[] {
  if (configuredRows && configuredRows.length > 0) {
    const ordered = allowlist
      .map((id) => configuredRows.find((m) => m.id.toLowerCase() === id))
      .filter((m): m is ModelOption => Boolean(m));
    if (ordered.length > 0) {
      return ordered.map(toDriverModelChoice);
    }
    return configuredRows.map(toDriverModelChoice);
  }
  const matched = allowlist
    .map((id) => sourceModels.find((m) => m.id.toLowerCase() === id))
    .filter((m): m is ModelOption => Boolean(m));
  if (matched.length > 0) {
    return matched.map(toDriverModelChoice);
  }
  return allowlist.map((id) => {
    const meta = STATIC_AGY_ROLE_META[id];
    return {
      id,
      label: meta?.name ?? formatModelDisplayName(id),
      detail: meta?.detail,
      supportsEffort: true,
      effortLevels: meta?.effortLevels ?? ['low', 'medium', 'high', 'xhigh'],
      defaultEffort: meta?.defaultEffort ?? 'medium',
    };
  });
}

function reconcileRoleSelection(
  candidate: OrchestratorRoleSelection | null | undefined,
  choices: DriverModelChoice[],
  fallback: OrchestratorRoleSelection
): OrchestratorRoleSelection {
  const chosenModel =
    (candidate && choices.find((c) => c.id.toLowerCase() === candidate.modelId.toLowerCase())) ||
    choices.find((c) => c.id.toLowerCase() === fallback.modelId.toLowerCase()) ||
    choices[0];
  if (!chosenModel) {
    return fallback;
  }
  const resolved = resolveEffortChoicesForModel(chosenModel);
  const requestedEffort = candidate?.effort || fallback.effort;
  const reconciledEffort =
    reconcileEffortForModel(chosenModel, requestedEffort) ||
    resolved?.defaultEffort ||
    'medium';
  return {
    modelId: chosenModel.id,
    effort: reconciledEffort,
  };
}

export function buildDriverOrchestratorConfig(
  sourceModels: ModelOption[],
  orchestratorConfig?: OrchestratorCatalogConfig | null
): DriverOrchestratorConfig {
  const planners = buildRoleChoices(
    AGY_ORCHESTRATOR_PLANNERS,
    orchestratorConfig?.planners,
    sourceModels
  );
  const executors = buildRoleChoices(
    AGY_ORCHESTRATOR_EXECUTORS,
    orchestratorConfig?.executors,
    sourceModels
  );
  const defaults: OrchestratorSelection = {
    planner: reconcileRoleSelection(
      orchestratorConfig?.defaults?.planner,
      planners,
      DEFAULT_AGY_ORCHESTRATOR.planner
    ),
    executor: reconcileRoleSelection(
      orchestratorConfig?.defaults?.executor,
      executors,
      DEFAULT_AGY_ORCHESTRATOR.executor
    ),
  };
  const current: OrchestratorSelection = {
    planner: reconcileRoleSelection(
      orchestratorConfig?.current?.planner,
      planners,
      defaults.planner!
    ),
    executor: reconcileRoleSelection(
      orchestratorConfig?.current?.executor,
      executors,
      defaults.executor!
    ),
  };
  return { planners, executors, current, defaults };
}

export function mergeOrchestratorSelection(
  current: OrchestratorSelection | null | undefined,
  patch: OrchestratorSelection | null | undefined
): OrchestratorSelection | null {
  if (patch === null) return null;
  if (!patch) return current ?? null;
  const planner = patch.planner !== undefined ? patch.planner : current?.planner;
  const executor = patch.executor !== undefined ? patch.executor : current?.executor;
  if (!planner && !executor) return null;
  return {
    ...(planner ? { planner } : {}),
    ...(executor ? { executor } : {}),
  };
}

export function resolveEffectiveOrchestratorRole(
  role: 'planner' | 'executor',
  threadOrchestrator: OrchestratorSelection | null | undefined,
  config: DriverOrchestratorConfig | null | undefined
): OrchestratorRoleSelection {
  const choices = role === 'planner' ? config?.planners ?? [] : config?.executors ?? [];
  const defaultSel =
    config?.defaults?.[role] ?? DEFAULT_AGY_ORCHESTRATOR[role];
  const fallbackSel = config?.current?.[role] ?? defaultSel;
  const activeSel = threadOrchestrator?.[role] ?? fallbackSel;
  if (choices.length === 0) {
    return activeSel ?? DEFAULT_AGY_ORCHESTRATOR[role];
  }
  return reconcileRoleSelection(activeSel, choices, fallbackSel ?? DEFAULT_AGY_ORCHESTRATOR[role]);
}

export function declarationFromCatalog({
  provider,
  selectedModel = null,
  dynamicModels = [],
  dynamicAgents = [],
  liveProviders,
  orchestratorConfig = null,
}: CatalogDeclarationInput): DriverDeclaration {
  const catalog = getMergedProviderCatalog(liveProviders);
  const meta = catalog[provider] ?? PROVIDER_CATALOG[provider] ?? PROVIDER_CATALOG.claude;
  const sourceModels = dynamicModels.length > 0 ? dynamicModels : meta.models;
  const liveModels = sourceModels
    .filter((model) => model.id && model.id !== AUTOMATIC_MODEL_ID)
    .map(toDriverModelChoice);
  const models = [
    {
      id: AUTOMATIC_MODEL_ID,
      label: 'Automatic',
      detail: 'The connected program chooses.',
      supportsEffort: false,
    },
    ...liveModels,
  ];

  const selectedOption = liveModels.find((model) => model.id === selectedModel);
  const modelEffortResolved = resolveEffortChoicesForModel(selectedOption, provider);
  const isAutomaticSelection = !selectedModel || selectedModel === AUTOMATIC_MODEL_ID;
  const providerFallbackEffort =
    !selectedOption && isAutomaticSelection && liveModels.length === 0
      ? resolveProviderDefaultEffortChoices(provider)
      : null;
  const effortResolved = modelEffortResolved ?? providerFallbackEffort;
  const supportsEffort = Boolean(effortResolved);
  const orchestrator =
    provider === 'antigravity' && isAntigravityOrchestratorModel(selectedModel)
      ? buildDriverOrchestratorConfig(sourceModels, orchestratorConfig)
      : null;

  const permission = meta.modes.map((mode) => ({
    id: mode,
    label: MODE_LABELS[mode].title,
    detail: MODE_LABELS[mode].detail,
  }));

  const workModeChoices = (dynamicAgents && dynamicAgents.length > 0)
    ? dynamicAgents.map((a) => ({
        id: a.id,
        label: a.label,
        detail: a.detail,
        plan: Boolean(a.plan),
      }))
    : [
        { id: 'build', label: 'Build', detail: 'Works with the permission mode below', plan: false },
        { id: 'plan', label: 'Plan', detail: 'Reads and plans, changes nothing', plan: true },
      ];

  const unavailableReason =
    meta.status === 'too-old' || meta.status === 'missing-binary' || meta.status === 'signed-out'
      ? catalogEmptyMessage(meta.status, meta.label, {
          minVersion: meta.minVersion,
          detectedVersion: meta.detectedVersion,
        })
      : `${meta.label} has not listed its models yet.`;

  return {
    driver: provider,
    provider,
    sessionMode: 'oneShot',
    defaultModel: null,
    defaultEffort: effortResolved ? effortResolved.defaultEffort : null,
    providers: providerRows(liveProviders),
    models,
    effort: effortResolved ? effortResolved.choices : null,
    orchestrator,
    permission,
    workMode: workModeChoices,
    unlistedReasons: {
      ...(liveModels.length === 0
        ? { model: unavailableReason }
        : {}),
      ...(supportsEffort || orchestrator
        ? {}
        : {
            effort: `${
              selectedOption?.label ?? 'Automatic'
            } does not advertise reasoning effort levels.`,
          }),
    },
  };
}
