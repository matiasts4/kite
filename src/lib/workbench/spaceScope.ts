export interface SpaceKeyInput {
  hostId?: string | null;
  workspaceId?: string | null;
  worktreePath?: string | null;
}

export type SpaceDockScopeKey = `space:${string}`;

export const DEFAULT_SPACE_KEY = 'ws:default';

/**
 * Normalizes a filesystem worktree path into a stable cross-platform identifier:
 * trims whitespace, converts backslashes to forward slashes, lowercases Windows
 * drive-letter prefixes (e.g. `C:/` -> `c:/`), and strips trailing slashes
 * except for POSIX root `/` or Windows drive root `c:/`.
 */
export function normalizeWorktreePath(path?: string | null): string | null {
  if (typeof path !== 'string') return null;
  let normalized = path.trim().replace(/\\/g, '/');
  if (!normalized) return null;
  if (/^[A-Za-z]:(\/|$)/.test(normalized)) {
    normalized = `${normalized[0].toLowerCase()}${normalized.slice(1)}`;
  }
  while (
    normalized.length > 1 &&
    normalized.endsWith('/') &&
    !/^[a-z]:\/$/.test(normalized)
  ) {
    normalized = normalized.slice(0, -1);
  }
  return normalized.length > 0 ? normalized : null;
}

/**
 * Resolves the canonical Option A Space key for a project / worktree / host tuple.
 */
export function resolveSpaceKey(input: SpaceKeyInput): string {
  const host = input.hostId?.trim();
  const isLocal = !host || host === 'local';
  const ws = input.workspaceId?.trim() || 'default';
  const wt = normalizeWorktreePath(input.worktreePath);
  const base = isLocal ? `ws:${ws}` : `node:${host}::ws:${ws}`;
  return wt ? `${base}::wt:${wt}` : base;
}

/**
 * Returns the workbench layout storage ID while preserving backward compatibility
 * with existing local `kite.workbench.layout.v1:<workspaceId>` entries.
 */
export function getSpaceWorkbenchStorageId(input: SpaceKeyInput): string | undefined {
  const host = input.hostId?.trim();
  const isLocal = !host || host === 'local';
  const wt = normalizeWorktreePath(input.worktreePath);
  if (isLocal && !wt) {
    return input.workspaceId?.trim() || undefined;
  }
  return resolveSpaceKey(input);
}

/**
 * Wraps a space key as a `DockScopeKey` (`space:<key>`), avoiding double prefixing.
 */
export function resolveSpaceDockScopeKey(spaceKey: string): SpaceDockScopeKey {
  const trimmed = typeof spaceKey === 'string' ? spaceKey.trim() : '';
  const unwrapped = trimmed.replace(/^(?:space:)+/, '').trim();
  return `space:${unwrapped || DEFAULT_SPACE_KEY}`;
}

/**
 * Extracts the underlying space key from a `space:<key>` dock scope key, or `null`.
 */
export function spaceKeyFromDockScopeKey(scopeKey: string): string | null {
  if (typeof scopeKey !== 'string' || !scopeKey.startsWith('space:')) {
    return null;
  }
  const key = scopeKey.slice('space:'.length).trim();
  return key.length > 0 ? key : null;
}

/**
 * Parses a canonical space key (or `space:`-prefixed dock scope key) back into
 * its `{ hostId, workspaceId, worktreePath }` components.
 */
export function parseSpaceKey(spaceKey: string): {
  hostId: string | null;
  workspaceId: string | null;
  worktreePath: string | null;
} {
  if (typeof spaceKey !== 'string') {
    return { hostId: null, workspaceId: null, worktreePath: null };
  }
  const trimmed = spaceKey.trim();
  const raw = trimmed.startsWith('space:') ? trimmed.slice('space:'.length).trim() : trimmed;
  if (!raw) {
    return { hostId: null, workspaceId: null, worktreePath: null };
  }

  let basePart = raw;
  let worktreePath: string | null = null;
  const wtMarkerIndex = raw.indexOf('::wt:');
  if (wtMarkerIndex !== -1) {
    basePart = raw.slice(0, wtMarkerIndex);
    worktreePath = normalizeWorktreePath(raw.slice(wtMarkerIndex + '::wt:'.length));
  }

  let hostId: string | null = null;
  let wsPart = basePart;
  if (basePart.startsWith('node:')) {
    const wsMarkerIndex = basePart.indexOf('::ws:');
    if (wsMarkerIndex !== -1) {
      const parsedHost = basePart.slice('node:'.length, wsMarkerIndex).trim();
      hostId = parsedHost && parsedHost !== 'local' ? parsedHost : null;
      wsPart = basePart.slice(wsMarkerIndex + 2);
    } else {
      const parsedHost = basePart.slice('node:'.length).trim();
      hostId = parsedHost && parsedHost !== 'local' ? parsedHost : null;
      wsPart = '';
    }
  }

  let workspaceId: string | null = null;
  if (wsPart.startsWith('ws:')) {
    const parsedWs = wsPart.slice('ws:'.length).trim();
    workspaceId = parsedWs.length > 0 ? parsedWs : null;
  } else if (!hostId && wtMarkerIndex === -1 && wsPart.trim().length > 0) {
    return { hostId: null, workspaceId: null, worktreePath: null };
  }

  return { hostId, workspaceId, worktreePath };
}
