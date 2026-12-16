import { describe, expect, it } from 'vitest';
import type { RemoteLiveRunInfo } from '../ipc/remote';
import {
  formatLastSeenLabel,
  freezeOfflineLiveRuns,
  isNodeReachable,
  normalizeRemoteThreadDisplayState,
} from './nodeFreshness';

describe('nodeFreshness', () => {
  it('detects reachability from node status and sync state', () => {
    expect(isNodeReachable('connected', 'idle')).toBe(true);
    expect(isNodeReachable('connected', 'syncing')).toBe(true);
    expect(isNodeReachable('connected', 'replaying')).toBe(true);
    expect(isNodeReachable('connected', 'offline')).toBe(false);
    expect(isNodeReachable('connected', 'error')).toBe(false);
    expect(isNodeReachable('reconnecting', 'replaying')).toBe(false);
    expect(isNodeReachable('disconnected', 'offline')).toBe(false);
    expect(isNodeReachable('error', 'error')).toBe(false);
  });

  it('freezes liveRuns to empty array when node is unreachable', () => {
    const runs: RemoteLiveRunInfo[] = [
      {
        threadId: 'thread-1',
        agentId: 'agent-1',
        status: 'running',
      },
    ];
    expect(freezeOfflineLiveRuns(runs, true)).toBe(runs);
    expect(freezeOfflineLiveRuns(runs, false)).toEqual([]);
  });

  it('normalizes active thread display states to offline when unreachable', () => {
    expect(normalizeRemoteThreadDisplayState('running', false)).toBe('offline');
    expect(normalizeRemoteThreadDisplayState('working', false)).toBe('offline');
    expect(normalizeRemoteThreadDisplayState('streaming', false)).toBe('offline');
    expect(normalizeRemoteThreadDisplayState('idle', false)).toBe('idle');
    expect(normalizeRemoteThreadDisplayState('running', true)).toBe('running');
  });

  it('formats quiet relative last-seen labels', () => {
    const now = 1_700_000_000_000;
    expect(formatLastSeenLabel(null, now)).toBe('never');
    expect(formatLastSeenLabel(0, now)).toBe('never');
    expect(formatLastSeenLabel(now - 15_000, now)).toBe('just now');
    expect(formatLastSeenLabel(now - 2 * 60_000, now)).toBe('2m ago');
    expect(formatLastSeenLabel(now - 3 * 3_600_000, now)).toBe('3h ago');
    expect(formatLastSeenLabel(now - 2 * 86_400_000, now)).toBe('2d ago');
  });
});
