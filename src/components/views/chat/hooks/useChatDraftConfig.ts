import type { AgentProfile } from '../../../../types';
import {
  isChatProvider,
  type ChatMode,
  type ChatProvider,
  type OrchestratorSelection,
} from '../types';
import { mergeOrchestratorSelection } from '../driverDeclaration';
import {
  getSavedSelectedModel,
  saveSelectedModel,
  getSavedSelectedProvider,
  saveSelectedProvider,
  getSavedSelectedAgent,
  getSavedSelectedEffort,
  saveSelectedAgent,
  saveSelectedEffort,
  getSavedOrchestratorSelection,
  saveOrchestratorSelection,
} from '../modelPersistence';

/** Configuration chosen for the Agent surface before the first thread exists. */
export interface ChatDraftConfig {
  provider: ChatProvider;
  mode: ChatMode;
  model: string | null;
  effort: string | null;
  orchestrator?: OrchestratorSelection | null;
  agent?: string | null;
  plan?: boolean;
  workspaceId?: string | null;
}

export interface ChatConfigPatch {
  provider?: ChatProvider;
  mode?: ChatMode;
  model?: string | null;
  effort?: string | null;
  orchestrator?: OrchestratorSelection | null;
  agent?: string | null;
  plan?: boolean;
  workspaceId?: string | null;
}

/** Arguments that create a thread from the draft instead of the agent engine. */
export type DraftThreadRequest = {
  agentId?: string;
  provider: ChatProvider;
  mode: ChatMode;
  model: string | null;
  effort: string | null;
  orchestrator?: OrchestratorSelection | null;
  agent?: string | null;
  plan?: boolean;
  workspaceId?: string | null;
};

export interface CreateDraftConfigOptions {
  defaultMode?: ChatMode | string | null;
  defaultPlan?: boolean | string | null;
  defaultEffort?: string | null;
  defaultProviderOptions?: Array<{
    id?: string;
    value?: unknown;
    provider?: string;
    effort?: string | null;
    [key: string]: unknown;
  }> | null;
  defaultModel?: string | null;
  agentProfile?: Partial<AgentProfile> | null;
  workspaceId?: string | null;
}

function readEffortFromDefaultProviderOptions(options: unknown): string | null {
  if (!Array.isArray(options)) return null;
  for (const entry of options) {
    if (entry && typeof entry === 'object') {
      const rec = entry as Record<string, unknown>;
      if (typeof rec.id === 'string' && rec.id.trim().toLowerCase() === 'effort' && typeof rec.value === 'string') {
        const val = rec.value.trim();
        if (val) return val;
      }
    }
  }
  for (const entry of options) {
    if (entry && typeof entry === 'object') {
      const rec = entry as Record<string, unknown>;
      if (typeof rec.effort === 'string') {
        const val = rec.effort.trim();
        if (val) return val;
      }
    }
  }
  return null;
}

/**
 * A draft opens on the agent's provider with full access and the
 * agent's configured default model; without one it checks localStorage or starts on Automatic.
 */
export function createDraftConfig(
  defaultProvider: ChatProvider,
  defaultModel: string | null = null,
  defaultAgent: string | null = null,
  options?: CreateDraftConfigOptions | Partial<AgentProfile> | null
): ChatDraftConfig {
  const savedProvider = getSavedSelectedProvider();
  const provider: ChatProvider = isChatProvider(savedProvider)
    ? savedProvider
    : defaultProvider;

  const candidateModel =
    defaultModel !== null
      ? defaultModel
      : (options?.defaultModel ?? (options as any)?.agentProfile?.defaultModel ?? null);
  const savedModel = candidateModel !== null ? candidateModel : getSavedSelectedModel(provider);
  const savedAgent = defaultAgent !== null ? defaultAgent : getSavedSelectedAgent(provider);

  const rawMode = options?.defaultMode ?? (options as any)?.agentProfile?.defaultMode;
  const rawPlan = options?.defaultPlan ?? (options as any)?.agentProfile?.defaultPlan;

  let mode: ChatMode = 'fullAccess';
  if (rawMode === 'fullAccess' || rawMode === 'readOnly' || rawMode === 'acceptEdits') {
    mode = rawMode;
  } else if (rawPlan === true || rawPlan === 'true') {
    mode = 'readOnly';
  }

  let plan: boolean | undefined = undefined;
  if (rawPlan !== undefined && rawPlan !== null) {
    plan = rawPlan === true || rawPlan === 'true';
  } else if (rawMode === 'readOnly') {
    plan = true;
  }

  const explicitEffort =
    options?.defaultEffort ??
    (options as any)?.agentProfile?.defaultEffort ??
    readEffortFromDefaultProviderOptions(options?.defaultProviderOptions) ??
    readEffortFromDefaultProviderOptions((options as any)?.agentProfile?.defaultProviderOptions) ??
    null;

  const savedEffort = explicitEffort !== null ? explicitEffort : getSavedSelectedEffort(provider, savedModel);
  const savedOrchestrator = provider === 'antigravity' ? getSavedOrchestratorSelection() : null;
  const savedWorkspaceId =
    options && 'workspaceId' in options ? options.workspaceId : undefined;

  return {
    provider,
    mode,
    model: savedModel,
    effort: savedEffort,
    ...(savedOrchestrator ? { orchestrator: savedOrchestrator } : {}),
    ...(savedAgent !== null && savedAgent !== undefined ? { agent: savedAgent } : {}),
    ...(plan !== undefined ? { plan } : {}),
    ...(savedWorkspaceId !== undefined ? { workspaceId: savedWorkspaceId } : {}),
  };
}

