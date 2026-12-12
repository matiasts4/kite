import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { mockTauriInvoke } = vi.hoisted(() => ({
  mockTauriInvoke: vi.fn(),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: mockTauriInvoke,
}));

import {
  listGitTimelineSnapshot,
  listWorkspaceScripts,
  type GitTimelineSnapshotDto,
  type WorkspaceScriptsDto,
} from './workspaceMods';

describe('workspaceMods IPC wrappers', () => {
  const win = window as unknown as { __TAURI_INTERNALS__?: unknown };

  beforeEach(() => {
    vi.clearAllMocks();
    delete win.__TAURI_INTERNALS__;
  });

  afterEach(() => {
    delete win.__TAURI_INTERNALS__;
  });

  it('returns safe empty fallbacks outside Tauri runtime', async () => {
    const scripts = await listWorkspaceScripts('C:/repo');
    expect(scripts).toEqual({
      workspacePath: 'C:/repo',
      scripts: [],
    });

    const timeline = await listGitTimelineSnapshot('C:/repo', 15);
    expect(timeline).toEqual({
      workspacePath: 'C:/repo',
      isGitRepo: false,
      branch: null,
      ahead: 0,
      behind: 0,
      dirtyCount: 0,
      branches: [],
      worktrees: [],
      commits: [],
    });

    expect(mockTauriInvoke).not.toHaveBeenCalled();
  });

  it('invokes list_workspace_scripts with flat workspacePath param in Tauri runtime', async () => {
    win.__TAURI_INTERNALS__ = {
      invoke: (cmd: string, args?: unknown) => mockTauriInvoke(cmd, args),
    };
    const expected: WorkspaceScriptsDto = {
      workspacePath: 'C:/repo',
      scripts: [
        {
          id: 'npm:dev',
          name: 'dev',
          command: 'npm run dev',
          runner: 'npm',
          sourceFile: 'package.json',
          category: 'dev',
        },
      ],
    };
    mockTauriInvoke.mockResolvedValueOnce(expected);

    const res = await listWorkspaceScripts('C:/repo');
    expect(mockTauriInvoke).toHaveBeenCalledWith('list_workspace_scripts', {
      workspacePath: 'C:/repo',
    });
    expect(res).toEqual(expected);
  });

  it('invokes list_git_timeline_snapshot with flat workspacePath and limit params in Tauri runtime', async () => {
    win.__TAURI_INTERNALS__ = {
      invoke: (cmd: string, args?: unknown) => mockTauriInvoke(cmd, args),
    };
    const expected: GitTimelineSnapshotDto = {
      workspacePath: 'C:/repo',
      isGitRepo: true,
      branch: 'main',
      ahead: 1,
      behind: 0,
      dirtyCount: 2,
      branches: [{ name: 'main', isCurrent: true, commitShortHash: 'abc1234', upstream: 'origin/main' }],
      worktrees: [{ path: 'C:/repo', branch: 'main', headShortHash: 'abc1234', isBare: false, isDetached: false }],
      commits: [
        {
          hash: 'abc1234567890',
          shortHash: 'abc1234',
          subject: 'feat: initial',
          author: 'Dev',
          relativeTime: '2 minutes ago',
          refs: ['HEAD -> main'],
          parents: [],
        },
      ],
    };
    mockTauriInvoke.mockResolvedValueOnce(expected).mockResolvedValueOnce(expected);

    const withLimit = await listGitTimelineSnapshot('C:/repo', 12);
    expect(mockTauriInvoke).toHaveBeenNthCalledWith(1, 'list_git_timeline_snapshot', {
      workspacePath: 'C:/repo',
      limit: 12,
    });
    expect(withLimit).toEqual(expected);

    const defaultLimit = await listGitTimelineSnapshot('C:/repo');
    expect(mockTauriInvoke).toHaveBeenNthCalledWith(2, 'list_git_timeline_snapshot', {
      workspacePath: 'C:/repo',
      limit: null,
    });
    expect(defaultLimit).toEqual(expected);
  });
});
