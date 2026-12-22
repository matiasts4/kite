/**
 * Pure presentation resolver for subagent, swarm, and autonomous-agent identity.
 *
 * Enforces strict visual separation:
 * - Individual subagents (`scope: 'subagent'`) default to normalized provider logos
 *   (`BrandLogo` engine keys) with semantic Lucide role-icon fallback and crisp status rings.
 *   Character Packs are never rendered for individual subagents unless BOTH `debugSurface`
 *   and `debugOptInPack` are explicitly enabled.
 * - Swarms (`scope: 'swarm'`) and opt-in Autonomous Agents (`scope: 'autonomous-agent'`)
 *   preserve the user's selected Character Pack (`mode: 'pack'`).
 */

export type SubagentVisualScope = 'subagent' | 'swarm' | 'autonomous-agent';

export type SubagentVisualMode = 'provider' | 'pack' | 'role';

export type SubagentCanonicalStatus =
  | 'running'
  | 'waiting_approval'
  | 'waiting_input'
  | 'completed'
  | 'failed'
  | 'stopped';

export type SubagentRoleFallbackKind =
  | 'browser'
  | 'explore'
  | 'review'
  | 'architect'
  | 'debug'
  | 'code'
  | 'orchestrator'
  | 'bot';

export type SubagentLucideIconName =
  | 'Globe'
  | 'Search'
  | 'ShieldCheck'
  | 'Compass'
  | 'Bug'
  | 'Code2'
  | 'Waypoints'
  | 'Bot';

export interface SubagentStatusTokenDescriptor {
  status: SubagentCanonicalStatus;
  label: string;
  /** Semantic CSS custom property controlling the avatar status ring color. */
  ringColorToken: string;
  /** Semantic CSS custom property controlling the corner indicator dot. */
  dotColorToken: string;
  /** Ring presentation treatment for CSS styling without arbitrary inline values. */
  ringStyle: 'pulse' | 'solid' | 'subtle' | 'dashed' | 'none';
  showCornerDot: boolean;
  cornerDotPulse: boolean;
  isAttention: boolean;
  isActive: boolean;
  ariaLive: 'polite' | 'off';
  classNameModifier: string;
}

export interface ResolveSubagentRoleInput {
  typeName?: string | null;
  role?: string | null;
  id?: string | null;
  name?: string | null;
}

export interface ResolvedSubagentRoleFallback {
  kind: SubagentRoleFallbackKind;
  lucideIconName: SubagentLucideIconName;
}

export interface ResolveSubagentVisualModeInput extends ResolveSubagentRoleInput {
  /** Visual surface scope; defaults to `'subagent'` unless `isSwarmMember` promotes it. */
  scope?: SubagentVisualScope | null;
  provider?: string | null;
  model?: string | null;
  status?: string | null;
  hasPendingApproval?: boolean;
  hasPendingUserInput?: boolean;
  isSwarmMember?: boolean;
  /** Must BOTH be true to allow a Character Pack on an individual subagent debug surface. */
  debugSurface?: boolean;
  debugOptInPack?: boolean;
}

export interface ResolvedSubagentPresentation {
  scope: SubagentVisualScope;
  mode: SubagentVisualMode;
  renderPack: boolean;
  preserveCharacterPack: boolean;
  brandEngine: string | null;
  roleKind: SubagentRoleFallbackKind;
  lucideIconName: SubagentLucideIconName;
  statusDescriptor: SubagentStatusTokenDescriptor;
  reason:
    | 'swarm-pack'
    | 'autonomous-agent-pack'
    | 'debug-opt-in-pack'
    | 'provider-logo'
    | 'role-fallback';
}

const UNKNOWN_ENGINE_SENTINELS = new Set([
  '',
  'unknown',
  'inherit',
  'default',
  'auto',
  'none',
  'custom',
  'subagent',
  'n/a',
]);

