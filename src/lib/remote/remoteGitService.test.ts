import { beforeEach, describe, expect, it, vi } from 'vitest';

const remoteMocks = vi.hoisted(() => ({
  changes: vi.fn(),
  branches: vi.fn(),
  diff: vi.fn(),
  gitPull: vi.fn(),
}));

vi.mock('../ipc/remote', () => ({
  remoteNodeWorkspaceChanges: remoteMocks.changes,
  remoteNodeWorkspaceBranches: remoteMocks.branches,
  remoteNodeFileDiff: remoteMocks.diff,
  remoteNodeGitPull: remoteMocks.gitPull,
}));

import { createRemoteWorkspaceGitService } from './remoteGitService';

describe('createRemoteWorkspaceGitService', () => {
  beforeEach(() => {
    remoteMocks.changes.mockReset();
    remoteMocks.branches.mockReset();
    remoteMocks.diff.mockReset();
    remoteMocks.gitPull.mockReset();
  });

  it('maps remote changes and branch metadata into native WorkspaceChanges', async () => {
    remoteMocks.changes.mockResolvedValue({
      branch: 'feat/linux-port-and-remote-nodes',
      upstream: { ahead: 2, behind: 0 },
      entries: [
        { path: 'src/App.tsx', status: 'modified', staged: true, unstaged: true },
        { path: 'src/new.ts', status: 'untracked', staged: false, unstaged: true },
      ],
    });
    remoteMocks.branches.mockResolvedValue({ current: 'feat/linux-port-and-remote-nodes' });

    const service = createRemoteWorkspaceGitService('node-vps-1');
    const result = await service.readWorkspaceChanges('ws-remote-kite');

    expect(remoteMocks.changes).toHaveBeenCalledWith('node-vps-1', 'ws-remote-kite');
    expect(result.isRepo).toBe(true);
    expect(result.branch).toBe('feat/linux-port-and-remote-nodes');
    expect(result.upstream).toEqual({ ahead: 2, behind: 0 });
    expect(result.files).toHaveLength(2);
    expect(result.files[0]).toMatchObject({ path: 'src/App.tsx', status: 'modified' });
    expect(result.files[1]).toMatchObject({ path: 'src/new.ts', status: 'untracked' });
  });

  it('parses unified patch output into DiffData and caches repeated reads until cleared', async () => {
    remoteMocks.diff.mockResolvedValue({
      binary: false,
      truncated: false,
      diff: [
        'diff --git a/src/a.ts b/src/a.ts',
        '--- a/src/a.ts',
        '+++ b/src/a.ts',
        '@@ -1,2 +1,2 @@',
        '-const oldVal = 1;',
        '+const newVal = 2;',
      ].join('\n'),
    });

    const service = createRemoteWorkspaceGitService('node-vps-1');
    const first = await service.readWorkspaceFileDiff('ws-remote-kite', 'src/a.ts', false);
    const second = await service.readWorkspaceFileDiff('ws-remote-kite', 'src/a.ts', false);

    expect(remoteMocks.diff).toHaveBeenCalledTimes(1);
    expect(first).toBe(second);
    expect(first.lines.some((l) => l.kind === 'added' && l.text.includes('newVal'))).toBe(true);
    expect(first.lines.some((l) => l.kind === 'removed' && l.text.includes('oldVal'))).toBe(true);

    service.clearCache?.();
    await service.readWorkspaceFileDiff('ws-remote-kite', 'src/a.ts', false);
    expect(remoteMocks.diff).toHaveBeenCalledTimes(2);
  });

  it('runs remote git pull and refreshes changes', async () => {
    remoteMocks.gitPull.mockResolvedValue({ ok: true });
    remoteMocks.changes.mockResolvedValue({ branch: 'main', entries: [] });
    remoteMocks.branches.mockResolvedValue({ current: 'main' });

    const service = createRemoteWorkspaceGitService('node-vps-1');
    const refreshed = await service.pullWorkspaceChanges('ws-remote-kite');

    expect(remoteMocks.gitPull).toHaveBeenCalledWith('node-vps-1', 'ws-remote-kite');
    expect(refreshed.branch).toBe('main');
    expect(refreshed.files).toEqual([]);
  });

  it('fails explicitly on unsupported remote write mutations instead of silently succeeding', async () => {
    const service = createRemoteWorkspaceGitService('node-vps-1');
    await expect(service.commitWorkspaceChanges('ws-remote-kite', 'msg', true)).rejects.toThrow(
      /read-only/i
    );
  });
});
