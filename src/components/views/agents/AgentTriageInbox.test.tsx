import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AgentTriageInbox } from './AgentTriageInbox';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';
import type { AgentProfile } from '../../../types';

const mockInvokeCommand = vi.fn();
const mockInvokeFlatCommand = vi.fn();

vi.mock('../../../lib/ipc/core', () => ({
  invokeCommand: (...args: unknown[]) => mockInvokeCommand(...args),
  invokeFlatCommand: (...args: unknown[]) => mockInvokeFlatCommand(...args),
  isTauriEnvironment: () => true,
}));

vi.mock('../diffs/DiffCodeViewer', () => ({
  DiffCodeViewer: ({ filePath }: { filePath?: string }) => (
    <div data-testid="mock-diff-code-viewer">{filePath ?? 'diff'}</div>
  ),
}));

const agents: AgentProfile[] = [
  {
    id: 'agent-1',
    name: 'Argos',
    engine: 'codex',
    purpose: 'Chief coordinator',
    avatar: null,
    createdAtUnixMs: 1000,
    pinned: true,
    order: 0,
  },
  {
    id: 'agent-2',
    name: 'Evolution Architect',
    engine: 'claude-code',
    purpose: 'Overnight improvements',
    avatar: null,
    createdAtUnixMs: 2000,
    pinned: false,
    order: 1,
  },
];