/** Canonical engine aliases aligned with `BrandLogo` and `ENGINE_METADATA`. */
const PROVIDER_ALIAS_MAP: Readonly<Record<string, string>> = {
  claude: 'claude-code',
  'claude-code': 'claude-code',
  anthropic: 'claude-code',
  codex: 'codex',
  openai: 'codex',
  chatgpt: 'codex',
  cursor: 'cursor',
  'cursor-agent': 'cursor',
  gemini: 'gemini',
  'gemini-cli': 'gemini',
  google: 'gemini',
  copilot: 'github-copilot',
  github: 'github-copilot',
  'github-copilot': 'github-copilot',
  droid: 'droid',
  factory: 'droid',
  opencode: 'open-code',
  'open-code': 'open-code',
  opencode2: 'opencode2',
  'open-code-2': 'opencode2',
  'opencode-2': 'opencode2',
  'opencode-acp': 'opencode2',
  deepseek: 'deep-seek',
  'deep-seek': 'deep-seek',
  grok: 'grok',
  xai: 'grok',
  kimi: 'kimi',
  'kimi-code': 'kimi',
  moonshot: 'kimi',
  kiro: 'kiro',
  'kiro-cli': 'kiro',
  cline: 'cline',
  goose: 'goose',
  qwen: 'qwen-code',
  'qwen-code': 'qwen-code',
  hermes: 'hermes',
  'hermes-agent': 'hermes',
  aug: 'aug',
  auggie: 'aug',
  augment: 'aug',
  devin: 'devin',
  omp: 'omp',
  'oh-my-pi': 'omp',
  kilo: 'kilo',
  kilocode: 'kilo',
  'kilo-code': 'kilo',
  mimo: 'mimo-code',
  mimocode: 'mimo-code',
  'mimo-code': 'mimo-code',
  codebuddy: 'codebuddy',
  'code-buddy': 'codebuddy',
  pi: 'pi',
  'pi-cli': 'pi',
  'pi-coding-agent': 'pi',
  qoder: 'qoder',
  qodercli: 'qoder',
  amp: 'amp',
  antigravity: 'antigravity',
  agy: 'antigravity',
  gentle: 'gentle-shell',
  gentleshell: 'gentle-shell',
  'gentle-shell': 'gentle-shell',
  'gentle-pi': 'gentle-shell',
  aider: 'aider',
  muse: 'muse',
  vercel: 'vercel',
  cloudflare: 'cloudflare',
  local: 'local',
  terminal: 'terminal',
};

const MODEL_PREFIX_MATCHERS: ReadonlyArray<{ pattern: RegExp; engine: string }> = [
  { pattern: /^(?:anthropic\/)?(?:claude|opus|sonnet|haiku)\b/, engine: 'claude-code' },
  { pattern: /^(?:openai\/)?(?:gpt-|o1(?:$|[-.])|o3(?:$|[-.])|o4(?:$|[-.])|codex\b|chatgpt\b)/, engine: 'codex' },
  { pattern: /^(?:google\/)?(?:gemini|palm)\b/, engine: 'gemini' },
  { pattern: /^(?:xai\/)?grok\b/, engine: 'grok' },
  { pattern: /^(?:deepseek\/)?deepseek\b/, engine: 'deep-seek' },
  { pattern: /^(?:alibaba\/)?qwen\b/, engine: 'qwen-code' },
  { pattern: /^(?:moonshot\/)?(?:kimi|moonshot)\b/, engine: 'kimi' },
  { pattern: /^(?:github\/)?copilot\b/, engine: 'github-copilot' },
  { pattern: /^(?:antigravity|agy)(?:$|[-_./\s])/, engine: 'antigravity' },
  { pattern: /^cursor(?:$|[-_./\s])/, engine: 'cursor' },
  { pattern: /^(?:xiaomi\/)?mimo\b/, engine: 'mimo-code' },
  { pattern: /^devin(?:$|[-_./\s])/, engine: 'devin' },
  { pattern: /^cline(?:$|[-_./\s])/, engine: 'cline' },
  { pattern: /^kiro(?:$|[-_./\s])/, engine: 'kiro' },
  { pattern: /^goose(?:$|[-_./\s])/, engine: 'goose' },
  { pattern: /^aider(?:$|[-_./\s])/, engine: 'aider' },
];

const ROLE_MATCHERS: ReadonlyArray<{
  kind: SubagentRoleFallbackKind;
  lucideIconName: SubagentLucideIconName;
  keywords: readonly string[];
}> = [
  {
    kind: 'browser',
    lucideIconName: 'Globe',
    keywords: ['browser', 'web', 'playwright', 'cdp', 'chrome', 'dom'],
  },
  {
    kind: 'explore',
    lucideIconName: 'Search',
    keywords: ['explore', 'research', 'scout', 'search', 'finder', 'lookup', 'discover'],
  },
  {
    kind: 'review',
    lucideIconName: 'ShieldCheck',
    keywords: ['review', 'audit', 'verify', 'verifier', 'judge', 'security', 'qa', 'guard', 'aegis'],
  },
  {
    kind: 'architect',
    lucideIconName: 'Compass',
    keywords: ['architect', 'plan', 'planner', 'design', 'spec', 'schema', 'orion'],
  },
  {
    kind: 'debug',
    lucideIconName: 'Bug',
    keywords: ['debug', 'debugger', 'trace', 'fix', 'root-cause', 'sherlock', 'diagnos'],
  },
  {
    kind: 'code',
    lucideIconName: 'Code2',
    keywords: ['code', 'coder', 'implement', 'backend', 'frontend', 'systems', 'build', 'nova', 'atlas'],
  },
  {
    kind: 'orchestrator',
    lucideIconName: 'Waypoints',
    keywords: ['swarm', 'coordinator', 'orchestrat', 'lead', 'release', 'hermes', 'dispatch'],
  },
];

