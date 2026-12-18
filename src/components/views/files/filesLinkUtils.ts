export function externalUrlFromToken(text: string): string | null {
  const trimmed = text.trim().replace(/^['"`(<\[]+|['"`)>\].,;:]+$/g, '');
  if (!trimmed || /[\s<>]/.test(trimmed)) return null;
  if (/^https?:\/\//i.test(trimmed) || /^mailto:/i.test(trimmed)) return trimmed;
  return null;
}

export function pathCandidateFromToken(text: string): string | null {
  const trimmed = text.trim().replace(/^['"`(<\[]+|['"`)>\].,;]+$/g, '');
  if (!trimmed || trimmed.length > 4096 || /[\r\n]/.test(trimmed)) return null;
  if (externalUrlFromToken(trimmed)) return null;
  if (trimmed.includes('/') || trimmed.includes('\\') || trimmed.startsWith('./')) return trimmed;
  return null;
}

export interface NormalizedCandidatePath {
  path: string;
  line: number | null;
}

export function normalizeCandidatePathForMatch(raw: string): NormalizedCandidatePath | null {
  let text = raw.trim();
  if (!text) return null;
  if (/^(?:https?|mailto|sidecar):/i.test(text)) return null;
  if (/^file:\/\/\//i.test(text)) {
    text = text.slice('file:///'.length);
  } else if (/^file:\/\//i.test(text)) {
    text = text.slice('file://'.length);
  }
  text = text.replace(/^['"`(\[<]+|['"`)\]>]+$/g, '').trim();
  if (!text) return null;

  let line: number | null = null;
  const hashMatch = text.match(/#L(\d+)(?:-L?\d+)?$/i);
  if (hashMatch && hashMatch.index !== undefined) {
    line = Number(hashMatch[1]);
    text = text.slice(0, hashMatch.index);
  } else {
    const colonMatch = text.match(/:(\d+)(?::\d+)?$/);
    if (
      colonMatch &&
      colonMatch.index !== undefined &&
      !(colonMatch.index === 1 && /^[a-zA-Z]$/.test(text[0]))
    ) {
      line = Number(colonMatch[1]);
      text = text.slice(0, colonMatch.index);
    }
  }

  text = text.replace(/%20/g, ' ').replace(/\\/g, '/');
  if (/^\/[a-zA-Z]:\//.test(text)) {
    text = text.slice(1);
  }
  if (text.endsWith('/')) return null;
  text = text.replace(/^\.\//, '');
  if (!text) return null;
  return { path: text, line };
}

export function matchOpenTabByCandidate<T extends { relativePath: string }>(
  tabs: readonly T[],
  candidates: readonly string[]
): { tab: T; line: number | null } | null {
  for (const cand of candidates) {
    const parsed = normalizeCandidatePathForMatch(cand);
    if (!parsed) continue;
    const targetLower = parsed.path.toLowerCase();
    const matched = tabs.find((tab) => {
      const tabNorm = tab.relativePath.replace(/\\/g, '/').replace(/^\.\//, '');
      return tabNorm === parsed.path || tabNorm.toLowerCase() === targetLower;
    });
    if (matched) {
      return { tab: matched, line: parsed.line };
    }
  }
  return null;
}
