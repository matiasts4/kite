import { useEffect, useState } from 'react';
import { getGitWorktreeDiff, type GitWorktreeDiffDto } from '../../../../lib/ipc/gitWorkbench';
import type { DiffData, DiffLine } from '../../chat/types';
import type { GitFileChange } from '../../files/gitTypes';

export interface LoadedWorktreeDiff {
  files: GitFileChange[];
  fullDiff: DiffData | null;
  fileDiffs: Record<string, DiffData>;
}

const HUNK_RE = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/;
const DIFF_HEADER_RE = /^diff --git a\/(.+?) b\/(.+)$/;

export function parseUnifiedPatchToDiffData(patch: string, truncated = false): DiffData | null {
  const normalized = patch.replace(/\r\n/g, '\n');
  if (!normalized.trim()) return null;
  const lines: DiffLine[] = [];
  let oldLine = 0;
  let newLine = 0;
  let inHunk = false;

  for (const raw of normalized.split('\n')) {
    const hunkMatch = raw.match(HUNK_RE);
    if (hunkMatch) {
      oldLine = Number(hunkMatch[1]);
      newLine = Number(hunkMatch[2]);
      inHunk = true;
      lines.push({ kind: 'hunk', oldNumber: null, newNumber: null, text: raw });
      continue;
    }
    if (
      raw.startsWith('diff --git ') ||
      raw.startsWith('index ') ||
      raw.startsWith('--- ') ||
      raw.startsWith('+++ ') ||
      raw.startsWith('new file mode ') ||
      raw.startsWith('deleted file mode ')
    ) {
      inHunk = false;
      lines.push({ kind: 'meta', oldNumber: null, newNumber: null, text: raw });
      continue;
    }
    if (!inHunk) {
      if (raw.length > 0) {
        lines.push({ kind: 'meta', oldNumber: null, newNumber: null, text: raw });
      }
      continue;
    }
    if (raw.startsWith('+')) {
      lines.push({ kind: 'added', oldNumber: null, newNumber: newLine, text: raw.slice(1) });
      newLine += 1;
    } else if (raw.startsWith('-')) {
      lines.push({ kind: 'removed', oldNumber: oldLine, newNumber: null, text: raw.slice(1) });
      oldLine += 1;
    } else {
      const text = raw.startsWith(' ') ? raw.slice(1) : raw;
      lines.push({ kind: 'context', oldNumber: oldLine, newNumber: newLine, text });
      oldLine += 1;
      newLine += 1;
    }
  }

  return { lines, truncated, rawPatch: normalized };
}

function splitPatchByFile(patch: string): Record<string, string> {
  const normalized = patch.replace(/\r\n/g, '\n');
  const sections: Record<string, string> = {};
  let currentPath: string | null = null;
  let buffer: string[] = [];

  const flush = () => {
    if (currentPath && buffer.length > 0) {
      sections[currentPath] = buffer.join('\n');
    }
  };

  for (const line of normalized.split('\n')) {
    const match = line.match(DIFF_HEADER_RE);
    if (match) {
      flush();
      currentPath = match[2];
      buffer = [line];
    } else if (currentPath) {
      buffer.push(line);
    }
  }
  flush();
  return sections;
}

export function hydrateWorktreeDiffDto(dto: GitWorktreeDiffDto): LoadedWorktreeDiff {
  const files: GitFileChange[] = dto.files.map((file) => ({
    path: file.path,
    status: file.deletions === 0 && file.additions > 0 ? 'added' : 'modified',
    oldPath: null,
    staged: false,
    unstaged: true,
  }));

  const fullDiff = parseUnifiedPatchToDiffData(dto.patch, dto.patchTruncated);
  const perFileRaw = splitPatchByFile(dto.patch);
  const fileDiffs: Record<string, DiffData> = {};
  for (const [path, section] of Object.entries(perFileRaw)) {
    const parsed = parseUnifiedPatchToDiffData(section, dto.patchTruncated);
    if (parsed) {
      fileDiffs[path] = parsed;
    }
  }

  return { files, fullDiff, fileDiffs };
}

export function useTriageWorktreeDiff(
  worktreePath: string | null | undefined,
  refreshSeq = 0,
) {
  const [cache, setCache] = useState<Record<string, LoadedWorktreeDiff>>({});
  const [loadingPath, setLoadingPath] = useState<string | null>(null);

  const normalizedPath = worktreePath?.trim() || null;
  const cacheKey = normalizedPath ? `${refreshSeq}:${normalizedPath}` : null;
  const cached = cacheKey ? cache[cacheKey] ?? null : null;

  useEffect(() => {
    if (!normalizedPath || !cacheKey || cached) return;
    let active = true;
    setLoadingPath(cacheKey);

    void getGitWorktreeDiff(normalizedPath)
      .then((dto) => {
        if (!active || !dto) return;
        const hydrated = hydrateWorktreeDiffDto(dto);
        setCache((prev) => ({ ...prev, [cacheKey]: hydrated }));
      })
      .catch((err: unknown) => {
        console.warn('[useTriageWorktreeDiff] Failed to load worktree diff:', err);
      })
      .finally(() => {
        if (active) {
          setLoadingPath((prev) => (prev === cacheKey ? null : prev));
        }
      });

    return () => {
      active = false;
    };
  }, [normalizedPath, cacheKey, cached]);

  return {
    loadedDiff: cached,
    loadingDiff: Boolean(cacheKey && loadingPath === cacheKey && !cached),
  };
}
