import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { renderHook, waitFor, act } from '@testing-library/react';
import { invokeCommand } from '../../../../lib/ipc';
import { MODEL_REVALIDATE_AFTER_MS, useChatModels } from './useChatModels';
import { PROVIDER_CATALOG, type ChatProvider, type ModelOption } from '../types';

vi.mock('../../../../lib/ipc', () => ({
  invokeCommand: vi.fn(),
}));

type ModelsResponse = { models: ModelOption[]; cached?: boolean };

const dynamicProviders = Object.keys(PROVIDER_CATALOG) as ChatProvider[];

function liveModels(provider: ChatProvider): ModelOption[] {
  return [{ id: `${provider}-live`, name: `${provider} live`, description: 'Reported by the provider CLI' }];
}

function respondFrom(handler: (provider: ChatProvider) => ModelsResponse) {
  vi.mocked(invokeCommand).mockImplementation((async (
    _command: string,
    args: Record<string, unknown>
  ) => handler(args.provider as ChatProvider)) as unknown as typeof invokeCommand);
}

function invocationsFor(provider: ChatProvider) {
  return vi
    .mocked(invokeCommand)
    .mock.calls.filter(([, args]) => (args as { provider?: string }).provider === provider);
}

describe('useChatModels', () => {
  beforeEach(() => {
    vi.useRealTimers();
    vi.mocked(invokeCommand).mockReset();
    respondFrom((provider) => ({ models: liveModels(provider) }));
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('prefetches every dynamic provider exactly once when the chat session mounts', async () => {
    renderHook(() => useChatModels());

    await waitFor(() => expect(vi.mocked(invokeCommand)).toHaveBeenCalledTimes(dynamicProviders.length));

    for (const provider of dynamicProviders) {
      expect(invocationsFor(provider)).toHaveLength(1);
      expect(invocationsFor(provider)[0][0]).toBe('list_chat_provider_models');
      expect((invocationsFor(provider)[0][1] as { forceRefresh?: boolean }).forceRefresh).toBe(false);
    }
  });

  it('does not invoke a provider again for a non-forced request in the same session', async () => {
    const { result } = renderHook(() => useChatModels());
    const provider = dynamicProviders[0];

    await waitFor(() => expect(invocationsFor(provider)).toHaveLength(1));

    await act(async () => {
      await result.current.fetchDynamicModels(provider, false);
      await result.current.fetchDynamicModels(provider);
    });

    expect(invocationsFor(provider)).toHaveLength(1);
  });

  it('invokes again on a forced refresh and replaces the cached list', async () => {
    const { result } = renderHook(() => useChatModels());
    const provider = dynamicProviders[0];
    const fresh: ModelOption[] = [{ id: `${provider}-fresh`, name: 'Freshly released model' }];

    await waitFor(() => expect(invocationsFor(provider)).toHaveLength(1));

    respondFrom(() => ({ models: fresh }));

    await act(async () => {
      await result.current.fetchDynamicModels(provider, true);
    });

    expect(invocationsFor(provider)).toHaveLength(2);
    expect((invocationsFor(provider)[1][1] as { forceRefresh?: boolean }).forceRefresh).toBe(true);
    expect(result.current.dynamicModelsMap[provider]).toEqual(fresh);
  });

  it('still forces a refresh through refreshModels for existing callers', async () => {
    const { result } = renderHook(() => useChatModels());
    const provider = dynamicProviders[0];

    await waitFor(() => expect(invocationsFor(provider)).toHaveLength(1));

    await act(async () => {
      await result.current.refreshModels(provider);
    });

    expect(invocationsFor(provider)).toHaveLength(2);
    expect((invocationsFor(provider)[1][1] as { forceRefresh?: boolean }).forceRefresh).toBe(true);
    expect(result.current.isRefreshingModels).toBe(false);
  });

  it('retries a provider whose first fetch was empty when asked again', async () => {
    respondFrom(() => ({ models: [] }));
    const { result } = renderHook(() => useChatModels());
    const provider = dynamicProviders[0];

    await waitFor(() =>
      expect(vi.mocked(invokeCommand)).toHaveBeenCalledTimes(dynamicProviders.length)
    );
    expect(result.current.dynamicModelsMap[provider]).toBeUndefined();

    respondFrom((next) => ({ models: liveModels(next) }));
    await act(async () => {
      await result.current.fetchDynamicModels(provider, false);
    });

    expect(invocationsFor(provider)).toHaveLength(2);
    expect(result.current.dynamicModelsMap[provider]).toEqual(liveModels(provider));
  });

  it('does not invent a model list when a fetch fails, and never clears a good list with an empty refresh', async () => {
    const provider = dynamicProviders[0];
    vi.mocked(invokeCommand).mockRejectedValue(new Error('provider CLI unavailable'));

    const { result } = renderHook(() => useChatModels());

    await waitFor(() => expect(invocationsFor(provider)).toHaveLength(1));
    expect(result.current.dynamicModelsMap[provider]).toBeUndefined();

    respondFrom(() => ({ models: liveModels(provider) }));
    await act(async () => {
      await result.current.fetchDynamicModels(provider, true);
    });

    const good = result.current.dynamicModelsMap[provider];
    expect(good).toEqual(liveModels(provider));

    respondFrom(() => ({ models: [] }));
    await act(async () => {
      await result.current.fetchDynamicModels(provider, true);
    });

    expect(result.current.dynamicModelsMap[provider]).toEqual(good);
  });

  it('revalidates with a forced fetch when ensured after the revalidation window', async () => {
    const nowSpy = vi.spyOn(Date, 'now');
    let now = 1_000_000;
    nowSpy.mockImplementation(() => now);
    try {
      const { result } = renderHook(() => useChatModels());
      const provider = dynamicProviders[0];
      await waitFor(() => expect(result.current.dynamicModelsMap[provider]).toBeDefined());

      await act(async () => {
        result.current.ensureDynamicModels(provider);
      });
      expect(invocationsFor(provider)).toHaveLength(1);

      const fresh: ModelOption[] = [{ id: 'gemini-helium', name: 'Gemini Helium' }];
      respondFrom(() => ({ models: fresh }));
      now += MODEL_REVALIDATE_AFTER_MS;
      await act(async () => {
        result.current.ensureDynamicModels(provider);
      });

      await waitFor(() => expect(result.current.dynamicModelsMap[provider]).toEqual(fresh));
      expect(invocationsFor(provider)).toHaveLength(2);
      expect((invocationsFor(provider)[1][1] as { forceRefresh?: boolean }).forceRefresh).toBe(true);
    } finally {
      nowSpy.mockRestore();
    }
  });

  it('keeps a good list ready during and after an empty revalidation', async () => {
    const { result } = renderHook(() => useChatModels());
    const provider = dynamicProviders[0];
    await waitFor(() => expect(result.current.catalogStateMap[provider]).toBe('ready'));
    const good = result.current.dynamicModelsMap[provider];

    let release: (value: ModelsResponse) => void = () => {};
    vi.mocked(invokeCommand).mockImplementation(
      (() => new Promise<ModelsResponse>((resolve) => { release = resolve; })) as unknown as typeof invokeCommand
    );
    let pending: Promise<void> = Promise.resolve();
    act(() => {
      pending = result.current.fetchDynamicModels(provider, true);
    });
    expect(result.current.catalogStateMap[provider]).toBe('ready');

    await act(async () => {
      release({ models: [] });
      await pending;
    });
    expect(result.current.catalogStateMap[provider]).toBe('ready');
    expect(result.current.dynamicModelsMap[provider]).toEqual(good);
  });

  it('shares one in-flight call between concurrent forced refreshes', async () => {
    const { result } = renderHook(() => useChatModels());
    const provider = dynamicProviders[0];
    await waitFor(() => expect(invocationsFor(provider)).toHaveLength(1));

    await act(async () => {
      await Promise.all([
        result.current.fetchDynamicModels(provider, true),
        result.current.refreshModels(provider),
      ]);
    });

    expect(invocationsFor(provider)).toHaveLength(2);
  });

  it('serves stale disk models immediately and silently revalidates once in the background', async () => {
    const provider = dynamicProviders[0];
    const staleModels: ModelOption[] = [{ id: 'gemini-helium', name: 'Gemini Helium' }];
    const freshModels: ModelOption[] = [
      { id: 'gemini-helium', name: 'Gemini Helium' },
      { id: 'gemini-quantum', name: 'Gemini Quantum' },
    ];
    let forceCalls = 0;
    vi.mocked(invokeCommand).mockImplementation((async (
      _command: string,
      args: Record<string, unknown>
    ) => {
      if ((args.provider as ChatProvider) === provider && args.forceRefresh === true) {
        forceCalls += 1;
        return { models: freshModels, cached: false };
      }
      if ((args.provider as ChatProvider) === provider) {
        return { models: staleModels, cached: true, stale: true };
      }
      return { models: liveModels(args.provider as ChatProvider) };
    }) as unknown as typeof invokeCommand);

    const { result } = renderHook(() => useChatModels(provider));

    await waitFor(() => expect(result.current.dynamicModelsMap[provider]).toEqual(freshModels));
    expect(result.current.catalogStateMap[provider]).toBe('ready');
    expect(forceCalls).toBe(1);
    expect(invocationsFor(provider)).toHaveLength(2);
    expect((invocationsFor(provider)[0][1] as { forceRefresh?: boolean }).forceRefresh).toBe(false);
    expect((invocationsFor(provider)[1][1] as { forceRefresh?: boolean }).forceRefresh).toBe(true);
  });

  it('fetches the active dynamic provider immediately and staggers non-active providers', async () => {
    vi.useFakeTimers();
    renderHook(() => useChatModels('claude'));

    expect(invocationsFor('claude')).toHaveLength(1);
    expect(vi.mocked(invokeCommand)).toHaveBeenCalledTimes(1);

    await act(async () => {
      await vi.advanceTimersByTimeAsync(350);
    });

    expect(vi.mocked(invokeCommand)).toHaveBeenCalledTimes(dynamicProviders.length);
  });
});
