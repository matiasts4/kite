import { useEffect, useMemo, useSyncExternalStore } from 'react';
import {
  callRemoteNodeRpc,
  onRemoteNodeEvent,
  onRemoteNodesChanged,
  remoteNodeBootstrap,
  remoteNodeListThreads,
  remoteNodeLoadThread,
  remoteNodeReplayEvents,
  type RemoteLiveRunInfo,
  type RemoteNodeEventEnvelope,
  type RemoteNodeInfo,
  type RemoteNodeStatus,
  type RemoteThreadDetail,
  type RemoteThreadSummary,
} from '../ipc/remote';
import {
  buildThreadListParams,
  extractErrorMessage,
  type RemoteThreadFilter,
} from '../../hooks/remoteNodeSessionUtils';
import { buildRemoteThreadKey } from './workspaceMatcher';
import {
  createEmptyEntry,
  DEFAULT_THREAD_TAIL_ITEMS,
  normalizeReplayedEvent,
  patchThreadDetailWithDeltaEvents,
  patchThreadDetailWithItem,
  reduceRemoteNodeEvent,
  type CachedRemoteThreadEntry,
  type RemoteNodeCacheEntry,
  type RemoteNodeSyncState,
} from './remoteNodeStorePatchers';
import {
  hydrateRemoteNodeCacheFromStorage,
  persistRemoteNodeCacheToStorage,
  REMOTE_NODE_CACHE_STORAGE_KEY,
} from './remoteNodeStorePersist';

export {
  patchThreadDetailWithDeltaEvents,
  patchThreadDetailWithItem,
  REMOTE_NODE_CACHE_STORAGE_KEY,
  type CachedRemoteThreadEntry,
  type RemoteNodeCacheEntry,
  type RemoteNodeSyncState,
};

export const MAX_CACHED_THREADS_PER_NODE = 24;
const PERSIST_DEBOUNCE_MS = 450;
const THREAD_REVALIDATE_STALE_MS = 15_000;
const THREAD_PREFETCH_STALE_MS = 30_000;
const NODE_HYDRATE_STALE_MS = 15_000;
const EVENT_REFRESH_DEBOUNCE_MS = 45;

class RemoteNodeStoreImpl {
  private entries: Record<string, RemoteNodeCacheEntry> = {};
  private threadOrderByNode = new Map<string, string[]>();
  private listeners = new Set<() => void>();
  private nodeStatuses = new Map<string, RemoteNodeStatus>();
  private inFlightBootstrap = new Map<string, Promise<RemoteNodeCacheEntry | null>>();
  private inFlightThreadLoad = new Map<string, Promise<RemoteThreadDetail | null>>();
  private inFlightPrefetch = new Map<string, Promise<void>>();
  private inFlightReplay = new Map<string, Promise<boolean>>();
  private liveSubscribedThreads = new Set<string>();
  private activeThreadByNode = new Map<string, string | null>();
  private listQueryByNode = new Map<
    string,
    { workspaceId: string; filter: RemoteThreadFilter }
  >();
  private debounceTimers = new Map<string, ReturnType<typeof setTimeout>>();
  private pendingRefreshFlags = new Map<string, { thread: boolean; list: boolean }>();
  private persistTimer: ReturnType<typeof setTimeout> | null = null;
  private globalListenersActive = false;
  private unlistenNodeEvent: (() => void) | null = null;
  private unlistenNodesChanged: (() => void) | null = null;

  constructor() {
    this.hydrateFromStorage();
  }

  private hydrateFromStorage(): void {
    const hydrated = hydrateRemoteNodeCacheFromStorage();
    this.entries = hydrated.entries;
    this.threadOrderByNode = hydrated.threadOrderByNode;
  }

  private schedulePersist(): void {
    if (this.persistTimer !== null) {
      clearTimeout(this.persistTimer);
    }
    this.persistTimer = setTimeout(() => {
      this.persistTimer = null;
      this.flushPersist();
    }, PERSIST_DEBOUNCE_MS);
  }

  public flushPersist(): void {
    persistRemoteNodeCacheToStorage(this.entries, this.threadOrderByNode);
  }

  private emit(): void {
    for (const listener of this.listeners) {
      listener();
    }
  }

