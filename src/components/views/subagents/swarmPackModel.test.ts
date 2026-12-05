import { describe, expect, it } from 'vitest';
import type { SwarmState } from '../../../types';
import { buildSwarmLivingModel } from './swarmPackModel';

const baseSwarm: SwarmState = {
  swarmId: 'swarm-live-1',
  title: 'Auth Refactor Swarm',
  engine: 'kite',
  coordinatorModel: 'gemini-4-hydrogen',
  members: [
    {
      name: 'tracker',
      role: 'Explore auth paths',
      state: 'working',
      currentActivity: 'Scanning token middleware',
      channels: ['main'],
    },
    {
      name: 'hunter',
      role: 'Implement fixes',
      state: 'waiting',
      channels: ['main'],
      lastReadSeq: 1,
    },
    {
      name: 'sentinel',
      role: 'Verify tests',
      state: 'killed',
      channels: ['main'],
    },
  ],
  channels: [{ name: 'main' }],
  posts: [],
};

describe('buildSwarmLivingModel', () => {
  it('detects onboarding starting state before workers post or narrator writes overview', () => {
    const model = buildSwarmLivingModel(baseSwarm);
    expect(model.isStarting).toBe(true);
    expect(model.isFinished).toBe(false);
    expect(model.activeWorkers.map((m) => m.key)).toEqual(['tracker']);
    expect(model.standbyWorkers.map((m) => m.key)).toEqual(['hunter']);
    expect(model.retiredWorkers.map((m) => m.key)).toEqual(['sentinel']);
    expect(model.territoryCells.length).toBeGreaterThanOrEqual(2);
    expect(model.workstreams.length).toBe(3);
  });

  it('auto-synthesizes workstreams, waiting_on, stall banner, beam, and finished state from board posts', () => {
    const activeSwarm: SwarmState = {
      ...baseSwarm,
      members: baseSwarm.members.map((m) => ({ ...m, state: 'waiting' })),
      posts: [
        {
          seq: 1,
          author: 'coordinator',
          channel: 'main',
          text: '@tracker map auth routes',
          mentions: ['tracker'],
          createdAtUnixMs: 1_700_000_001_000,
        },
        {
          seq: 2,
          author: 'tracker',
          channel: 'main',
          text: '@hunter could you confirm token refresh TTL?',
          mentions: ['hunter'],
          createdAtUnixMs: 1_700_000_002_000,
        },
        {
          seq: 3,
          author: 'monitor',
          channel: 'main',
          text: '[stall] @hunter has not responded yet',
          mentions: ['hunter'],
          createdAtUnixMs: 1_700_000_003_000,
        },
      ],
    };

    const model = buildSwarmLivingModel(activeSwarm);
    expect(model.isStarting).toBe(false);
    expect(model.membersByKey.get('tracker')?.status).toBe('waiting_on');
    expect(model.membersByKey.get('tracker')?.waitingOn).toBe('hunter');
    expect(model.stallBanner?.seq).toBe(3);
    expect(model.latestBeam?.from).toBe('monitor');
    expect(model.latestBeam?.to).toContain('hunter');

    // Replay at seq=1 shows only coordinator -> tracker beam and unborn/parked later states
    const replay = buildSwarmLivingModel(activeSwarm, null, 1);
    expect(replay.headSeq).toBe(1);
    expect(replay.membersByKey.get('tracker')?.status).toBe('working');
    expect(replay.membersByKey.get('hunter')?.status).toBe('unborn');

    // Finished state when coordinator closes with [done]
    const closed = buildSwarmLivingModel({
      ...activeSwarm,
      posts: [
        ...activeSwarm.posts,
        {
          seq: 4,
          author: 'coordinator',
          channel: 'main',
          text: '[done] Auth refactor verified and shipped.',
          mentions: [],
          createdAtUnixMs: 1_700_000_004_000,
        },
      ],
    });
    expect(closed.isFinished).toBe(true);
    expect(closed.stallBanner).toBeNull();
  });

  it('builds thread-grouped territory cells when viewJson.threads is provided', () => {
    const withThreads: SwarmState = {
      ...baseSwarm,
      viewJson: {
        version: 1,
        headline: 'Two tracks running',
        workstreams: [
          { id: 'ws-a', title: 'Explore auth', owners: ['tracker'], state: 'active' },
          { id: 'ws-b', title: 'Fix tokens', owners: ['hunter'], state: 'done' },
        ],
        threads: [
          { id: 't-auth', title: 'Auth Discovery', workstreams: ['ws-a'] },
          { id: 't-fix', title: 'Token Fix', workstreams: ['ws-b'] },
        ],
      },
    };
    const model = buildSwarmLivingModel(withThreads);
    expect(model.territoryCells.map((c) => c.title)).toEqual(['Auth Discovery', 'Token Fix']);
    expect(model.territoryCells[0].members).toEqual(['tracker']);
    expect(model.territoryCells[1].done).toBe(1);
    expect(model.progress.done).toBe(1);
    expect(model.progress.total).toBe(2);
  });
});
