/** Atomic browser context attachment tokens for the composer draft and user bubbles. */

export const BROWSER_CONTEXT_START = '\u{E004}';
export const BROWSER_CONTEXT_END = '\u{E005}';

const TOKEN_SOURCE = '\\u{E004}([A-Za-z0-9_-]+)\\u{E005}';
const TOKEN_RE = new RegExp(TOKEN_SOURCE, 'gu');
const TOKEN_EXACT_RE = new RegExp(`^${TOKEN_SOURCE}$`, 'u');

const MAX_OUTER_HTML_CHARS = 16_000;
const MAX_TEXT_CHARS = 8_000;
const MAX_URL_CHARS = 2_048;

export interface BrowserContextRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface BrowserContextPayload {
  kind: 'element' | 'quote' | 'diagnostic';
  source?: 'console' | 'network';
  url?: string;
  selector?: string;
  tag?: string;
  text?: string;
  outerHtml?: string;
  rect?: BrowserContextRect | null;
}

export interface BrowserContextSpan {
  token: string;
  context: BrowserContextPayload;
}

interface EncodedBrowserContext {
  k: 'element' | 'quote' | 'diagnostic';
  src?: 'console' | 'network';
  u?: string;
  s?: string;
  tg?: string;
  t?: string;
  h?: string;
  r?: [number, number, number, number];
}

