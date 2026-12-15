import { useEffect, useState } from 'react';
import {
  listProviderDescriptors,
  type ProviderCategory,
  type ProviderDescriptor,
} from '../ipc/providers';
import { resolveLogoAssetForTheme } from '../../components/code/engineCatalog';

export { resolveLogoAssetForTheme };

/**
 * Single fallback descriptor snapshot used only before Tauri IPC hydrates
 * (or in browser/Vitest environments where `list_provider_descriptors` is unavailable).
 * In Tauri desktop runtime, `hydrateProviderRegistry()` replaces this cache with
 * the canonical Rust registry returned by `list_provider_descriptors`.
 */
const FALLBACK_PROVIDER_DESCRIPTORS: readonly ProviderDescriptor[] = [
  {
    id: 'antigravity',
    aliases: ['agy'],
    displayName: 'Antigravity',
    shortLabel: 'Antigravity',
    vendor: 'Google',
    category: 'cli_agent',
    authModes: ['local_rpc', 'cli_oauth', 'api_key'],
    credentialKey: 'gemini',
    envVars: [],
    cliBinary: 'agy',
    cliLoginCmd: 'agy',
    cliInstallCmd: 'irm https://antigravity.google/cli/install.ps1 | iex',
    cliDocUrl: 'https://antigravity.google/docs/cli',
    portalUrl: 'https://aistudio.google.com/app/apikey',
    portalLabel: 'Google AI Studio',
    apiKeyPlaceholder: 'AIzaSy...',
    defaultSourceHint: 'language_server.exe (Local Connect RPC)',
    logoAsset: '/assets/logos/agent-antigravity.png',
    mcpEngineKey: 'antigravity',
    isAuxiliary: false,
    capabilities: {
      quota: true,
      multiAccountVault: true,
      argosInference: true,
      mcpHost: true,
    },
  },
  {
    id: 'qoder',
    aliases: ['qodercli'],
    displayName: 'Qoder',
    shortLabel: 'Qoder',
    vendor: 'Qoder',
    category: 'cli_agent',
    authModes: ['cli_oauth'],
    credentialKey: 'qoder',
    envVars: [],
    cliBinary: 'qodercli',
    cliLoginCmd: 'qodercli',
    cliInstallCmd: null,
    cliDocUrl: 'https://qoder.ai/docs',
    portalUrl: 'https://qoder.ai',
    portalLabel: 'Qoder Platform',
    apiKeyPlaceholder: 'qod_...',
    defaultSourceHint: '~/.qoder/logs/runs/*/qodercli.log',
    logoAsset: '/assets/logos/agent-qoder-onDark.png',
    mcpEngineKey: null,
    isAuxiliary: false,
    capabilities: {
      quota: true,
      multiAccountVault: false,
      argosInference: false,
      mcpHost: false,
    },
  },
  {
    id: 'claude',
    aliases: ['claude-code'],
    displayName: 'Claude Code',
    shortLabel: 'Claude',
    vendor: 'Anthropic',
    category: 'cli_agent',
    authModes: ['cli_oauth', 'api_key'],
    credentialKey: 'claude',
    envVars: ['CLAUDE_CODE_TOKEN', 'ANTHROPIC_OAUTH_TOKEN', 'ANTHROPIC_API_KEY'],
    cliBinary: 'claude',
    cliLoginCmd: 'claude login',
    cliInstallCmd: 'irm https://claude.ai/install.ps1 | iex',
    cliDocUrl: 'https://docs.anthropic.com/en/docs/agents-and-tools/claude-code/overview',
    portalUrl: 'https://console.anthropic.com/settings/keys',
    portalLabel: 'Anthropic Console',
    apiKeyPlaceholder: 'sk-ant-api03-...',
    defaultSourceHint: '~/.claude/.credentials.json',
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
    id: 'codex',
    aliases: ['openai-codex'],
    displayName: 'Codex',
    shortLabel: 'Codex',
    vendor: 'OpenAI',
    category: 'cli_agent',
    authModes: ['cli_oauth', 'api_key'],
    credentialKey: 'codex',
    envVars: ['CODEX_ACCESS_TOKEN', 'CODEX_TOKEN', 'OPENAI_API_KEY'],
    cliBinary: 'codex',
    cliLoginCmd: 'codex login',
    cliInstallCmd: 'irm https://chatgpt.com/codex/install.ps1 | iex',
    cliDocUrl: 'https://platform.openai.com/docs/guides/codex',
    portalUrl: 'https://platform.openai.com/api-keys',
    portalLabel: 'OpenAI Platform',
    apiKeyPlaceholder: 'sk-proj-...',
    defaultSourceHint: '~/.codex/auth.json',
    logoAsset: '/assets/logos/agent-codex-onDark.png',
    mcpEngineKey: 'codex',
    isAuxiliary: false,
    capabilities: {
      quota: true,
      multiAccountVault: true,
      argosInference: false,
      mcpHost: true,
    },
  },
  {
    id: 'opencode',
    aliases: ['open-code'],
    displayName: 'OpenCode',
    shortLabel: 'OpenCode',
    vendor: 'OpenCode',
    category: 'cli_agent',
    authModes: ['cli_oauth', 'api_key'],
    credentialKey: 'opencode',
    envVars: ['OPENCODE_API_KEY'],
    cliBinary: 'opencode',
    cliLoginCmd: 'opencode auth login opencode-go',
    cliInstallCmd: 'npm install -g opencode-ai',
    cliDocUrl: 'https://opencode.ai/docs',
    portalUrl: 'https://opencode.ai/auth',
    portalLabel: 'OpenCode Platform',
    apiKeyPlaceholder: 'opencode_go_...',
    defaultSourceHint: 'OpenCode CLI / OPENCODE_API_KEY',
    logoAsset: '/assets/logos/agent-opencode-onDark.png',
    mcpEngineKey: 'open-code',
    isAuxiliary: false,
    capabilities: {
      quota: true,
      multiAccountVault: true,
      argosInference: true,
      mcpHost: true,
    },
  },
  {
    id: 'grok',
    aliases: ['xai'],
    displayName: 'Grok Build',
    shortLabel: 'Grok',
    vendor: 'xAI',
    category: 'cli_agent',
    authModes: ['cli_oauth', 'api_key'],
    credentialKey: 'grok',
    envVars: ['GROK_API_KEY', 'XAI_API_KEY'],
    cliBinary: 'grok',
    cliLoginCmd: 'grok login',
    cliInstallCmd: 'irm https://x.ai/cli/install.ps1 | iex',
    cliDocUrl: 'https://x.ai/api',
    portalUrl: 'https://console.x.ai/',
    portalLabel: 'xAI Console',
    apiKeyPlaceholder: 'xai-...',
    defaultSourceHint: '~/.grok/auth.json',
    logoAsset: '/assets/logos/agent-grok-onDark.png',
    mcpEngineKey: 'grok',
    isAuxiliary: false,
    capabilities: {
      quota: true,
      multiAccountVault: true,
      argosInference: true,
      mcpHost: true,
    },
  },
  {
    id: 'gemini',
    aliases: ['gemini-cli'],
    displayName: 'Gemini CLI',
    shortLabel: 'Gemini',
    vendor: 'Google',
    category: 'cli_agent',
    authModes: ['cli_oauth', 'api_key'],
    credentialKey: 'gemini',
    envVars: ['GEMINI_API_KEY'],
    cliBinary: 'gemini',
    cliLoginCmd: 'gemini',
    cliInstallCmd: 'npm install -g @google/gemini-cli',
    cliDocUrl: 'https://github.com/google-gemini/gemini-cli',
    portalUrl: 'https://aistudio.google.com/app/apikey',
    portalLabel: 'Google AI Studio',
    apiKeyPlaceholder: 'AIzaSy...',
    defaultSourceHint: '~/.gemini/oauth_creds.json',
    logoAsset: '/assets/logos/agent-gemini-onDark.png',
    mcpEngineKey: 'gemini',
    isAuxiliary: false,
    capabilities: {
      quota: true,
      multiAccountVault: false,
      argosInference: false,
      mcpHost: true,
    },
  },
  {
    id: 'cursor',
    aliases: ['cursor-agent'],
    displayName: 'Cursor',
    shortLabel: 'Cursor',
    vendor: 'Cursor',
    category: 'cli_agent',
    authModes: ['cli_oauth'],
    credentialKey: 'cursor',
    envVars: [],
    cliBinary: 'cursor-agent',
    cliLoginCmd: 'cursor-agent login',
    cliInstallCmd: 'irm https://cursor.com/install?win32=true | iex',
    cliDocUrl: 'https://cursor.com/docs',
    portalUrl: 'https://cursor.com/settings',
    portalLabel: 'Cursor Dashboard',
    apiKeyPlaceholder: 'cur_...',
    defaultSourceHint: '~/.cursor/auth.json',
    logoAsset: '/assets/logos/agent-cursor-onDark.png',
    mcpEngineKey: 'cursor',
    isAuxiliary: false,
    capabilities: {
      quota: true,
      multiAccountVault: false,
      argosInference: false,
      mcpHost: true,
    },
  },
  {
    id: 'droid',
    aliases: ['factory-droid', 'factory'],
    displayName: 'Droid',
    shortLabel: 'Droid',
    vendor: 'Factory',
    category: 'cli_agent',
    authModes: ['cli_oauth'],
    credentialKey: 'droid',
    envVars: [],
    cliBinary: 'droid',
    cliLoginCmd: 'factory login',
    cliInstallCmd: 'irm https://app.factory.ai/cli/windows | iex',
    cliDocUrl: 'https://docs.factory.ai',
    portalUrl: 'https://app.factory.ai',
    portalLabel: 'Factory Droid',
    apiKeyPlaceholder: 'fac_...',
    defaultSourceHint: '~/.factory/',
    logoAsset: '/assets/logos/agent-droid-onDark.png',
    mcpEngineKey: null,
    isAuxiliary: false,
    capabilities: {
      quota: true,
      multiAccountVault: false,
      argosInference: false,
      mcpHost: false,
    },
  },
  {
    id: 'copilot',
    aliases: ['github-copilot'],
    displayName: 'GitHub Copilot',
    shortLabel: 'Copilot',
    vendor: 'GitHub',
    category: 'cli_agent',
    authModes: ['cli_oauth'],
    credentialKey: 'copilot',
    envVars: ['GITHUB_TOKEN', 'GH_TOKEN'],
    cliBinary: 'gh',
    cliLoginCmd: 'gh copilot auth',
    cliInstallCmd:
      'winget install --id GitHub.Copilot --exact --accept-source-agreements --accept-package-agreements',
    cliDocUrl: 'https://docs.github.com/copilot',
    portalUrl: 'https://github.com/settings/copilot',
    portalLabel: 'GitHub Copilot',
    apiKeyPlaceholder: 'ghp_...',
    defaultSourceHint: '~/.copilot/config.json',
    logoAsset: '/assets/logos/agent-copilot-onDark.png',
    mcpEngineKey: null,
    isAuxiliary: false,
    capabilities: {
      quota: true,
      multiAccountVault: false,
      argosInference: false,
      mcpHost: false,
    },
  },
  {
    id: 'deepseek',
    aliases: ['deep-seek'],
    displayName: 'DeepSeek',
    shortLabel: 'DeepSeek',
    vendor: 'DeepSeek',
    category: 'api_inference',
    authModes: ['api_key'],
    credentialKey: 'deepseek',
    envVars: ['DEEPSEEK_API_KEY'],
    cliBinary: null,
    cliLoginCmd: null,
    cliInstallCmd: null,
    cliDocUrl: null,
    portalUrl: 'https://platform.deepseek.com/api_keys',
    portalLabel: 'DeepSeek Platform',
    apiKeyPlaceholder: 'sk-...',
    defaultSourceHint: 'DEEPSEEK_API_KEY',
    logoAsset: '/assets/logos/agent-deepseek.png',
    mcpEngineKey: null,
    isAuxiliary: false,
    capabilities: {
      quota: true,
      multiAccountVault: false,
      argosInference: false,
      mcpHost: false,
    },
  },
  {
    id: 'kimi',
    aliases: ['kimi-code', 'moonshot'],
    displayName: 'Kimi Code',
    shortLabel: 'Kimi',
    vendor: 'Moonshot AI',
    category: 'cli_agent',
    authModes: ['cli_oauth', 'api_key'],
    credentialKey: 'kimi',
    envVars: ['KIMI_API_KEY', 'MOONSHOT_API_KEY'],
    cliBinary: 'kimi',
    cliLoginCmd: 'kimi login',
    cliInstallCmd: 'irm https://code.kimi.com/kimi-code/install.ps1 | iex',
    cliDocUrl: 'https://platform.moonshot.cn/docs',
    portalUrl: 'https://platform.moonshot.cn/console/api-keys',
    portalLabel: 'Moonshot Open Platform',
    apiKeyPlaceholder: 'sk-...',
    defaultSourceHint: '~/.kimi-code/credentials/kimi-code.json',
    logoAsset: '/assets/logos/agent-kimi-onDark.png',
    mcpEngineKey: null,
    isAuxiliary: false,
    capabilities: {
      quota: true,
      multiAccountVault: false,
      argosInference: false,
      mcpHost: false,
    },
  },
  {
    id: 'vercel',
    aliases: ['vercel-ai'],
    displayName: 'Vercel AI',
    shortLabel: 'Vercel',
    vendor: 'Vercel',
    category: 'api_inference',
    authModes: ['api_key'],
    credentialKey: 'vercel',
    envVars: ['VERCEL_API_KEY', 'VERCEL_AI_GATEWAY_TOKEN'],
    cliBinary: null,
    cliLoginCmd: null,
    cliInstallCmd: null,
    cliDocUrl: null,
    portalUrl: 'https://vercel.com/ai-gateway',
    portalLabel: 'Vercel AI Gateway',
    apiKeyPlaceholder: 'vck_...',
    defaultSourceHint: 'VERCEL_API_KEY',
    logoAsset: '/assets/logos/plugin-vercel-onDark.png',
    mcpEngineKey: null,
    isAuxiliary: false,
    capabilities: {
      quota: false,
      multiAccountVault: false,
      argosInference: true,
      mcpHost: false,
    },
  },
  {
    id: 'cloudflare',
    aliases: ['cloudflare-ai'],
    displayName: 'Cloudflare AI',
    shortLabel: 'Cloudflare',
    vendor: 'Cloudflare',
    category: 'infra',
    authModes: ['api_key'],
    credentialKey: 'cloudflare',
    envVars: ['CLOUDFLARE_API_TOKEN', 'CLOUDFLARE_AUTH_TOKEN'],
    cliBinary: null,
    cliLoginCmd: null,
    cliInstallCmd: null,
    cliDocUrl: null,
    portalUrl: 'https://dash.cloudflare.com/profile/api-tokens',
    portalLabel: 'Cloudflare Dashboard',
    apiKeyPlaceholder: 'cf_...',
    defaultSourceHint: 'CLOUDFLARE_API_TOKEN',
    logoAsset: '/assets/logos/plugin-cloudflare-onDark.png',
    mcpEngineKey: null,
    isAuxiliary: false,
    capabilities: {
      quota: false,
      multiAccountVault: false,
      argosInference: true,
      mcpHost: false,
    },
  },
  {
    id: 'elevenlabs',
    aliases: ['xi'],
    displayName: 'ElevenLabs',
    shortLabel: 'ElevenLabs',
    vendor: 'ElevenLabs',
    category: 'speech_media',
    authModes: ['api_key'],
    credentialKey: 'elevenlabs',
    envVars: ['ELEVENLABS_API_KEY', 'XI_API_KEY'],
    cliBinary: null,
    cliLoginCmd: null,
    cliInstallCmd: null,
    cliDocUrl: null,
    portalUrl: 'https://elevenlabs.io/app/settings/api-keys',
    portalLabel: 'ElevenLabs',
    apiKeyPlaceholder: 'sk_...',
    defaultSourceHint: 'ELEVENLABS_API_KEY',
    logoAsset: '',
    mcpEngineKey: null,
    isAuxiliary: false,
    capabilities: {
      quota: false,
      multiAccountVault: false,
      argosInference: false,
      mcpHost: false,
    },
  },
  {
    id: 'local',
    aliases: ['local-zero-ms'],
    displayName: 'Local (0ms)',
    shortLabel: 'Local',
    vendor: 'Kite Code',
    category: 'api_inference',
    authModes: ['local_rpc'],
    credentialKey: 'local',
    envVars: [],
    cliBinary: null,
    cliLoginCmd: null,
    cliInstallCmd: null,
    cliDocUrl: null,
    portalUrl: null,
    portalLabel: null,
    apiKeyPlaceholder: null,
    defaultSourceHint: null,
    logoAsset: '',
    mcpEngineKey: null,
    isAuxiliary: false,
    capabilities: {
      quota: false,
      multiAccountVault: false,
      argosInference: true,
      mcpHost: false,
    },
  },
];