  private updateEntry(
    nodeId: string,
    updater: (prev: RemoteNodeCacheEntry) => RemoteNodeCacheEntry,
    opts?: { persist?: boolean }
  ): RemoteNodeCacheEntry {
    const prev = this.entries[nodeId] ?? createEmptyEntry(nodeId);
    const next = updater(prev);
    if (next === prev) return prev;
    this.entries = { ...this.entries, [nodeId]: next };
    this.emit();
    if (opts?.persist) {
      this.schedulePersist();
    }
    return next;
  }

  private touchThreadLru(
    nodeId: string,
    threadId: string,
    threadDetails: Record<string, CachedRemoteThreadEntry>
  ): Record<string, CachedRemoteThreadEntry> {
    const prevOrder = this.threadOrderByNode.get(nodeId) ?? Object.keys(threadDetails);
    const nextOrder = [threadId, ...prevOrder.filter((id) => id !== threadId)];
    let nextDetails = threadDetails;
    if (nextOrder.length > MAX_CACHED_THREADS_PER_NODE) {
      const kept = nextOrder.slice(0, MAX_CACHED_THREADS_PER_NODE);
      const evicted = nextOrder.slice(MAX_CACHED_THREADS_PER_NODE);
      nextDetails = { ...threadDetails };
      for (const id of evicted) {
        delete nextDetails[id];
      }
      this.threadOrderByNode.set(nodeId, kept);
    } else {
      this.threadOrderByNode.set(nodeId, nextOrder);
    }
    return nextDetails;
  }

  public getSnapshot = (): Record<string, RemoteNodeCacheEntry> => {
    return this.entries;
  };

  public getNodeEntry(nodeId: string): RemoteNodeCacheEntry | null {
    const trimmed = nodeId.trim();
    if (!trimmed) return null;
    return this.entries[trimmed] ?? null;
  }

