/** Compaction capability resolved across native providers, advertised slash commands, and deterministic fallback. */
export interface CompactionCapability {
  supported: boolean;
  mode: 'native' | 'deterministic';
  command: '/compact' | '/compress' | null;
  supportsInstructions: boolean;
  source: 'native' | 'advertised' | 'deterministic' | 'none';
}

const NATIVE_COMPACT_COMMANDS: Record<string, '/compact' | '/compress'> = {
  codex: '/compact',
  claude: '/compact',
  omp: '/compact',
  pi: '/compact',
  hermes: '/compress',
  opencode: '/compact',
};

/**
 * Providers that support native `/compact` only as a bare command without extra
 * instructions (passing instructions would be forwarded as a normal turn).
 */
const BARE_ONLY_NATIVE_COMPACT_PROVIDERS = new Set(['antigravity']);

function findAdvertisedCompactCommand(
  availableCommands?: ReadonlyArray<{ name?: string | null }> | null
): '/compact' | '/compress' | null {
  if (!availableCommands || availableCommands.length === 0) return null;
  for (const cmd of availableCommands) {
    const raw = (cmd?.name ?? '').trim().toLowerCase();
    const normalized = raw.startsWith('/') ? raw : `/${raw}`;
    if (normalized === '/compact' || normalized === '/compress') {
      return normalized;
    }
  }
  return null;
}

/** Resolves whether a provider uses native compaction (with or without instructions) or Kite's deterministic compactor. */
export function resolveCompactionCapability(
  provider: string,
  availableCommands?: ReadonlyArray<{ name?: string | null }> | null
): CompactionCapability {
  const key = (provider ?? '').trim().toLowerCase();
  if (BARE_ONLY_NATIVE_COMPACT_PROVIDERS.has(key)) {
    return {
      supported: true,
      mode: 'native',
      command: '/compact',
      supportsInstructions: false,
      source: 'native',
    };
  }
  const native = NATIVE_COMPACT_COMMANDS[key];
  if (native) {
    return {
      supported: true,
      mode: 'native',
      command: native,
      supportsInstructions: true,
      source: 'native',
    };
  }
  const advertised = findAdvertisedCompactCommand(availableCommands);
  if (advertised) {
    return {
      supported: true,
      mode: 'native',
      command: advertised,
      supportsInstructions: true,
      source: 'advertised',
    };
  }
  return {
    supported: true,
    mode: 'deterministic',
    command: '/compact',
    supportsInstructions: true,
    source: 'deterministic',
  };
}

/** Literal compaction slash command for the provider (`/compress` for hermes, `/compact` for others). */
export function compactSendText(
  provider: string,
  availableCommands?: ReadonlyArray<{ name?: string | null }> | null
): '/compact' | '/compress' | null {
  return resolveCompactionCapability(provider, availableCommands).command;
}
