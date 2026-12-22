// Kite Code — Domain ASR Vocabulary Hints Builder
// Extracts deduplicated, secret-free technical terms from TurnContext to bias
// speech recognition toward project names, branches, agents, and Kite domain vocabulary.

import type { TurnContext } from '../contract';

export const MAX_ASR_HINTS = 32;
export const MAX_ASR_HINTS_CHARS = 420;

const CORE_KITE_ASR_TERMS = ['Argos', 'RightDock', 'Worktree', 'ODD', 'Subagent', 'Kite', 'Thread', 'Swarm'] as const;

const DRIVE_PATH_RE = /^[a-zA-Z]:[\\/]|^\\\\|^\/(?:Users|home|tmp|var|etc|opt)\//i;
const WINDOWS_PATH_FRAGMENT_RE = /[a-zA-Z]:[\\/]/;
const SECRET_TOKEN_RE =
  /^(?:sk-|xai-|xi-|ghp_|gho_|glpat-|AIza|AKIA|xox[baprs]-|eyJ[A-Za-z0-9_-]{12,})|(?:api[_-]?key|secret|token|password|bearer)=/i;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const LONG_HEX_OR_HASH_RE = /^[0-9a-f]{16,}$/i;

const STOP_WORDS = new Set([
  'el', 'la', 'los', 'las', 'un', 'una', 'unos', 'unas', 'de', 'del', 'al', 'en',
  'con', 'por', 'para', 'sin', 'sobre', 'entre', 'como', 'que',
  'the', 'and', 'for', 'with', 'from', 'into', 'this', 'that',
  'fix', 'feat', 'test', 'chore', 'docs',
]);

function sanitizeHintToken(raw: string): string | null {
  const trimmed = raw
    .replace(/[`"'()[\]{}<>,;:!?]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  if (trimmed.length < 2 || trimmed.length > 40) return null;
  if (DRIVE_PATH_RE.test(trimmed) || WINDOWS_PATH_FRAGMENT_RE.test(trimmed)) return null;
  if (SECRET_TOKEN_RE.test(trimmed)) return null;
  if (UUID_RE.test(trimmed) || LONG_HEX_OR_HASH_RE.test(trimmed)) return null;
  if (/^https?:\/\//i.test(trimmed)) return null;
  if (/^\d+$/.test(trimmed)) return null;

  return trimmed;
}

function addCandidate(
  out: string[],
  seenLower: Set<string>,
  raw: string | undefined | null,
  maxItems: number
): void {
  if (out.length >= maxItems || !raw) return;
  const clean = sanitizeHintToken(raw);
  if (!clean) return;
  const key = clean.toLowerCase();
  if (seenLower.has(key)) return;
  seenLower.add(key);
  out.push(clean);
}

function extractTechnicalTokens(title: string | undefined | null): string[] {
  if (!title) return [];
  if (DRIVE_PATH_RE.test(title.trim()) || WINDOWS_PATH_FRAGMENT_RE.test(title)) {
    return [];
  }
  const parts = title
    .replace(/[`"'()[\]{}<>,;:!?/\\]+/g, ' ')
    .split(/\s+/)
    .map((p) => p.trim())
    .filter(Boolean);

  const tokens: string[] = [];
  for (const part of parts) {
    if (part.length < 2 || part.length > 40) continue;
    if (STOP_WORDS.has(part.toLowerCase())) continue;
    if (SECRET_TOKEN_RE.test(part) || UUID_RE.test(part) || LONG_HEX_OR_HASH_RE.test(part)) {
      continue;
    }
    const isTechnical =
      /[A-Z].*[a-z]|[a-z][A-Z]|[-_.]|\d/.test(part) || part.length >= 4;
    if (isTechnical) {
      tokens.push(part);
    }
  }
  return tokens;
}

/**
 * Collects deduplicated, sanitized, high-signal domain vocabulary from TurnContext
 * (workspace, branch, agents, active threads, stage titles, core Kite terms, and extraTerms)
 * capped at `MAX_ASR_HINTS`.
 */
export function buildAsrHints(context?: TurnContext, extraTerms?: string[]): string[] {
  const hints: string[] = [];
  const seen = new Set<string>();

  if (Array.isArray(extraTerms)) {
    for (const term of extraTerms) {
      addCandidate(hints, seen, term, MAX_ASR_HINTS);
    }
  }

  for (const core of CORE_KITE_ASR_TERMS) {
    addCandidate(hints, seen, core, MAX_ASR_HINTS);
  }

  if (context) {
    addCandidate(hints, seen, context.workspaceName, MAX_ASR_HINTS);

    if (context.gitBranch) {
      addCandidate(hints, seen, context.gitBranch, MAX_ASR_HINTS);
      for (const seg of context.gitBranch.split(/[/_-]+/)) {
        if (seg.length >= 3 && !STOP_WORDS.has(seg.toLowerCase())) {
          addCandidate(hints, seen, seg, MAX_ASR_HINTS);
        }
      }
    }

    addCandidate(hints, seen, context.boundAgentName, MAX_ASR_HINTS);

    const stage = context.stage as
      | (NonNullable<TurnContext['stage']> & { browserTitle?: string | null })
      | undefined;
    if (stage?.selectedThreadTitle) {
      for (const tok of extractTechnicalTokens(stage.selectedThreadTitle)) {
        addCandidate(hints, seen, tok, MAX_ASR_HINTS);
      }
    }
    if (stage?.browserTitle) {
      for (const tok of extractTechnicalTokens(stage.browserTitle)) {
        addCandidate(hints, seen, tok, MAX_ASR_HINTS);
      }
    }

    for (const agent of (context.autonomousAgents || []).slice(0, 8)) {
      addCandidate(hints, seen, agent.name, MAX_ASR_HINTS);
    }

    for (const thread of (context.activeThreads || []).slice(0, 8)) {
      for (const tok of extractTechnicalTokens(thread.title).slice(0, 4)) {
        addCandidate(hints, seen, tok, MAX_ASR_HINTS);
      }
    }
  }

  return hints.slice(0, MAX_ASR_HINTS);
}

/**
 * Formats ASR vocabulary hints into a compact comma-separated prompt block bounded to `maxChars`.
 */
export function formatAsrHintsForPrompt(
  hints: readonly string[],
  maxChars: number = MAX_ASR_HINTS_CHARS
): string {
  if (!Array.isArray(hints) || hints.length === 0 || maxChars <= 0) {
    return '';
  }
  const prefix = 'VOCABULARIO ASR: ';
  if (maxChars <= prefix.length + 2) {
    return '';
  }

  const chosen: string[] = [];
  let length = prefix.length;

  for (const raw of hints) {
    const clean = sanitizeHintToken(raw);
    if (!clean) continue;
    const addition = chosen.length === 0 ? clean.length : clean.length + 2;
    if (length + addition > maxChars) break;
    chosen.push(clean);
    length += addition;
  }

  if (chosen.length === 0) return '';
  return `${prefix}${chosen.join(', ')}`;
}