const STATUS_DESCRIPTORS: Readonly<Record<SubagentCanonicalStatus, SubagentStatusTokenDescriptor>> = {
  running: {
    status: 'running',
    label: 'Running',
    ringColorToken: '--accent',
    dotColorToken: '--status-running',
    ringStyle: 'pulse',
    showCornerDot: true,
    cornerDotPulse: true,
    isAttention: false,
    isActive: true,
    ariaLive: 'off',
    classNameModifier: 'subagent-ring--running',
  },
  waiting_approval: {
    status: 'waiting_approval',
    label: 'Needs approval',
    ringColorToken: '--warning',
    dotColorToken: '--warning',
    ringStyle: 'pulse',
    showCornerDot: true,
    cornerDotPulse: true,
    isAttention: true,
    isActive: true,
    ariaLive: 'polite',
    classNameModifier: 'subagent-ring--waiting-approval',
  },
  waiting_input: {
    status: 'waiting_input',
    label: 'Needs input',
    ringColorToken: '--warning',
    dotColorToken: '--warning',
    ringStyle: 'solid',
    showCornerDot: true,
    cornerDotPulse: true,
    isAttention: true,
    isActive: true,
    ariaLive: 'polite',
    classNameModifier: 'subagent-ring--waiting-input',
  },
  completed: {
    status: 'completed',
    label: 'Done',
    ringColorToken: '--status-running',
    dotColorToken: '--status-running',
    ringStyle: 'subtle',
    showCornerDot: false,
    cornerDotPulse: false,
    isAttention: false,
    isActive: false,
    ariaLive: 'off',
    classNameModifier: 'subagent-ring--completed',
  },
  failed: {
    status: 'failed',
    label: 'Failed',
    ringColorToken: '--danger-ink',
    dotColorToken: '--danger-ink',
    ringStyle: 'solid',
    showCornerDot: true,
    cornerDotPulse: false,
    isAttention: true,
    isActive: false,
    ariaLive: 'polite',
    classNameModifier: 'subagent-ring--failed',
  },
  stopped: {
    status: 'stopped',
    label: 'Stopped',
    ringColorToken: '--text-tertiary',
    dotColorToken: '--text-tertiary',
    ringStyle: 'dashed',
    showCornerDot: false,
    cornerDotPulse: false,
    isAttention: false,
    isActive: false,
    ariaLive: 'off',
    classNameModifier: 'subagent-ring--stopped',
  },
};

/**
 * Normalizes a provider or model string into a canonical `BrandLogo` engine key.
 * Returns `null` when neither matches a known engine so callers fall back to a Lucide role icon.
 */
export function normalizeProviderEngine(
  provider?: string | null,
  model?: string | null,
): string | null {
  const rawProvider = (provider ?? '').trim().toLowerCase();
  if (rawProvider && !UNKNOWN_ENGINE_SENTINELS.has(rawProvider)) {
    const direct = PROVIDER_ALIAS_MAP[rawProvider];
    if (direct) return direct;
    const providerPrefix = MODEL_PREFIX_MATCHERS.find((m) => m.pattern.test(rawProvider));
    if (providerPrefix) return providerPrefix.engine;
  }

  const rawModel = (model ?? '').trim().toLowerCase();
  if (rawModel && !UNKNOWN_ENGINE_SENTINELS.has(rawModel)) {
    const directModel = PROVIDER_ALIAS_MAP[rawModel];
    if (directModel) return directModel;
    const modelMatch = MODEL_PREFIX_MATCHERS.find((m) => m.pattern.test(rawModel));
    if (modelMatch) return modelMatch.engine;
  }

  return null;
}

/** Classifies a subagent into a semantic role category and Lucide fallback icon name. */
export function resolveSemanticRoleFallback(
  input: ResolveSubagentRoleInput,
): ResolvedSubagentRoleFallback {
  const haystack = [input.typeName, input.role, input.id, input.name]
    .filter((value): value is string => typeof value === 'string' && value.trim().length > 0)
    .join(' ')
    .toLowerCase();

  if (!haystack) {
    return { kind: 'bot', lucideIconName: 'Bot' };
  }
  for (const matcher of ROLE_MATCHERS) {
    if (matcher.keywords.some((keyword) => haystack.includes(keyword))) {
      return { kind: matcher.kind, lucideIconName: matcher.lucideIconName };
    }
  }
  return { kind: 'bot', lucideIconName: 'Bot' };
}

/**
 * Maps raw run/thread statuses (plus pending approval/input flags) into the 6 canonical
 * identity ring states. Empty status defaults to `'running'` to match live subagent rows.
 */