/**
 * Applies a composer patch to the draft. A provider change without an explicit
 * model restores that provider's saved model if previously chosen, or Automatic;
 * an explicit model, including null, wins.
 */
export function applyDraftPatch(
  current: ChatDraftConfig,
  patch: ChatConfigPatch
): ChatDraftConfig {
  const provider = patch.provider ?? current.provider;
  const providerChanged = provider !== current.provider;

  if (patch.provider) {
    saveSelectedProvider(provider);
  }

  let model: string | null;
  if (patch.model !== undefined) {
    model = patch.model;
    saveSelectedModel(provider, model);
  } else if (providerChanged) {
    model = getSavedSelectedModel(provider);
  } else {
    model = current.model;
  }

  let agent: string | null | undefined;
  if (patch.agent !== undefined) {
    agent = patch.agent;
    saveSelectedAgent(provider, agent);
  } else if (providerChanged) {
    agent = getSavedSelectedAgent(provider);
  } else {
    agent = current.agent;
  }

  let mode = patch.mode ?? current.mode;
  let plan: boolean | undefined = current.plan;
  if (patch.plan !== undefined) {
    plan = patch.plan;
  } else if (current.plan !== undefined) {
    if (patch.mode === 'readOnly') {
      plan = true;
    } else if (patch.mode === 'acceptEdits' || patch.mode === 'fullAccess') {
      plan = false;
    }
  }

  const nextOrchestrator = (() => {
    if (patch.orchestrator !== undefined) {
      const merged = mergeOrchestratorSelection(current.orchestrator, patch.orchestrator);
      saveOrchestratorSelection(merged);
      return merged;
    }
    if (providerChanged) {
      return provider === 'antigravity' ? getSavedOrchestratorSelection() : null;
    }
    return current.orchestrator ?? null;
  })();

  const workspaceId = patch.workspaceId !== undefined ? patch.workspaceId : current.workspaceId;

  return {
    provider,
    mode,
    model,
    effort: (() => {
      if (patch.effort !== undefined) {
        const nextEffort = patch.effort;
        saveSelectedEffort(provider, model, nextEffort);
        return nextEffort;
      }
      if (providerChanged || patch.model !== undefined) {
        return getSavedSelectedEffort(provider, model) ?? current.effort;
      }
      return current.effort;
    })(),
    ...(nextOrchestrator ? { orchestrator: nextOrchestrator } : {}),
    ...(agent !== null && agent !== undefined ? { agent } : {}),
    ...(plan !== undefined ? { plan } : {}),
    ...(workspaceId !== undefined ? { workspaceId } : {}),
  };
}

/** Builds create-thread arguments from the draft, never from the agent engine. */
export function draftThreadRequest(
  draft: ChatDraftConfig,
  agentId?: string | null
): DraftThreadRequest {
  return {
    ...(agentId ? { agentId } : {}),
    provider: draft.provider,
    mode: draft.mode,
    model: draft.model,
    effort: draft.effort,
    ...(draft.orchestrator ? { orchestrator: draft.orchestrator } : {}),
    ...(draft.agent ? { agent: draft.agent } : {}),
    ...(draft.plan !== undefined ? { plan: draft.plan } : {}),
    ...(draft.workspaceId !== undefined ? { workspaceId: draft.workspaceId } : {}),
  };
}
