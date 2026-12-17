import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as remoteIpc from '../lib/ipc/remote';
import type {
  ContextMirrorSyncStatus,
  RemoteConfigSyncDirection,
  RemoteNodeBootstrapResult,
  RemoteNodeConfigSyncResult,
  RemoteNodeInfo,
} from '../lib/ipc/remote';
import {
  remoteNodeStore,
  useRemoteMirrorStateIsolated,
} from '../lib/remote/remoteNodeStore';

export const REMOTE_NODES_LOCAL_SYNC_EVENT = 'kite:remote-nodes-local-sync';

export type RemoteNodeBusyAction =
  | 'connect'
  | 'disconnect'
  | 'remove'
  | 'sync'
  | 'autoConnect'
  | 'policy'
  | null;

export interface UseRemoteNodesResult {
  nodes: RemoteNodeInfo[];
  connectedNodes: RemoteNodeInfo[];
  loading: boolean;
  error: string | null;
  busyNodeId: string | null;
  busyAction: RemoteNodeBusyAction;
  lastSyncByNodeId: Record<string, RemoteNodeConfigSyncResult>;
  contextMirrorByNode?: Record<string, ContextMirrorSyncStatus>;
  contextMirrorSyncingByNode?: Record<string, boolean>;
  contextMirrorErrorByNode?: Record<string, string | null>;
  refresh: () => Promise<void>;
  connect: (nodeId: string) => Promise<RemoteNodeBootstrapResult | null>;
  disconnect: (nodeId: string) => Promise<RemoteNodeInfo | null>;
  remove: (nodeId: string) => Promise<void>;
  setAutoConnect: (nodeId: string, enabled: boolean) => Promise<RemoteNodeInfo | null>;
  setPolicy: (nodeId: string, allowAutomations: boolean) => Promise<RemoteNodeInfo | null>;
  syncConfig: (
    nodeId: string,
    direction: RemoteConfigSyncDirection,
    dryRun?: boolean
  ) => Promise<RemoteNodeConfigSyncResult | null>;
  refreshContextMirror?: (nodeId: string) => Promise<ContextMirrorSyncStatus | null>;
  pushContextMirror?: (
    nodeId: string,
    force?: boolean
  ) => Promise<ContextMirrorSyncStatus | null>;
}

interface RemoteNodesLocalSyncDetail {
  sourceId?: string;
  nodes?: RemoteNodeInfo[];
  upsertNode?: RemoteNodeInfo;
  lastSyncByNodeId?: Record<string, RemoteNodeConfigSyncResult>;
}

let nextHookInstanceSeq = 1;
let sharedNodesCache: RemoteNodeInfo[] = [];
let sharedLastSyncCache: Record<string, RemoteNodeConfigSyncResult> = {};
let hasHydratedSharedNodes = false;
let activeHookSubscribers = 0;
let inFlightListPromise: Promise<RemoteNodeInfo[]> | null = null;

export function resetRemoteNodesCacheForTests(): void {
  sharedNodesCache = [];
  sharedLastSyncCache = {};
  hasHydratedSharedNodes = false;
  activeHookSubscribers = 0;
  inFlightListPromise = null;
}

function getOptionalRemoteFn<K extends keyof typeof remoteIpc>(
  key: K
): (typeof remoteIpc)[K] | null {
  try {
    const candidate = remoteIpc[key];
    return typeof candidate === 'function' ? candidate : null;
  } catch {
    // Legacy partial module mocks in unit tests omit newer remote_node_* exports.
    return null;
  }
}

function extractErrorMessage(err: unknown, fallback: string): string {
  if (err instanceof Error && err.message.trim()) return err.message;
  if (typeof err === 'string' && err.trim()) return err;
  return fallback;
}

function mergeNodeMetadata(
  prev: RemoteNodeInfo | undefined,
  next: RemoteNodeInfo
): RemoteNodeInfo {
  if (!prev) return next;
  return {
    ...next,
    ...(next.hostProfile === undefined && prev.hostProfile !== undefined
      ? { hostProfile: prev.hostProfile }
      : {}),
    ...(next.pendingOutboxCount === undefined && prev.pendingOutboxCount !== undefined
      ? { pendingOutboxCount: prev.pendingOutboxCount }
      : {}),
  };
}

