import { describe, it, expect, vi, beforeEach } from 'vitest';
import { renderHook, act } from '@testing-library/react';
import type { ChatThreadSummary } from '../../components/sidebar/types';
import type { AgentProfile, SubagentRun, Workspace } from '../../types';
import type { ProviderQuotaStatus } from '../quota/types';
import {
  buildCommandCenterQuotaCards,
  buildCommandCenterThreads,
  useCommandCenterData,
} from './commandCenterData';

const mockQuotaStore = vi.hoisted(() => ({
  quotas: {} as Record<string, ProviderQuotaStatus>,
  subscribers: new Set<(q: Record<string, ProviderQuotaStatus>) => void>(),
  fetchAll: vi.fn(),
}));

vi.mock('../quota/quotaManager', () => ({
  subscriptionQuotaManager: {
    getAllQuotas: () => mockQuotaStore.quotas,
    subscribe: (cb: (q: Record<string, ProviderQuotaStatus>) => void) => {
      mockQuotaStore.subscribers.add(cb);
      cb(mockQuotaStore.quotas);
      return () => {
        mockQuotaStore.subscribers.delete(cb);
      };
    },
    fetchAll: mockQuotaStore.fetchAll,
  },
}));

vi.mock('../ipc/core', () => ({
  isTauriEnvironment: () => false,
}));

vi.mock('../ipc/chat', () => ({
  listAllSubagentRuns: vi.fn(),
}));

vi.mock('../liveChatRunsStore', () => ({
  subscribeLiveChatRuns: vi.fn(() => () => {}),
}));

