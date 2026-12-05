export type DiffFileStatus = 'added' | 'deleted' | 'modified' | 'renamed';

export type DiffLineType = 'context' | 'add' | 'del' | 'meta';

export interface ParsedDiffLine {
  type: DiffLineType;
  content: string;
  oldLine: number | null;
  newLine: number | null;
}

export interface ParsedDiffHunk {
  header: string;
  oldStart: number;
  oldCount: number;
  newStart: number;
  newCount: number;
  lines: ParsedDiffLine[];
}

export interface ParsedDiffFile {
  oldPath: string;
  newPath: string;
  displayPath: string;
  status: DiffFileStatus;
  binary: boolean;
  additions: number;
  deletions: number;
  hunks: ParsedDiffHunk[];
}

export interface SplitDiffRow {
  kind: 'context' | 'change' | 'meta';
  left: ParsedDiffLine | null;
  right: ParsedDiffLine | null;
}

function stripDiffPrefix(rawPath: string): string {
  const trimmed = rawPath.trim().replace(/^"(.*)"$/, '$1');
  if (trimmed === '/dev/null') return '/dev/null';
  if (trimmed.startsWith('a/') || trimmed.startsWith('b/')) {
    return trimmed.slice(2);
  }
  return trimmed;
}

function parseGitHeaderPaths(line: string): { oldPath: string; newPath: string } | null {
  const match = line.match(/^diff --git\s+(?:"([^"]+)"|(\S+))\s+(?:"([^"]+)"|(\S+))/);
  if (!match) return null;
  const rawOld = match[1] ?? match[2] ?? '';
  const rawNew = match[3] ?? match[4] ?? '';
  return {
    oldPath: stripDiffPrefix(rawOld),
    newPath: stripDiffPrefix(rawNew),
  };
}

function finalizeFile(file: ParsedDiffFile): ParsedDiffFile {
  if (file.status === 'deleted') {
    file.displayPath = file.oldPath !== '/dev/null' ? file.oldPath : file.newPath;
  } else {
    file.displayPath = file.newPath !== '/dev/null' ? file.newPath : file.oldPath;
  }
  return file;
}

/**
 * Parses a git unified diff patch into structured files, hunks, and numbered lines.
 */
