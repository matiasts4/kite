import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type { ChatThreadSummary } from '../../sidebar/types';
import type { AgentProfile, SubagentRun, Workspace } from '../../../types';
import type { CommandCenterSnapshot } from '../../../lib/stages/commandCenterData';
import CommandCenterStageDefault, { CommandCenterStage } from './CommandCenterStage';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';

const mockUseCommandCenterData = vi.hoisted(() => vi.fn());

vi.mock('../../../lib/stages/commandCenterData', () => ({
  useCommandCenterData: (...args: unknown[]) => mockUseCommandCenterData(...args),
}));

const SAMPLE_WORKSPACES: Workspace[] = [
  {
    id: 'ws-kite',
    displayName: 'kite',
    createdAtUnixMs: 1_700_000_000_000,
    lastOpenedAtUnixMs: 1_700_000_100_000,
    pinned: false,
    available: true,
  },
  {
    id: 'ws-docs',
    displayName: 'docs',
    createdAtUnixMs: 1_700_000_000_000,
    lastOpenedAtUnixMs: 1_700_000_200_000,
    pinned: false,
    available: true,
  },
];

const SAMPLE_AGENTS: AgentProfile[] = [
  { id: 'agent-1', name: 'Architect' } as AgentProfile,
  { id: 'agent-2', name: 'Designer' } as AgentProfile,
  { id: 'agent-3', name: 'Verifier' } as AgentProfile,
];

const SAMPLE_THREADS: ChatThreadSummary[] = [
  {
    id: 'thread-1',
    title: 'Wire stage registry into main shell',
    workspaceId: 'ws-kite',
    status: 'running',
    unread: true,
    updatedAtUnixMs: Date.now() - 120_000,
  },
];

function makeSnapshot(overrides: Partial<CommandCenterSnapshot> = {}): CommandCenterSnapshot {
  return {
    activeRunsCount: 0,
    blockedRunsCount: 0,
    completedRunsCount: 0,
    activeRuns: [],
    quotaCards: [],
    recentThreads: [],
    workspacesCount: SAMPLE_WORKSPACES.length,
    agentsCount: SAMPLE_AGENTS.length,
    loadingQuotas: false,
    quotaError: null,
    refreshQuotas: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  };
}

