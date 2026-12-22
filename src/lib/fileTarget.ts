export interface ParsedFileTarget {
  raw: string;
  path: string;
  line: number | null;
  column: number | null;
  basename: string;
  isAbsolute: boolean;
}

const WRAPPER_PAIRS: ReadonlyArray<readonly [string, string]> = [
  ['"', '"'],
  ["'", "'"],
  ['`', '`'],
  ['<', '>'],
];

const HASH_LINE_COL_RE = /^L(\d+)(?:C(\d+))?(?:-L?\d+(?:C\d+)?)?$/i;
const HASH_DIGITS_RE = /^(\d+)(?::(\d+))?$/;
const TRAILING_COLON_LINE_COL_RE = /:(\d+):(\d+)$/;
const TRAILING_COLON_LINE_RE = /:(\d+)$/;
const TRAILING_PAREN_LINE_COL_RE = /\s*\((\d+)(?:,\s*(\d+))?\)$/;

function stripOuterWrappers(input: string): string {
  let text = input.trim();
  let changed = true;
  while (changed && text.length >= 2) {
    changed = false;
    for (const [open, close] of WRAPPER_PAIRS) {
      if (text.startsWith(open) && text.endsWith(close)) {
        text = text.slice(open.length, text.length - close.length).trim();
        changed = true;
        break;
      }
    }
  }
  return text;
}

function safeDecodeURIComponent(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

function parsePositiveInt(value: string | undefined): number | null {
  if (!value) return null;
  const parsed = Number.parseInt(value, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
}

export function isAbsoluteFilePath(candidate: string): boolean {
  const trimmed = candidate.trim();
  return (
    /^[a-zA-Z]:[\\/]/.test(trimmed) ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('\\\\')
  );
}

export function fileTargetBasename(path: string): string {
  const normalized = path.replace(/\\/g, '/').replace(/\/+$/, '');
  const idx = normalized.lastIndexOf('/');
  return idx >= 0 ? normalized.slice(idx + 1) : normalized;
}

function normalizeWindowsDrivePrefix(path: string): string {
  if (
    (path.startsWith('/') || path.startsWith('\\')) &&
    path.length >= 3 &&
    /[a-zA-Z]/.test(path[1]) &&
    path[2] === ':'
  ) {
    return path.slice(1);
  }
  return path;
}

function stripFileScheme(input: string): { path: string; isFileUri: boolean } {
  if (/^file:\/\/localhost\//i.test(input)) {
    return {
      path: normalizeWindowsDrivePrefix(input.slice('file://localhost'.length)),
      isFileUri: true,
    };
  }
  if (/^file:\/\/\//i.test(input)) {
    return {
      path: normalizeWindowsDrivePrefix(input.slice('file://'.length)),
      isFileUri: true,
    };
  }
  if (/^file:\/\//i.test(input)) {
    const rest = input.slice('file://'.length);
    return {
      path: normalizeWindowsDrivePrefix(rest),
      isFileUri: true,
    };
  }
  return { path: input, isFileUri: false };
}

function parseHashAnchor(fragment: string): { line: number | null; column: number | null } | null {
  const lineColMatch = HASH_LINE_COL_RE.exec(fragment);
  if (lineColMatch) {
    return {
      line: parsePositiveInt(lineColMatch[1]),
      column: parsePositiveInt(lineColMatch[2]),
    };
  }
  const digitsMatch = HASH_DIGITS_RE.exec(fragment);
  if (digitsMatch) {
    return {
      line: parsePositiveInt(digitsMatch[1]),
      column: parsePositiveInt(digitsMatch[2]),
    };
  }
  return null;
}

/**
 * Normalizes file URIs, percent-encoding, query strings, and line/column anchors
 * into a clean filesystem path plus optional line/column coordinates.
 */
export function parseFileTarget(rawInput: string): ParsedFileTarget {
  const raw = rawInput.trim();
  if (!raw) {
    return {
      raw,
      path: '',
      line: null,
      column: null,
      basename: '',
      isAbsolute: false,
    };
  }

  let working = stripOuterWrappers(raw);
  const { path: withoutScheme, isFileUri } = stripFileScheme(working);
  working = withoutScheme;

  let line: number | null = null;
  let column: number | null = null;

  // Extract #fragment before decoding so encoded %23 inside filenames stays intact.
  const lastSlash = Math.max(working.lastIndexOf('/'), working.lastIndexOf('\\'));
  const hashIdx = working.lastIndexOf('#');
  if (hashIdx > lastSlash || (isFileUri && hashIdx >= 0)) {
    const fragment = working.slice(hashIdx + 1);
    const parsedAnchor = parseHashAnchor(fragment);
    if (parsedAnchor) {
      line = parsedAnchor.line;
      column = parsedAnchor.column;
      working = working.slice(0, hashIdx);
    } else if (isFileUri || !/[./\\]/.test(fragment)) {
      working = working.slice(0, hashIdx);
    }
  }

  // Strip ?query parameters after the last path separator (or anywhere in file:// URIs).
  const slashAfterHash = Math.max(working.lastIndexOf('/'), working.lastIndexOf('\\'));
  const queryIdx = working.indexOf('?', slashAfterHash + 1);
  if (queryIdx >= 0 && (isFileUri || !/[\\/]/.test(working.slice(queryIdx)))) {
    working = working.slice(0, queryIdx);
  }

  working = normalizeWindowsDrivePrefix(safeDecodeURIComponent(working));

  // Extract trailing :line:column or :line (never strip a Windows drive letter like C:).
  if (line == null) {
    const colonLineCol = TRAILING_COLON_LINE_COL_RE.exec(working);
    if (colonLineCol) {
      const head = working.slice(0, colonLineCol.index);
      if (head && !/^[a-zA-Z]$/.test(head)) {
        line = parsePositiveInt(colonLineCol[1]);
        column = parsePositiveInt(colonLineCol[2]);
        working = head;
      }
    } else {
      const colonLine = TRAILING_COLON_LINE_RE.exec(working);
      if (colonLine) {
        const head = working.slice(0, colonLine.index);
        if (head && !/^[a-zA-Z]$/.test(head)) {
          line = parsePositiveInt(colonLine[1]);
          working = head;
        }
      }
    }
  }

  // Extract trailing (line,col) or (line).
  if (line == null) {
    const parenMatch = TRAILING_PAREN_LINE_COL_RE.exec(working);
    if (parenMatch) {
      const head = working.slice(0, parenMatch.index);
      if (head) {
        line = parsePositiveInt(parenMatch[1]);
        column = parsePositiveInt(parenMatch[2]);
        working = head;
      }
    }
  }

  const path = normalizeWindowsDrivePrefix(stripOuterWrappers(working));
  return {
    raw,
    path,
    line,
    column,
    basename: fileTargetBasename(path),
    isAbsolute: isAbsoluteFilePath(path),
  };
}
