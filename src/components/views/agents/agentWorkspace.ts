import type { AgentProfile, Workspace } from '../../../types';

export type WorkspaceLike = Pick<Workspace, 'id'> & {
  displayName?: string;
  name?: string;
  path?: string;
};

export function workspaceLabel(ws: WorkspaceLike | null | undefined): string {
  if (!ws) return '';
  return ws.displayName || ws.name || ws.path || ws.id;
}

export function workspacePathValue(ws: WorkspaceLike | null | undefined): string | null {
  if (!ws) return null;
  return ws.path || ws.displayName || ws.name || null;
}

export function normalizeComparableFsPath(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return '';
  const withoutVerbatim = trimmed.startsWith('\\\\?\\') ? trimmed.slice(4) : trimmed;
  const slashed = withoutVerbatim.replace(/\\/g, '/').replace(/\/+$/, '');
  return slashed.toLowerCase();
}

export function matchWorkspaceForPlace(
  place: string,
  workspaces: WorkspaceLike[],
): WorkspaceLike | undefined {
  const clean = place.trim();
  if (!clean) return undefined;
  const cleanLower = clean.toLowerCase();
  const cleanPath = normalizeComparableFsPath(clean);
  return workspaces.find((ws) => {
    if (ws.id === clean) return true;
    if ((ws.displayName ?? '').trim().toLowerCase() === cleanLower) return true;
    if ((ws.name ?? '').trim().toLowerCase() === cleanLower) return true;
    if (ws.path && cleanPath) {
      return normalizeComparableFsPath(ws.path) === cleanPath;
    }
    return false;
  });
}

export function resolveAgentDefaultWorkspaceId(
  agent: Pick<AgentProfile, 'placeDisplayNames'> | null | undefined,
  workspaces: WorkspaceLike[],
  fallbackWorkspaceId: string | null = null,
): string | null {
  const places = agent?.placeDisplayNames ?? [];
  for (const place of places) {
    const matched = matchWorkspaceForPlace(place, workspaces);
    if (matched) return matched.id;
  }
  return fallbackWorkspaceId;
}

export function isPlaceResolved(place: string, workspaces: WorkspaceLike[]): boolean {
  const clean = place.trim();
  if (!clean) return false;
  if (matchWorkspaceForPlace(clean, workspaces)) return true;
  // Absolute path on Windows (e.g. C:\..., \\server\share) or POSIX (/...)
  return /^[a-zA-Z]:[\\/]/.test(clean) || clean.startsWith('\\\\') || clean.startsWith('/');
}

export function workspaceSelectRows(workspaces: WorkspaceLike[]): Array<{
  id: string;
  title: string;
  detail?: string;
}> {
  return workspaces.map((w) => ({
    id: w.id,
    title: workspaceLabel(w),
    ...(w.path ? { detail: w.path } : {}),
  }));
}