function bytesToBase64Url(bytes: Uint8Array): string {
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function base64UrlToBytes(value: string): Uint8Array {
  const normalized = value.replace(/-/g, '+').replace(/_/g, '/');
  const padded = normalized + '='.repeat((4 - (normalized.length % 4)) % 4);
  const binary = atob(padded);
  const bytes = new Uint8Array(binary.length);
  for (let index = 0; index < binary.length; index += 1) bytes[index] = binary.charCodeAt(index);
  return bytes;
}

function clampString(value: unknown, maxLen: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  return trimmed.length > maxLen ? `${trimmed.slice(0, maxLen)}…` : trimmed;
}

function normalizeRect(input: unknown): BrowserContextRect | undefined {
  if (!input || typeof input !== 'object') return undefined;
  const rec = input as { x?: unknown; y?: unknown; width?: unknown; height?: unknown };
  const width = typeof rec.width === 'number' && Number.isFinite(rec.width) ? Math.round(rec.width) : 0;
  const height = typeof rec.height === 'number' && Number.isFinite(rec.height) ? Math.round(rec.height) : 0;
  if (width <= 0 || height <= 0) return undefined;
  const x = typeof rec.x === 'number' && Number.isFinite(rec.x) ? Math.round(rec.x) : 0;
  const y = typeof rec.y === 'number' && Number.isFinite(rec.y) ? Math.round(rec.y) : 0;
  return { x, y, width, height };
}

export function normalizeBrowserContext(input: unknown): BrowserContextPayload | null {
  if (!input || typeof input !== 'object') return null;
  const rec = input as Record<string, unknown>;
  const kind = rec.kind;
  if (kind !== 'element' && kind !== 'quote' && kind !== 'diagnostic') return null;

  const source = rec.source === 'console' || rec.source === 'network' ? rec.source : undefined;
  const url = clampString(rec.url, MAX_URL_CHARS);
  const selector = clampString(rec.selector, 512);
  const tag = clampString(rec.tag, 64);
  const text = clampString(rec.text, MAX_TEXT_CHARS);
  const outerHtml = clampString(rec.outerHtml, MAX_OUTER_HTML_CHARS);
  const rect = normalizeRect(rec.rect);

  if (kind === 'diagnostic') {
    if (!text) return null;
    const inferredSource =
      source ?? (/^\[Browser Network\b/i.test(text) ? 'network' : 'console');
    return {
      kind,
      source: inferredSource,
      ...(url ? { url } : {}),
      text,
    };
  }

  if (kind === 'quote') {
    if (!text) return null;
    return {
      kind,
      ...(url ? { url } : {}),
      text,
    };
  }

  if (!selector && !tag && !text && !outerHtml) return null;
  return {
    kind: 'element',
    ...(url ? { url } : {}),
    ...(selector ? { selector } : {}),
    ...(tag ? { tag } : {}),
    ...(text ? { text } : {}),
    ...(outerHtml ? { outerHtml } : {}),
    ...(rect ? { rect } : {}),
  };
}

export function encodeBrowserContext(payload: BrowserContextPayload): string {
  const normalized = normalizeBrowserContext(payload);
  if (!normalized) return '';
  const body: EncodedBrowserContext = { k: normalized.kind };
  if (normalized.source) body.src = normalized.source;
  if (normalized.url) body.u = normalized.url;
  if (normalized.selector) body.s = normalized.selector;
  if (normalized.tag) body.tg = normalized.tag;
  if (normalized.text) body.t = normalized.text;
  if (normalized.outerHtml) body.h = normalized.outerHtml;
  if (normalized.rect) {
    body.r = [normalized.rect.x, normalized.rect.y, normalized.rect.width, normalized.rect.height];
  }
  const encoded = bytesToBase64Url(new TextEncoder().encode(JSON.stringify(body)));
  return `${BROWSER_CONTEXT_START}${encoded}${BROWSER_CONTEXT_END}`;
}

export function decodeBrowserContext(token: string): BrowserContextPayload | null {
  const match = TOKEN_EXACT_RE.exec(token);
  if (!match) return null;
  try {
    const parsed = JSON.parse(
      new TextDecoder().decode(base64UrlToBytes(match[1])),
    ) as Partial<EncodedBrowserContext>;
    const rect =
      Array.isArray(parsed.r) && parsed.r.length === 4
        ? { x: parsed.r[0], y: parsed.r[1], width: parsed.r[2], height: parsed.r[3] }
        : undefined;
    return normalizeBrowserContext({
      kind: parsed.k,
      source: parsed.src,
      url: parsed.u,
      selector: parsed.s,
      tag: parsed.tg,
      text: parsed.t,
      outerHtml: parsed.h,
      rect,
    });
  } catch {
    return null;
  }
}

export function splitBrowserContextFromDraft(draft: string): {
  items: BrowserContextSpan[];
  prose: string;
  tokenPrefix: string;
} {
  if (!draft || !draft.includes(BROWSER_CONTEXT_START)) {
    return { items: [], prose: draft, tokenPrefix: '' };
  }
  const items: BrowserContextSpan[] = [];
  const prose = draft.replace(TOKEN_RE, (token) => {
    const context = decodeBrowserContext(token);
    if (!context) return token;
    items.push({ token, context });
    return '';
  });
  const tokenPrefix = items.map((item) => item.token).join('');
  return { items, prose, tokenPrefix };
}

export function draftHasBrowserContext(draft: string): boolean {
  return splitBrowserContextFromDraft(draft).items.length > 0;
}

export function appendBrowserContextToDraft(draft: string, input: unknown): string {
  const normalized = normalizeBrowserContext(input);
  if (!normalized) return draft;
  const token = encodeBrowserContext(normalized);
  if (!token) return draft;
  const { tokenPrefix, prose } = splitBrowserContextFromDraft(draft);
  return `${tokenPrefix}${token}${prose}`;
}

export function removeBrowserContextAt(draft: string, index: number): string {
  const { items, prose } = splitBrowserContextFromDraft(draft);
  if (index < 0 || index >= items.length) return draft;
  const nextPrefix = items
    .filter((_, idx) => idx !== index)
    .map((item) => item.token)
    .join('');
  return `${nextPrefix}${prose}`;
}

export function expandBrowserContextItem(item: BrowserContextPayload): string {
  if (item.kind === 'diagnostic') {
    const clean = (item.text || '').trim();
    if (!clean) return '';
    if (/^\[Browser (?:Console|Network)\b/i.test(clean)) {
      return clean;
    }
    const header = item.source === 'network' ? '[Browser Network]' : '[Browser Console]';
    return `${header} ${clean}`;
  }

  if (item.kind === 'quote') {
    const clean = (item.text || '').trim();
    if (!clean) return '';
    const quoted = clean
      .replace(/\r\n/g, '\n')
      .split('\n')
      .map((line) => `> ${line}`)
      .join('\n');
    return `${quoted}\n— Quoted from browser${item.url ? ` (${item.url})` : ''}`;
  }

  const label = item.selector || `<${item.tag || 'element'}>`;
  const lines = [`[Browser Element: \`${label}\`${item.url ? ` on \`${item.url}\`` : ''}]`];
  if (item.text) lines.push(`- Text: "${item.text}"`);
  if (item.rect && item.rect.width > 0 && item.rect.height > 0) {
    lines.push(`- Box: ${item.rect.width}x${item.rect.height}px`);
  }
  if (item.outerHtml) {
    lines.push('```html', item.outerHtml, '```');
  }
  return lines.join('\n');
}

export function expandBrowserContext(draft: string): string {
  const { items, prose } = splitBrowserContextFromDraft(draft);
  if (items.length === 0) return draft;
  const blocks = items
    .map((entry) => expandBrowserContextItem(entry.context))
    .filter(Boolean);
  if (blocks.length === 0) return prose;
  const joinedBlocks = blocks.join('\n\n');
  const trimmedProse = prose.trim();
  return trimmedProse.length > 0 ? `${joinedBlocks}\n\n${prose.replace(/^\n+/, '')}` : joinedBlocks;
}

export function browserContextChipLabel(item: BrowserContextPayload): {
  category: string;
  detail: string;
  fullLabel: string;
} {
  if (item.kind === 'element') {
    const rawTarget = item.selector || (item.tag ? `<${item.tag}>` : 'Element');
    const detail = rawTarget.length > 34 ? `${rawTarget.slice(0, 33)}…` : rawTarget;
    return {
      category: 'Browser',
      detail,
      fullLabel: `Browser · ${rawTarget}`,
    };
  }
  if (item.kind === 'quote') {
    const oneLine = (item.text || '').replace(/\s+/g, ' ').trim();
    const preview = oneLine.length > 26 ? `${oneLine.slice(0, 25)}…` : oneLine;
    const detail = preview ? `Quote: "${preview}"` : 'Quote';
    return {
      category: 'Browser',
      detail,
      fullLabel: `Browser · ${detail}`,
    };
  }
  const sourceLabel = item.source === 'network' ? 'Network' : 'Console';
  const firstLine = (item.text || '')
    .split(/\r?\n/)[0]
    .replace(/^\[Browser (?:Console|Network)[^\]]*\]\s*/i, '')
    .trim();
  const shortDetail =
    firstLine.length > 26 ? `${sourceLabel}: ${firstLine.slice(0, 25)}…` : firstLine ? `${sourceLabel}: ${firstLine}` : sourceLabel;
  return {
    category: 'Browser',
    detail: shortDetail,
    fullLabel: `Browser · ${sourceLabel}${firstLine ? `: ${firstLine}` : ''}`,
  };
}

function tryParseElementBlock(
  lines: string[],
  startIndex: number,
): { item: BrowserContextPayload; nextIndex: number } | null {
  const header = lines[startIndex] ?? '';
  const match = /^\[Browser Element:\s*`([^`]+)`(?:\s+on\s+`([^`]+)`)?\]\s*$/.exec(header);
  if (!match) return null;

  const rawLabel = match[1].trim();
  const url = match[2]?.trim() || undefined;
  const tagOnlyMatch = /^<([a-zA-Z0-9-]+)>$/.exec(rawLabel);
  const selector = tagOnlyMatch ? undefined : rawLabel;
  const tag = tagOnlyMatch ? tagOnlyMatch[1] : undefined;

  let text: string | undefined;
  let rect: BrowserContextRect | undefined;
  let outerHtml: string | undefined;
  let cursor = startIndex + 1;

  while (cursor < lines.length) {
    const line = lines[cursor];
    const textMatch = /^- Text:\s*"([\s\S]*)"\s*$/.exec(line);
    if (textMatch && text === undefined) {
      text = textMatch[1];
      cursor += 1;
      continue;
    }
    const boxMatch = /^- Box:\s*(\d+)x(\d+)px\s*$/.exec(line);
    if (boxMatch && rect === undefined) {
      rect = {
        x: 0,
        y: 0,
        width: Number(boxMatch[1]),
        height: Number(boxMatch[2]),
      };
      cursor += 1;
      continue;
    }
    if (/^```html\s*$/i.test(line) && outerHtml === undefined) {
      let closeIdx = cursor + 1;
      while (closeIdx < lines.length && lines[closeIdx].trim() !== '```') {
        closeIdx += 1;
      }
      if (closeIdx < lines.length) {
        outerHtml = lines.slice(cursor + 1, closeIdx).join('\n');
        cursor = closeIdx + 1;
        break;
      }
    }
    break;
  }

  return {
    item: {
      kind: 'element',
      ...(url ? { url } : {}),
      ...(selector ? { selector } : {}),
      ...(tag ? { tag } : {}),
      ...(text ? { text } : {}),
      ...(outerHtml ? { outerHtml } : {}),
      ...(rect ? { rect } : {}),
    },
    nextIndex: cursor,
  };
}

function tryParseQuoteBlock(
  lines: string[],
  startIndex: number,
): { item: BrowserContextPayload; nextIndex: number } | null {
  if (!(lines[startIndex] ?? '').startsWith('> ')) return null;
  let cursor = startIndex;
  const quoteLines: string[] = [];
  while (cursor < lines.length && lines[cursor].startsWith('> ')) {
    quoteLines.push(lines[cursor].slice(2));
    cursor += 1;
  }
  if (cursor >= lines.length) return null;
  const footer = lines[cursor];
  const footerMatch = /^— Quoted from browser(?:\s+\(([^)]+)\))?\s*$/.exec(footer);
  if (!footerMatch) return null;
  const text = quoteLines.join('\n').trim();
  if (!text) return null;
  return {
    item: {
      kind: 'quote',
      ...(footerMatch[1]?.trim() ? { url: footerMatch[1].trim() } : {}),
      text,
    },
    nextIndex: cursor + 1,
  };
}

