import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import * as providersIpc from '../ipc/providers';
import type { ProviderDescriptor } from '../ipc/providers';
import {
  canonicalizeProviderId,
  getArgosInferenceProviders,
  getMcpHostEngineKeys,
  getMultiAccountProviders,
  getProviderDescriptor,
  getProviderDescriptors,
  getProvidersByCategory,
  getQuotaProviderIds,
  getSettingsConfigurableProviderIds,
  hydrateProviderRegistry,
  matchesProviderAlias,
  resetProviderRegistryForTests,
} from './providerRegistry';

describe('providerRegistry', () => {
  beforeEach(() => {
    resetProviderRegistryForTests();
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetProviderRegistryForTests();
  });

  it('resolves aliases bidirectionally (claude-code <-> claude, agy <-> antigravity, open-code <-> opencode)', () => {
    expect(canonicalizeProviderId('claude-code')).toBe('claude');
    expect(canonicalizeProviderId('claude')).toBe('claude');
    expect(canonicalizeProviderId('agy')).toBe('antigravity');
    expect(canonicalizeProviderId('open-code')).toBe('opencode');

    expect(matchesProviderAlias('claude-code', 'claude')).toBe(true);
    expect(matchesProviderAlias('agy', 'antigravity')).toBe(true);
    expect(matchesProviderAlias('open-code', 'opencode')).toBe(true);
    expect(matchesProviderAlias('claude-code', 'codex')).toBe(false);
    expect(getProviderDescriptor('claude-code')?.id).toBe('claude');
  });

  it('provides consistent capability selectors for quota, settings, multi-account, argos, and MCP hosts', () => {
    const quotaIds = getQuotaProviderIds();
    const settingsIds = getSettingsConfigurableProviderIds();
    expect(quotaIds).toContain('claude');
    expect(quotaIds).not.toContain('vercel');
    expect(quotaIds).not.toContain('cloudflare');

    expect(settingsIds).toContain('vercel');
    expect(settingsIds).toContain('cloudflare');
    expect(settingsIds).not.toContain('local');

    const multiAccount = getMultiAccountProviders().map((p) => p.id);
    expect(multiAccount).toEqual(['antigravity', 'claude', 'codex', 'opencode', 'grok']);

    const argos = getArgosInferenceProviders().map((p) => p.id);
    expect(argos).toEqual(['opencode', 'vercel', 'cloudflare', 'antigravity', 'grok', 'local']);

    const mcpHosts = getMcpHostEngineKeys();
    expect(mcpHosts).toEqual([
      'claude-code',
      'codex',
      'antigravity',
      'open-code',
      'cursor',
      'gemini',
      'grok',
    ]);
  });

  it('groups providers by category', () => {
    const grouped = getProvidersByCategory(['claude', 'deepseek', 'vercel', 'cloudflare']);
    expect(grouped.cli_agent.map((d) => d.id)).toEqual(['claude']);
    expect(grouped.api_inference.map((d) => d.id)).toEqual(['deepseek', 'vercel']);
    expect(grouped.infra.map((d) => d.id)).toEqual(['cloudflare']);
  });

  it('hydrates from list_provider_descriptors and filters auxiliary descriptors', async () => {
    const customDescriptors: ProviderDescriptor[] = [
      {
        id: 'claude',
        aliases: ['claude-code'],
        displayName: 'Claude Code (Remote)',
        shortLabel: 'Claude',
        vendor: 'Anthropic',
        category: 'cli_agent',
        authModes: ['cli_oauth'],
        credentialKey: 'claude',
        envVars: [],
        logoAsset: '/assets/logos/agent-claude.png',
        mcpEngineKey: 'claude-code',
        isAuxiliary: false,
        capabilities: {
          quota: true,
          multiAccountVault: true,
          argosInference: false,
          mcpHost: true,
        },
      },
      {
        id: 'aux-helper',
        aliases: [],
        displayName: 'Aux Helper',
        shortLabel: 'Aux',
        vendor: 'Internal',
        category: 'infra',
        authModes: ['api_key'],
        credentialKey: 'aux',
        envVars: [],
        logoAsset: '',
        mcpEngineKey: null,
        isAuxiliary: true,
        capabilities: {
          quota: false,
          multiAccountVault: false,
          argosInference: false,
          mcpHost: false,
        },
      },
    ];

    const spy = vi
      .spyOn(providersIpc, 'listProviderDescriptors')
      .mockResolvedValueOnce(customDescriptors);

    const hydrated = await hydrateProviderRegistry(true);
    expect(spy).toHaveBeenCalledTimes(1);
    expect(hydrated).toHaveLength(1);
    expect(getProviderDescriptors()[0]?.displayName).toBe('Claude Code (Remote)');
    expect(getProviderDescriptor('aux-helper')).toBeUndefined();
  });
});
