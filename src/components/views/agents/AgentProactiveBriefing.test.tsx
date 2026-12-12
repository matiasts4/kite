import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';
import { ARGOS_PRIMARY_AGENT_ID } from '../../../lib/ipc/argosBrief';
import { AgentProactiveBriefing } from './AgentProactiveBriefing';

const mockInvokeCommand = vi.fn();

vi.mock('../../../lib/ipc/core', () => ({
  invokeCommand: (...args: unknown[]) => mockInvokeCommand(...args),
}));

describe('AgentProactiveBriefing', () => {
  beforeEach(() => {
    resetAppLocaleForTests('en');
    mockInvokeCommand.mockReset();
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });

  it('sorts by latest activity, shows localized updated badge on live edit, and removes resolved/deleted suggestions', async () => {
    const now = Date.now();
    let currentSuggestions = [
      {
        id: 'sug-1',
        agentId: 'agent-1',
        title: 'First proposal',
        why: 'Initial reason.',
        ask: 'Do first thing.',
        status: 'pending',
        createdAtUnixMs: now - 300_000,
        updatedAtUnixMs: null as number | null,
        decidedAtUnixMs: null,
      },
      {
        id: 'sug-2',
        agentId: 'agent-1',
        title: 'Second proposal',
        why: 'Newer reason.',
        ask: 'Do second thing.',
        status: 'pending',
        createdAtUnixMs: now - 180_000,
        updatedAtUnixMs: null as number | null,
        decidedAtUnixMs: null,
      },
    ];

    mockInvokeCommand.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_agent_work_items') {
        return { agentId: 'agent-1', items: [] };
      }
      if (cmd === 'list_agent_suggestions') {
        return {
          agentId: 'agent-1',
          suggestions: currentSuggestions,
          dismissedTitles: [],
          pendingCount: currentSuggestions.length,
        };
      }
      return null;
    });

    render(
      <AgentProactiveBriefing
        agentId="agent-1"
        agentName="Sentinel"
        isDraft={true}
        onStartPrompt={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('briefing-suggestion-sug-1')).toBeInTheDocument();
      expect(screen.getByTestId('briefing-suggestion-sug-2')).toBeInTheDocument();
    });

    // Live edit on sug-1
    currentSuggestions = [
      {
        ...currentSuggestions[0],
        title: 'First proposal (updated)',
        why: 'Refined reason.',
        updatedAtUnixMs: now - 120_000,
      },
      currentSuggestions[1],
    ];

    act(() => {
      window.dispatchEvent(
        new CustomEvent('kite:agent-suggestions-changed', { detail: { agentId: 'agent-1' } }),
      );
    });

    await waitFor(() => {
      expect(screen.getByText('First proposal (updated)')).toBeInTheDocument();
      expect(screen.getByText('Refined reason.')).toBeInTheDocument();
      expect(screen.getByTestId('briefing-suggestion-updated-sug-1')).toHaveTextContent(
        'Updated 2m ago',
      );
    });

    // Bilingual ES/EN check
    act(() => {
      setAppLocale('es');
    });
    expect(screen.getByTestId('briefing-suggestion-updated-sug-1')).toHaveTextContent(
      'Actualizada hace 2 min',
    );
    expect(screen.getByText('Revisar en el panel')).toBeInTheDocument();

    act(() => {
      setAppLocale('en');
    });

    // Live removal when resolved or deleted
    currentSuggestions = [currentSuggestions[1]];
    act(() => {
      window.dispatchEvent(
        new CustomEvent('kite:agent-suggestions-changed', { detail: { agentId: 'agent-1' } }),
      );
    });

    await waitFor(() => {
      expect(screen.queryByTestId('briefing-suggestion-sug-1')).not.toBeInTheDocument();
      expect(screen.getByTestId('briefing-suggestion-sug-2')).toBeInTheDocument();
    });
  });

  it('hides completely when inspectorVisible is true and stays collapsed by default on non-draft chats (S3)', async () => {
    mockInvokeCommand.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_agent_work_items') {
        return { agentId: 'agent-1', items: [] };
      }
      if (cmd === 'list_agent_suggestions') {
        return {
          agentId: 'agent-1',
          suggestions: [
            {
              id: 'sug-calmer',
              agentId: 'agent-1',
              title: 'Quiet proposal',
              why: 'Avoids duplicate side panel noise.',
              ask: 'Run quiet task.',
              status: 'pending',
              createdAtUnixMs: Date.now() - 60_000,
            },
          ],
          dismissedTitles: [],
          pendingCount: 1,
        };
      }
      return null;
    });

    const { rerender } = render(
      <AgentProactiveBriefing
        agentId="agent-1"
        agentName="Sentinel"
        isDraft={true}
        inspectorVisible={true}
        onStartPrompt={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(mockInvokeCommand).toHaveBeenCalledWith('list_agent_suggestions', expect.anything());
    });
    expect(screen.queryByTestId('agent-proactive-briefing')).not.toBeInTheDocument();

    // Closing Inbox on a non-draft chat renders the briefing collapsed by default
    rerender(
      <AgentProactiveBriefing
        agentId="agent-1"
        agentName="Sentinel"
        isDraft={false}
        inspectorVisible={false}
        onStartPrompt={vi.fn()}
      />,
    );

    const toggle = await screen.findByTestId('agent-proactive-briefing-toggle');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('briefing-suggestion-sug-calmer')).not.toBeInTheDocument();
  });

  it('renders Argos brief cards (done per agent with Undo, ready to review, pending, cost) and applies batch decisions', async () => {
    const now = Date.now();
    const briefSnapshot = {
      period: 'morning',
      generatedAtUnixMs: now,
      argosAgentId: ARGOS_PRIMARY_AGENT_ID,
      donePerAgent: [
        {
          agentId: 'orion',
          agentName: 'Orion',
          completedItems: [{ id: 'done-1', title: 'Updated parser tests', updatedAtUnixMs: now - 1000 }],
          autonomousActions: [
            {
              entryId: 'led-1',
              threadId: 'thread-orion-1',
              toolName: 'write_file',
              actionSummary: 'Wrote src/parser.rs',
              why: {
                decidingLayer: 'profile',
                decidingLabel: 'Full access',
                reason: 'Reversible edit',
              },
              checkpointRef: 'refs/kite/checkpoints/thread-orion-1/run-1',
              undoKind: 'checkpoint',
              undoTarget: 'refs/kite/checkpoints/thread-orion-1/run-1',
              undoable: true,
              undone: false,
              createdAtUnixMs: now - 500,
            },
          ],
          totalDoneCount: 2,
        },
      ],
      readyToReview: [
        {
          id: 'man-1',
          title: 'Notification tiers',
          scope: 'S2',
          linkedOdd: 'odd/tasks/argos.md',
          worktreeBranch: 'mandate/s2-tiers',
          host: 'local',
          spentUsd: 0.42,
          spentTokens: 12000,
          updatedAtUnixMs: now - 2000,
        },
      ],
      needsYouBatch: [
        {
          id: 'ny-1',
          agentId: 'orion',
          agentName: 'Orion',
          title: 'Approve schema change',
          question: 'Run migration?',
          options: [
            { id: 'approve', label: 'Approve', recommended: true },
            { id: 'deny', label: 'Deny', recommended: false },
          ],
          sensitiveModules: [],
          version: 2,
          updatedAtUnixMs: now - 300,
        },
        {
          id: 'ny-2',
          agentId: ARGOS_PRIMARY_AGENT_ID,
          agentName: 'Argos',
          title: 'Merge ready branch',
          question: 'Proceed with local merge?',
          options: [{ id: 'merge', label: 'Merge', recommended: true }],
          sensitiveModules: [],
          version: 1,
          updatedAtUnixMs: now - 200,
        },
      ],
      pendingItems: {
        openOddTasks: [
          {
            slug: 'argos-chief',
            specTitle: 'Argos Chief',
            relativePath: 'odd/tasks/argos.md',
            taskId: 'T6',
            description: 'Briefs and reminders',
          },
        ],
        openNeedsYouCount: 2,
        unmergedMandateBranches: [
          {
            mandateId: 'man-1',
            title: 'Notification tiers',
            status: 'ready',
            worktreeBranch: 'mandate/s2-tiers',
            host: 'local',
          },
        ],
        dirtyGitWorkspaces: [],
        totalCount: 4,
      },
      routedItems: [],
      reminders: [],
      costSpent: {
        freeLaneTodayUsd: 0.15,
        freeLaneTodayTokens: 3000,
        freeLaneTodayMinutes: 3,
        freeLaneDailyLimitUsd: 2.0,
        freeLaneExhausted: false,
        mandatesSpentUsd: 0.42,
        mandatesSpentTokens: 12000,
        mandatesSpentMinutes: 8,
        totalUsd: 0.57,
        totalTokens: 15000,
      },
    };

    mockInvokeCommand.mockImplementation(async (cmd: string, payload?: unknown) => {
      if (cmd === 'list_agent_work_items') {
        return { agentId: ARGOS_PRIMARY_AGENT_ID, items: [] };
      }
      if (cmd === 'list_agent_suggestions') {
        return { agentId: ARGOS_PRIMARY_AGENT_ID, suggestions: [] };
      }
      if (cmd === 'get_argos_brief') {
        return briefSnapshot;
      }
      if (cmd === 'undo_autonomous_action') {
        return { restored: true, undoneEntryId: 'led-1', error: null };
      }
      if (cmd === 'batch_answer_argos_needs_you') {
        return {
          answeredCount: 2,
          failedCount: 0,
          results: [
            { agentId: 'orion', itemId: 'ny-1', ok: true },
            { agentId: ARGOS_PRIMARY_AGENT_ID, itemId: 'ny-2', ok: true },
          ],
          brief: {
            ...briefSnapshot,
            needsYouBatch: [],
            pendingItems: { ...briefSnapshot.pendingItems, openNeedsYouCount: 0, totalCount: 2 },
          },
          receivedPayload: payload,
        };
      }
      return null;
    });

    render(
      <AgentProactiveBriefing
        agentId={ARGOS_PRIMARY_AGENT_ID}
        agentName="Argos"
        isDraft={true}
        onStartPrompt={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('argos-brief-panel')).toBeInTheDocument();
    });

    // Per-agent done group & cost & ready to review & pending
    expect(screen.getByTestId('argos-brief-agent-group-orion')).toHaveTextContent('Orion');
    expect(screen.getByTestId('argos-brief-agent-group-orion')).toHaveTextContent('Wrote src/parser.rs');
    expect(screen.getByTestId('argos-brief-ready-review')).toHaveTextContent('mandate/s2-tiers');
    expect(screen.getByTestId('argos-brief-pending')).toHaveTextContent('ODD tasks: 1');
    expect(screen.getByTestId('argos-brief-cost')).toHaveTextContent('$0.57');

    // One-click Undo
    fireEvent.click(screen.getByTestId('argos-brief-undo-led-1'));
    await waitFor(() => {
      expect(mockInvokeCommand).toHaveBeenCalledWith('undo_autonomous_action', {
        threadId: 'thread-orion-1',
        entryId: 'led-1',
        checkpointRef: 'refs/kite/checkpoints/thread-orion-1/run-1',
      });
    });

    // Batch apply decisions
    fireEvent.click(screen.getByTestId('argos-brief-batch-apply'));
    await waitFor(() => {
      expect(mockInvokeCommand).toHaveBeenCalledWith('batch_answer_argos_needs_you', {
        decisions: [
          {
            agentId: 'orion',
            itemId: 'ny-1',
            expectedVersion: 2,
            optionId: 'approve',
            resumeThread: true,
          },
          {
            agentId: ARGOS_PRIMARY_AGENT_ID,
            itemId: 'ny-2',
            expectedVersion: 1,
            optionId: 'merge',
            resumeThread: true,
          },
        ],
      });
    });
  });

  it('creates time and condition reminders from the Argos brief composer', async () => {
    const now = Date.now();
    const remindersList: Array<Record<string, unknown>> = [];
    const baseBrief = () => ({
      period: 'on_demand',
      generatedAtUnixMs: now,
      argosAgentId: ARGOS_PRIMARY_AGENT_ID,
      donePerAgent: [],
      readyToReview: [],
      needsYouBatch: [],
      pendingItems: {
        openOddTasks: [],
        openNeedsYouCount: 0,
        unmergedMandateBranches: [],
        dirtyGitWorkspaces: [],
        totalCount: 0,
      },
      routedItems: [],
      reminders: remindersList.slice(),
      costSpent: {
        freeLaneTodayUsd: 0,
        freeLaneTodayTokens: 0,
        freeLaneTodayMinutes: 0,
        freeLaneDailyLimitUsd: 2.0,
        freeLaneExhausted: false,
        mandatesSpentUsd: 0,
        mandatesSpentTokens: 0,
        mandatesSpentMinutes: 0,
        totalUsd: 0,
        totalTokens: 0,
      },
    });

    mockInvokeCommand.mockImplementation(async (cmd: string, payload?: any) => {
      if (cmd === 'list_agent_work_items') {
        return { agentId: ARGOS_PRIMARY_AGENT_ID, items: [] };
      }
      if (cmd === 'list_agent_suggestions') {
        return { agentId: ARGOS_PRIMARY_AGENT_ID, suggestions: [] };
      }
      if (cmd === 'get_argos_brief') {
        return baseBrief();
      }
      if (cmd === 'create_argos_reminder') {
        const created = {
          id: `rem-${remindersList.length + 1}`,
          ownerThreadId: ARGOS_PRIMARY_AGENT_ID,
          agentId: ARGOS_PRIMARY_AGENT_ID,
          kind: payload?.kind ?? 'time',
          title: payload?.title ?? '',
          message: payload?.message ?? '',
          tier: payload?.tier ?? 'now',
          status: 'pending',
          conditionLabel: payload?.conditionLabel ?? null,
          createdAtUnixMs: now,
          updatedAtUnixMs: now,
        };
        remindersList.push(created);
        return { reminder: created };
      }
      return null;
    });

    render(
      <AgentProactiveBriefing
        agentId={ARGOS_PRIMARY_AGENT_ID}
        agentName="Argos"
        isDraft={true}
        onStartPrompt={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('argos-brief-reminders')).toBeInTheDocument();
    });

    // Open reminder composer and submit a time reminder
    fireEvent.click(screen.getByTestId('argos-brief-reminder-toggle'));
    fireEvent.change(screen.getByTestId('argos-reminder-title-input'), {
      target: { value: 'Revisar deploy' },
    });
    fireEvent.change(screen.getByTestId('argos-reminder-when-input'), {
      target: { value: 'mañana a las 10' },
    });
    fireEvent.click(screen.getByTestId('argos-reminder-tier-digest'));
    fireEvent.submit(screen.getByTestId('argos-brief-reminder-form'));

    await waitFor(() => {
      expect(mockInvokeCommand).toHaveBeenCalledWith(
        'create_argos_reminder',
        expect.objectContaining({
          kind: 'time',
          title: 'Revisar deploy',
          when: 'mañana a las 10',
          tier: 'digest',
        }),
      );
    });
    expect(await screen.findByTestId('argos-reminder-row-rem-1')).toHaveTextContent('Revisar deploy');

    // Open composer again for a condition reminder
    fireEvent.click(screen.getByTestId('argos-brief-reminder-toggle'));
    fireEvent.click(screen.getByTestId('argos-reminder-kind-condition'));
    fireEvent.change(screen.getByTestId('argos-reminder-title-input'), {
      target: { value: 'Probar build cuando termine X' },
    });
    fireEvent.change(screen.getByTestId('argos-reminder-thread-input'), {
      target: { value: 'thread-worker-x' },
    });
    fireEvent.submit(screen.getByTestId('argos-brief-reminder-form'));

      await waitFor(() => {
      expect(mockInvokeCommand).toHaveBeenCalledWith(
        'create_argos_reminder',
        expect.objectContaining({
          kind: 'condition',
          title: 'Probar build cuando termine X',
          targetThreadId: 'thread-worker-x',
        }),
      );
    });
  });

  it('never fetches get_argos_brief or list_mandates and never renders argos-brief-panel for non-Argos specialist agents (Finding #8)', async () => {
    mockInvokeCommand.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_agent_work_items') {
        return { agentId: 'git-steward', items: [] };
      }
      if (cmd === 'list_agent_suggestions') {
        return {
          agentId: 'git-steward',
          suggestions: [
            {
              id: 'sug-gs-1',
              agentId: 'git-steward',
              title: 'Prune stale branches',
              why: 'Keep worktrees tidy.',
              ask: 'Prune merged branches.',
              status: 'pending',
              createdAtUnixMs: Date.now() - 10_000,
            },
          ],
          dismissedTitles: [],
          pendingCount: 1,
        };
      }
      if (cmd === 'get_argos_brief') {
        return {
          period: 'on_demand',
          generatedAtUnixMs: Date.now(),
          argosAgentId: ARGOS_PRIMARY_AGENT_ID,
          donePerAgent: [{ agentId: 'orion', agentName: 'Orion', completedItems: [], autonomousActions: [], totalDoneCount: 1 }],
          readyToReview: [],
          needsYouBatch: [],
          pendingItems: { openOddTasks: [], openNeedsYouCount: 0, unmergedMandateBranches: [], dirtyGitWorkspaces: [], totalCount: 1 },
          routedItems: [],
          reminders: [],
          costSpent: {
            freeLaneTodayUsd: 0.25,
            freeLaneTodayTokens: 1000,
            freeLaneTodayMinutes: 1,
            freeLaneDailyLimitUsd: 2,
            freeLaneExhausted: false,
            mandatesSpentUsd: 0,
            mandatesSpentTokens: 0,
            mandatesSpentMinutes: 0,
            totalUsd: 0.25,
            totalTokens: 1000,
          },
        };
      }
      return null;
    });

    render(
      <AgentProactiveBriefing
        agentId="git-steward"
        agentName="Git Steward"
        isDraft={true}
        onStartPrompt={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('briefing-suggestion-sug-gs-1')).toBeInTheDocument();
    });

    expect(mockInvokeCommand).not.toHaveBeenCalledWith('get_argos_brief', expect.anything());
    expect(mockInvokeCommand).not.toHaveBeenCalledWith('list_mandates', expect.anything());
    expect(screen.queryByTestId('argos-brief-panel')).not.toBeInTheDocument();
  });

  it('mounts MandateApprovalCard inside Argos briefing panel for proposed/paused mandates and refreshes on authorize/decline (Finding #4)', async () => {
    const now = Date.now();
    let mandates = [
      {
        id: 'man-prop-1',
        title: 'Notification tiers',
        scope: 'Implement notification tiers for Argos',
        lane: 'proposal',
        linkedOdd: 'odd/tasks/argos.md',
        budgetTokens: 50000,
        budgetMinutes: 15,
        budgetUsd: 1.5,
        spentTokens: 0,
        spentMinutes: 0,
        spentUsd: 0,
        host: 'local',
        worktreePath: null,
        worktreeBranch: 'mandate/notification-tiers',
        status: 'proposed',
        estimatedCostUsd: 0.45,
        estimatedTokens: 15000,
        estimatedMinutes: 8,
        proposedByAgentId: ARGOS_PRIMARY_AGENT_ID,
        approvedBy: null,
        needsYouItemId: null,
        createdAtUnixMs: now - 5000,
        updatedAtUnixMs: now - 5000,
      },
      {
        id: 'man-paused-2',
        title: 'Voice bridge',
        scope: 'Wire voice brief commands',
        lane: 'builder',
        linkedOdd: 'odd/tasks/argos.md',
        budgetTokens: 40000,
        budgetMinutes: 10,
        budgetUsd: 1.0,
        spentTokens: 40000,
        spentMinutes: 10,
        spentUsd: 1.0,
        host: 'local',
        worktreePath: null,
        worktreeBranch: 'mandate/voice-bridge',
        status: 'paused_budget',
        estimatedCostUsd: 0.8,
        estimatedTokens: 30000,
        estimatedMinutes: 10,
        proposedByAgentId: ARGOS_PRIMARY_AGENT_ID,
        approvedBy: 'builder',
        needsYouItemId: null,
        createdAtUnixMs: now - 4000,
        updatedAtUnixMs: now - 2000,
      },
      {
        id: 'man-active-3',
        title: 'Already active mandate',
        scope: 'Should not show in pending approval list',
        lane: 'builder',
        linkedOdd: null,
        budgetTokens: 10000,
        budgetMinutes: 5,
        budgetUsd: 0.5,
        spentTokens: 1000,
        spentMinutes: 1,
        spentUsd: 0.05,
        host: 'local',
        worktreePath: null,
        worktreeBranch: null,
        status: 'active',
        estimatedCostUsd: 0.2,
        estimatedTokens: 5000,
        estimatedMinutes: 3,
        proposedByAgentId: ARGOS_PRIMARY_AGENT_ID,
        approvedBy: 'builder',
        needsYouItemId: null,
        createdAtUnixMs: now - 9000,
        updatedAtUnixMs: now - 8000,
      },
    ];

    mockInvokeCommand.mockImplementation(async (cmd: string, payload?: any) => {
      if (cmd === 'list_agent_work_items') {
        return { agentId: ARGOS_PRIMARY_AGENT_ID, items: [] };
      }
      if (cmd === 'list_agent_suggestions') {
        return { agentId: ARGOS_PRIMARY_AGENT_ID, suggestions: [] };
      }
      if (cmd === 'get_argos_brief') {
        return {
          period: 'on_demand',
          generatedAtUnixMs: now,
          argosAgentId: ARGOS_PRIMARY_AGENT_ID,
          donePerAgent: [],
          readyToReview: [],
          needsYouBatch: [],
          pendingItems: {
            openOddTasks: [],
            openNeedsYouCount: 0,
            unmergedMandateBranches: [],
            dirtyGitWorkspaces: [],
            totalCount: 0,
          },
          routedItems: [],
          reminders: [],
          costSpent: {
            freeLaneTodayUsd: 0,
            freeLaneTodayTokens: 0,
            freeLaneTodayMinutes: 0,
            freeLaneDailyLimitUsd: 2.0,
            freeLaneExhausted: false,
            mandatesSpentUsd: 0,
            mandatesSpentTokens: 0,
            mandatesSpentMinutes: 0,
            totalUsd: 0,
            totalTokens: 0,
          },
        };
      }
      if (cmd === 'list_mandates') {
        return { mandates: mandates.slice() };
      }
      if (cmd === 'approve_mandate') {
        mandates = mandates.map((m) =>
          m.id === payload?.id ? { ...m, status: 'active', approvedBy: 'builder' } : m,
        );
        return { mandate: mandates.find((m) => m.id === payload?.id) };
      }
      if (cmd === 'reject_mandate') {
        mandates = mandates.map((m) =>
          m.id === payload?.id ? { ...m, status: 'canceled' } : m,
        );
        return { mandate: mandates.find((m) => m.id === payload?.id) };
      }
      return null;
    });

    render(
      <AgentProactiveBriefing
        agentId={ARGOS_PRIMARY_AGENT_ID}
        agentName="Argos"
        isDraft={true}
        onStartPrompt={vi.fn()}
      />,
    );

    const mandatesPanel = await screen.findByTestId('argos-brief-mandates');
    expect(mandatesPanel).toHaveTextContent('Notification tiers');
    expect(mandatesPanel).toHaveTextContent('Voice bridge');
    expect(mandatesPanel).not.toHaveTextContent('Already active mandate');
    expect(screen.getAllByTestId('mandate-approval-card')).toHaveLength(2);

    // Authorize first mandate
    fireEvent.click(screen.getByRole('button', { name: 'Authorize Mandate' }));
    await waitFor(() => {
      expect(mockInvokeCommand).toHaveBeenCalledWith('approve_mandate', { id: 'man-prop-1' });
    });
    await waitFor(() => {
      expect(screen.queryByText('Notification tiers')).not.toBeInTheDocument();
    });

    // Decline second (paused_budget) mandate
    fireEvent.click(screen.getByRole('button', { name: 'Decline' }));
    await waitFor(() => {
      expect(mockInvokeCommand).toHaveBeenCalledWith('reject_mandate', { id: 'man-paused-2' });
    });
    await waitFor(() => {
      expect(screen.queryByTestId('argos-brief-mandates')).not.toBeInTheDocument();
    });
  });
});