  public subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    if (this.listeners.size === 1) {
      this.attachGlobalListeners();
    }
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) {
        this.detachGlobalListeners();
      }
    };
  };

  private attachGlobalListeners(): void {
    if (this.globalListenersActive) return;
    this.globalListenersActive = true;

    if (typeof onRemoteNodeEvent === 'function') {
      void onRemoteNodeEvent((ev) => {
        void this.handleRemoteEvent(ev);
      })
        .then((unsub) => {
          if (!this.globalListenersActive) {
            unsub();
          } else {
            this.unlistenNodeEvent = unsub;
          }
        })
        .catch((err) => {
          console.warn('[remoteNodeStore] Failed to subscribe to remote:node-event:', err);
        });
    }

    if (typeof onRemoteNodesChanged === 'function') {
      void onRemoteNodesChanged((nodes) => {
        this.handleNodesChanged(nodes);
      })
        .then((unsub) => {
          if (!this.globalListenersActive) {
            unsub();
          } else {
            this.unlistenNodesChanged = unsub;
          }
        })
        .catch((err) => {
          console.warn('[remoteNodeStore] Failed to subscribe to remote:nodes-changed:', err);
        });
    }
  }

  private detachGlobalListeners(): void {
    this.globalListenersActive = false;
    if (this.unlistenNodeEvent) {
      this.unlistenNodeEvent();
      this.unlistenNodeEvent = null;
    }
    if (this.unlistenNodesChanged) {
      this.unlistenNodesChanged();
      this.unlistenNodesChanged = null;
    }
  }

  public setActiveThread(nodeId: string, threadId: string | null): void {
    this.activeThreadByNode.set(nodeId, threadId);
  }

  public setListQuery(
    nodeId: string,
    workspaceId: string,
    filter: RemoteThreadFilter
  ): void {
    this.listQueryByNode.set(nodeId, { workspaceId, filter });
  }

  private scheduleDebouncedRefresh(
    nodeId: string,
    opts: { thread?: boolean; list?: boolean; threadId?: string | null }
  ): void {
    const prev = this.pendingRefreshFlags.get(nodeId) ?? { thread: false, list: false };
    this.pendingRefreshFlags.set(nodeId, {
      thread: prev.thread || Boolean(opts.thread),
      list: prev.list || Boolean(opts.list),
    });

    const existingTimer = this.debounceTimers.get(nodeId);
    if (existingTimer !== undefined) {
      clearTimeout(existingTimer);
    }

    const timer = setTimeout(() => {
      this.debounceTimers.delete(nodeId);
      const flags = this.pendingRefreshFlags.get(nodeId) ?? { thread: false, list: false };
      this.pendingRefreshFlags.delete(nodeId);

      if (flags.list) {
        void this.bootstrapNode(nodeId, { force: true });
      }
      const targetThreadId = opts.threadId ?? this.activeThreadByNode.get(nodeId);
      if (flags.thread && targetThreadId) {
        void this.loadThread(nodeId, targetThreadId, { force: true });
      }
    }, EVENT_REFRESH_DEBOUNCE_MS);
    this.debounceTimers.set(nodeId, timer);
  }

  private async handleRemoteEvent(ev: RemoteNodeEventEnvelope): Promise<void> {
    const nodeId = ev.nodeId?.trim();
    if (!nodeId) return;

    const seq =
      typeof ev.seq === 'number' && Number.isFinite(ev.seq) && ev.seq > 0 ? ev.seq : null;
    const currentEntry = this.entries[nodeId] ?? createEmptyEntry(nodeId);

    if (ev.event === 'gateway.resync_required') {
      if (seq !== null) {
        this.updateEntry(nodeId, (prev) => ({
          ...prev,
          lastEventSeq: Math.max(prev.lastEventSeq, seq),
        }));
      }
      void this.bootstrapNode(nodeId, { force: true });
      return;
    }

    if (seq !== null) {
      const prevSeq = currentEntry.lastEventSeq;
      if (prevSeq > 0 && seq <= prevSeq) {
        return;
      }
      if (prevSeq > 0 && seq > prevSeq + 1) {
        const recovered = await this.replayFromCursor(nodeId, prevSeq);
        if (!recovered) {
          this.updateEntry(nodeId, (prev) => ({
            ...prev,
            lastEventSeq: Math.max(prev.lastEventSeq, seq),
          }));
          void this.bootstrapNode(nodeId, { force: true });
          return;
        }
        const latestSeq = this.entries[nodeId]?.lastEventSeq ?? 0;
        if (seq <= latestSeq) {
          return;
        }
      }
      this.updateEntry(nodeId, (prev) => ({
        ...prev,
        lastEventSeq: Math.max(prev.lastEventSeq, seq),
      }));
    }

    this.applySingleEvent(nodeId, ev);
  }

  private applySingleEvent(nodeId: string, ev: RemoteNodeEventEnvelope): void {
    const prev = this.entries[nodeId] ?? createEmptyEntry(nodeId);
    const reduced = reduceRemoteNodeEvent(
      prev,
      ev,
      this.activeThreadByNode.get(nodeId),
      (threadId, details) => this.touchThreadLru(nodeId, threadId, details)
    );
    if (reduced.next !== prev) {
      this.entries = { ...this.entries, [nodeId]: reduced.next };
      this.emit();
      if (reduced.persist) {
        this.schedulePersist();
      }
    }
    if (reduced.debouncedRefresh) {
      this.scheduleDebouncedRefresh(nodeId, reduced.debouncedRefresh);
    }
  }

  private handleNodesChanged(nodes: RemoteNodeInfo[]): void {
    if (!Array.isArray(nodes)) return;
    for (const node of nodes) {
      const prevStatus = this.nodeStatuses.get(node.id);
      this.nodeStatuses.set(node.id, node.status);

      this.updateEntry(
        node.id,
        (prev) => ({
          ...prev,
          ...(node.hostProfile !== undefined ? { hostProfile: node.hostProfile ?? null } : {}),
          ...(typeof node.pendingOutboxCount === 'number'
            ? { pendingOutboxCount: Math.max(0, node.pendingOutboxCount) }
            : {}),
          syncState:
            node.status === 'disconnected'
              ? 'offline'
              : node.status === 'error'
                ? 'error'
                : node.status === 'reconnecting'
                  ? 'replaying'
                  : prev.syncState === 'offline' || prev.syncState === 'error'
                    ? 'idle'
                    : prev.syncState,
        }),
        { persist: node.hostProfile !== undefined }
      );

      if (
        (prevStatus === 'reconnecting' || prevStatus === 'disconnected') &&
        node.status === 'connected'
      ) {
        void this.recoverOnReconnect(node.id);
      }
    }
  }

  private async replayFromCursor(nodeId: string, afterSeq: number): Promise<boolean> {
    if (typeof remoteNodeReplayEvents !== 'function') return false;
    const existing = this.inFlightReplay.get(nodeId);
    if (existing) return existing;

    const promise = (async () => {
      this.updateEntry(nodeId, (prev) => ({ ...prev, syncState: 'replaying' }));
      try {
        const activeThreadId = this.activeThreadByNode.get(nodeId) ?? undefined;
        const page = await remoteNodeReplayEvents(nodeId, afterSeq, activeThreadId);
        if (page.resyncRequired || page.truncated) {
          return false;
        }
        if (Array.isArray(page.events)) {
          for (const raw of page.events) {
            if (!raw || typeof raw !== 'object') continue;
            const normalized = normalizeReplayedEvent(nodeId, raw as Record<string, unknown>);
            if (!normalized) continue;
            const evSeq =
              typeof normalized.seq === 'number' && Number.isFinite(normalized.seq)
                ? normalized.seq
                : null;
            const currentSeq = this.entries[nodeId]?.lastEventSeq ?? 0;
            if (evSeq !== null && evSeq <= currentSeq) {
              continue;
            }
            if (evSeq !== null) {
              this.updateEntry(nodeId, (prev) => ({
                ...prev,
                lastEventSeq: Math.max(prev.lastEventSeq, evSeq),
              }));
            }
            this.applySingleEvent(nodeId, normalized);
          }
        }
        if (typeof page.latestSeq === 'number' && Number.isFinite(page.latestSeq)) {
          this.updateEntry(nodeId, (prev) => ({
            ...prev,
            lastEventSeq: Math.max(prev.lastEventSeq, page.latestSeq),
            syncState: 'idle',
          }));
        } else {
          this.updateEntry(nodeId, (prev) => ({ ...prev, syncState: 'idle' }));
        }
        return true;
      } catch (err) {
        console.warn('[remoteNodeStore] Failed to replay remote node events:', err);
        return false;
      } finally {
        this.inFlightReplay.delete(nodeId);
      }
    })();

    this.inFlightReplay.set(nodeId, promise);
    return promise;
  }

  private async recoverOnReconnect(nodeId: string): Promise<void> {
    const activeThreadId = this.activeThreadByNode.get(nodeId);
    if (activeThreadId && typeof callRemoteNodeRpc === 'function') {
      try {
        await callRemoteNodeRpc(nodeId, 'thread.subscribe', { threadId: activeThreadId });
        this.liveSubscribedThreads.add(buildRemoteThreadKey(nodeId, activeThreadId));
      } catch (err) {
        console.warn('[remoteNodeStore] Failed to resubscribe active thread:', err);
      }
    }

    const cursor = this.entries[nodeId]?.lastEventSeq ?? 0;
    const replayed = await this.replayFromCursor(nodeId, cursor);
    if (!replayed) {
      await this.bootstrapNode(nodeId, { force: true });
    }
  }

  public async bootstrapNode(
    nodeId: string,
    opts?: {
      force?: boolean;
      workspaceId?: string;
      filter?: RemoteThreadFilter;
      skipList?: boolean;
    }
  ): Promise<RemoteNodeCacheEntry | null> {
    const trimmed = nodeId.trim();
    if (!trimmed) return null;

    const existing = this.entries[trimmed];
    if (
      !opts?.force &&
      existing?.bootstrappedAtMs &&
      Date.now() - existing.bootstrappedAtMs < NODE_HYDRATE_STALE_MS
    ) {
      return existing;
    }

    const inFlight = this.inFlightBootstrap.get(trimmed);
    if (inFlight) return inFlight;

    const promise = (async () => {
      this.updateEntry(trimmed, (prev) => ({
        ...prev,
        syncState: 'syncing',
        error: null,
      }));
      try {
        const query = this.listQueryByNode.get(trimmed);
        const listParams = buildThreadListParams(
          opts?.workspaceId ?? query?.workspaceId ?? 'all',
          opts?.filter ?? query?.filter ?? 'all'
        );
        const [boot, listRes] = await Promise.all([
          remoteNodeBootstrap(trimmed),
          opts?.skipList
            ? Promise.resolve(null)
            : remoteNodeListThreads(trimmed, listParams),
        ]);

        const nextWorkspaces = Array.isArray(boot.workspaces) ? boot.workspaces : [];
        const nextAgents = Array.isArray(boot.agents) ? boot.agents : [];
        const nextApprovals = Array.isArray(boot.pendingApprovals) ? boot.pendingApprovals : [];
        const nextSummaries = listRes && Array.isArray(listRes.summaries) ? listRes.summaries : null;
        const nextLiveRuns =
          listRes && Array.isArray(listRes.liveRuns) && listRes.liveRuns.length > 0
            ? listRes.liveRuns
            : Array.isArray(boot.liveRuns)
              ? boot.liveRuns
              : [];

        return this.updateEntry(
          trimmed,
          (prev) => ({
            ...prev,
            bootstrap: boot,
            workspaces: nextWorkspaces,
            agents: nextAgents,
            pendingApprovals: nextApprovals,
            liveRuns: nextLiveRuns,
            ...(nextSummaries !== null ? { threads: nextSummaries } : {}),
            ...(boot.hostProfile !== undefined ? { hostProfile: boot.hostProfile ?? null } : {}),
            ...(typeof boot.latestEventSeq === 'number' && Number.isFinite(boot.latestEventSeq)
              ? { lastEventSeq: Math.max(prev.lastEventSeq, boot.latestEventSeq) }
              : {}),
            syncState: 'idle',
            bootstrappedAtMs: Date.now(),
            error: null,
          }),
          { persist: true }
        );
      } catch (err) {
        const message = extractErrorMessage(err, 'Could not connect to remote node session.');
        this.updateEntry(trimmed, (prev) => ({
          ...prev,
          syncState: 'error',
          error: message,
        }));
        return null;
      } finally {
        this.inFlightBootstrap.delete(trimmed);
      }
    })();

    this.inFlightBootstrap.set(trimmed, promise);
    return promise;
  }

  public async ensureNodeHydrated(nodeId: string): Promise<RemoteNodeCacheEntry | null> {
    return this.bootstrapNode(nodeId, { force: false });
  }

  public syncConnectedNodes(nodes: RemoteNodeInfo[]): void {
    for (const node of nodes) {
      if (!this.nodeStatuses.has(node.id)) {
        this.nodeStatuses.set(node.id, node.status);
      }
      if (node.status === 'connected') {
        void this.ensureNodeHydrated(node.id);
      } else {
        this.updateEntry(node.id, (prev) => ({
          ...prev,
          syncState: node.status === 'error' ? 'error' : 'offline',
        }));
      }
    }
  }

  public async refreshThreadList(
    nodeId: string,
    workspaceId: string,
    filter: RemoteThreadFilter
  ): Promise<RemoteThreadSummary[]> {
    const trimmed = nodeId.trim();
    if (!trimmed) return [];
    this.setListQuery(trimmed, workspaceId, filter);
    const listRes = await remoteNodeListThreads(
      trimmed,
      buildThreadListParams(workspaceId, filter)
    );
    const nextSummaries = Array.isArray(listRes.summaries) ? listRes.summaries : [];
    this.updateEntry(
      trimmed,
      (prev) => ({
        ...prev,
        threads: nextSummaries,
        ...(Array.isArray(listRes.liveRuns) ? { liveRuns: listRes.liveRuns } : {}),
      }),
      { persist: true }
    );
    return nextSummaries;
  }

  public async loadThread(
    nodeId: string,
    threadId: string,
    opts?: { force?: boolean; agentId?: string; tailItems?: number | null }
  ): Promise<RemoteThreadDetail | null> {
    const trimmedNode = nodeId.trim();
    const trimmedThread = threadId.trim();
    if (!trimmedNode || !trimmedThread) return null;

    const entry = this.entries[trimmedNode];
    const cached = entry?.threadDetails[trimmedThread];
    const key = buildRemoteThreadKey(trimmedNode, trimmedThread);
    const requestedTail =
      opts?.tailItems !== undefined
        ? opts.tailItems
        : cached
          ? cached.tailLimit
          : DEFAULT_THREAD_TAIL_ITEMS;

    const isFresh =
      cached &&
      !cached.hydratedFromDisk &&
      this.liveSubscribedThreads.has(key) &&
      Date.now() - cached.fetchedAtMs <= THREAD_REVALIDATE_STALE_MS &&
      requestedTail === cached.tailLimit;

    if (cached && !opts?.force && isFresh) {
      return cached.detail;
    }

    if (cached) {
      this.updateEntry(trimmedNode, (prev) => {
        const cur = prev.threadDetails[trimmedThread];
        if (!cur || cur.syncing) return prev;
        return {
          ...prev,
          threadDetails: {
            ...prev.threadDetails,
            [trimmedThread]: { ...cur, syncing: true },
          },
        };
      });
    }

    const existingInFlight = this.inFlightThreadLoad.get(key);
    if (existingInFlight && !opts?.force && opts?.tailItems === undefined) {
      return existingInFlight;
    }

    const promise = (async () => {
      try {
        const summaryMatch = this.entries[trimmedNode]?.threads.find((s) => s.id === trimmedThread);
        const agentId = opts?.agentId ?? cached?.detail.profileId ?? summaryMatch?.profileId ?? undefined;
        const detail = await remoteNodeLoadThread(trimmedNode, trimmedThread, {
          subscribe: true,
          ...(requestedTail !== null ? { tailItems: requestedTail } : {}),
          ...(agentId ? { agentId } : {}),
        });
        this.liveSubscribedThreads.add(key);
        this.updateEntry(
          trimmedNode,
          (prev) => {
            const nextDetails = this.touchThreadLru(trimmedNode, trimmedThread, {
              ...prev.threadDetails,
              [trimmedThread]: {
                detail,
                fetchedAtMs: Date.now(),
                hydratedFromDisk: false,
                tailLimit: requestedTail,
                streamingDelta: '',
                syncing: false,
              },
            });
            return { ...prev, threadDetails: nextDetails };
          },
          { persist: true }
        );
        return detail;
      } catch (err) {
        this.updateEntry(trimmedNode, (prev) => {
          const cur = prev.threadDetails[trimmedThread];
          if (!cur) return prev;
          return {
            ...prev,
            threadDetails: {
              ...prev.threadDetails,
              [trimmedThread]: { ...cur, syncing: false },
            },
          };
        });
        throw err;
      } finally {
        this.inFlightThreadLoad.delete(key);
      }
    })();

    this.inFlightThreadLoad.set(key, promise);
    return promise;
  }

  public async prefetchThread(nodeId: string, threadId: string): Promise<void> {
    const trimmedNode = nodeId.trim();
    const trimmedThread = threadId.trim();
    if (!trimmedNode || !trimmedThread) return;

    const cached = this.entries[trimmedNode]?.threadDetails[trimmedThread];
    if (
      cached &&
      !cached.hydratedFromDisk &&
      Date.now() - cached.fetchedAtMs <= THREAD_PREFETCH_STALE_MS
    ) {
      return;
    }

    const key = buildRemoteThreadKey(trimmedNode, trimmedThread);
    if (this.inFlightPrefetch.has(key) || this.inFlightThreadLoad.has(key)) {
      return;
    }

    const promise = (async () => {
      try {
        const summaryMatch = this.entries[trimmedNode]?.threads.find((s) => s.id === trimmedThread);
        const agentId = summaryMatch?.profileId ?? undefined;
        const detail = await remoteNodeLoadThread(trimmedNode, trimmedThread, {
          subscribe: false,
          tailItems: DEFAULT_THREAD_TAIL_ITEMS,
          ...(agentId ? { agentId } : {}),
        });
        this.updateEntry(
          trimmedNode,
          (prev) => {
            const nextDetails = this.touchThreadLru(trimmedNode, trimmedThread, {
              ...prev.threadDetails,
              [trimmedThread]: {
                detail,
                fetchedAtMs: Date.now(),
                hydratedFromDisk: false,
                tailLimit: DEFAULT_THREAD_TAIL_ITEMS,
                streamingDelta: prev.threadDetails[trimmedThread]?.streamingDelta ?? '',
                syncing: false,
              },
            });
            return { ...prev, threadDetails: nextDetails };
          },
          { persist: true }
        );
      } catch (err) {
        console.warn('[remoteNodeStore] Prefetch failed:', err);
      } finally {
        this.inFlightPrefetch.delete(key);
      }
    })();

    this.inFlightPrefetch.set(key, promise);
    return promise;
  }

  public upsertThreadDetail(
    nodeId: string,
    detail: RemoteThreadDetail,
    opts?: { tailLimit?: number | null; clearDelta?: boolean }
  ): void {
    const trimmedNode = nodeId.trim();
    if (!trimmedNode || !detail?.id) return;
    this.updateEntry(
      trimmedNode,
      (prev) => {
        const existing = prev.threadDetails[detail.id];
        const nextDetails = this.touchThreadLru(trimmedNode, detail.id, {
          ...prev.threadDetails,
          [detail.id]: {
            detail,
            fetchedAtMs: Date.now(),
            hydratedFromDisk: false,
            tailLimit:
              opts?.tailLimit !== undefined
                ? opts.tailLimit
                : (existing?.tailLimit ?? DEFAULT_THREAD_TAIL_ITEMS),
            streamingDelta: opts?.clearDelta ? '' : (existing?.streamingDelta ?? ''),
            syncing: false,
          },
        });
        return { ...prev, threadDetails: nextDetails };
      },
      { persist: true }
    );
  }

  public updateThreadSummary(
    nodeId: string,
    threadId: string,
    patch: Partial<RemoteThreadSummary>
  ): void {
    const trimmedNode = nodeId.trim();
    if (!trimmedNode || !threadId) return;
    this.updateEntry(
      trimmedNode,
      (prev) => ({
        ...prev,
        threads: prev.threads.map((summary) =>
          summary.id === threadId ? { ...summary, ...patch } : summary
        ),
      }),
      { persist: true }
    );
  }

  public setThreadList(
    nodeId: string,
    summaries: RemoteThreadSummary[],
    liveRuns?: RemoteLiveRunInfo[]
  ): void {
    const trimmedNode = nodeId.trim();
    if (!trimmedNode) return;
    this.updateEntry(
      trimmedNode,
      (prev) => ({
        ...prev,
        threads: summaries,
        ...(liveRuns !== undefined ? { liveRuns } : {}),
      }),
      { persist: true }
    );
  }

  public clearThreadApproval(nodeId: string, threadId: string): void {
    const trimmedNode = nodeId.trim();
    if (!trimmedNode || !threadId) return;
    this.updateEntry(trimmedNode, (prev) => ({
      ...prev,
      pendingApprovals: prev.pendingApprovals.filter((item) => item.threadId !== threadId),
      threads: prev.threads.map((summary) =>
        summary.id === threadId ? { ...summary, pendingApproval: null } : summary
      ),
    }));
  }

  public clearError(nodeId: string): void {
    const trimmedNode = nodeId.trim();
    if (!trimmedNode) return;
    this.updateEntry(trimmedNode, (prev) =>
      prev.error === null ? prev : { ...prev, error: null }
    );
  }

  public resetForTest(): void {
    for (const timer of this.debounceTimers.values()) {
      clearTimeout(timer);
    }
    this.debounceTimers.clear();
    this.pendingRefreshFlags.clear();
    if (this.persistTimer !== null) {
      clearTimeout(this.persistTimer);
      this.persistTimer = null;
    }
    this.detachGlobalListeners();
    this.entries = {};
    this.threadOrderByNode.clear();
    this.listeners.clear();
    this.nodeStatuses.clear();
    this.inFlightBootstrap.clear();
    this.inFlightThreadLoad.clear();
    this.inFlightPrefetch.clear();
    this.inFlightReplay.clear();
    this.liveSubscribedThreads.clear();
    this.activeThreadByNode.clear();
    this.listQueryByNode.clear();
  }
}