export function normalizeCanonicalSubagentStatus(
  status?: string | null,
  options: { hasPendingApproval?: boolean; hasPendingUserInput?: boolean } = {},
): SubagentCanonicalStatus {
  if (options.hasPendingApproval) return 'waiting_approval';
  if (options.hasPendingUserInput) return 'waiting_input';

  const normalized = (status ?? '').trim().toLowerCase();
  if (!normalized) return 'running';

  switch (normalized) {
    case 'waiting_approval':
    case 'waitingapproval':
    case 'pendingapproval':
    case 'pending_approval':
    case 'approval':
    case 'awaiting_approval':
    case 'awaitingapproval':
      return 'waiting_approval';
    case 'waiting_input':
    case 'waitinginput':
    case 'needsinput':
    case 'needs_input':
    case 'input':
    case 'awaiting_input':
    case 'awaitinginput':
    case 'waiting':
    case 'blocked':
    case 'stalled':
      return 'waiting_input';
    case 'cancelled':
    case 'canceled':
    case 'killed':
    case 'stopped':
    case 'aborted':
    case 'retired':
    case 'terminated':
      return 'stopped';
    case 'failed':
    case 'error':
    case 'errored':
    case 'timeout':
    case 'timed_out':
    case 'crashed':
      return 'failed';
    case 'completed':
    case 'complete':
    case 'done':
    case 'succeeded':
    case 'success':
    case 'finished':
    case 'ok':
    case 'idle':
    case 'settled':
      return 'completed';
    case 'running':
    case 'queued':
    case 'pending':
    case 'inprogress':
    case 'in_progress':
    case 'started':
    case 'working':
    case 'active':
      return 'running';
    default:
      return 'running';
  }
}

/** Returns the semantic CSS-token ring and corner-dot descriptor for a raw or canonical status. */
export function resolveStatusRingDescriptor(
  status?: string | null,
  options: { hasPendingApproval?: boolean; hasPendingUserInput?: boolean } = {},
): SubagentStatusTokenDescriptor {
  const canonical = normalizeCanonicalSubagentStatus(status, options);
  return { ...STATUS_DESCRIPTORS[canonical] };
}

/**
 * Resolves whether a surface should render a Provider Logo, a semantic Lucide Role Icon,
 * or a preserved Character Pack.
 */
export function resolveSubagentVisualMode(
  input: ResolveSubagentVisualModeInput,
): ResolvedSubagentPresentation {
  const scope: SubagentVisualScope =
    input.scope === 'swarm' || input.scope === 'autonomous-agent' || input.scope === 'subagent'
      ? input.scope
      : input.isSwarmMember
        ? 'swarm'
        : 'subagent';

  const brandEngine = normalizeProviderEngine(input.provider, input.model);
  const roleFallback = resolveSemanticRoleFallback({
    typeName: input.typeName,
    role: input.role,
    id: input.id,
    name: input.name,
  });
  const statusDescriptor = resolveStatusRingDescriptor(input.status, {
    hasPendingApproval: input.hasPendingApproval,
    hasPendingUserInput: input.hasPendingUserInput,
  });

  if (scope === 'swarm') {
    return {
      scope,
      mode: 'pack',
      renderPack: true,
      preserveCharacterPack: true,
      brandEngine,
      roleKind: roleFallback.kind,
      lucideIconName: roleFallback.lucideIconName,
      statusDescriptor,
      reason: 'swarm-pack',
    };
  }

  if (scope === 'autonomous-agent') {
    return {
      scope,
      mode: 'pack',
      renderPack: true,
      preserveCharacterPack: true,
      brandEngine,
      roleKind: roleFallback.kind,
      lucideIconName: roleFallback.lucideIconName,
      statusDescriptor,
      reason: 'autonomous-agent-pack',
    };
  }

  if (input.debugSurface === true && input.debugOptInPack === true) {
    return {
      scope,
      mode: 'pack',
      renderPack: true,
      preserveCharacterPack: false,
      brandEngine,
      roleKind: roleFallback.kind,
      lucideIconName: roleFallback.lucideIconName,
      statusDescriptor,
      reason: 'debug-opt-in-pack',
    };
  }

  if (brandEngine !== null) {
    return {
      scope,
      mode: 'provider',
      renderPack: false,
      preserveCharacterPack: false,
      brandEngine,
      roleKind: roleFallback.kind,
      lucideIconName: roleFallback.lucideIconName,
      statusDescriptor,
      reason: 'provider-logo',
    };
  }

  return {
    scope,
    mode: 'role',
    renderPack: false,
    preserveCharacterPack: false,
    brandEngine: null,
    roleKind: roleFallback.kind,
    lucideIconName: roleFallback.lucideIconName,
    statusDescriptor,
    reason: 'role-fallback',
  };
}
