/**
 * Pure, future-proof display formatter for raw model slugs.
 * Preserves already-formatted labels and humanizes unseen IDs algorithmically
 * without maintaining a hardcoded list of models.
 */

const TOKEN_CASING: Readonly<Record<string, string>> = {
  gpt: 'GPT',
  oss: 'OSS',
  llm: 'LLM',
  vl: 'VL',
  ai: 'AI',
  api: 'API',
  cli: 'CLI',
  mcp: 'MCP',
  hd: 'HD',
  r1: 'R1',
  xai: 'xAI',
  openai: 'OpenAI',
  deepseek: 'DeepSeek',
  opencode: 'OpenCode',
  codebuddy: 'CodeBuddy',
  openrouter: 'OpenRouter',
  huggingface: 'HuggingFace',
};

const EFFORT_SUFFIXES = new Set([
  'minimal',
  'low',
  'medium',
  'high',
  'xhigh',
  'overthinking',
  'max',
  'ultra',
]);

const DATE_STAMP_RE = /^20\d{6}$/;
const VERSION_PAIR_RE = /^\d{1,2}$/;
const PREFIXED_VERSION_RE = /^([vo])(\d+(?:\.\d+)*)$/i;
const SIZE_UNIT_RE = /^(\d+(?:\.\d+)*)([bkm])$/i;
const O_SUFFIX_RE = /^(\d+(?:\.\d+)*)o$/i;
const NUMERIC_RE = /^\d+(?:\.\d+)*$/;

function isAlreadyFormatted(value: string): boolean {
  if (/\s/.test(value)) return true;
  if (!value.includes('/') && /[A-Z]/.test(value)) return true;
  return false;
}

function formatToken(token: string): string {
  const lower = token.toLowerCase();
  const known = TOKEN_CASING[lower];
  if (known) return known;

  const prefixed = PREFIXED_VERSION_RE.exec(lower);
  if (prefixed) {
    return `${prefixed[1].toLowerCase()}${prefixed[2]}`;
  }

  const sizeUnit = SIZE_UNIT_RE.exec(lower);
  if (sizeUnit) {
    return `${sizeUnit[1]}${sizeUnit[2].toUpperCase()}`;
  }

  const oSuffix = O_SUFFIX_RE.exec(lower);
  if (oSuffix) {
    return `${oSuffix[1]}o`;
  }

  if (NUMERIC_RE.test(lower)) {
    return lower;
  }

  return lower.charAt(0).toUpperCase() + lower.slice(1);
}

function formatSlugSegment(segment: string): string {
  const rawTokens = segment
    .split(/[-_]+/)
    .map((part) => part.trim())
    .filter(Boolean);
  if (rawTokens.length === 0) return '';

  const tokens = [...rawTokens];
  while (tokens.length > 2 && DATE_STAMP_RE.test(tokens[tokens.length - 1])) {
    tokens.pop();
  }
  while (
    tokens.length > 2 &&
    EFFORT_SUFFIXES.has(tokens[tokens.length - 1].toLowerCase())
  ) {
    tokens.pop();
  }

  const formatted: string[] = [];
  for (let i = 0; i < tokens.length; i += 1) {
    const current = tokens[i];
    const next = tokens[i + 1];
    if (
      formatted.length > 0 &&
      next !== undefined &&
      VERSION_PAIR_RE.test(current) &&
      VERSION_PAIR_RE.test(next) &&
      !current.startsWith('0')
    ) {
      formatted.push(`${current}.${next}`);
      i += 1;
      continue;
    }
    formatted.push(formatToken(current));
  }

  return formatted.join(' ');
}

/**
 * Formats a model ID or display name for UI rendering.
 * Keeps already-formatted names untouched, strips Google's `models/` prefix,
 * strips trailing build dates and effort suffixes on raw slugs, and Title-Cases
 * unknown segments so new models render cleanly with zero per-model configuration.
 */
export function formatModelDisplayName(raw?: string | null): string {
  const trimmed = (raw ?? '').trim();
  if (!trimmed) return '';
  if (isAlreadyFormatted(trimmed)) return trimmed;

  const segments = trimmed.split('/').filter(Boolean);
  if (segments.length === 0) return '';

  const normalizedSegments =
    segments.length > 1 && segments[0].toLowerCase() === 'models'
      ? segments.slice(1)
      : segments;

  return normalizedSegments
    .map(formatSlugSegment)
    .filter(Boolean)
    .join(' · ');
}
