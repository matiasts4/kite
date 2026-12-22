/**
 * Shared mission-title derivation and functional role display labels for subagents
 * and swarm workers.
 *
 * Keeps internal execution role slugs (`hunter`, `sentinel`, `tracker`, `scout`, etc.)
 * intact for permissions, model-tier routing, and Pack avatars while presenting clear
 * task-oriented titles and functional secondary badges across every UI surface.
 */

const MAX_DERIVED_TITLE_CHARS = 48;
const MAX_EXPLICIT_TITLE_CHARS = 72;

const BUILTIN_ROLE_SLUG_LABELS: Record<string, string> = {
  tracker: 'Explorer',
  explore: 'Explorer',
  mapper: 'Explorer',
  researcher: 'Researcher',
  research: 'Researcher',
  architect: 'Architect',
  designer: 'Architect',
  planner: 'Architect',
  analyst: 'Analyst',
  forensics: 'Analyst',
  triage: 'Analyst',
  hunter: 'Implementer',
  implementer: 'Implementer',
  coder: 'Implementer',
  frontend: 'Frontend',
  backend: 'Backend',
  debugger: 'Debugger',
  fixer: 'Debugger',
  bugfix: 'Debugger',
  refactorer: 'Refactorer',
  refactor: 'Refactorer',
  tester: 'Tester',
  'qa-tests': 'Tester',
  'test-writer': 'Tester',
  docs: 'Docs',
  documentation: 'Docs',
  sentinel: 'Reviewer',
  reviewer: 'Reviewer',
  review: 'Reviewer',
  auditor: 'Reviewer',
  audit: 'Reviewer',
  security: 'Security',
  sec: 'Security',
  appsec: 'Security',
  perf: 'Performance',
  performance: 'Performance',
  optimizer: 'Performance',
  scout: 'UI QA',
  'browser-qa': 'UI QA',
  'ui-qa': 'UI QA',
  browser: 'Browser QA',
  android: 'Android QA',
  watcher: 'Monitor',
  monitor: 'Monitor',
  narrator: 'Monitor',
  observer: 'Monitor',
};

const GENERIC_NON_MISSION_ROLES = new Set([
  'subagent',
  'worker',
  'agent',
  'general',
  'default',
  'auto',
  'readonly',
  'read-only',
  'read_only',
  'antigravity',
  'agy',
  'claude',
  'claude-code',
  'codex',
  'cursor',
  'cursor-agent',
  'gemini',
  'grok',
  'opencode',
  'open-code',
]);

const TASK_LEAD_PREFIXES = [
  'objective:',
  'mission:',
  'goal:',
  'task:',
  'slice:',
  'brief:',
  'target:',
  'focus:',
  'please ',
  'por favor ',
  'could you please ',
  'would you please ',
  'can you please ',
  'could you ',
  'would you ',
  'can you ',
  'i need you to ',
  'i want you to ',
  'necesito que ',
  'quiero que ',
  'ayudame a ',
  'ayúdame a ',
  'vamos a ',
  "let's ",
];

function truncateWordBoundary(raw: string, maxChars: number): string {
  const trimmed = raw.trim().replace(/[.,;:\-]+$/, '').trim();
  if (trimmed.length <= maxChars) return trimmed;
  const budget = Math.max(1, maxChars - 1);
  const slice = trimmed.slice(0, budget);
  const lastSpace = slice.lastIndexOf(' ');
  const cut = lastSpace >= 12 ? slice.slice(0, lastSpace) : slice;
  return `${cut.replace(/[.,;:\-(\[]+$/, '').trimEnd()}…`;
}

