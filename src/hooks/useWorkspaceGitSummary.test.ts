import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, renderHook, waitFor } from '@testing-library/react';
import {
  clearWorkspaceGitSummaryCache,
  MAX_WORKSPACE_GIT_SUMMARIES,
  useWorkspaceGitSummaries,
  useWorkspaceGitSummary,
  WORKSPACE_GIT_SUMMARY_TTL_MS,
} from './useWorkspaceGitSummary';
import type { WorkspaceChanges } from '../lib/ipc/git';

const { mockReadWorkspaceChanges } = vi.hoisted(() => ({
  mockReadWorkspaceChanges: vi.fn<(workspaceId: string) => Promise<WorkspaceChanges>>(),
}));

vi.mock('../lib/ipc/git', () => ({
  readWorkspaceChanges: mockReadWorkspaceChanges,
}));

function makeChanges(overrides: Partial<WorkspaceChanges> = {}): WorkspaceChanges {
  return {
    isRepo: true,
    branch: 'main',
    files: [
      { path: 'src/App.tsx', status: 'modified', oldPath: null, staged: true, unstaged: false },
      { path: 'src/index.css', status: 'modified', oldPath: null, staged: false, unstaged: true },
    ],
    workspacePrefix: '',
    upstream: { ahead: 2, behind: 1 },
    ...overrides,
  };
}

