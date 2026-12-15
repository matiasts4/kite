// Kite Code — Target Workspace Resolver for Cross-Project Operator Actions (S2)
// Resolves optional `workspaceId` / `workspaceQuery` against registered Kite workspaces
// without dispatching `kite:select-workspace` or altering the user's active UI workspace.

import { invokeCommand } from '../../../ipc';
import type { RegisteredWorkspaceSummary, TurnContext } from '../../contract';

export interface WorkspaceCandidate {
  id: string;
  name: string;
  path?: string;
}

export type TargetWorkspaceResolution =
  | {
      ok: true;
      workspaceId?: string;
      workspaceName?: string;
      workspacePath?: string;
      isCrossProject: boolean;
    }
  | {
      ok: false;
      error: 'workspace_not_found';
      summaryEs: string;
      availableWorkspaces: string[];
    };

function toCandidate(raw: unknown): WorkspaceCandidate | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Record<string, unknown>;
  const id = typeof obj.id === 'string' ? obj.id.trim() : '';
  if (!id) return null;
  const name =
    (typeof obj.name === 'string' && obj.name.trim()) ||
    (typeof obj.displayName === 'string' && obj.displayName.trim()) ||
    (typeof obj.title === 'string' && obj.title.trim()) ||
    id;
  const path =
    (typeof obj.path === 'string' && obj.path.trim()) ||
    (typeof obj.rootPath === 'string' && obj.rootPath.trim()) ||
    undefined;
  return { id, name, ...(path ? { path } : {}) };
}

export function readCachedWorkspaceCandidates(): WorkspaceCandidate[] {
  if (typeof window === 'undefined') return [];
  try {
    const legacyPrefix = ['bm', 'one'].join('');
    const raw =
      localStorage.getItem('kite.cached_workspaces') ||
      localStorage.getItem(`${legacyPrefix}.cached_workspaces`);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .map(toCandidate)
      .filter((candidate): candidate is WorkspaceCandidate => candidate !== null);
  } catch {
    return [];
  }
}

export async function listRegisteredWorkspaceCandidates(
  context?: TurnContext
): Promise<WorkspaceCandidate[]> {
  const fromContext: WorkspaceCandidate[] = Array.isArray(context?.registeredWorkspaces)
    ? context.registeredWorkspaces
        .map((ws) => toCandidate(ws))
        .filter((ws): ws is WorkspaceCandidate => ws !== null)
    : [];

  let fromBackend: WorkspaceCandidate[] = [];
  if (typeof invokeCommand === 'function') {
    try {
      const res = await invokeCommand<unknown>('bootstrap');
      const rawList = Array.isArray(res)
        ? res
        : Array.isArray((res as { workspaces?: unknown[] } | null)?.workspaces)
          ? (res as { workspaces: unknown[] }).workspaces
          : [];
      fromBackend = rawList
        .map(toCandidate)
        .filter((candidate): candidate is WorkspaceCandidate => candidate !== null);
    } catch {
      // Fallback to context / cached workspaces
    }
  }

  const fromCache = readCachedWorkspaceCandidates();
  const merged = new Map<string, WorkspaceCandidate>();
  for (const ws of [...fromContext, ...fromBackend, ...fromCache]) {
    if (!merged.has(ws.id)) {
      merged.set(ws.id, ws);
    } else {
      const existing = merged.get(ws.id)!;
      if (!existing.path && ws.path) {
        merged.set(ws.id, { ...existing, path: ws.path });
      }
    }
  }

  if (context?.workspaceId && !merged.has(context.workspaceId)) {
    merged.set(context.workspaceId, {
      id: context.workspaceId,
      name: context.workspaceName || context.workspaceId,
      ...(context.workspacePath ? { path: context.workspacePath } : {}),
    });
  }

  return Array.from(merged.values());
}

export function pathBasename(path?: string): string | undefined {
  if (!path) return undefined;
  const parts = path.replace(/\\/g, '/').split('/').filter(Boolean);
  return parts.length > 0 ? parts[parts.length - 1] : undefined;
}

function matchWorkspaceCandidate(
  workspaces: WorkspaceCandidate[],
  query: string
): WorkspaceCandidate | undefined {
  const norm = query.trim().toLowerCase();
  if (!norm) return undefined;

  const exact = workspaces.find(
    (ws) =>
      ws.name.toLowerCase() === norm ||
      ws.id.toLowerCase() === norm ||
      pathBasename(ws.path)?.toLowerCase() === norm
  );
  if (exact) return exact;

  return workspaces.find((ws) => {
    const basename = pathBasename(ws.path)?.toLowerCase();
    return (
      ws.name.toLowerCase().includes(norm) ||
      norm.includes(ws.name.toLowerCase()) ||
      ws.id.toLowerCase().includes(norm) ||
      Boolean(basename && (basename.includes(norm) || norm.includes(basename)))
    );
  });
}

export function toRegisteredWorkspaceSummary(
  ws: WorkspaceCandidate,
  activeWorkspaceId?: string
): RegisteredWorkspaceSummary {
  return {
    id: ws.id,
    name: ws.name,
    ...(ws.path ? { path: ws.path } : {}),
    isActive: Boolean(activeWorkspaceId && ws.id === activeWorkspaceId),
  };
}

/**
 * Resolves an optional target workspace (`workspaceId` or `workspaceQuery`) for delegation
 * and read-only inspection actions without switching the user's active UI workspace.
 */
export async function resolveTargetWorkspace(
  action: { workspaceId?: string; workspaceQuery?: string },
  context?: TurnContext
): Promise<TargetWorkspaceResolution> {
  const explicitId = action.workspaceId?.trim() || '';
  const explicitQuery = action.workspaceQuery?.trim() || '';

  if (!explicitId && !explicitQuery) {
    return {
      ok: true,
      workspaceId: context?.workspaceId,
      workspaceName: context?.workspaceName,
      workspacePath: context?.workspacePath,
      isCrossProject: false,
    };
  }

  const candidates = await listRegisteredWorkspaceCandidates(context);

  if (explicitId) {
    const byId = candidates.find(
      (ws) => ws.id === explicitId || ws.id.toLowerCase() === explicitId.toLowerCase()
    );
    const resolvedId = byId?.id || explicitId;
    return {
      ok: true,
      workspaceId: resolvedId,
      workspaceName:
        byId?.name || (resolvedId === context?.workspaceId ? context?.workspaceName : undefined),
      workspacePath:
        byId?.path || (resolvedId === context?.workspaceId ? context?.workspacePath : undefined),
      isCrossProject: Boolean(context?.workspaceId && resolvedId !== context.workspaceId),
    };
  }

  const matched = matchWorkspaceCandidate(candidates, explicitQuery);
  if (matched) {
    return {
      ok: true,
      workspaceId: matched.id,
      workspaceName: matched.name,
      workspacePath: matched.path,
      isCrossProject: Boolean(context?.workspaceId && matched.id !== context.workspaceId),
    };
  }

  const availableNames = candidates.map((w) => w.name);
  const listText =
    availableNames.length > 0
      ? ` Proyectos disponibles: ${availableNames.slice(0, 8).join(', ')}.`
      : ' No hay workspaces registrados disponibles.';

  return {
    ok: false,
    error: 'workspace_not_found',
    summaryEs: `No encontré ningún proyecto registrado que coincida con "${explicitQuery}".${listText}`,
    availableWorkspaces: availableNames,
  };
}