let cachedDescriptors: ProviderDescriptor[] = [...FALLBACK_PROVIDER_DESCRIPTORS];
let hasHydratedFromBackend = false;
let hydrationInFlight: Promise<ProviderDescriptor[]> | null = null;
const listeners = new Set<() => void>();

function notifyListeners(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function subscribeProviderRegistry(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export async function hydrateProviderRegistry(force = false): Promise<ProviderDescriptor[]> {
  if (hasHydratedFromBackend && !force) {
    return cachedDescriptors;
  }
  if (hydrationInFlight && !force) {
    return hydrationInFlight;
  }

  const run = (async () => {
    const remote = await listProviderDescriptors();
    if (Array.isArray(remote) && remote.length > 0) {
      cachedDescriptors = remote.filter((d) => !d.isAuxiliary);
      hasHydratedFromBackend = true;
      notifyListeners();
    }
    return cachedDescriptors;
  })().finally(() => {
    if (hydrationInFlight === run) {
      hydrationInFlight = null;
    }
  });

  hydrationInFlight = run;
  return run;
}

export function resetProviderRegistryForTests(custom?: ProviderDescriptor[]): void {
  cachedDescriptors = custom ? [...custom] : [...FALLBACK_PROVIDER_DESCRIPTORS];
  hasHydratedFromBackend = false;
  hydrationInFlight = null;
  notifyListeners();
}

export function getProviderDescriptors(): ProviderDescriptor[] {
  return cachedDescriptors;
}

export function getProviderDescriptor(idOrAlias: string): ProviderDescriptor | undefined {
  const needle = (idOrAlias || '').trim().toLowerCase();
  if (!needle) return undefined;
  return cachedDescriptors.find(
    (d) =>
      d.id.toLowerCase() === needle ||
      d.aliases.some((alias) => alias.toLowerCase() === needle) ||
      (d.mcpEngineKey ? d.mcpEngineKey.toLowerCase() === needle : false),
  );
}

export function canonicalizeProviderId(idOrAlias: string): string {
  const found = getProviderDescriptor(idOrAlias);
  return found ? found.id : (idOrAlias || '').trim().toLowerCase();
}

export function matchesProviderAlias(candidate: string, providerId: string): boolean {
  if (!candidate || !providerId) return false;
  const canonCandidate = canonicalizeProviderId(candidate);
  const canonProvider = canonicalizeProviderId(providerId);
  return canonCandidate === canonProvider;
}

export function getProviderDisplayName(idOrAlias: string): string {
  return getProviderDescriptor(idOrAlias)?.displayName ?? idOrAlias;
}

export function getProviderShortLabel(idOrAlias: string): string {
  return getProviderDescriptor(idOrAlias)?.shortLabel ?? idOrAlias;
}

export function getProviderLogoAsset(
  idOrAlias: string,
  mode: 'dark' | 'light' = 'dark',
): string | undefined {
  const asset = getProviderDescriptor(idOrAlias)?.logoAsset;
  return asset ? resolveLogoAssetForTheme(asset, mode) : undefined;
}

export function getQuotaProviderIds(): string[] {
  return cachedDescriptors.filter((d) => d.capabilities.quota).map((d) => d.id);
}

export function getSettingsConfigurableProviderIds(): string[] {
  return cachedDescriptors
    .filter(
      (d) =>
        !d.isAuxiliary &&
        d.id !== 'local' &&
        (d.capabilities.quota || (d.authModes.includes('api_key') && Boolean(d.logoAsset))),
    )
    .map((d) => d.id);
}

export function getMultiAccountProviders(): { id: string; label: string }[] {
  return cachedDescriptors
    .filter((d) => d.capabilities.multiAccountVault)
    .map((d) => ({ id: d.id, label: d.displayName }));
}

const ARGOS_INFERENCE_ORDER = ['opencode', 'vercel', 'cloudflare', 'antigravity', 'grok', 'local'];

export function getArgosInferenceProviders(): ProviderDescriptor[] {
  const matching = cachedDescriptors.filter((d) => d.capabilities.argosInference);
  return [...matching].sort((a, b) => {
    const ai = ARGOS_INFERENCE_ORDER.indexOf(a.id);
    const bi = ARGOS_INFERENCE_ORDER.indexOf(b.id);
    if (ai === -1 && bi === -1) return a.displayName.localeCompare(b.displayName);
    if (ai === -1) return 1;
    if (bi === -1) return -1;
    return ai - bi;
  });
}

const MCP_HOST_ORDER = ['claude-code', 'codex', 'antigravity', 'open-code', 'cursor', 'gemini', 'grok'];

export function getMcpHostEngineKeys(): string[] {
  const keys = cachedDescriptors
    .filter((d) => d.capabilities.mcpHost)
    .map((d) => d.mcpEngineKey || d.id);
  return [...keys].sort((a, b) => {
    const ai = MCP_HOST_ORDER.indexOf(a);
    const bi = MCP_HOST_ORDER.indexOf(b);
    if (ai === -1 && bi === -1) return a.localeCompare(b);
    if (ai === -1) return 1;
    if (bi === -1) return -1;
    return ai - bi;
  });
}

export function getProvidersByCategory(
  ids?: readonly string[],
): Record<ProviderCategory, ProviderDescriptor[]> {
  const grouped: Record<ProviderCategory, ProviderDescriptor[]> = {
    cli_agent: [],
    api_inference: [],
    speech_media: [],
    infra: [],
  };
  const source = ids
    ? ids
        .map((id) => getProviderDescriptor(id))
        .filter((d): d is ProviderDescriptor => Boolean(d))
    : cachedDescriptors.filter((d) => !d.isAuxiliary);

  for (const descriptor of source) {
    grouped[descriptor.category].push(descriptor);
  }
  return grouped;
}

export function useProviderRegistry(): {
  descriptors: ProviderDescriptor[];
  hydrated: boolean;
  refresh: () => Promise<void>;
} {
  const [descriptors, setDescriptors] = useState<ProviderDescriptor[]>(() => cachedDescriptors);
  const [hydrated, setHydrated] = useState<boolean>(() => hasHydratedFromBackend);

  useEffect(() => {
    const unsubscribe = subscribeProviderRegistry(() => {
      setDescriptors([...cachedDescriptors]);
      setHydrated(hasHydratedFromBackend);
    });
    void hydrateProviderRegistry();
    return unsubscribe;
  }, []);

  const refresh = async () => {
    await hydrateProviderRegistry(true);
  };

  return { descriptors, hydrated, refresh };
}