function setupDefaultMocks() {
  mockInvokeCommand.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
    switch (cmd) {
      case 'list_mandates':
        return {
          mandates: [
            {
              id: 'mandate-ready-1',
              title: 'Consolidate triage inbox',
              scope: 'Build unified cross-agent triage view.',
              lane: 'proposal',
              linkedOdd: 'odd/tasks/agents-v5-intent-and-learning-loop.md',
              budgetTokens: 50000,
              budgetMinutes: 20,
              budgetUsd: 1.5,
              spentTokens: 12000,
              spentMinutes: 6,
              spentUsd: 0.4,
              host: 'Local',
              worktreeBranch: 'feat/triage-inbox',
              worktreePath: '/tmp/wt-triage',
              status: 'ready',
              estimatedCostUsd: 1.0,
              estimatedTokens: 40000,
              estimatedMinutes: 15,
              proposedByAgentId: 'agent-1',
              createdAtUnixMs: 1000,
              updatedAtUnixMs: 5000,
            },
            {
              id: 'mandate-prop-1',
              title: 'Refactor background runner',
              scope: 'Split runner into smaller modules (>450 lines).',
              lane: 'proposal',
              budgetTokens: 80000,
              budgetMinutes: 30,
              budgetUsd: 2.5,
              spentTokens: 0,
              spentMinutes: 0,
              spentUsd: 0,
              host: 'Local',
              status: 'proposed',
              estimatedCostUsd: 2.0,
              estimatedTokens: 60000,
              estimatedMinutes: 25,
              proposedByAgentId: 'agent-2',
              createdAtUnixMs: 1500,
              updatedAtUnixMs: 4500,
            },
          ],
        };
      case 'list_agent_campaigns':
        return {
          campaigns: [
            {
              id: 'camp-1',
              name: 'Nightly Polish',
              agentId: 'agent-2',
              status: 'running',
              currentStage: 'verify_and_evidence',
              consecutiveFailures: 0,
              quotaPolicy: {
                weeklyWarnPercent: 70,
                weeklyPausePercent: 90,
                fallbackMaxSlicesPerCycle: 2,
                maxConsecutiveFailures: 3,
                utcOffsetMinutes: 0,
              },
              focuses: [],
              tasteRejections: [],
              createdAtUnixMs: 1000,
              updatedAtUnixMs: 2000,
            },
          ],
        };
      case 'list_campaign_slices':
        return {
          slices: [
            {
              id: 'slice-1',
              campaignId: 'camp-1',
              focusId: 'focus-1',
              title: 'Fix focus ring contrast',
              summary: 'Updated outline token on secondary buttons.',
              status: 'ready_for_review',
              branchName: 'evo/focus-ring',
              activeThreadId: 'thread-slice-1',
              evidence: {
                gateVerdict: 'PASS',
                tier: 'scoped',
                diffStat: '2 files changed',
                artifacts: [],
              },
              createdAtUnixMs: 2000,
              updatedAtUnixMs: 4800,
            },
          ],
        };
      case 'list_agent_work_items':
        if (args?.agentId === 'agent-1') {
          return {
            agentId: 'agent-1',
            items: [
              {
                id: 'wi-needs-1',
                agentId: 'agent-1',
                title: 'Approve release tag v0.1.130',
                description: 'All checks passed; ready to push release tag.',
                status: 'needs_you',
                question: 'Should I create and push tag v0.1.130?',
                options: [
                  {
                    id: 'approve_tag',
                    label: 'Push release tag',
                    description: 'Tags HEAD and triggers release.',
                    recommended: true,
                  },
                  {
                    id: 'hold',
                    label: 'Hold for now',
                    description: 'Keep changes local.',
                  },
                ],
                sensitiveModules: ['release'],
                linkedThreadId: 'thread-wi-1',
                version: 3,
                createdAtUnixMs: 1000,
                updatedAtUnixMs: 4900,
              },
              {
                id: 'wi-merge-1',
                agentId: 'agent-1',
                title: 'Merge worktree token cleanup',
                description: 'Scoped token cleanup staged in isolated worktree.',
                status: 'needs_you',
                gateKind: 'worktree_merge_approval',
                worktreeBranch: 'routine/token-cleanup',
                worktreePath: '/tmp/wt-tokens',
                linkedThreadId: 'thread-wt-merge-1',
                version: 2,
                createdAtUnixMs: 1200,
                updatedAtUnixMs: 4700,
              },
            ],
            summary: {
              needsYouCount: 1,
              snoozedCount: 0,
              activeItemCount: 1,
              workingCount: 0,
              waitingCount: 0,
              plannedCount: 0,
              doneCount: 0,
            },
          };
        }
        return {
          agentId: String(args?.agentId ?? ''),
          items: [],
          summary: {
            needsYouCount: 0,
            snoozedCount: 0,
            activeItemCount: 0,
            workingCount: 0,
            waitingCount: 0,
            plannedCount: 0,
            doneCount: 0,
          },
        };
      case 'list_routines':
        return {
          schemaVersion: 1,
          routines: [
            {
              id: 'routine-1',
              agentId: 'agent-1',
              name: 'Workspace hygiene check',
              prompt: 'Check for stale worktrees and fix lint drift.',
              cadence: { kind: 'interval', seconds: 3600 },
              enabled: true,
              author: 'builder',
              workspaceId: 'ws-1',
              createdAtUnixMs: 1000,
              nextRunAtUnixMs: 5000,
              lastRunAtUnixMs: 4000,
              lastRunThreadId: 'thread-r1',
              lastError: null,
              isolationMode: 'worktree',
              routineMode: 'standard',
            },
            {
              id: 'routine-2',
              agentId: 'agent-2',
              name: 'Security audit scan',
              prompt: 'Audit dependencies read-only.',
              cadence: { kind: 'interval', seconds: 86400 },
              enabled: false,
              author: 'agent',
              workspaceId: 'ws-1',
              createdAtUnixMs: 1000,
              nextRunAtUnixMs: 9000,
              lastRunAtUnixMs: null,
              lastRunThreadId: null,
              lastError: null,
              isolationMode: 'none',
              routineMode: 'look_around',
              targetNodeId: 'vps-eu-1',
            },
          ],
          agentRevisions: [
            { agentId: 'agent-1', revision: 'rev-agent-1' },
            { agentId: 'agent-2', revision: 'rev-agent-2' },
          ],
          runNowAvailability: { available: true, reason: '' },
        };
      case 'list_routine_runs':
        return {
          runs: [
            {
              runId: 'run-quiet-1',
              routineId: 'routine-1',
              agentId: 'agent-1',
              triggerKind: 'schedule',
              status: 'quiet',
              startedAtUnixMs: 3000,
              finishedAtUnixMs: 3100,
              threadId: null,
              summary: null,
              changedFilesCount: 0,
              retryAttempt: 0,
              error: null,
            },
            {
              runId: 'run-wt-1',
              routineId: 'routine-1',
              agentId: 'agent-1',
              triggerKind: 'schedule',
              status: 'succeeded',
              startedAtUnixMs: 4000,
              finishedAtUnixMs: 4200,
              threadId: 'thread-run-1',
              summary: 'Fixed unused import in AgentTriageInbox.',
              changedFilesCount: 1,
              retryAttempt: 0,
              error: null,
              worktreeBranch: 'routine/hygiene-1',
            },
          ],
        };
      case 'get_argos_brief':
        return {
          period: 'on_demand',
          generatedAtUnixMs: 5000,
          argosAgentId: 'agent-1',
          donePerAgent: [
            {
              agentId: 'agent-1',
              agentName: 'Argos',
              completedItems: [],
              autonomousActions: [
                {
                  entryId: 'undo-1',
                  threadId: 'thread-auto-1',
                  toolName: 'edit_file',
                  actionSummary: 'Updated USER.md preference',
                  targetPath: '.kite/USER.md',
                  why: {
                    decidingLayer: 'fullAccess',
                    decidingLabel: 'Full Access',
                    reason: 'Low-risk user model update',
                  },
                  checkpointRef: 'cp-1',
                  undoable: true,
                  undone: false,
                  createdAtUnixMs: 4100,
                },
              ],
              totalDoneCount: 1,
            },
          ],
          readyToReview: [],
          needsYouBatch: [],
          pendingItems: {
            openOddTasks: [],
            openNeedsYouCount: 1,
            unmergedMandateBranches: [],
            dirtyGitWorkspaces: [],
            totalCount: 1,
          },
          routedItems: [],
          reminders: [],
          costSpent: {
            freeLaneTodayUsd: 0.4,
            freeLaneTodayTokens: 12000,
            freeLaneTodayMinutes: 6,
            freeLaneDailyLimitUsd: 2.0,
            freeLaneExhausted: false,
            mandatesSpentUsd: 0.4,
            mandatesSpentTokens: 12000,
            mandatesSpentMinutes: 6,
            totalUsd: 0.4,
            totalTokens: 12000,
          },
        };
      default:
        return {};
    }
  });
}

