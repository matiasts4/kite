import type { HostProfile, RemoteThreadSummary, RemoteWorkspaceInfo } from '../ipc/remote';
import {
  createEmptyEntry,
  type CachedRemoteThreadEntry,
  type RemoteNodeCacheEntry,
} from './remoteNodeStorePatchers';

export const REMOTE_NODE_CACHE_STORAGE_KEY = 'kite.remoteNodeCache.v1';
const PERSIST_MAX_BYTES = 512 * 1024;
const PERSIST_MAX_SUMMARIES_PER_NODE = 100;
const PERSIST_MAX_THREADS_PER_NODE = 8;
const PERSIST_MAX_ITEMS_PER_THREAD = 30;

interface PersistedNodeSnapshot {
  workspaces: RemoteWorkspaceInfo[];
  threads: RemoteThreadSummary[];
  hostProfile: HostProfile | null;
  lastEventSeq: number;
  threadOrder: string[];
  threadDetails: Record<string, CachedRemoteThreadEntry>;
}

interface PersistedCachePayload {
  version: 1;
  nodes: Record<string, PersistedNodeSnapshot>;
}

function getStorage(): Storage | null {
  try {
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch {
    // Ignore restricted storage environments.
  }
  return null;
}

export function hydrateRemoteNodeCacheFromStorage(): {
  entries: Record<string, RemoteNodeCacheEntry>;
  threadOrderByNode: Map<string, string[]>;
} {
  const entries: Record<string, RemoteNodeCacheEntry> = {};
  const threadOrderByNode = new Map<string, string[]>();
  const storage = getStorage();
  if (!storage) return { entries, threadOrderByNode };

  try {
    const raw = storage.getItem(REMOTE_NODE_CACHE_STORAGE_KEY);
    if (!raw) return { entries, threadOrderByNode };
    const parsed = JSON.parse(raw) as Partial<PersistedCachePayload>;
    if (!parsed || parsed.version !== 1 || !parsed.nodes || typeof parsed.nodes !== 'object') {
      return { entries, threadOrderByNode };
    }
    for (const [nodeId, snap] of Object.entries(parsed.nodes)) {
      if (!snap || typeof snap !== 'object') continue;
      const entry = createEmptyEntry(nodeId);
      entry.workspaces = Array.isArray(snap.workspaces) ? snap.workspaces : [];
      entry.threads = Array.isArray(snap.threads) ? snap.threads : [];
      entry.hostProfile = snap.hostProfile ?? null;
      entry.lastEventSeq = typeof snap.lastEventSeq === 'number' ? snap.lastEventSeq : 0;
      const details: Record<string, CachedRemoteThreadEntry> = {};
      if (snap.threadDetails && typeof snap.threadDetails === 'object') {
        for (const [threadId, cached] of Object.entries(snap.threadDetails)) {
          if (!cached || !cached.detail || typeof cached.detail !== 'object') continue;
          details[threadId] = {
            detail: cached.detail,
            fetchedAtMs: typeof cached.fetchedAtMs === 'number' ? cached.fetchedAtMs : 0,
            hydratedFromDisk: true,
            tailLimit: cached.tailLimit ?? null,
            streamingDelta: '',
            syncing: false,
          };
        }
      }
      entry.threadDetails = details;
      entries[nodeId] = entry;
      threadOrderByNode.set(
        nodeId,
        Array.isArray(snap.threadOrder)
          ? snap.threadOrder.filter((id) => Boolean(details[id]))
          : Object.keys(details)
      );
    }
  } catch (err) {
    console.warn('[remoteNodeStore] Failed to hydrate persisted cache:', err);
  }

  return { entries, threadOrderByNode };
}

export function persistRemoteNodeCacheToStorage(
  entries: Record<string, RemoteNodeCacheEntry>,
  threadOrderByNode: Map<string, string[]>
): void {
  const storage = getStorage();
  if (!storage) return;

  try {
    const payload: PersistedCachePayload = { version: 1, nodes: {} };
    for (const [nodeId, entry] of Object.entries(entries)) {
      const order = threadOrderByNode.get(nodeId) ?? Object.keys(entry.threadDetails);
      const keptThreadIds = order.slice(0, PERSIST_MAX_THREADS_PER_NODE);
      const threadDetails: Record<string, CachedRemoteThreadEntry> = {};
      for (const threadId of keptThreadIds) {
        const cached = entry.threadDetails[threadId];
        if (!cached) continue;
        const items = Array.isArray(cached.detail.items)
          ? cached.detail.items.slice(-PERSIST_MAX_ITEMS_PER_THREAD)
          : [];
        threadDetails[threadId] = {
          detail: {
            ...cached.detail,
            items,
            truncated:
              cached.detail.truncated ||
              (Array.isArray(cached.detail.items) &&
                cached.detail.items.length > PERSIST_MAX_ITEMS_PER_THREAD),
          },
          fetchedAtMs: cached.fetchedAtMs,
          hydratedFromDisk: true,
          tailLimit: cached.tailLimit,
          streamingDelta: '',
          syncing: false,
        };
      }
      payload.nodes[nodeId] = {
        workspaces: entry.workspaces,
        threads: entry.threads.slice(0, PERSIST_MAX_SUMMARIES_PER_NODE),
        hostProfile: entry.hostProfile,
        lastEventSeq: entry.lastEventSeq,
        threadOrder: keptThreadIds,
        threadDetails,
      };
    }

    let serialized = JSON.stringify(payload);
    while (serialized.length > PERSIST_MAX_BYTES) {
      let evicted = false;
      for (const snap of Object.values(payload.nodes)) {
        if (snap.threadOrder.length > 0) {
          const oldest = snap.threadOrder.pop();
          if (oldest) {
            delete snap.threadDetails[oldest];
            evicted = true;
            break;
          }
        }
      }
      if (!evicted) {
        for (const snap of Object.values(payload.nodes)) {
          if (snap.threads.length > 20) {
            snap.threads = snap.threads.slice(0, 20);
            evicted = true;
            break;
          }
        }
      }
      if (!evicted) break;
      serialized = JSON.stringify(payload);
    }

    storage.setItem(REMOTE_NODE_CACHE_STORAGE_KEY, serialized);
  } catch (err) {
    console.warn('[remoteNodeStore] Failed to persist cache:', err);
  }
}
