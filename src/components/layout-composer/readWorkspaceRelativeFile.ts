import { isTauriEnvironment } from '../../lib/ipc';
import { ensureFilesResource, listFilesDirectory, readFilesText } from '../../lib/ipc/files';

interface CachedWorkspaceRoot {
  resourceId: string;
  rootEntryId: string;
}

const workspaceRootCache = new Map<string, CachedWorkspaceRoot>();

async function getWorkspaceRoot(workspaceId: string): Promise<CachedWorkspaceRoot | null> {
  const existing = workspaceRootCache.get(workspaceId);
  if (existing) return existing;
  const res = await ensureFilesResource(workspaceId);
  const cached: CachedWorkspaceRoot = {
    resourceId: res.resourceId,
    rootEntryId: res.root.entryId,
  };
  workspaceRootCache.set(workspaceId, cached);
  return cached;
}

export interface RelativeFileReadResult {
  relativePath: string;
  text: string;
  truncated?: boolean;
  resourceId?: string;
  entryId?: string;
  revision?: string;
  encoding?: string;
  lineEnding?: string;
  editable?: boolean;
}

/**
 * Resolves a workspace-relative path (e.g. `src/quota.ts` or `odd/tasks/spec.md`)
 * through Kite's safe sandboxed Files IPC and returns its UTF-8 text.
 */
export async function readWorkspaceRelativeFile(
  workspaceId: string,
  rawRelativePath: string
): Promise<RelativeFileReadResult | null> {
  if (!workspaceId || !isTauriEnvironment()) return null;
  const cleaned = rawRelativePath
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .trim();
  if (!cleaned || cleaned.includes('..')) return null;

  const segments = cleaned.split('/').filter(Boolean);
  if (segments.length === 0) return null;

  try {
    const root = await getWorkspaceRoot(workspaceId);
    if (!root) return null;

    let parentId = root.rootEntryId;
    let targetEntryId: string | null = null;

    for (let i = 0; i < segments.length; i += 1) {
      const seg = segments[i];
      const isLast = i === segments.length - 1;
      const dirRes = await listFilesDirectory(workspaceId, root.resourceId, parentId);
      const match = (dirRes.entries ?? []).find(
        (entry) =>
          entry.displayName === seg &&
          (isLast ? entry.kind === 'file' : entry.kind === 'directory')
      );
      if (!match) return null;
      if (isLast) {
        targetEntryId = match.entryId;
      } else {
        parentId = match.entryId;
      }
    }

    if (!targetEntryId) return null;
    const textRes = await readFilesText(workspaceId, root.resourceId, targetEntryId);
    return {
      relativePath: cleaned,
      text: textRes.text ?? '',
      truncated: Boolean((textRes as { truncated?: boolean }).truncated),
      resourceId: root.resourceId,
      entryId: targetEntryId,
      revision: textRes.revision,
      encoding: textRes.encoding,
      lineEnding: textRes.lineEnding,
      editable: textRes.editable,
    };
  } catch {
    workspaceRootCache.delete(workspaceId);
    return null;
  }
}

export async function listWorkspaceTopFiles(workspaceId: string): Promise<string[]> {
  if (!workspaceId || !isTauriEnvironment()) return [];
  try {
    const root = await getWorkspaceRoot(workspaceId);
    if (!root) return [];
    const dirRes = await listFilesDirectory(workspaceId, root.resourceId, root.rootEntryId);
    return (dirRes.entries ?? [])
      .filter((entry) => entry.kind === 'file')
      .map((entry) => entry.displayName)
      .sort((a, b) => a.localeCompare(b));
  } catch {
    return [];
  }
}

export function clearWorkspaceFileCacheForTests(): void {
  workspaceRootCache.clear();
}