function tryParseDiagnosticBlock(
  lines: string[],
  startIndex: number,
): { item: BrowserContextPayload; nextIndex: number } | null {
  const header = lines[startIndex] ?? '';
  const match = /^\[Browser (Console|Network)([^\]]*)\]\s*(.*)$/i.exec(header);
  if (!match) return null;
  const source: 'console' | 'network' = match[1].toLowerCase() === 'network' ? 'network' : 'console';
  const blockLines = [header];
  let cursor = startIndex + 1;
  if (cursor < lines.length && /^(?:Source|Error):\s+/.test(lines[cursor])) {
    blockLines.push(lines[cursor]);
    cursor += 1;
  }
  return {
    item: {
      kind: 'diagnostic',
      source,
      text: blockLines.join('\n'),
    },
    nextIndex: cursor,
  };
}

/**
 * Extracts canonical browser context Markdown blocks (and any PUA tokens) from a
 * user message so sent bubbles render compact expandable pills alongside clean prose.
 */
export function extractBrowserContextBlocks(text: string): {
  items: BrowserContextPayload[];
  prose: string;
} {
  if (!text) return { items: [], prose: '' };
  const fromTokens = splitBrowserContextFromDraft(text);
  const items: BrowserContextPayload[] = fromTokens.items.map((span) => span.context);
  const raw = fromTokens.prose.replace(/\r\n/g, '\n');

  if (
    !raw.includes('[Browser Element:') &&
    !raw.includes('— Quoted from browser') &&
    !raw.includes('[Browser Console') &&
    !raw.includes('[Browser Network')
  ) {
    return { items, prose: raw.trim() };
  }

  const lines = raw.split('\n');
  const proseLines: string[] = [];
  let cursor = 0;

  while (cursor < lines.length) {
    const parsed =
      tryParseElementBlock(lines, cursor) ??
      tryParseQuoteBlock(lines, cursor) ??
      tryParseDiagnosticBlock(lines, cursor);
    if (parsed) {
      items.push(parsed.item);
      cursor = parsed.nextIndex;
      while (cursor < lines.length && lines[cursor].trim() === '') {
        cursor += 1;
      }
      continue;
    }
    proseLines.push(lines[cursor]);
    cursor += 1;
  }

  const prose = proseLines.join('\n').trim();
  return { items, prose };
}

/** Converts expanded browser context blocks back into composer PUA tokens for Edit-from-here. */
export function reencodeBrowserContextBlocks(text: string): string {
  const { items, prose } = extractBrowserContextBlocks(text);
  if (items.length === 0) return text;
  const tokens = items.map((item) => encodeBrowserContext(item)).join('');
  return `${tokens}${prose}`;
}

/** Produces a concise single-line summary for compact surfaces such as ThreadTurnRail. */
export function summarizeBrowserContextInText(text: string): string {
  const { items, prose } = extractBrowserContextBlocks(text);
  if (items.length === 0) return text;
  if (prose) return prose;
  return items.map((item) => browserContextChipLabel(item).fullLabel).join(', ');
}
