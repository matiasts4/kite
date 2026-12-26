import {
  remoteNodeFileDiff,
  remoteNodeGitPull,
  remoteNodeWorkspaceBranches,
  remoteNodeWorkspaceChanges,
} from '../ipc/remote';
import type { DiffData } from '../../components/views/chat/types';
import {
  MAX_FILE_DIFF_CACHE_ENTRIES,
  type WorkspaceChanges,
  type WorkspaceGitService,
} from '../../components/views/files/gitTypes';
import { parseRawPatchToDiffData } from '../../components/views/diffs/DiffInlineComments';
import { toGitFileChanges } from '../../components/views/remote/remoteWorkspaceUtils';
import {
  extractFileDiffText,
  normalizeWorkspaceChanges,
} from '../../hooks/remoteNodeSessionUtils';

const REMOTE_GIT_WRITE_UNSUPPORTED =
  'Remote node git mutations are read-only in Diffs. Commit from the remote thread or use Pull Back to review locally.';

function touchLru<K, V>(map: Map<K, V>, key: K): V | undefined {
  const value = map.get(key);
  if (value !== undefined) {
    map.delete(key);
    map.set(key, value);
  }
  return value;
}

function setLru<K, V>(map: Map<K, V>, key: K, value: V, maxEntries: number): void {
  map.delete(key);
  map.set(key, value);
  while (map.size > maxEntries) {
    const oldest = map.keys().next().value;
    if (oldest === undefined) break;
    map.delete(oldest);
  }
}

/**
 * `WorkspaceGitService` implementation routed over `kite-remote/v1` RPCs for a
 * paired Remote Node, allowing Kite's native `DiffsView` (DiffFileTree,
 * DiffCodeViewer, unified/split layout, inline review comments) to inspect VPS
 * changes without a parallel remote diffs component.
 */
export function createRemoteWorkspaceGitService(nodeId: string): WorkspaceGitService {
  const trimmedNodeId = nodeId.trim();
  const fileDiffCache = new Map<string, Promise<DiffData>>();

  const invalidateCache = () => {
    fileDiffCache.clear();
  };

  return {
    clearCache(): void {
      invalidateCache();
    },

    async readWorkspaceChanges(workspaceId: string): Promise<WorkspaceChanges> {
      const wsId = workspaceId.trim();
      if (!wsId) {
        return {
          isRepo: false,
          branch: null,
          files: [],
          workspacePrefix: '',
          upstream: null,
        };
      }

      const [changesRes, branchesRes] = await Promise.allSettled([
        remoteNodeWorkspaceChanges(trimmedNodeId, wsId),
        remoteNodeWorkspaceBranches(trimmedNodeId, wsId),
      ]);

      if (changesRes.status === 'rejected') {
        throw changesRes.reason;
      }

      const payload = changesRes.value;
      const mapped = toGitFileChanges(normalizeWorkspaceChanges(payload));
      const branch =
        payload.branch?.trim() ||
        (branchesRes.status === 'fulfilled' ? branchesRes.value.current?.trim() || null : null);

      return {
        isRepo: true,
        branch,
        files: mapped.files,
        workspacePrefix: '',
        upstream: payload.upstream ?? null,
      };
    },

    async readWorkspaceFileDiff(
      workspaceId: string,
      path: string,
      untracked: boolean
    ): Promise<DiffData> {
      const wsId = workspaceId.trim();
      const cacheKey = `${trimmedNodeId}:${wsId}:${path}:${untracked}`;
      const existing = touchLru(fileDiffCache, cacheKey);
      if (existing) return existing;

      const promise = remoteNodeFileDiff(trimmedNodeId, wsId, path, untracked)
        .then((res): DiffData => {
          if (res.binary) {
            return {
              lines: [
                {
                  kind: 'meta',
                  text: 'Binary file diff not shown',
                },
              ],
              truncated: Boolean(res.truncated),
              rawPatch: null,
            };
          }
          const rawPatch = extractFileDiffText(res) ?? '';
          const parsed = parseRawPatchToDiffData(rawPatch);
          return {
            ...parsed,
            truncated: Boolean(res.truncated || parsed.truncated),
            rawPatch,
          };
        })
        .catch((err) => {
          fileDiffCache.delete(cacheKey);
          throw err;
        });

      setLru(fileDiffCache, cacheKey, promise, MAX_FILE_DIFF_CACHE_ENTRIES);
      return promise;
    },

    async stageWorkspaceChanges(): Promise<WorkspaceChanges> {
      throw new Error(REMOTE_GIT_WRITE_UNSUPPORTED);
    },

    async stageAllWorkspaceChanges(): Promise<WorkspaceChanges> {
      throw new Error(REMOTE_GIT_WRITE_UNSUPPORTED);
    },

    async unstageWorkspaceChanges(): Promise<WorkspaceChanges> {
      throw new Error(REMOTE_GIT_WRITE_UNSUPPORTED);
    },

    async discardWorkspaceChanges(): Promise<WorkspaceChanges> {
      throw new Error(REMOTE_GIT_WRITE_UNSUPPORTED);
    },

    async commitWorkspaceChanges(): Promise<WorkspaceChanges> {
      throw new Error(REMOTE_GIT_WRITE_UNSUPPORTED);
    },

    async pullWorkspaceChanges(workspaceId: string): Promise<WorkspaceChanges> {
      invalidateCache();
      await remoteNodeGitPull(trimmedNodeId, workspaceId.trim());
      return this.readWorkspaceChanges(workspaceId);
    },

    async pushWorkspaceChanges(): Promise<WorkspaceChanges> {
      throw new Error(REMOTE_GIT_WRITE_UNSUPPORTED);
    },
  };
}