function mergeNodesPreservingMetadata(
  prevList: RemoteNodeInfo[],
  nextList: RemoteNodeInfo[]
): RemoteNodeInfo[] {
  if (prevList.length === 0) return nextList;
  const byId = new Map(prevList.map((item) => [item.id, item]));
  return nextList.map((node) => mergeNodeMetadata(byId.get(node.id), node));
}

function upsertRemoteNode(list: RemoteNodeInfo[], node: RemoteNodeInfo): RemoteNodeInfo[] {
  const index = list.findIndex((item) => item.id === node.id);
  if (index === -1) {
    return [...list, node];
  }
  return list.map((item, idx) => (idx === index ? mergeNodeMetadata(item, node) : item));
}

function dispatchLocalSync(detail: RemoteNodesLocalSyncDetail): void {
  if (typeof window === 'undefined' || typeof CustomEvent === 'undefined') return;
  window.dispatchEvent(new CustomEvent<RemoteNodesLocalSyncDetail>(REMOTE_NODES_LOCAL_SYNC_EVENT, { detail }));
}

/**
 * Shared reactive store hook for BYO Remote Nodes across Settings and Shell.
 * Subscribes to `remote:nodes-changed` Tauri events and local cross-component mutations with zero polling.
 */
export function useRemoteNodes(): UseRemoteNodesResult {
  const [nodes, setNodes] = useState<RemoteNodeInfo[]>(() =>
    hasHydratedSharedNodes ? sharedNodesCache : []
  );
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [busyNodeId, setBusyNodeId] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<RemoteNodeBusyAction>(null);
  const [lastSyncByNodeId, setLastSyncByNodeId] = useState<
    Record<string, RemoteNodeConfigSyncResult>
  >(() => (hasHydratedSharedNodes ? sharedLastSyncCache : {}));

  const mountedRef = useRef<boolean>(true);
  const busyNodeIdRef = useRef<string | null>(null);
  const nodesRef = useRef<RemoteNodeInfo[]>(hasHydratedSharedNodes ? sharedNodesCache : []);
  const lastSyncRef = useRef<Record<string, RemoteNodeConfigSyncResult>>(
    hasHydratedSharedNodes ? sharedLastSyncCache : {}
  );
  const instanceIdRef = useRef<string>(`useRemoteNodes-${nextHookInstanceSeq++}`);

  const commitNodes = useCallback((nextNodes: RemoteNodeInfo[], broadcast = false) => {
    const mergedNodes = mergeNodesPreservingMetadata(nodesRef.current, nextNodes);
    nodesRef.current = mergedNodes;
    sharedNodesCache = mergedNodes;
    hasHydratedSharedNodes = true;
    if (mountedRef.current) {
      setNodes(mergedNodes);
    }
    if (broadcast) {
      dispatchLocalSync({ sourceId: instanceIdRef.current, nodes: mergedNodes });
    }
  }, []);

  const commitSyncResult = useCallback(
    (nodeId: string, result: RemoteNodeConfigSyncResult, nextNodes?: RemoteNodeInfo[]) => {
      const nextSyncMap = { ...lastSyncRef.current, [nodeId]: result };
      lastSyncRef.current = nextSyncMap;
      sharedLastSyncCache = nextSyncMap;
      if (nextNodes) {
        nodesRef.current = nextNodes;
        sharedNodesCache = nextNodes;
        hasHydratedSharedNodes = true;
      }
      if (mountedRef.current) {
        setLastSyncByNodeId(nextSyncMap);
        if (nextNodes) {
          setNodes(nextNodes);
        }
      }
      dispatchLocalSync({
        sourceId: instanceIdRef.current,
        nodes: nextNodes,
        lastSyncByNodeId: nextSyncMap,
      });
    },
    []
  );

  const setBusy = useCallback((nodeId: string | null, action: RemoteNodeBusyAction) => {
    busyNodeIdRef.current = nodeId;
    if (mountedRef.current) {
      setBusyNodeId(nodeId);
      setBusyAction(action);
    }
  }, []);

  const refresh = useCallback(async () => {
    const listNodesFn = getOptionalRemoteFn('listRemoteNodes');
    if (!listNodesFn) return;
    const isInitialLoad = !hasHydratedSharedNodes;
    if (mountedRef.current) {
      if (isInitialLoad) setLoading(true);
      setError(null);
    }
    try {
      let pending = inFlightListPromise;
      if (!pending) {
        pending = Promise.resolve()
          .then(() => listNodesFn())
          .then((fetched) => (Array.isArray(fetched) ? fetched : []));
        inFlightListPromise = pending;
        const clearPending = () => {
          if (inFlightListPromise === pending) {
            inFlightListPromise = null;
          }
        };
        pending.then(clearPending, clearPending);
      }
      const nextNodes = await pending;
      commitNodes(nextNodes, true);
    } catch (err) {
      console.warn('[useRemoteNodes] Failed to list remote nodes:', err);
      if (mountedRef.current) {
        setError(extractErrorMessage(err, 'Could not load saved remote nodes.'));
      }
    } finally {
      if (mountedRef.current) {
        setLoading(false);
      }
    }
  }, [commitNodes]);

  useEffect(() => {
    mountedRef.current = true;
    activeHookSubscribers += 1;
    let cancelled = false;
    let unlistenTauri: (() => void) | null = null;

    if (!hasHydratedSharedNodes) {
      void refresh();
    } else if (nodesRef.current !== sharedNodesCache) {
      nodesRef.current = sharedNodesCache;
      setNodes(sharedNodesCache);
    }

    const subscribeFn = getOptionalRemoteFn('onRemoteNodesChanged');
    if (subscribeFn) {
      void subscribeFn((updatedNodes) => {
        if (!cancelled && Array.isArray(updatedNodes)) {
          commitNodes(updatedNodes, false);
        }
      })
        .then((unlisten) => {
          if (cancelled) {
            unlisten();
          } else {
            unlistenTauri = unlisten;
          }
        })
        .catch((err) => {
          console.warn('[useRemoteNodes] Failed to attach remote:nodes-changed listener:', err);
        });
    }

    const handleLocalSync = (event: Event) => {
      const customEvent = event as CustomEvent<RemoteNodesLocalSyncDetail>;
      const detail = customEvent.detail;
      if (!detail || detail.sourceId === instanceIdRef.current) return;

      if (Array.isArray(detail.nodes)) {
        nodesRef.current = detail.nodes;
        sharedNodesCache = detail.nodes;
        hasHydratedSharedNodes = true;
        if (mountedRef.current) {
          setNodes(detail.nodes);
        }
      } else if (detail.upsertNode) {
        const nextNodes = upsertRemoteNode(nodesRef.current, detail.upsertNode);
        nodesRef.current = nextNodes;
        sharedNodesCache = nextNodes;
        hasHydratedSharedNodes = true;
        if (mountedRef.current) {
          setNodes(nextNodes);
        }
      }

      if (detail.lastSyncByNodeId) {
        lastSyncRef.current = detail.lastSyncByNodeId;
        sharedLastSyncCache = detail.lastSyncByNodeId;
        if (mountedRef.current) {
          setLastSyncByNodeId(detail.lastSyncByNodeId);
        }
      }
    };

    if (typeof window !== 'undefined') {
      window.addEventListener(REMOTE_NODES_LOCAL_SYNC_EVENT, handleLocalSync);
    }

    return () => {
      cancelled = true;
      mountedRef.current = false;
      activeHookSubscribers = Math.max(0, activeHookSubscribers - 1);
      if (activeHookSubscribers === 0) {
        sharedNodesCache = [];
        sharedLastSyncCache = {};
        hasHydratedSharedNodes = false;
        inFlightListPromise = null;
      }
      if (unlistenTauri) {
        unlistenTauri();
      }
      if (typeof window !== 'undefined') {
        window.removeEventListener(REMOTE_NODES_LOCAL_SYNC_EVENT, handleLocalSync);
      }
    };
  }, [commitNodes, refresh]);

  const connect = useCallback(
    async (nodeId: string): Promise<RemoteNodeBootstrapResult | null> => {
      if (busyNodeIdRef.current) return null;
      const connectFn = getOptionalRemoteFn('connectRemoteNode');
      if (!connectFn) return null;

      setBusy(nodeId, 'connect');
      if (mountedRef.current) setError(null);

      try {
        const result = await connectFn(nodeId);
        const enrichedNode: RemoteNodeInfo = {
          ...result.node,
          workspaceCount: result.node.workspaceCount ?? result.workspaceCount,
          agentCount: result.node.agentCount ?? result.agentCount,
          liveRunCount: result.node.liveRunCount ?? result.liveRunCount,
          pendingApprovalCount:
            result.node.pendingApprovalCount ?? result.pendingApprovalCount,
          ...(result.node.hostProfile !== undefined
            ? { hostProfile: result.node.hostProfile }
            : result.hostProfile !== undefined
              ? { hostProfile: result.hostProfile }
              : {}),
          ...(result.node.pendingOutboxCount !== undefined
            ? { pendingOutboxCount: result.node.pendingOutboxCount }
            : result.pendingOutboxCount !== undefined
              ? { pendingOutboxCount: result.pendingOutboxCount }
              : {}),
        };
        commitNodes(upsertRemoteNode(nodesRef.current, enrichedNode), true);
        return result;
      } catch (err) {
        console.warn('[useRemoteNodes] Failed to connect remote node:', err);
        const errMsg = extractErrorMessage(err, 'Could not connect to remote node.');
        if (mountedRef.current) {
          setError(errMsg);
        }
        const updatedNodes = nodesRef.current.map((item) =>
          item.id === nodeId
            ? { ...item, status: 'error' as const, latencyMs: null, lastError: errMsg }
            : item
        );
        commitNodes(updatedNodes, true);
        return null;
      } finally {
        setBusy(null, null);
      }
    },
    [commitNodes, setBusy]
  );

  const disconnect = useCallback(
    async (nodeId: string): Promise<RemoteNodeInfo | null> => {
      if (busyNodeIdRef.current) return null;
      const disconnectFn = getOptionalRemoteFn('disconnectRemoteNode');
      if (!disconnectFn) return null;

      setBusy(nodeId, 'disconnect');
      if (mountedRef.current) setError(null);

      try {
        const updated = await disconnectFn(nodeId);
        commitNodes(upsertRemoteNode(nodesRef.current, updated), true);
        return updated;
      } catch (err) {
        console.warn('[useRemoteNodes] Failed to disconnect remote node:', err);
        if (mountedRef.current) {
          setError(extractErrorMessage(err, 'Could not disconnect remote node.'));
        }
        return null;
      } finally {
        setBusy(null, null);
      }
    },
    [commitNodes, setBusy]
  );

  const setPolicy = useCallback(
    async (nodeId: string, allowAutomations: boolean): Promise<RemoteNodeInfo | null> => {
      if (busyNodeIdRef.current) return null;
      const setPolicyFn = getOptionalRemoteFn('setRemoteNodePolicy');
      if (!setPolicyFn) return null;

      setBusy(nodeId, 'policy');
      if (mountedRef.current) setError(null);

      try {
        const updated = await setPolicyFn(nodeId, allowAutomations);
        commitNodes(upsertRemoteNode(nodesRef.current, updated), true);
        return updated;
      } catch (err) {
        console.warn('[useRemoteNodes] Failed to update remote node policy:', err);
        if (mountedRef.current) {
          setError(extractErrorMessage(err, 'Could not update automation policy.'));
        }
        return null;
      } finally {
        setBusy(null, null);
      }
    },
    [commitNodes, setBusy]
  );

  const remove = useCallback(
    async (nodeId: string): Promise<void> => {
      if (busyNodeIdRef.current) return;
      const removeFn = getOptionalRemoteFn('removeRemoteNode');
      if (!removeFn) return;

      setBusy(nodeId, 'remove');
      if (mountedRef.current) setError(null);

      try {
        const remaining = await removeFn(nodeId);
        commitNodes(Array.isArray(remaining) ? remaining : [], true);
      } catch (err) {
        console.warn('[useRemoteNodes] Failed to remove remote node:', err);
        if (mountedRef.current) {
          setError(extractErrorMessage(err, 'Could not remove remote node.'));
        }
      } finally {
        setBusy(null, null);
      }
    },
    [commitNodes, setBusy]
  );

  const setAutoConnect = useCallback(
    async (nodeId: string, enabled: boolean): Promise<RemoteNodeInfo | null> => {
      if (busyNodeIdRef.current) return null;
      const setAutoConnectFn = getOptionalRemoteFn('setRemoteNodeAutoConnect');
      if (!setAutoConnectFn) return null;

      setBusy(nodeId, 'autoConnect');
      if (mountedRef.current) setError(null);

      try {
        const updated = await setAutoConnectFn(nodeId, enabled);
        commitNodes(upsertRemoteNode(nodesRef.current, updated), true);
        return updated;
      } catch (err) {
        console.warn('[useRemoteNodes] Failed to update remote node auto-connect:', err);
        if (mountedRef.current) {
          setError(extractErrorMessage(err, 'Could not update auto-connect setting.'));
        }
        return null;
      } finally {
        setBusy(null, null);
      }
    },
    [commitNodes, setBusy]
  );

  const syncConfig = useCallback(
    async (
      nodeId: string,
      direction: RemoteConfigSyncDirection,
      dryRun?: boolean
    ): Promise<RemoteNodeConfigSyncResult | null> => {
      if (busyNodeIdRef.current) return null;
      const syncFn = getOptionalRemoteFn('syncRemoteNodeConfig');
      if (!syncFn) return null;

      setBusy(nodeId, 'sync');
      if (mountedRef.current) setError(null);

      try {
        const result = await syncFn(nodeId, direction, dryRun);
        const nextNodes = !result.dryRun
          ? nodesRef.current.map((item) =>
              item.id === nodeId ? { ...item, lastSyncedAtUnixMs: result.syncedAtUnixMs } : item
            )
          : undefined;
        commitSyncResult(nodeId, result, nextNodes);
        return result;
      } catch (err) {
        console.warn('[useRemoteNodes] Failed to sync remote node config:', err);
        if (mountedRef.current) {
          setError(extractErrorMessage(err, 'Could not synchronize configuration with remote node.'));
        }
        return null;
      } finally {
        setBusy(null, null);
      }
    },
    [commitSyncResult, setBusy]
  );

  const connectedNodes = useMemo(
    () => nodes.filter((node) => node.status === 'connected'),
    [nodes]
  );

  const mirrorState = useRemoteMirrorStateIsolated();

  useEffect(() => {
    if (connectedNodes.length > 0) {
      remoteNodeStore.syncContextMirrorForNodes(connectedNodes);
    }
  }, [connectedNodes]);

  const refreshContextMirror = useCallback(
    (nodeId: string) => remoteNodeStore.refreshContextMirrorStatus(nodeId),
    []
  );

  const pushContextMirror = useCallback(
    (nodeId: string, force = true) => remoteNodeStore.pushContextMirror(nodeId, force),
    []
  );

  return {
    nodes,
    connectedNodes,
    loading,
    error,
    busyNodeId,
    busyAction,
    lastSyncByNodeId,
    contextMirrorByNode: mirrorState.contextMirrorByNode,
    contextMirrorSyncingByNode: mirrorState.contextMirrorSyncingByNode,
    contextMirrorErrorByNode: mirrorState.contextMirrorErrorByNode,
    refresh,
    connect,
    disconnect,
    remove,
    setAutoConnect,
    setPolicy,
    syncConfig,
    refreshContextMirror,
    pushContextMirror,
  };
}