describe('AgentTriageInbox', () => {
  beforeEach(() => {
    resetAppLocaleForTests('en');
    mockInvokeCommand.mockReset();
    mockInvokeFlatCommand.mockReset();
    mockInvokeFlatCommand.mockResolvedValue({
      branch: 'feat/triage-inbox',
      files: [{ path: 'src/triage.ts', additions: 4, deletions: 1, isBinary: false }],
      patch: [
        'diff --git a/src/triage.ts b/src/triage.ts',
        '--- a/src/triage.ts',
        '+++ b/src/triage.ts',
        '@@ -1,2 +1,3 @@',
        ' export const ready = true;',
        '+export const unified = true;',
      ].join('\n'),
      patchTruncated: false,
    });
    setupDefaultMocks();
  });

  afterEach(() => {
    resetAppLocaleForTests('en');
  });

  it('aggregates Ready to Review items and supports approve, steer, discard, and open thread', async () => {
    const onOpenThread = vi.fn();
    render(<AgentTriageInbox agents={agents} onOpenThread={onOpenThread} />);

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: 'Consolidate triage inbox' }),
      ).toBeInTheDocument();
    });

    expect(screen.getByText('Fix focus ring contrast')).toBeInTheDocument();
    expect(screen.getByText('Workspace hygiene check')).toBeInTheDocument();

    // Steer the selected mandate (creates a chat since mandate has no linkedThreadId)
    const steerInput = screen.getByLabelText('Request tweak / Steer');
    fireEvent.change(steerInput, { target: { value: 'Also add keyboard shortcuts' } });
    mockInvokeCommand.mockResolvedValueOnce({ id: 'thread-new-steer' });
    fireEvent.click(screen.getByRole('button', { name: 'Send Steer' }));

    await waitFor(() => {
      expect(mockInvokeCommand).toHaveBeenCalledWith(
        'create_agent_chat',
        expect.objectContaining({ agentId: 'agent-1' }),
      );
    });
    expect(mockInvokeCommand).toHaveBeenCalledWith(
      'start_agent_chat_turn',
      expect.objectContaining({
        agentId: 'agent-1',
        prompt: 'Also add keyboard shortcuts',
      }),
    );

    // Approve mandate
    fireEvent.click(screen.getByRole('button', { name: 'Integrate / Approve' }));
    await waitFor(() => {
      expect(mockInvokeCommand).toHaveBeenCalledWith('update_mandate_status', {
        id: 'mandate-ready-1',
        status: 'merged',
      });
    });

    // Select slice and open thread + discard
    fireEvent.click(screen.getByText('Fix focus ring contrast'));
    fireEvent.click(screen.getByRole('button', { name: 'Open Thread' }));
    expect(onOpenThread).toHaveBeenCalledWith('agent-2', 'thread-slice-1');

    fireEvent.click(screen.getByRole('button', { name: 'Discard / Reject' }));
    await waitFor(() => {
      expect(mockInvokeCommand).toHaveBeenCalledWith('reject_campaign_slice', {
        sliceId: 'slice-1',
        reason: 'Discarded via Triage Inbox',
      });
    });

    // Select worktree_merge_approval work item and verify real approve_and_apply / discard optionIds
    fireEvent.click(screen.getByText('Merge worktree token cleanup'));
    fireEvent.click(screen.getByRole('button', { name: 'Integrate / Approve' }));
    await waitFor(() => {
      expect(mockInvokeCommand).toHaveBeenCalledWith('answer_agent_work_item', {
        agentId: 'agent-1',
        itemId: 'wi-merge-1',
        expectedVersion: 2,
        optionId: 'approve_and_apply',
        answer: 'Approved via Triage Inbox',
      });
    });

    fireEvent.click(screen.getByRole('button', { name: 'Discard / Reject' }));
    await waitFor(() => {
      expect(mockInvokeCommand).toHaveBeenCalledWith('answer_agent_work_item', {
        agentId: 'agent-1',
        itemId: 'wi-merge-1',
        expectedVersion: 2,
        optionId: 'discard',
        answer: 'Discarded via Triage Inbox',
      });
    });
  });

  it('renders Decisions (Needs You) master-detail and handles option clicks, custom reply, and mandate proposals', async () => {
    render(<AgentTriageInbox agents={agents} initialTab="decisions" />);

    await waitFor(() => {
      expect(
        screen.getByRole('heading', { name: 'Approve release tag v0.1.130' }),
      ).toBeInTheDocument();
    });

    expect(screen.getByText('Refactor background runner')).toBeInTheDocument();
    expect(screen.getByText('Sensitive: release')).toBeInTheDocument();

    // 1-click option button
    fireEvent.click(screen.getByRole('button', { name: /Push release tag/i }));
    await waitFor(() => {
      expect(mockInvokeCommand).toHaveBeenCalledWith('answer_agent_work_item', {
        agentId: 'agent-1',
        itemId: 'wi-needs-1',
        expectedVersion: 3,
        optionId: 'approve_tag',
      });
    });

    // Custom reply
    const replyInput = screen.getByPlaceholderText('Or write a custom decision / reply…');
    fireEvent.change(replyInput, { target: { value: 'Wait until Monday' } });
    fireEvent.click(screen.getByRole('button', { name: 'Send Decision' }));
    await waitFor(() => {
      expect(mockInvokeCommand).toHaveBeenCalledWith('answer_agent_work_item', {
        agentId: 'agent-1',
        itemId: 'wi-needs-1',
        expectedVersion: 3,
        answer: 'Wait until Monday',
      });
    });

    // Switch to mandate proposal and approve it
    fireEvent.click(screen.getByText('Refactor background runner'));
    fireEvent.click(screen.getByRole('button', { name: 'Approve Mandate' }));
    await waitFor(() => {
      expect(mockInvokeCommand).toHaveBeenCalledWith('approve_mandate', {
        id: 'mandate-prop-1',
      });
    });
  });

  it('renders Automations & Autopilot with host/mode badges, quiet counter, toggles, and Undo Log', async () => {
    render(<AgentTriageInbox agents={agents} initialTab="automations" />);

    await waitFor(() => {
      expect(screen.getByTestId('triage-routine-routine-1')).toBeInTheDocument();
    });

    expect(screen.getByText('Always Allowed:')).toBeInTheDocument();
    expect(screen.getByTestId('triage-quiet-archived-count')).toHaveTextContent(
      '1 clean run auto-archived',
    );
    expect(screen.getByText('vps-eu-1')).toBeInTheDocument();
    expect(screen.getByText('Worktree')).toBeInTheDocument();
    expect(screen.getByText('Audit Only')).toBeInTheDocument();

    // Pause routine-1 (must satisfy Rust set_routine_enabled contract)
    const r1 = screen.getByTestId('triage-routine-routine-1');
    fireEvent.click(r1.querySelector('button:last-child')!);
    await waitFor(() => {
      expect(mockInvokeCommand).toHaveBeenCalledWith('set_routine_enabled', {
        agentId: 'agent-1',
        routineId: 'routine-1',
        expectedRevision: 'rev-agent-1',
        enabled: false,
      });
    });

    // Run routine-1 now (must satisfy Rust run_routine_now contract with UUID requestId)
    fireEvent.click(r1.querySelector('button:first-child')!);
    await waitFor(() => {
      expect(mockInvokeCommand).toHaveBeenCalledWith('run_routine_now', {
        agentId: 'agent-1',
        routineId: 'routine-1',
        expectedRevision: 'rev-agent-1',
        requestId: expect.stringMatching(/^[0-9a-f-]{36}$/i),
      });
    });

    // Expand Undo Log and trigger Undo
    fireEvent.click(screen.getByRole('button', { name: /Autopilot Undo Log \(1\)/i }));
    expect(screen.getByText('Updated USER.md preference')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Undo' }));
    await waitFor(() => {
      expect(mockInvokeCommand).toHaveBeenCalledWith('undo_autonomous_action', {
        threadId: 'thread-auto-1',
        entryId: 'undo-1',
        checkpointRef: 'cp-1',
      });
    });
  });

  it('supports keyboard tab switching and Spanish locale', async () => {
    setAppLocale('es');
    render(<AgentTriageInbox agents={agents} />);

    await waitFor(() => {
      expect(screen.getByText('Triaje y Decisiones')).toBeInTheDocument();
    });

    const readyTab = screen.getByTestId('triage-tab-ready');
    fireEvent.keyDown(readyTab, { key: 'ArrowRight' });
    expect(screen.getByTestId('triage-decisions-tab')).toBeInTheDocument();
  });

  it('hydrates real worktree diffs via git_workbench_worktree_diff and uses single command bar', async () => {
    const { container } = render(<AgentTriageInbox agents={agents} />);

    await waitFor(() => {
      expect(mockInvokeFlatCommand).toHaveBeenCalledWith('git_workbench_worktree_diff', {
        workspacePath: '/tmp/wt-triage',
      });
    });

    await waitFor(() => {
      expect(screen.getByTestId('triage-diff-shell')).toBeInTheDocument();
      expect(screen.getByTestId('mock-diff-code-viewer')).toHaveTextContent('src/triage.ts');
    });

    expect(container.querySelector('.agent-triage__topbar')).toBeTruthy();
    expect(container.querySelector('.agent-triage__tabs-bar')).toBeNull();
  });
});