describe('CommandCenterStage (S2)', () => {
  beforeEach(() => {
    resetAppLocaleForTests();
    vi.clearAllMocks();
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });

  it('exports both named and default CommandCenterStage for React.lazy', () => {
    expect(CommandCenterStageDefault).toBe(CommandCenterStage);
  });

  it('renders KPIs, active & blocked runs, quota cards, and thread jumps', async () => {
    const user = userEvent.setup();
    const onSelectThread = vi.fn();
    const onOpenPlansBoard = vi.fn();
    const onCloseStage = vi.fn();
    const refreshQuotas = vi.fn().mockResolvedValue(undefined);

    const activeRuns: SubagentRun[] = [
      {
        subagentId: 'sub-blocked',
        parentThreadId: 'thread-parent-1',
        parentToolCallId: 'tool-1',
        role: 'Release Verifier',
        provider: 'antigravity',
        model: 'gemini-4-neon',
        workspaceMode: 'share',
        branchName: 'feat/stages',
        status: 'pendingApproval',
        childThreadId: 'thread-child-blocked',
        swarmMemberName: 'verifier-1',
        latestActivity: 'Waiting for confirmation to run release check.',
        stepCount: 4,
        items: [],
        startedAtUnixMs: Date.now() - 180_000,
        updatedAtUnixMs: Date.now() - 10_000,
      },
      {
        subagentId: 'sub-running',
        parentThreadId: 'thread-parent-2',
        parentToolCallId: 'tool-2',
        role: 'Stage Designer',
        provider: 'claude',
        model: 'claude-sonnet',
        workspaceMode: 'inherit',
        status: 'running',
        childThreadId: 'thread-child-running',
        latestActivity: 'Building responsive Command Center layout.',
        stepCount: 7,
        items: [],
        startedAtUnixMs: Date.now() - 45_000,
        updatedAtUnixMs: Date.now() - 2_000,
      },
    ];

    mockUseCommandCenterData.mockReturnValue(
      makeSnapshot({
        activeRunsCount: 2,
        blockedRunsCount: 1,
        completedRunsCount: 5,
        activeRuns,
        quotaCards: [
          {
            providerId: 'codex',
            providerLabel: 'Codex',
            lowestRemainingPct: 12,
            tone: 'low',
            resetLabel: '30m',
            windowCount: 1,
          },
          {
            providerId: 'claude',
            providerLabel: 'Claude Code',
            lowestRemainingPct: 44,
            tone: 'warn',
            resetLabel: '2h 15m',
            windowCount: 2,
          },
          {
            providerId: 'cursor',
            providerLabel: 'Cursor',
            lowestRemainingPct: 86,
            tone: 'ok',
            resetLabel: null,
            windowCount: 0,
          },
        ],
        recentThreads: [
          {
            id: 'thread-1',
            title: 'Wire stage registry into main shell',
            workspaceId: 'ws-kite',
            workspaceName: 'kite',
            isRunning: true,
            unread: true,
            updatedAt: Date.now() - 120_000,
          },
          {
            id: 'thread-2',
            title: 'Audit quota ring contrast in light theme',
            workspaceId: 'ws-docs',
            workspaceName: 'docs',
            isRunning: false,
            unread: false,
            updatedAt: Date.now() - 3_600_000,
          },
        ],
        refreshQuotas,
      })
    );

    render(
      <CommandCenterStage
        workspaces={SAMPLE_WORKSPACES}
        agents={SAMPLE_AGENTS}
        threads={SAMPLE_THREADS}
        onSelectThread={onSelectThread}
        onOpenPlansBoard={onOpenPlansBoard}
        onCloseStage={onCloseStage}
      />
    );

    // Header & live subtitle
    expect(screen.getByRole('heading', { name: 'Command Center' })).toBeInTheDocument();
    expect(screen.getByText('2 active runs · 2 workspaces · 3 agents')).toBeInTheDocument();

    // 4 KPI summary cards
    expect(within(screen.getByTestId('cc-kpi-active-runs')).getByText('2')).toBeInTheDocument();
    expect(within(screen.getByTestId('cc-kpi-active-runs')).getByText('5 completed')).toBeInTheDocument();
    expect(within(screen.getByTestId('cc-kpi-blocked-runs')).getByText('1')).toBeInTheDocument();
    expect(within(screen.getByTestId('cc-kpi-blocked-runs')).getByText('Needs review')).toBeInTheDocument();
    expect(within(screen.getByTestId('cc-kpi-providers')).getByText('3')).toBeInTheDocument();
    expect(within(screen.getByTestId('cc-kpi-providers')).getByText('Lowest 12%')).toBeInTheDocument();
    expect(within(screen.getByTestId('cc-kpi-recent-threads')).getByText('2')).toBeInTheDocument();

    // Live subagent runs (blocked + running)
    expect(screen.getByText('Release Verifier')).toBeInTheDocument();
    expect(screen.getByText('Approval Needed')).toBeInTheDocument();
    expect(screen.getByText('gemini-4-neon')).toBeInTheDocument();
    expect(screen.getByText('4 steps')).toBeInTheDocument();
    expect(screen.getByText('Stage Designer')).toBeInTheDocument();
    expect(screen.getByText('7 steps')).toBeInTheDocument();

    // Quota cards with tone, ring labels, and reset times
    expect(screen.getByText('Codex')).toBeInTheDocument();
    expect(screen.getByRole('img', { name: 'Codex 12% remaining' })).toBeInTheDocument();
    expect(screen.getByText('Resets in 30m')).toBeInTheDocument();
    expect(screen.getByText('Claude Code')).toBeInTheDocument();
    expect(screen.getByText('Resets in 2h 15m')).toBeInTheDocument();
    expect(screen.getByText('Cursor')).toBeInTheDocument();
    expect(screen.getByText('Healthy')).toBeInTheDocument();

    // Thread click opens inline split inspector without navigating away from Command Center
    const threadButton = screen.getByRole('button', {
      name: /Wire stage registry into main shell/i,
    });
    expect(within(threadButton).getByText('kite')).toBeInTheDocument();
    expect(within(threadButton).getByText('Running')).toBeInTheDocument();
    expect(within(threadButton).getByText('Unread')).toBeInTheDocument();
    await user.click(threadButton);
    expect(onSelectThread).not.toHaveBeenCalled();

    const inspector = screen.getByTestId('cc-inline-inspector');
    expect(within(inspector).getByText('Wire stage registry into main shell')).toBeInTheDocument();
    expect(within(inspector).getByText('kite')).toBeInTheDocument();

    // Open Thread inside inline inspector jumps cleanly
    await user.click(within(inspector).getByRole('button', { name: /Open Thread/i }));
    expect(onSelectThread).toHaveBeenCalledWith('thread-1');

    // Subagent inspect click opens inline split inspector with approval actions
    const inspectButtons = screen.getAllByRole('button', { name: /Inspect/i });
    await user.click(inspectButtons[0]);
    const runInspector = screen.getByTestId('cc-inline-inspector');
    expect(within(runInspector).getByText('Release Verifier')).toBeInTheDocument();
    expect(within(runInspector).getByText('Approval Needed')).toBeInTheDocument();
    expect(within(runInspector).getByRole('button', { name: /Approve/i })).toBeInTheDocument();
    expect(within(runInspector).getByRole('button', { name: /Open Diffs/i })).toBeInTheDocument();

    await user.click(within(runInspector).getByRole('button', { name: /Open Thread/i }));
    expect(onSelectThread).toHaveBeenCalledWith('thread-child-blocked');

    // Close inspector button dismisses drawer
    await user.click(within(runInspector).getByRole('button', { name: /Close inspector/i }));
    expect(screen.queryByTestId('cc-inline-inspector')).not.toBeInTheDocument();

    // Header actions: Plans Board, Refresh Quotas, Back to Workspace
    await user.click(screen.getByRole('button', { name: /Plans Board/i }));
    expect(onOpenPlansBoard).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: /Refresh Quotas/i }));
    expect(refreshQuotas).toHaveBeenCalledTimes(1);

    await user.click(screen.getByRole('button', { name: /Back to Workspace/i }));
    expect(onCloseStage).toHaveBeenCalledTimes(1);
  });

  it('renders calm empty states when runs, quotas, and threads are empty', () => {
    mockUseCommandCenterData.mockReturnValue(
      makeSnapshot({
        workspacesCount: 1,
        agentsCount: 1,
      })
    );

    render(
      <CommandCenterStage
        workspaces={[SAMPLE_WORKSPACES[0]]}
        agents={[SAMPLE_AGENTS[0]]}
        onCloseStage={vi.fn()}
      />
    );

    expect(screen.getByText('0 active runs · 1 workspace · 1 agent')).toBeInTheDocument();
    expect(screen.getByTestId('cc-runs-empty')).toHaveTextContent(
      'No active subagent runs right now'
    );
    expect(screen.getByTestId('cc-quotas-empty')).toHaveTextContent(
      'No connected provider quotas'
    );
    expect(screen.getByTestId('cc-threads-empty')).toHaveTextContent(
      'No recent threads yet'
    );
    expect(screen.queryByRole('button', { name: /Plans Board/i })).not.toBeInTheDocument();
  });

  it('surfaces explicit quota error banner with retry action', async () => {
    const user = userEvent.setup();
    const refreshQuotas = vi.fn().mockResolvedValue(undefined);

    mockUseCommandCenterData.mockReturnValue(
      makeSnapshot({
        quotaError: 'Quota daemon unreachable.',
        refreshQuotas,
      })
    );

    render(
      <CommandCenterStage
        workspaces={SAMPLE_WORKSPACES}
        agents={SAMPLE_AGENTS}
        onCloseStage={vi.fn()}
      />
    );

    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('Quota daemon unreachable.');

    await user.click(within(alert).getByRole('button', { name: 'Retry' }));
    expect(refreshQuotas).toHaveBeenCalledTimes(1);
  });

  it('switches live between en and es locales', () => {
    mockUseCommandCenterData.mockReturnValue(
      makeSnapshot({
        activeRunsCount: 1,
        blockedRunsCount: 0,
        completedRunsCount: 2,
        workspacesCount: 1,
        agentsCount: 2,
      })
    );

    render(
      <CommandCenterStage
        workspaces={[SAMPLE_WORKSPACES[0]]}
        agents={SAMPLE_AGENTS.slice(0, 2)}
        onOpenPlansBoard={vi.fn()}
        onCloseStage={vi.fn()}
      />
    );

    expect(screen.getByRole('heading', { name: 'Command Center' })).toBeInTheDocument();
    expect(screen.getByText('1 active run · 1 workspace · 2 agents')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Plans Board/i })).toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByRole('heading', { name: 'Centro de comando' })).toBeInTheDocument();
    expect(screen.getByText('1 ejecución activa · 1 espacio de trabajo · 2 agentes')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Tablero de planes/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Volver al espacio/i })).toBeInTheDocument();

    act(() => {
      setAppLocale('en');
    });

    expect(screen.getByRole('heading', { name: 'Command Center' })).toBeInTheDocument();
  });
});
