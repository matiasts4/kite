import { stripOsc8Sequences } from './osc8Links';

export type TerminalContextSource = 'selection' | 'scrollback';

export interface ExtractScrollbackOptions {
  maxLines?: number;
  maxChars?: number;
  trimTrailingEmpty?: boolean;
}

export interface ExtractedScrollback {
  text: string;
  lineCount: number;
  originalLineCount: number;
  truncated: boolean;
}

export interface FormatTerminalContextOptions {
  text: string;
  source: TerminalContextSource;
  sessionId?: string | null;
  cwd?: string | null;
  maxLines?: number;
  maxChars?: number;
  language?: string;
  includeHeader?: boolean;
}

export interface FormattedTerminalContext {
  markdown: string;
  text: string;
  lineCount: number;
  truncated: boolean;
}

const DEFAULT_MAX_LINES = 200;
const DEFAULT_MAX_CHARS = 16_000;

// DCS, SOS, PM, APC sequences terminated by BEL or ST
const STRING_ESCAPE_REGEX = /\u001b[PX^_][\s\S]*?(?:\u0007|\u001b\\)/g;
// Generic OSC sequences (after OSC 8 framing has been unwrapped)
const OSC_REGEX = /\u001b\][^\u0007\u001b]*(?:\u0007|\u001b\\)/g;
// CSI sequences: ESC [ params intermediates final-byte
const CSI_REGEX = /\u001b\[[0-?]*[ -/]*[@-~]/g;
// Charset designators (ESC ( B, etc.) and two-char ESC sequences
const CHARSET_ESC_REGEX = /\u001b[()*+%][ -/]*[0-~]/g;
const TWO_CHAR_ESC_REGEX = /\u001b[@-Z\\-_]/g;
// Remaining C0/C1 control chars except tab (\x09) and LF (\x0a)
const CONTROL_CHARS_REGEX = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f-\u009f]/g;

function resolveCarriageReturns(input: string): string {
  return input
    .split('\n')
    .map((line) => {
      if (!line.includes('\r')) return line;
      const parts = line.split('\r');
      // Keep the last non-empty overwrite segment, matching terminal visual output
      let current = '';
      for (const part of parts) {
        if (part.length === 0) continue;
        current = part.length >= current.length ? part : part + current.slice(part.length);
      }
      return current;
    })
    .join('\n');
}

export function stripAnsiSequences(input: string): string {
  if (!input) return '';
  let text = input;
  // Unwrap OSC 8 hyperlinks first so visible link text is retained
  text = stripOsc8Sequences(text);
  text = text.replace(STRING_ESCAPE_REGEX, '');
  text = text.replace(OSC_REGEX, '');
  text = text.replace(CSI_REGEX, '');
  text = text.replace(CHARSET_ESC_REGEX, '');
  text = text.replace(TWO_CHAR_ESC_REGEX, '');
  text = text.replace(/\r\n/g, '\n');
  text = resolveCarriageReturns(text);
  text = text.replace(CONTROL_CHARS_REGEX, '');
  return text;
}

export function extractBoundedScrollback(
  rawText: string,
  options: ExtractScrollbackOptions = {},
): ExtractedScrollback {
  const maxLines = Math.max(1, options.maxLines ?? DEFAULT_MAX_LINES);
  const maxChars = Math.max(16, options.maxChars ?? DEFAULT_MAX_CHARS);
  const trimTrailingEmpty = options.trimTrailingEmpty ?? true;

  const cleaned = stripAnsiSequences(rawText);
  if (!cleaned) {
    return { text: '', lineCount: 0, originalLineCount: 0, truncated: false };
  }

  let lines = cleaned.split('\n');
  if (trimTrailingEmpty) {
    while (lines.length > 0 && lines[lines.length - 1].trim() === '') {
      lines.pop();
    }
  }

  if (lines.length === 0) {
    return { text: '', lineCount: 0, originalLineCount: 0, truncated: false };
  }

  const originalLineCount = lines.length;
  let truncated = false;

  if (lines.length > maxLines) {
    lines = lines.slice(lines.length - maxLines);
    truncated = true;
  }

  let joined = lines.join('\n');
  if (joined.length > maxChars) {
    const tail = joined.slice(joined.length - maxChars);
    const firstNewline = tail.indexOf('\n');
    joined = firstNewline >= 0 && firstNewline < tail.length - 1 ? tail.slice(firstNewline + 1) : tail;
    truncated = true;
  }

  const finalLines = joined ? joined.split('\n').length : 0;
  return {
    text: joined,
    lineCount: finalLines,
    originalLineCount,
    truncated,
  };
}

function chooseMarkdownFence(content: string): string {
  const matches = content.match(/`{3,}/g);
  if (!matches) return '```';
  const maxLen = Math.max(...matches.map((m) => m.length));
  return '`'.repeat(maxLen + 1);
}

export function formatTerminalContextMarkdown(
  options: FormatTerminalContextOptions,
): FormattedTerminalContext {
  const {
    text,
    source,
    sessionId,
    cwd,
    maxLines = DEFAULT_MAX_LINES,
    maxChars = DEFAULT_MAX_CHARS,
    language = 'text',
    includeHeader = true,
  } = options;

  const extracted = extractBoundedScrollback(text, { maxLines, maxChars });
  const fence = chooseMarkdownFence(extracted.text);

  if (!extracted.text) {
    return {
      markdown: '',
      text: '',
      lineCount: 0,
      truncated: false,
    };
  }

  const parts: string[] = [];
  if (includeHeader) {
    const meta: string[] = [];
    if (cwd) meta.push(`cwd: \`${cwd}\``);
    if (sessionId) meta.push(`session: \`${sessionId}\``);
    meta.push(`lines: ${extracted.lineCount}${extracted.truncated ? ' (truncated)' : ''}`);
    parts.push(`Terminal context (${source}) — ${meta.join(', ')}`);
  }

  const bodyLines = extracted.truncated ? `... (earlier output truncated)\n${extracted.text}` : extracted.text;
  parts.push(`${fence}${language}\n${bodyLines}\n${fence}`);

  return {
    markdown: parts.join('\n'),
    text: extracted.text,
    lineCount: extracted.lineCount,
    truncated: extracted.truncated,
  };
}
