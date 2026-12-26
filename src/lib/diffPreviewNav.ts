import { dispatchPanelCommand, runWithLegacyShimEvent } from './panels/panelCommands';

export interface DiffPreviewRequest {
  workspaceId?: string | null;
  workspaceName?: string | null;
  focusPaths?: string[];
  selectedPath?: string | null;
  viewMode?: 'focused' | 'stream';
}

export const OPEN_RIGHT_DOCK_DIFFS_EVENT = 'kite:open-right-dock-diffs';
export const OPEN_DIFFS_EVENT = 'kite:open-diffs';

let pendingDiffRequest: DiffPreviewRequest | null = null;

export function openDiffsInRightDock(req: DiffPreviewRequest = {}) {
  pendingDiffRequest = { ...req };
  dispatchPanelCommand({
    type: 'panel.open',
    panelId: 'diffs',
    region: 'right-dock',
    source: 'legacy-nav',
    payload: pendingDiffRequest as Record<string, unknown>,
  });

  if (typeof window === 'undefined') return;
  runWithLegacyShimEvent(OPEN_RIGHT_DOCK_DIFFS_EVENT, () => {
    window.dispatchEvent(
      new CustomEvent<DiffPreviewRequest>(OPEN_RIGHT_DOCK_DIFFS_EVENT, {
        detail: pendingDiffRequest ?? undefined,
      })
    );
    window.dispatchEvent(
      new CustomEvent<DiffPreviewRequest>(OPEN_DIFFS_EVENT, {
        detail: pendingDiffRequest ?? undefined,
      })
    );
  });
}

export function consumePendingDiffPreview(): DiffPreviewRequest | null {
  const req = pendingDiffRequest;
  pendingDiffRequest = null;
  return req;
}

export function peekPendingDiffPreview(): DiffPreviewRequest | null {
  return pendingDiffRequest;
}

function normalizePath(raw: string): string {
  return raw
    .trim()
    .replace(/^file:\/\//i, '')
    .replace(/^\\\\\?\\/, '')
    .replace(/\\/g, '/')
    .replace(/\/+$/, '')
    .replace(/^\.\//, '');
}

export function stripSubagentWorktreePrefix(normalizedPath: string): string {
  return normalizedPath.replace(/(?:^|\/)\.kite\/worktrees\/[^/]+\//i, (match) =>
    match.startsWith('/') ? '/' : ''
  );
}

const REPO_PATH_ANCHORS = new Set([
  'src',
  'src-tauri',
  'crates',
  'packages',
  'apps',
  'odd',
  'docs',
  'tests',
  'test',
  'scripts',
  'public',
  'server',
  'config',
  'lib',
  'components',
  '.agents',
  '.github',
]);

function stripWorkspacePrefixDetailed(
  filePath: string,
  workspaceName?: string | null
): { stripped: string; confident: boolean } {
  const normalized = stripSubagentWorktreePrefix(normalizePath(filePath));
  if (!normalized) return { stripped: '', confident: false };
  if (!/^[A-Za-z]:\//.test(normalized) && !normalized.startsWith('/')) {
    return { stripped: normalized, confident: true };
  }

  const parts = normalized.split('/').filter(Boolean);
  const cleanWs = workspaceName?.trim().toLowerCase();
  if (cleanWs) {
    for (let i = parts.length - 2; i >= 0; i -= 1) {
      if (parts[i].toLowerCase() === cleanWs) {
        return { stripped: parts.slice(i + 1).join('/'), confident: true };
      }
    }
  }

  for (let i = parts.length - 2; i >= 0; i -= 1) {
    if (REPO_PATH_ANCHORS.has(parts[i])) {
      return { stripped: parts.slice(i).join('/'), confident: true };
    }
  }

  return { stripped: parts[parts.length - 1] || normalized, confident: false };
}

/**
 * Strips the host filesystem prefix before `workspaceName` (or falls back to
 * repo anchor segments) so workspace-relative paths stay concise.
 */
export function stripWorkspacePathPrefix(filePath: string, workspaceName?: string | null): string {
  return stripWorkspacePrefixDetailed(filePath, workspaceName).stripped;
}

/**
 * Maps absolute or relative turn file paths onto exact `GitFileChange.path` entries
 * in the open workspace repository.
 */
export function resolveRepoDiffPaths(
  candidates: string[],
  repoPaths: string[],
  workspaceName?: string | null,
  workspacePrefix?: string | null
): string[] {
  if (candidates.length === 0 || repoPaths.length === 0) return [];
  const normRepo = repoPaths.map((p) => ({
    raw: p,
    norm: normalizePath(p),
    lower: normalizePath(p).toLowerCase(),
  }));
  const cleanPrefix = workspacePrefix ? normalizePath(workspacePrefix).replace(/^\//, '') : '';
  const resolved: string[] = [];
  const seen = new Set<string>();

  for (const rawCandidate of candidates) {
    const { stripped: relFromWs, confident } = stripWorkspacePrefixDetailed(
      rawCandidate,
      workspaceName
    );
    const strippedFull = stripSubagentWorktreePrefix(normalizePath(rawCandidate));
    const fullNorm = normalizePath(rawCandidate);
    const primaryCandidates = Array.from(
      new Set([confident ? relFromWs : '', strippedFull, fullNorm].filter(Boolean))
    );
    const fallbackBasename = !confident && relFromWs ? relFromWs.toLowerCase() : null;

    let bestMatch: { raw: string; score: number } | null = null;
    for (const entry of normRepo) {
      const repoVariants = cleanPrefix
        ? [entry.lower, `${cleanPrefix.toLowerCase()}/${entry.lower}`]
        : [entry.lower];

      for (const candidate of primaryCandidates) {
        const candLower = candidate.toLowerCase();
        for (const repoVariant of repoVariants) {
          if (candLower === repoVariant) {
            const score = 10_000 + repoVariant.length;
            if (!bestMatch || score > bestMatch.score) {
              bestMatch = { raw: entry.raw, score };
            }
          } else if (candLower.endsWith(`/${repoVariant}`)) {
            const score = 1_000 + repoVariant.length;
            if (!bestMatch || score > bestMatch.score) {
              bestMatch = { raw: entry.raw, score };
            }
          }
        }
      }

      if (fallbackBasename) {
        for (const repoVariant of repoVariants) {
          if (fallbackBasename === repoVariant) {
            const score = 10 + repoVariant.length;
            if (!bestMatch || score > bestMatch.score) {
              bestMatch = { raw: entry.raw, score };
            }
          }
        }
      }
    }

    if (bestMatch && !seen.has(bestMatch.raw)) {
      seen.add(bestMatch.raw);
      resolved.push(bestMatch.raw);
    }
  }

  return resolved;
}