describe('commandCenterData (S2)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockQuotaStore.quotas = {};
    mockQuotaStore.subscribers.clear();
  });

  it('normalizes quota cards, picks lowest window percentage, and assigns tones', () => {
    const raw: Record<string, ProviderQuotaStatus> = {
      claude: {
        providerId: 'claude',
        displayName: 'Claude Code',
        isAvailable: true,
        isAuth: true,
        primaryUsagePercent: 20,
        primaryRemainingPercent: 80,
        primaryResetAt: null,
        timeUntilResetMs: 7_200_000,
        windows: [
          {
            name: '5h',
            usagePercent: 20,
            remainingFraction: 0.8,
            resetsAt: null,
            timeUntilResetMs: 7_200_000,
            isExhausted: false,
          },
          {
            name: '7d',
            usagePercent: 60,
            remainingFraction: 0.4,
            resetsAt: null,
            timeUntilResetMs: 86_400_000,
            isExhausted: false,
          },
        ],
        lastUpdatedMs: 1000,
      },
      codex: {
        providerId: 'codex',
        displayName: 'Codex',
        isAvailable: true,
        isAuth: true,
        primaryUsagePercent: 90,
        primaryRemainingPercent: 10,
        primaryResetAt: null,
        timeUntilResetMs: 1_800_000,
        windows: [],
        lastUpdatedMs: 1000,
      },
      cursor: {
        providerId: 'cursor',
        displayName: 'Cursor',
        isAvailable: true,
        isAuth: true,
        primaryUsagePercent: 10,
        primaryRemainingPercent: 90,
        primaryResetAt: null,
        timeUntilResetMs: null,
        windows: [],
        lastUpdatedMs: 1000,
      },
      grok: {
        providerId: 'grok',
        displayName: 'Grok Build',
        isAvailable: false,
        isAuth: false,
        primaryUsagePercent: 0,
        primaryRemainingPercent: 0,
        primaryResetAt: null,
        timeUntilResetMs: null,
        windows: [],
        lastUpdatedMs: 1000,
        error: 'Not signed in',
      },
    };

    const cards = buildCommandCenterQuotaCards(raw);

    expect(cards.map((c) => c.providerId)).toEqual(['codex', 'claude', 'cursor']);
    expect(cards[0]).toMatchObject({
      providerId: 'codex',
      providerLabel: 'Codex',
      lowestRemainingPct: 10,
      tone: 'low',
      resetLabel: '30m 0s',
      windowCount: 0,
    });
    expect(cards[1]).toMatchObject({
      providerId: 'claude',
      providerLabel: 'Claude Code',
      lowestRemainingPct: 40,
      tone: 'warn',
      resetLabel: '1d 0h',
      windowCount: 2,
    });
    expect(cards[2]).toMatchObject({
      providerId: 'cursor',
      lowestRemainingPct: 90,
      tone: 'ok',
      resetLabel: null,
    });
  });

  it('normalizes and prioritizes running, unread, and recent threads with workspace names', () => {
    const workspaces: Workspace[] = [
      {
        id: 'ws-1',
        displayName: 'Kite Core',
        createdAtUnixMs: 100,
        lastOpenedAtUnixMs: 200,
        pinned: true,
        available: true,
      },
    ];

    const threads: ChatThreadSummary[] = [
      { id: 't-idle', title: 'Old chat', workspaceId: 'ws-1', updatedAtUnixMs: 500 },
      { id: 't-unread', title: 'Unread review', workspaceId: null, unread: true, updatedAtUnixMs: 300 },
      { id: 't-running', title: 'Live task', workspaceId: 'ws-1', status: 'running', updatedAtUnixMs: 200 },
      { id: 't-child', title: 'Subagent child', parentThreadId: 't-running', updatedAtUnixMs: 900 },
    ];

    const result = buildCommandCenterThreads(threads, workspaces);

    expect(result.map((t) => t.id)).toEqual(['t-running', 't-unread', 't-idle']);
    expect(result[0]).toMatchObject({
      workspaceName: 'Kite Core',
      isRunning: true,
    });
    expect(result[1]).toMatchObject({
      workspaceName: 'No workspace',
      unread: true,
      isRunning: false,
    });
  });

  it('aggregates live run counts and surfaces quota refresh errors explicitly', async () => {
    const runs: SubagentRun[] = [
      {
        subagentId: 'run-1',
        parentThreadId: 't-1',
        parentToolCallId: 'tc-1',
        role: 'Architect',
        status: 'running',
        stepCount: 3,
        items: [],
        startedAtUnixMs: 100,
        updatedAtUnixMs: 150,
      },
      {
        subagentId: 'run-2',
        parentThreadId: 't-1',
        parentToolCallId: 'tc-2',
        role: 'Reviewer',
        status: 'waiting',
        stepCount: 2,
        items: [],
        startedAtUnixMs: 200,
        updatedAtUnixMs: 250,
      },
      {
        subagentId: 'run-3',
        parentThreadId: 't-1',
        parentToolCallId: 'tc-3',
        role: 'Tester',
        status: 'completed',
        stepCount: 4,
        items: [],
        startedAtUnixMs: 50,
        updatedAtUnixMs: 90,
        completedAtUnixMs: 90,
      },
    ];

    const agents: AgentProfile[] = [
      {
        id: 'agent-1',
        name: 'Builder',
        engine: 'claude',
        avatar: null,
        createdAtUnixMs: 100,
        pinned: false,
        order: 0,
      },
    ];

    mockQuotaStore.fetchAll.mockRejectedValueOnce(new Error('Network offline'));

    const { result } = renderHook(() =>
      useCommandCenterData({
        threads: [],
        agents,
        workspaces: [],
        activeRuns: runs,
      })
    );

    expect(result.current.activeRunsCount).toBe(2);
    expect(result.current.blockedRunsCount).toBe(1);
    expect(result.current.completedRunsCount).toBe(1);
    expect(result.current.activeRuns.map((r) => r.subagentId)).toEqual(['run-2', 'run-1']);
    expect(result.current.agentsCount).toBe(1);
    expect(result.current.workspacesCount).toBe(0);

    await act(async () => {
      await result.current.refreshQuotas();
    });

    expect(result.current.loadingQuotas).toBe(false);
    expect(result.current.quotaError).toBe('Network offline');
  });
});