export function sanitizeMissionTitle(raw?: string | null): string | null {
  const collapsed = (raw ?? '').replace(/\s+/g, ' ').trim().replace(/^["'`]+|["'`]+$/g, '').trim();
  if (!collapsed) return null;
  return truncateWordBoundary(collapsed, MAX_EXPLICIT_TITLE_CHARS);
}

/**
 * Returns the clean functional label for a built-in role profile slug
 * (e.g. `tracker` -> `"Explorer"`, `hunter` -> `"Implementer"`, `sentinel` -> `"Reviewer"`),
 * or `null` for generic placeholders, provider names, or free-form titles.
 */
export function formatFunctionalRoleLabel(role?: string | null): string | null {
  const trimmed = (role ?? '').trim();
  if (!trimmed) return null;
  const lower = trimmed.toLowerCase();
  if (GENERIC_NON_MISSION_ROLES.has(lower)) return null;
  return BUILTIN_ROLE_SLUG_LABELS[lower] ?? null;
}

/**
 * True when `role` is empty, a generic placeholder/provider name, or a built-in role
 * profile slug rather than a task-specific human mission title.
 */
export function isBuiltinOrGenericRole(role?: string | null): boolean {
  const trimmed = (role ?? '').trim();
  if (!trimmed) return true;
  const lower = trimmed.toLowerCase();
  if (GENERIC_NON_MISSION_ROLES.has(lower)) return true;
  if (lower.startsWith('subagent (') || lower.endsWith(' subagent')) return true;
  return Object.prototype.hasOwnProperty.call(BUILTIN_ROLE_SLUG_LABELS, lower);
}

function isBoilerplateLine(line: string): boolean {
  const lower = line.toLowerCase();
  return (
    lower.startsWith('[subagent role:') ||
    lower.startsWith('you are a ') ||
    lower.startsWith("you are kite's ") ||
    lower.startsWith('command:') ||
    lower.startsWith('description:')
  );
}

function stripMarkdownDecorations(raw: string): string {
  let s = raw.trim();
  for (let i = 0; i < 4; i += 1) {
    const before = s;
    s = s.replace(/^[#\-\*>•\s]+/, '').replace(/^\d{1,3}[.)]\s+/, '');
    if (s === before) break;
  }
  return s.replace(/\*\*|__|`/g, '').replace(/\s+/g, ' ').trim();
}

function stripLeadPrefixes(raw: string): string {
  let current = raw.trim();
  for (let i = 0; i < 3; i += 1) {
    const lower = current.toLowerCase();
    let matched = false;
    for (const prefix of TASK_LEAD_PREFIXES) {
      if (lower.startsWith(prefix) && current.length > prefix.length) {
        current = current.slice(prefix.length).trimStart();
        matched = true;
        break;
      }
    }
    if (!matched) break;
  }
  return current;
}

function firstClause(raw: string): string {
  for (let i = 8; i < raw.length; i += 1) {
    const ch = raw[i]!;
    const nextIsSpace = i + 1 < raw.length && /\s/.test(raw[i + 1]!);
    if ((ch === '.' || ch === '?' || ch === '!' || ch === ';') && nextIsSpace) {
      return raw.slice(0, i);
    }
    if ((ch === '—' || ch === '–' || ch === '|') && i > 10) {
      return raw.slice(0, i).trimEnd();
    }
    if (ch === ':' && i >= 12 && nextIsSpace) {
      const prefix = raw.slice(0, i);
      const wordCount = prefix.trim().split(/\s+/).length;
      if (wordCount >= 2 && wordCount <= 6) {
        return prefix;
      }
    }
  }
  return raw;
}

/**
 * Deterministically derives a concise mission title from a raw task prompt without
 * any network or model calls.
 */
export function deriveMissionTitleFromPrompt(prompt?: string | null): string | null {
  if (!prompt) return null;
  let inFence = false;
  let candidate: string | null = null;
  for (const rawLine of prompt.split(/\r?\n/)) {
    const trimmed = rawLine.trim();
    if (trimmed.startsWith('```')) {
      inFence = !inFence;
      continue;
    }
    if (inFence || !trimmed || trimmed === '---' || trimmed === '***') continue;
    if (isBoilerplateLine(trimmed)) continue;
    const cleaned = stripLeadPrefixes(stripMarkdownDecorations(trimmed));
    if (cleaned.replace(/[^a-zA-Z0-9\u00C0-\u024F]/g, '').length >= 3) {
      candidate = cleaned;
      break;
    }
  }
  if (!candidate) return null;
  const clause = firstClause(candidate).trim();
  if (clause.replace(/[^a-zA-Z0-9\u00C0-\u024F]/g, '').length < 3) return null;
  const clipped = truncateWordBoundary(clause, MAX_DERIVED_TITLE_CHARS);
  if (!clipped) return null;
  return clipped.charAt(0).toUpperCase() + clipped.slice(1);
}

export interface SubagentTitleResolutionInput {
  title?: string | null;
  role?: string | null;
  swarmMemberName?: string | null;
  typeName?: string | null;
  provider?: string | null;
  prompt?: string | null;
  fallbackActivity?: string | null;
}

/**
 * Resolves the primary display title for a subagent across every UI surface:
 * 1. Explicit `title`
 * 2. Free-form non-slug `role` (preserves human-authored custom roles like "API Auditor")
 * 3. Deterministic mission title derived from `prompt` (or `fallbackActivity`)
 * 4. `@swarmMemberName`
 * 5. Functional role label for built-in slug (`hunter` -> `Implementer`)
 * 6. Non-provider `typeName`
 * 7. Localized fallback label (`"Subagent"` / `"Subagente"`)
 */
export function resolveSubagentPrimaryTitle(
  input: SubagentTitleResolutionInput,
  fallbackLabel = 'Subagent',
): string {
  const explicitTitle = sanitizeMissionTitle(input.title);
  if (explicitTitle && !isBuiltinOrGenericRole(explicitTitle)) {
    return explicitTitle;
  }

  const rawRole = (input.role ?? '').trim();
  if (rawRole && !isBuiltinOrGenericRole(rawRole)) {
    return rawRole;
  }

  const derivedFromPrompt = deriveMissionTitleFromPrompt(input.prompt);
  if (derivedFromPrompt) {
    return derivedFromPrompt;
  }

  const derivedFromActivity = deriveMissionTitleFromPrompt(input.fallbackActivity);
  if (derivedFromActivity) {
    return derivedFromActivity;
  }

  const swarmMember = (input.swarmMemberName ?? '').trim();
  if (swarmMember) {
    return `@${swarmMember}`;
  }

  const functionalRole = formatFunctionalRoleLabel(rawRole);
  if (functionalRole) {
    return functionalRole;
  }

  const rawTypeName = (input.typeName ?? '').trim();
  const providerLower = (input.provider ?? '').trim().toLowerCase();
  if (
    rawTypeName &&
    rawTypeName.toLowerCase() !== providerLower &&
    !GENERIC_NON_MISSION_ROLES.has(rawTypeName.toLowerCase())
  ) {
    return (
      formatFunctionalRoleLabel(rawTypeName) ??
      rawTypeName.charAt(0).toUpperCase() + rawTypeName.slice(1)
    );
  }

  if (explicitTitle) {
    return formatFunctionalRoleLabel(explicitTitle) ?? explicitTitle;
  }

  return fallbackLabel;
}

/**
 * Resolves the secondary functional role badge shown alongside a mission title,
 * suppressing duplicates whenever the chip matches the primary heading or provider.
 */
export function resolveSubagentRoleChip(
  role?: string | null,
  primaryTitle?: string | null,
  typeName?: string | null,
  provider?: string | null,
): string | null {
  const primaryLower = (primaryTitle ?? '').trim().toLowerCase();
  const providerLower = (provider ?? '').trim().toLowerCase();

  const fromRole = formatFunctionalRoleLabel(role);
  if (fromRole && fromRole.toLowerCase() !== primaryLower) {
    return fromRole;
  }

  const rawType = (typeName ?? '').trim();
  if (!rawType) return null;
  const typeLower = rawType.toLowerCase();
  if (typeLower === providerLower || GENERIC_NON_MISSION_ROLES.has(typeLower)) {
    return null;
  }
  const fromType = formatFunctionalRoleLabel(rawType) ?? rawType;
  if (fromType.toLowerCase() === primaryLower) {
    return null;
  }
  return fromType;
}
