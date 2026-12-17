export const DEFAULT_AUTO_TITLE_MAX_LEN = 56;
export const FALLBACK_AUTO_TITLE = 'New conversation';

export interface AutoTitleOptions {
  workspaceName?: string;
  maxLen?: number;
}

const GENERIC_TITLE_EXACT = new Set([
  'new chat',
  'new thread',
  'new conversation',
  'untitled',
  'untitled chat',
  'untitled thread',
  'untitled conversation',
  'chat',
  'thread',
  'draft',
  'nuevo chat',
  'nuevo hilo',
  'nueva conversacion',
  'nueva conversación',
  'sin titulo',
  'sin título',
]);

const GENERIC_TITLE_PATTERNS = [
  /^new\s+(?:chat|thread|conversation)(?:\s+#?\d+)?$/i,
  /^untitled(?:\s+(?:chat|thread|conversation))?(?:\s+#?\d+)?$/i,
  /^sin\s+t[ií]tulo(?:\s+#?\d+)?$/i,
];

const LEADING_FILLER_PATTERN =
  /^(?:(?:hola|hey|hi|hello|buenas|buen\s+d[ií]a|buenos\s+d[ií]as|por\s+favor|please|pls|can\s+you|could\s+you|would\s+you|will\s+you|help\s+me(?:\s+to)?|i\s+need\s+(?:you\s+)?to|i\s+want\s+(?:you\s+)?to|i['’]d\s+like\s+(?:you\s+)?to|necesito\s+que|quiero\s+que|puedes|podr[ií]as|pod[eé]s|ay[uú]dame\s+a|me\s+ayud[aá]s\s+a|just|quickly|simply)(?:[\s,!.:;-]+|$))+/i;

const LEADING_SLASH_CMD_PATTERN = /^\/[a-z0-9_-]+(?:\s+|$)/i;

/**
 * Returns true when a thread's current title is empty or a default placeholder
 * that should be replaced by an auto-synthesized title.
 */
export function shouldAutoTitleThread(currentTitle: string | null | undefined): boolean {
  if (!currentTitle) return true;
  const trimmed = currentTitle.trim();
  if (!trimmed) return true;
  const lower = trimmed.toLowerCase();
  if (GENERIC_TITLE_EXACT.has(lower)) return true;
  return GENERIC_TITLE_PATTERNS.some((pattern) => pattern.test(trimmed));
}

function stripPathBoilerplate(text: string): string {
  // Replace Windows drive paths (C:\Users\...\file.ts) or POSIX absolute/deep paths (/a/b/c/file.ts)
  // with their basename so technical identifiers remain readable.
  return text
    .replace(/(?:[A-Za-z]:\\|\/(?:Users|home|var|tmp|opt|etc|mnt|srv)\/)[^\s"'`<>|]+/g, (match) => {
      const cleaned = match.replace(/[),.;:!?]+$/, '');
      const parts = cleaned.split(/[\\/]/).filter(Boolean);
      return parts.length > 0 ? parts[parts.length - 1] : '';
    })
    .replace(/\b(?:src|packages|apps|crates|scripts|docs)(?:[\\/][\w.-]+){2,}\b/g, (match) => {
      const parts = match.split(/[\\/]/).filter(Boolean);
      return parts.length > 0 ? parts[parts.length - 1] : match;
    });
}

function preserveOrCapitalizeFirst(text: string): string {
  if (!text) return text;
  const firstToken = text.split(/\s+/)[0] ?? '';
  // Preserve casing for technical identifiers like camelCase, snake_case, filenames, or CLI flags.
  if (
    /[A-Z]/.test(firstToken.slice(1)) ||
    firstToken.includes('_') ||
    firstToken.includes('.') ||
    firstToken.startsWith('-')
  ) {
    return text;
  }
  return text.charAt(0).toUpperCase() + text.slice(1);
}

function truncateCleanly(text: string, maxLen: number): string {
  const limit = Math.max(12, Math.floor(maxLen));
  if (text.length <= limit) return text;

  const sliceLimit = limit - 1;
  const candidate = text.slice(0, sliceLimit);
  const lastSpace = candidate.lastIndexOf(' ');
  const minWordBoundary = Math.floor(sliceLimit * 0.45);
  const cut = lastSpace >= minWordBoundary ? candidate.slice(0, lastSpace) : candidate;
  const cleaned = cut.replace(/[\s,.;:!?\-/]+$/, '');
  return `${cleaned || candidate.trimEnd()}…`;
}

function buildFallbackTitle(workspaceName: string | undefined, maxLen: number): string {
  const cleanWorkspace = (workspaceName ?? '').trim().replace(/\s+/g, ' ');
  if (!cleanWorkspace) return truncateCleanly(FALLBACK_AUTO_TITLE, maxLen);
  return truncateCleanly(`Workspace · ${cleanWorkspace}`, maxLen);
}

/**
 * Pure deterministic zero-LLM thread title synthesizer.
 * Strips slash commands, markdown fences, URLs, path boilerplate, and polite filler,
 * preserves technical identifiers, and caps cleanly without mid-word truncation.
 */
export function generateZeroLlmAutoTitle(
  firstPrompt: string,
  opts?: AutoTitleOptions
): string {
  const maxLen = opts?.maxLen ?? DEFAULT_AUTO_TITLE_MAX_LEN;
  if (typeof firstPrompt !== 'string' || !firstPrompt.trim()) {
    return buildFallbackTitle(opts?.workspaceName, maxLen);
  }

  // 1. Remove fenced code blocks completely
  let working = firstPrompt.replace(/```[\s\S]*?```/g, ' ');

  // 2. Convert markdown links [label](url) to their label, then strip raw URLs
  working = working
    .replace(/\[([^\]]+)\]\((?:https?|file):\/\/[^)]+\)/gi, '$1')
    .replace(/(?:https?|file):\/\/\S+/gi, ' ');

  // 3. Unwrap inline code ticks and strip markdown emphasis/headings/blockquotes
  working = working
    .replace(/`([^`]+)`/g, '$1')
    .replace(/[*_~]+/g, '');

  // 4. Reduce verbose file paths to basenames
  working = stripPathBoilerplate(working);

  // 5. Pick the first non-empty meaningful line
  const lines = working
    .split(/\r?\n/)
    .map((line) => line.replace(/^\s*(?:#+|>|[-*•]|\d+[.)])\s*/, '').trim())
    .filter(Boolean);

  let candidate = '';
  for (const rawLine of lines) {
    let line = rawLine;
    // Strip one or more leading slash commands (e.g. "/plan /boost fix ...")
    while (LEADING_SLASH_CMD_PATTERN.test(line)) {
      line = line.replace(LEADING_SLASH_CMD_PATTERN, '').trim();
    }
    // Strip leading greetings / polite filler iteratively
    let prev = '';
    while (line && line !== prev) {
      prev = line;
      line = line.replace(LEADING_FILLER_PATTERN, '').trim();
    }
    line = line.replace(/\s+/g, ' ').replace(/^[\s,.;:!?-]+|[\s,.;:!?-]+$/g, '');
    if (line.length >= 2) {
      candidate = line;
      break;
    }
  }

  if (!candidate) {
    return buildFallbackTitle(opts?.workspaceName, maxLen);
  }

  const formatted = preserveOrCapitalizeFirst(candidate);
  return truncateCleanly(formatted, maxLen);
}