export const remoteNodeStore = new RemoteNodeStoreImpl();

/**
 * Resets the singleton RemoteNodeStore state (for deterministic unit tests only).
 */
export function resetRemoteNodeStoreForTest(): void {
  remoteNodeStore.resetForTest();
}

/**
 * Subscribes to the cached reactive state for a single remote node.
 */
export function useRemoteNodeCache(nodeId: string | null): RemoteNodeCacheEntry | null {
  const trimmed = nodeId?.trim() || null;
  return useSyncExternalStore(
    remoteNodeStore.subscribe,
    () => (trimmed ? remoteNodeStore.getSnapshot()[trimmed] ?? null : null),
    () => null
  );
}

/**
 * Subscribes to the full map of cached remote node entries.
 */
export function useAllRemoteNodeCaches(): Record<string, RemoteNodeCacheEntry> {
  return useSyncExternalStore(
    remoteNodeStore.subscribe,
    remoteNodeStore.getSnapshot,
    () => ({})
  );
}

/**
 * Subscribes to cached entries for all provided nodes and triggers background hydration
 * for connected nodes.
 */
export function useAllRemoteThreads(
  nodes: RemoteNodeInfo[]
): Array<{ node: RemoteNodeInfo; entry: RemoteNodeCacheEntry }> {
  const caches = useAllRemoteNodeCaches();

  useEffect(() => {
    remoteNodeStore.syncConnectedNodes(nodes);
  }, [nodes]);

  return useMemo(
    () =>
      nodes.map((node) => ({
        node,
        entry: caches[node.id] ?? createEmptyEntry(node.id),
      })),
    [caches, nodes]
  );
}