export function parseUnifiedDiff(patch: string): ParsedDiffFile[] {
  if (!patch || !patch.trim()) return [];
  const rawLines = patch.replace(/\r\n/g, '\n').split('\n');
  const files: ParsedDiffFile[] = [];

  let currentFile: ParsedDiffFile | null = null;
  let currentHunk: ParsedDiffHunk | null = null;
  let oldCursor = 0;
  let newCursor = 0;

  const pushCurrentFile = () => {
    if (currentFile) {
      files.push(finalizeFile(currentFile));
      currentFile = null;
      currentHunk = null;
    }
  };

  const ensureFile = (oldPath = '', newPath = ''): ParsedDiffFile => {
    if (!currentFile) {
      currentFile = {
        oldPath,
        newPath,
        displayPath: newPath || oldPath,
        status: 'modified',
        binary: false,
        additions: 0,
        deletions: 0,
        hunks: [],
      };
    }
    return currentFile;
  };

  for (let i = 0; i < rawLines.length; i += 1) {
    const line = rawLines[i];

    if (line.startsWith('diff --git ')) {
      pushCurrentFile();
      const paths = parseGitHeaderPaths(line);
      currentFile = {
        oldPath: paths?.oldPath ?? '',
        newPath: paths?.newPath ?? '',
        displayPath: paths?.newPath ?? paths?.oldPath ?? '',
        status: 'modified',
        binary: false,
        additions: 0,
        deletions: 0,
        hunks: [],
      };
      currentHunk = null;
      continue;
    }

    if (line.startsWith('new file mode ')) {
      ensureFile().status = 'added';
      continue;
    }

    if (line.startsWith('deleted file mode ')) {
      ensureFile().status = 'deleted';
      continue;
    }

    if (line.startsWith('rename from ')) {
      const file = ensureFile();
      file.status = 'renamed';
      file.oldPath = stripDiffPrefix(line.slice('rename from '.length));
      continue;
    }

    if (line.startsWith('rename to ')) {
      const file = ensureFile();
      file.status = 'renamed';
      file.newPath = stripDiffPrefix(line.slice('rename to '.length));
      continue;
    }

    if (line.startsWith('Binary files ') || line.startsWith('GIT binary patch')) {
      ensureFile().binary = true;
      continue;
    }

    if (line.startsWith('--- ')) {
      // Support bare unified diffs without a `diff --git` header
      if (!currentFile || (currentFile.hunks.length > 0 && rawLines[i + 1]?.startsWith('+++ '))) {
        if (currentFile && currentFile.hunks.length > 0) {
          pushCurrentFile();
        }
      }
      const file = ensureFile();
      const parsedPath = stripDiffPrefix(line.slice(4));
      if (parsedPath === '/dev/null') {
        file.status = 'added';
      } else if (!file.oldPath) {
        file.oldPath = parsedPath;
      } else if (file.hunks.length === 0) {
        file.oldPath = parsedPath;
      }
      continue;
    }

    if (line.startsWith('+++ ')) {
      const file = ensureFile();
      const parsedPath = stripDiffPrefix(line.slice(4));
      if (parsedPath === '/dev/null') {
        file.status = 'deleted';
      } else {
        file.newPath = parsedPath;
      }
      continue;
    }

    const hunkMatch = line.match(/^@@ -(\d+)(?:,(\d+))? \+(\d+)(?:,(\d+))? @@(.*)$/);
    if (hunkMatch) {
      const file = ensureFile();
      const oldStart = Number.parseInt(hunkMatch[1], 10);
      const oldCount = hunkMatch[2] !== undefined ? Number.parseInt(hunkMatch[2], 10) : 1;
      const newStart = Number.parseInt(hunkMatch[3], 10);
      const newCount = hunkMatch[4] !== undefined ? Number.parseInt(hunkMatch[4], 10) : 1;
      oldCursor = oldStart;
      newCursor = newStart;
      currentHunk = {
        header: line,
        oldStart,
        oldCount,
        newStart,
        newCount,
        lines: [],
      };
      file.hunks.push(currentHunk);
      continue;
    }

    if (!currentHunk) {
      continue;
    }

    if (line.startsWith('+')) {
      const file = ensureFile();
      file.additions += 1;
      currentHunk.lines.push({
        type: 'add',
        content: line.slice(1),
        oldLine: null,
        newLine: newCursor,
      });
      newCursor += 1;
    } else if (line.startsWith('-')) {
      const file = ensureFile();
      file.deletions += 1;
      currentHunk.lines.push({
        type: 'del',
        content: line.slice(1),
        oldLine: oldCursor,
        newLine: null,
      });
      oldCursor += 1;
    } else if (line.startsWith(' ')) {
      currentHunk.lines.push({
        type: 'context',
        content: line.slice(1),
        oldLine: oldCursor,
        newLine: newCursor,
      });
      oldCursor += 1;
      newCursor += 1;
    } else if (line.startsWith('\\ No newline at end of file')) {
      currentHunk.lines.push({
        type: 'meta',
        content: line,
        oldLine: null,
        newLine: null,
      });
    }
  }

  pushCurrentFile();
  return files;
}

/**
 * Pairs deletions and additions within a hunk into side-by-side split view rows.
 */
export function buildSplitRows(hunk: ParsedDiffHunk): SplitDiffRow[] {
  const rows: SplitDiffRow[] = [];
  const lines = hunk.lines;
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];

    if (line.type === 'context') {
      rows.push({ kind: 'context', left: line, right: line });
      i += 1;
      continue;
    }

    if (line.type === 'meta') {
      rows.push({ kind: 'meta', left: line, right: null });
      i += 1;
      continue;
    }

    const dels: ParsedDiffLine[] = [];
    while (i < lines.length && lines[i].type === 'del') {
      dels.push(lines[i]);
      i += 1;
    }

    const adds: ParsedDiffLine[] = [];
    while (i < lines.length && lines[i].type === 'add') {
      adds.push(lines[i]);
      i += 1;
    }

    const pairedCount = Math.max(dels.length, adds.length);
    for (let k = 0; k < pairedCount; k += 1) {
      rows.push({
        kind: 'change',
        left: dels[k] ?? null,
        right: adds[k] ?? null,
      });
    }
  }

  return rows;
}
