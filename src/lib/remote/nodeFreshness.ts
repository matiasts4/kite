import type { RemoteLiveRunInfo, RemoteNodeStatus } from '../ipc/remote';
import type { RemoteNodeSyncState } from './remoteNodeStorePatchers';

const ACTIVE_THREAD_STATES = new Set(['running', 'working', 'streaming']);

export function isNodeReachable(
  status: RemoteNodeStatus | string | null | undefined,
  syncState?: RemoteNodeSyncState | string | null
): boolean {
  if (status !== 'connected') {
    return false;
  }
  if (syncState === 'offline' || syncState === 'error') {
    return false;
  }
  return true;
}

export function freezeOfflineLiveRuns(
  liveRuns: RemoteLiveRunInfo[],
  reachable: boolean
): RemoteLiveRunInfo[] {
  if (!reachable) {
    return [];
  }
  return liveRuns;
}

export function normalizeRemoteThreadDisplayState(
  threadStatus: string | null | undefined,
  reachable: boolean
): string {
  const normalized = (threadStatus ?? '').trim().toLowerCase();
  if (!reachable && ACTIVE_THREAD_STATES.has(normalized)) {
    return 'offline';
  }
  return normalized || 'idle';
}

export function formatLastSeenLabel(
  lastSeenUnixMs: number | null | undefined,
  nowMs: number = Date.now()
): string {
  if (lastSeenUnixMs == null || !Number.isFinite(lastSeenUnixMs) || lastSeenUnixMs <= 0) {
    return 'never';
  }
  const diffMs = Math.max(0, nowMs - lastSeenUnixMs);
  if (diffMs < 60_000) {
    return 'just now';
  }
  const mins = Math.floor(diffMs / 60_000);
  if (mins < 60) {
    return `${mins}m ago`;
  }
  const hours = Math.floor(mins / 60);
  if (hours < 24) {
    return `${hours}h ago`;
  }
  const days = Math.floor(hours / 24);
  return `${days}d ago`;
}
