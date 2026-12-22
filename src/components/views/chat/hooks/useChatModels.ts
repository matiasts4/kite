import { useState, useCallback, useEffect, useRef } from 'react';
import { invokeCommand } from '../../../../lib/ipc';
import {
  ChatProvider,
  ModelOption,
  OrchestratorCatalogConfig,
  PROVIDER_CATALOG,
} from '../types';
import type { CatalogEmptyKind } from '../catalogEmptyState';

export type CatalogAvailability = CatalogEmptyKind | 'ready';

type ProviderModelsResponse = {
  models: ModelOption[];
  cached?: boolean;
  stale?: boolean;
  catalogState?: CatalogEmptyKind | 'ready';
  orchestratorConfig?: OrchestratorCatalogConfig | null;
};

function dynamicProviders(): ChatProvider[] {
  return (Object.keys(PROVIDER_CATALOG) as ChatProvider[]).filter(
    (provider) => PROVIDER_CATALOG[provider].isDynamic
  );
}

/** A good list older than this is revalidated (forced native fetch) when the picker ensures it. */
export const MODEL_REVALIDATE_AFTER_MS = 30_000;

export function useChatModels(activeProvider?: ChatProvider) {
  const [dynamicModelsMap, setDynamicModelsMap] = useState<Record<string, ModelOption[]>>({});
  const [catalogStateMap, setCatalogStateMap] = useState<Record<string, CatalogAvailability>>({});
  const [orchestratorConfig, setOrchestratorConfig] = useState<OrchestratorCatalogConfig | null>(null);
  const [isRefreshingModels, setIsRefreshingModels] = useState<boolean>(false);
  // A good list is kept in memory and revalidated by `ensureDynamicModels`
  // once it is older than MODEL_REVALIDATE_AFTER_MS (the picker ensures on
  // open), so models released mid-session show up. An empty or failed fetch
  // stays retryable so selecting that provider later can pick up a catalog
  // that was not ready at mount (Grok's CLI list is often empty until the
  // account cache is read).
  const requestedProvidersRef = useRef<Set<string>>(new Set());
  const fetchedAtRef = useRef<Map<string, number>>(new Map());
  const revalidatedStaleRef = useRef<Set<string>>(new Set());
  const inFlightRef = useRef<Map<string, Promise<void>>>(new Map());

  const fetchDynamicModels = useCallback((provider: ChatProvider, forceRefresh = false) => {
    const inFlight = inFlightRef.current.get(provider);
    if (inFlight) return inFlight;
    if (!forceRefresh && requestedProvidersRef.current.has(provider)) return Promise.resolve();
    // With a good list on screen, a refetch is a silent revalidation: no
    // loading flash, and an empty or failed answer keeps the list and state.
    const revalidating = requestedProvidersRef.current.has(provider);
    if (!revalidating) {
      setCatalogStateMap((prev) => ({ ...prev, [provider]: 'loading' }));
    }
    let shouldRevalidateStale = false;
    const run = (async () => {
      try {
        const res = await invokeCommand<ProviderModelsResponse>('list_chat_provider_models', {
          provider,
          forceRefresh,
        });
        const models = res && Array.isArray(res.models) ? res.models : [];
        if (provider === 'antigravity' && res?.orchestratorConfig) {
          setOrchestratorConfig(res.orchestratorConfig);
        }
        if (models.length > 0) {
          requestedProvidersRef.current.add(provider);
          if (res?.stale) {
            fetchedAtRef.current.set(provider, 0);
            if (!forceRefresh && !revalidatedStaleRef.current.has(provider)) {
              revalidatedStaleRef.current.add(provider);
              shouldRevalidateStale = true;
            }
          } else {
            fetchedAtRef.current.set(provider, Date.now());
            revalidatedStaleRef.current.delete(provider);
          }
          setDynamicModelsMap((prev) => ({ ...prev, [provider]: models }));
          setCatalogStateMap((prev) => ({ ...prev, [provider]: 'ready' }));
          return;
        }
        // An empty response keeps the static catalog and any previously fetched list usable.
        if (revalidating) return;
        const remote = res?.catalogState;
        const nextState: CatalogAvailability =
          remote === 'missing-binary' || remote === 'too-old' || remote === 'signed-out'
            ? remote
            : 'empty';
        setCatalogStateMap((prev) => ({ ...prev, [provider]: nextState }));
      } catch {
        if (revalidating) return;
        setCatalogStateMap((prev) => ({
          ...prev,
          [provider]: prev[provider] === 'loading' ? 'empty' : prev[provider],
        }));
      } finally {
        inFlightRef.current.delete(provider);
        if (shouldRevalidateStale) {
          void fetchDynamicModels(provider, true);
        }
      }
    })();
    inFlightRef.current.set(provider, run);
    return run;
  }, []);

  // Fetch the active dynamic provider immediately and stagger non-active providers
  // so opening Thread does not burst every provider CLI probe on initial paint.
  // When no activeProvider is specified (e.g. headless callers), fetch all immediately.
  useEffect(() => {
    const providers = dynamicProviders();
    if (!activeProvider) {
      for (const provider of providers) {
        void fetchDynamicModels(provider);
      }
      return;
    }
    if (providers.includes(activeProvider)) {
      void fetchDynamicModels(activeProvider);
    }
    const timer = window.setTimeout(() => {
      for (const provider of providers) {
        if (provider !== activeProvider) {
          void fetchDynamicModels(provider);
        }
      }
    }, 350);
    return () => window.clearTimeout(timer);
  }, [activeProvider, fetchDynamicModels]);

  const ensureDynamicModels = useCallback(
    (provider: ChatProvider) => {
      const fetchedAt = fetchedAtRef.current.get(provider);
      const stale =
        fetchedAt !== undefined && Date.now() - fetchedAt >= MODEL_REVALIDATE_AFTER_MS;
      void fetchDynamicModels(provider, stale);
    },
    [fetchDynamicModels]
  );

  const refreshModels = useCallback(async (provider: ChatProvider) => {
    setIsRefreshingModels(true);
    try {
      await fetchDynamicModels(provider, true);
    } finally {
      setIsRefreshingModels(false);
    }
  }, [fetchDynamicModels]);

  return {
    dynamicModelsMap,
    catalogStateMap,
    orchestratorConfig,
    isRefreshingModels,
    fetchDynamicModels,
    ensureDynamicModels,
    refreshModels,
  };
}
