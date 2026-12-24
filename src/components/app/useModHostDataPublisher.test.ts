import { describe, expect, it } from 'vitest';
import type { SharedLiveChatRun } from '../../lib/liveChatRunsStore';
import type { ModAskItem } from '../../lib/mods/modTypes';
import type { ChatThreadSummary } from '../sidebar/types';
import { buildAskSlice, buildGitWorktreesSlice } from './useModHostDataPublisher';

function makeThread(overrides: Partial<ChatThreadSummary> = {}): ChatThreadSummary {
  return {
    id: 'thread-1',
    title: 'Auth refactor',
    workspaceId: 'ws-1',
    updatedAtUnixMs: 1_700_000_000_000,
    ...overrides,
  };
}

function makeLiveRun(overrides: Partial<SharedLiveChatRun> = {}): SharedLiveChatRun {
  return {
    runId: 'run-orion',
    threadId: 'thread-orion',
    profileId: 'orion',
    workspaceId: 'ws-1',
    provider: 'antigravity',
    title: 'Orion',
    needsYou: true,
    startedAtUnixMs: 1_700_000_050_000,
    line: 'Awaiting shell command approval',
    ...overrides,
  };
}

describe('useModHostDataPublisher — buildAskSlice', () => {
  it('synthesizes approval ModAskItem entries for liveRuns with needsYou === true when thread has no pendingApproval', () => {
    const liveRuns: SharedLiveChatRun[] = [
      makeLiveRun(),
      makeLiveRun({
        runId: 'run-busy',
        threadId: 'thread-busy',
        title: 'Worker Alpha',
        needsYou: false,
        line: 'Running tests',
      }),
    ];

    const asks = buildAskSlice([], [], liveRuns, 1_700_000_100_000);
    expect(asks).toHaveLength(1);
    expect(asks[0]).toMatchObject({
      id: 'live-approval:run-orion',
      kind: 'approval',
      title: 'Orion requires approval',
      summary: 'Awaiting shell command approval',
      threadId: 'thread-orion',
      threadTitle: 'Orion',
      agentId: 'run-orion',
      workspaceId: 'ws-1',
      createdAtMs: 1_700_000_050_000,
      urgent: true,
    });
  });

  it('does not duplicate a liveRun approval when the same thread already has pendingApproval', () => {
    const threads: ChatThreadSummary[] = [
      makeThread({
        id: 'thread-orion',
        title: 'Orion thread',
        pendingApproval: {
          requestId: 'req-42',
          kind: 'command',
          toolName: 'run_command',
          command: 'npm test',
        },
      }),
    ];
    const liveRuns: SharedLiveChatRun[] = [makeLiveRun({ threadId: 'thread-orion' })];

    const asks = buildAskSlice(threads, [], liveRuns, 1_700_000_100_000);
    expect(asks).toHaveLength(1);
    expect(asks[0].id).toBe('req-42');
    expect(asks[0].title).toBe('run_command');
  });

  it('preserves showAsks and pendingUserInput alongside synthesized liveRun approvals and enriches threadTitle', () => {
    const showAsk: ModAskItem = {
      id: 'show:t-show:pane-1',
      kind: 'show-question',
      title: 'Confirm rollout?',
      threadId: 't-show',
      createdAtMs: 1_700_000_010_000,
      urgent: true,
    };
    const threads: ChatThreadSummary[] = [
      makeThread({
        id: 'thread-orion',
        title: 'Release Pipeline',
      }),
      makeThread({
        id: 'thread-input',
        title: 'Spec Review',
        pendingUserInput: {
          requestId: 'input-7',
          questions: [{ id: 'q1', header: 'Choose target', options: ['A', 'B'] }],
        },
      }),
    ];
    const liveRuns: SharedLiveChatRun[] = [makeLiveRun({ threadId: 'thread-orion' })];

    const asks = buildAskSlice(threads, [showAsk], liveRuns, 1_700_000_100_000);
    expect(asks.map((a) => a.id)).toEqual([
      'show:t-show:pane-1',
      'input-7',
      'live-approval:run-orion',
    ]);
    const liveApproval = asks.find((a) => a.id === 'live-approval:run-orion');
    expect(liveApproval?.threadTitle).toBe('Release Pipeline');
  });
});

describe('useModHostDataPublisher — buildGitWorktreesSlice', () => {
  it('populates main workspace path and deduplicates thread-attached Space worktrees', () => {
    const threads = [
      makeThread({ id: 't1', workspaceId: 'ws-1', worktreePath: 'C:/repo/.git/kite-space/slots/slot-1' } as Partial<ChatThreadSummary>),
      makeThread({ id: 't2', workspaceId: 'ws-1', worktreePath: 'C:/repo/.git/kite-space/slots/slot-1' } as Partial<ChatThreadSummary>),
      makeThread({ id: 't3', workspaceId: 'ws-other', worktreePath: 'C:/other/slot-2' } as Partial<ChatThreadSummary>),
    ];
    const worktrees = buildGitWorktreesSlice('C:/repo', 'feat/spaces', 3, threads, 'ws-1');
    expect(worktrees).toHaveLength(2);
    expect(worktrees[0]).toEqual({
      path: 'C:/repo',
      branch: 'feat/spaces',
      isMain: true,
      dirtyCount: 3,
    });
    expect(worktrees[1]).toEqual({
      path: 'C:/repo/.git/kite-space/slots/slot-1',
      branch: 'detached',
      isMain: false,
    });
  });
});
