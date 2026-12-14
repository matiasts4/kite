import type { RemoteWorkspaceInfo } from '../ipc/remote';

export interface LocalWorkspaceMatchCandidate {
  id: string;
  displayName: string;
  path?: string | null;
  gitRemote?: string | null;
}

export interface RemoteWorkspaceMatchResult {
  localWorkspaceId: string | null;
  matchKind: 'git-remote' | 'basename' | 'unmatched';
  virtualKey: string;
}

/**
 * Normalizes a Git remote URL or SCP-style remote into `host/path` lowercase form
 * with credentials, protocol, port, and trailing `.git` stripped.
 */
export function normalizeGitRemote(raw?: string | null): string | null {
  if (typeof raw !== 'string') return null;
  let value = raw.trim();
  if (!value) return null;

  // Strip scheme (e.g., https://, http://, ssh://, git://, git+ssh://)
  value = value.replace(/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//, '');

  // Strip userinfo (e.g., git@, user:pass@, oauth2:token@)
  const slashIdx = value.indexOf('/');
  const authorityEnd = slashIdx === -1 ? value.length : slashIdx;
  const atIdx = value.lastIndexOf('@', authorityEnd);
  if (atIdx !== -1) {
    value = value.slice(atIdx + 1);
  }

  // Convert SCP-style `host:org/repo` -> `host/org/repo`, or strip explicit `:port/`
  if (/^[^/:]+:\d+(\/|$)/.test(value)) {
    value = value.replace(/:(\d+)(?=\/|$)/, '');
  } else {
    value = value.replace(/^([^/:]+):([^/])/, '$1/$2');
  }

  // Normalize slashes, trailing `.git`, and case
  value = value.replace(/\\+/g, '/').replace(/\/+$/, '');
  value = value.replace(/\.git$/i, '').replace(/\/+$/, '');
  value = value.toLowerCase();

  return value || null;
}

/**
 * Extracts and normalizes the final folder/project segment from a POSIX or Windows path or name.
 */
export function normalizeWorkspaceBasename(pathOrName?: string | null): string | null {
  if (typeof pathOrName !== 'string') return null;
  const trimmed = pathOrName.trim().replace(/[\\/]+$/, '');
  if (!trimmed) return null;
  const segments = trimmed.split(/[\\/]+/).filter(Boolean);
  const last = segments[segments.length - 1];
  if (!last) return null;
  return last.toLowerCase();
}

/**
 * Matches a remote workspace against local workspaces using normalized Git remote first,
 * then folder basename, falling back to a deterministic virtual key for remote-only repos.
 */
export function matchRemoteWorkspaceToLocal(
  remoteWs: RemoteWorkspaceInfo,
  localWorkspaces: LocalWorkspaceMatchCandidate[]
): RemoteWorkspaceMatchResult {
  const remoteGit = normalizeGitRemote(remoteWs.gitRemote);
  if (remoteGit) {
    const gitMatch = localWorkspaces.find(
      (local) => normalizeGitRemote(local.gitRemote) === remoteGit
    );
    if (gitMatch) {
      return {
        localWorkspaceId: gitMatch.id,
        matchKind: 'git-remote',
        virtualKey: `local:${gitMatch.id}`,
      };
    }
  }

  const remoteCandidates = [
    normalizeWorkspaceBasename(remoteWs.path),
    normalizeWorkspaceBasename(remoteWs.displayName),
    normalizeWorkspaceBasename(remoteWs.name),
  ].filter((v): v is string => Boolean(v));

  if (remoteCandidates.length > 0) {
    const baseMatch = localWorkspaces.find((local) => {
      const localPathBase = normalizeWorkspaceBasename(local.path);
      const localNameBase = normalizeWorkspaceBasename(local.displayName);
      return remoteCandidates.some(
        (candidate) => candidate === localPathBase || candidate === localNameBase
      );
    });
    if (baseMatch) {
      return {
        localWorkspaceId: baseMatch.id,
        matchKind: 'basename',
        virtualKey: `local:${baseMatch.id}`,
      };
    }
  }

  const fallbackIdentity = remoteGit ?? remoteCandidates[0] ?? remoteWs.id;
  return {
    localWorkspaceId: null,
    matchKind: 'unmatched',
    virtualKey: `remote:${fallbackIdentity}`,
  };
}

/**
 * Builds a composite key identifying a remote thread on a specific node.
 */
export function buildRemoteThreadKey(nodeId: string, threadId: string): string {
  return `${nodeId}::${threadId}`;
}

/**
 * Parses a composite remote thread key back into `{ nodeId, threadId }`.
 */
export function parseRemoteThreadKey(
  key: string
): { nodeId: string; threadId: string } | null {
  if (typeof key !== 'string') return null;
  const idx = key.indexOf('::');
  if (idx <= 0) return null;
  const nodeId = key.slice(0, idx).trim();
  const threadId = key.slice(idx + 2).trim();
  if (!nodeId || !threadId) return null;
  return { nodeId, threadId };
}