describe('useWorkspaceGitSummary', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearWorkspaceGitSummaryCache();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
  });

  it('returns null and skips IPC when workspaceId is null', () => {
    const { result } = renderHook(() => useWorkspaceGitSummary(null));
    expect(result.current).toBeNull();
    expect(mockReadWorkspaceChanges).not.toHaveBeenCalled();
  });

  it('maps WorkspaceChanges into WorkspaceGitSummary and caches within TTL', async () => {
    mockReadWorkspaceChanges.mockResolvedValue(makeChanges());

    const first = renderHook(() => useWorkspaceGitSummary('ws-1'));

    await waitFor(() => {
      expect(first.result.current).toEqual({
        isRepo: true,
        branch: 'main',
        changedCount: 2,
        stagedCount: 1,
        ahead: 2,
        behind: 1,
      });
    });

    expect(mockReadWorkspaceChanges).toHaveBeenCalledTimes(1);
    expect(mockReadWorkspaceChanges).toHaveBeenCalledWith('ws-1');

    // Second hook mount within TTL reuses cached summary without extra IPC call
    const second = renderHook(() => useWorkspaceGitSummary('ws-1'));
    expect(second.result.current).toEqual({
      isRepo: true,
      branch: 'main',
      changedCount: 2,
      stagedCount: 1,
      ahead: 2,
      behind: 1,
    });
    expect(mockReadWorkspaceChanges).toHaveBeenCalledTimes(1);
  });

  it('refreshes on window focus even when within TTL', async () => {
    mockReadWorkspaceChanges
      .mockResolvedValueOnce(makeChanges({ branch: 'main', upstream: { ahead: 1, behind: 0 } }))
      .mockResolvedValueOnce(makeChanges({ branch: 'feat/sidebar', upstream: { ahead: 3, behind: 0 } }));

    const { result } = renderHook(() => useWorkspaceGitSummary('ws-1'));

    await waitFor(() => {
      expect(result.current?.branch).toBe('main');
    });

    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });

    await waitFor(() => {
      expect(result.current?.branch).toBe('feat/sidebar');
      expect(result.current?.ahead).toBe(3);
    });
    expect(mockReadWorkspaceChanges).toHaveBeenCalledTimes(2);
  });

  it('re-fetches after TTL expiration', async () => {
    let now = 1_000_000;
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);

    mockReadWorkspaceChanges
      .mockResolvedValueOnce(makeChanges({ branch: 'main' }))
      .mockResolvedValueOnce(makeChanges({ branch: 'release/v4' }));

    const first = renderHook(() => useWorkspaceGitSummary('ws-1'));
    await waitFor(() => {
      expect(first.result.current?.branch).toBe('main');
    });

    first.unmount();
    now += WORKSPACE_GIT_SUMMARY_TTL_MS + 1;

    const second = renderHook(() => useWorkspaceGitSummary('ws-1'));
    await waitFor(() => {
      expect(second.result.current?.branch).toBe('release/v4');
    });

    expect(mockReadWorkspaceChanges).toHaveBeenCalledTimes(2);
    nowSpy.mockRestore();
  });

  it('logs console.warn and stays safe when readWorkspaceChanges rejects', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    mockReadWorkspaceChanges.mockRejectedValue(new Error('git status failed'));

    const { result } = renderHook(() => useWorkspaceGitSummary('ws-err'));

    await waitFor(() => {
      expect(warnSpy).toHaveBeenCalledTimes(1);
    });
    expect(warnSpy.mock.calls[0][0]).toContain('ws-err');
    expect(result.current).toBeNull();

    warnSpy.mockRestore();
  });

  it('deduplicates and caps useWorkspaceGitSummaries to 12 workspaces and tolerates single failures', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const ids = [
      'ws-1',
      'ws-1',
      'ws-2',
      'ws-3',
      'ws-4',
      'ws-5',
      'ws-6',
      'ws-7',
      'ws-8',
      'ws-9',
      'ws-10',
      'ws-11',
      'ws-12',
      'ws-13',
      'ws-14',
    ];

    mockReadWorkspaceChanges.mockImplementation(async (id: string) => {
      if (id === 'ws-3') {
        throw new Error('repo locked');
      }
      return makeChanges({ branch: `branch-${id}`, files: [] });
    });

    const { result } = renderHook(() => useWorkspaceGitSummaries(ids));

    await waitFor(() => {
      expect(Object.keys(result.current)).toHaveLength(11);
    });

    expect(mockReadWorkspaceChanges).toHaveBeenCalledTimes(MAX_WORKSPACE_GIT_SUMMARIES);
    expect(result.current['ws-1']?.branch).toBe('branch-ws-1');
    expect(result.current['ws-12']?.branch).toBe('branch-ws-12');
    expect(result.current['ws-13']).toBeUndefined();
    expect(result.current['ws-3']).toBeUndefined();
    expect(warnSpy).toHaveBeenCalledTimes(1);

    warnSpy.mockRestore();
  });

  it('throttles multi-workspace focus refreshes within TTL and preserves state reference on post-TTL unchanged refresh', async () => {
    let now = 2_000_000;
    const nowSpy = vi.spyOn(Date, 'now').mockImplementation(() => now);
    mockReadWorkspaceChanges.mockResolvedValue(makeChanges({ branch: 'main', upstream: { ahead: 1, behind: 0 } }));
    const ids = ['ws-1'];

    let renderCount = 0;
    const { result } = renderHook(() => {
      renderCount += 1;
      return useWorkspaceGitSummaries(ids);
    });

    await waitFor(() => {
      expect(result.current['ws-1']?.branch).toBe('main');
    });
    await act(async () => {
      await Promise.resolve();
    });
    const initialRef = result.current;
    const rendersAfterLoad = renderCount;

    // Within TTL, rapid focus does not trigger redundant git status across all workspaces.
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });
    expect(mockReadWorkspaceChanges).toHaveBeenCalledTimes(1);

    // After TTL expires, focus refreshes and preserves object identity when unchanged.
    now += WORKSPACE_GIT_SUMMARY_TTL_MS + 1;
    await act(async () => {
      window.dispatchEvent(new Event('focus'));
    });

    await waitFor(() => {
      expect(mockReadWorkspaceChanges).toHaveBeenCalledTimes(2);
    });
    await act(async () => {
      await Promise.resolve();
    });
    expect(result.current).toBe(initialRef);
    expect(renderCount).toBe(rendersAfterLoad);
    nowSpy.mockRestore();
  });
});
