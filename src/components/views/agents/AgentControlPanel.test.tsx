import { useState } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';
import {
  AgentControlPanel,
  type AgentControlPanelTab,
} from './AgentControlPanel';
import {
  AGENT_LIVE_APPROVAL_DECISION_EVENT,
  publishAgentLiveApproval,
} from './agentLiveApprovalBridge';
import type { AgentProfile, Workspace } from '../../../types';
import type { AgentMindSnapshot, FullAgentProfile } from './types';

const mockInvokeCommand = vi.fn();

vi.mock('../../../lib/ipc/core', () => ({
  invokeCommand: (...args: unknown[]) => mockInvokeCommand(...args),
}));

const baseAgent: AgentProfile = {
  id: 'agent-1',
  name: 'Release Shepherd',
  engine: 'antigravity',
  purpose: 'Coordinates release readiness and verification checks.',
  avatar: null,
  createdAtUnixMs: 1000,
  pinned: false,
  order: 0,
  defaultMode: 'acceptEdits',
  defaultModel: 'gemini-2.5-pro',
  placeDisplayNames: ['kite-desktop', 'docs-site'],
};

const fullProfile: FullAgentProfile = {
  ...baseAgent,
  defaultPlan: false,
  reflectionMode: 'ask',
  allowAgentScheduling: true,
  allowAgentMessaging: true,
  brief: 'Coordinates release readiness and verification checks.',
  memoryBudget: 3500,
};

const mockMind: AgentMindSnapshot = {
  schemaVersion: 1,
  agentId: 'agent-1',
  memory: 'Always run verify:gate before tagging.\n§\nKeep release notes concise.',
  user: 'Prefer conventional commit summaries.',
  skills: [
    {
      id: 'skill-gate',
      name: 'Release Gate Check',
      description: 'Runs pre-release verification commands.',
      updatedAtUnixMs: 1000,
      revision: 'rev-1',
      uses: 4,
      lastUsed: null,
      lastOutcome: 'succeeded',
    },
    {
      id: 'skill-changelog',
      name: 'Changelog Builder',
      description: 'Formats grouped changelog entries.',
      updatedAtUnixMs: 1000,
      revision: 'rev-2',
      uses: 2,
      lastUsed: null,
      lastOutcome: 'succeeded',
    },
  ],
  memoryUpdatedAtUnixMs: null,
  userUpdatedAtUnixMs: null,
  memoryRevision: 'm-1',
  userRevision: 'u-1',
  readIssues: [],
};

const workspaces: Workspace[] = [
  {
    id: 'ws-1',
    displayName: 'kite',
    createdAtUnixMs: 1,
    lastOpenedAtUnixMs: 1,
    pinned: false,
    available: true,
  },
];

describe('AgentControlPanel (S1)', () => {
  beforeEach(() => {
    resetAppLocaleForTests('en');
    window.localStorage.removeItem('kite:agent-inspector-width');
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: 1366,
    });
    mockInvokeCommand.mockReset();
    mockInvokeCommand.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_agent_work_items') {
        return {
          agentId: 'agent-1',
          items: [
            {
              id: 'item-1',
              agentId: 'agent-1',
              title: 'Approve tag push',
              status: 'needs_you',
              question: 'Publish v1.2.0 tag now?',
              options: [{ id: 'yes', label: 'Approve tag', recommended: true }],
              version: 1,
              createdAtUnixMs: Date.now() - 30_000,
              updatedAtUnixMs: Date.now() - 10_000,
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
      if (cmd === 'list_agent_suggestions') {
        return {
          agentId: 'agent-1',
          suggestions: [
            {
              id: 'sug-1',
              agentId: 'agent-1',
              title: 'Trim stale release branches',
              why: 'Three merged branches are older than 30 days.',
              ask: 'List merged branches safe to prune.',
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
  });

  it('switches between Items, Suggestions, and Overview tabs and shows live badges', async () => {
    function Harness() {
      const [tab, setTab] = useState<AgentControlPanelTab>('items');
      return (
        <AgentControlPanel
        defaultViewMode="classic"
          agent={baseAgent}
          profile={fullProfile}
          mind={mockMind}
          workspaces={workspaces}
          activeTab={tab}
          onTabChange={setTab}
          needsYouCount={3}
          pendingSuggestionsCount={2}
          onClose={vi.fn()}
          onOpenModule={vi.fn()}
          onOpenRoutines={vi.fn()}
          onOpenDryRunEval={vi.fn()}
          onOpenBundleModal={vi.fn()}
        />
      );
    }

    render(<Harness />);

    expect(screen.getByTestId('agent-control-panel')).toBeInTheDocument();
    expect(screen.getByTestId('control-panel-needs-you-badge')).toHaveTextContent('3');
    expect(screen.getByTestId('control-panel-suggestions-badge')).toHaveTextContent('2');

    await waitFor(() => {
      expect(screen.getByText('Approve tag push')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('tab', { name: /Suggestions/i }));
    await waitFor(() => {
      expect(screen.getByText('Trim stale release branches')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('tab', { name: /Overview/i }));
    expect(screen.getByText('Release Shepherd')).toBeInTheDocument();
    expect(
      screen.getByText('Coordinates release readiness and verification checks.'),
    ).toBeInTheDocument();
    expect(screen.getByText('gemini-2.5-pro')).toBeInTheDocument();
    expect(screen.getByText('Accept edits')).toBeInTheDocument();
    expect(screen.getByText('3 memory notes')).toBeInTheDocument();
    expect(screen.getByText('Release Gate Check')).toBeInTheDocument();
    expect(screen.getByText('kite-desktop')).toBeInTheDocument();
    expect(screen.getByText('docs-site')).toBeInTheDocument();
  });

  it('fires header and overview quick action callbacks and renders places fallback', () => {
    const onClose = vi.fn();
    const onOpenModule = vi.fn();
    const onOpenRoutines = vi.fn();
    const onOpenDryRunEval = vi.fn();
    const onOpenBundleModal = vi.fn();

    render(
      <AgentControlPanel
        defaultViewMode="classic"
        agent={{ ...baseAgent, placeDisplayNames: [] }}
        profile={{ ...fullProfile, placeDisplayNames: [] }}
        mind={mockMind}
        workspaces={workspaces}
        activeTab="overview"
        onTabChange={vi.fn()}
        needsYouCount={0}
        pendingSuggestionsCount={0}
        onClose={onClose}
        onOpenModule={onOpenModule}
        onOpenRoutines={onOpenRoutines}
        onOpenDryRunEval={onOpenDryRunEval}
        onOpenBundleModal={onOpenBundleModal}
      />,
    );

    expect(screen.queryByTestId('control-panel-needs-you-badge')).not.toBeInTheDocument();
    expect(screen.queryByTestId('control-panel-suggestions-badge')).not.toBeInTheDocument();
    expect(screen.getByText(/No pinned places/i)).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: '3 memory notes' }));
    expect(onOpenModule).toHaveBeenCalledWith('memory');

    fireEvent.click(screen.getByRole('button', { name: 'Release Gate Check' }));
    expect(onOpenModule).toHaveBeenCalledWith('skills');

    fireEvent.click(screen.getByRole('button', { name: 'Group Rooms' }));
    expect(onOpenModule).toHaveBeenCalledWith('groups');

    fireEvent.click(screen.getByRole('button', { name: 'Settings & Policies' }));
    expect(onOpenModule).toHaveBeenCalledWith('settings');

    // Deduplicated actions: header has Open Routines + Close; Quick Actions has Group Rooms, Settings & Policies, Dry-Run Eval, Agent Bundle
    expect(screen.getAllByRole('button', { name: 'Open Routines' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Dry-Run Eval' })).toHaveLength(1);
    expect(screen.getAllByRole('button', { name: 'Agent Bundle' })).toHaveLength(1);

    fireEvent.click(screen.getByRole('button', { name: 'Open Routines' }));
    expect(onOpenRoutines).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Dry-Run Eval' }));
    expect(onOpenDryRunEval).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Agent Bundle' }));
    expect(onOpenBundleModal).toHaveBeenCalledTimes(1);

    fireEvent.click(screen.getByRole('button', { name: 'Close agent inbox' }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('formats contract brief headings, renders linkedSkillRefs + Knowledge Packs + SOUL summary, and links empty Suggestions to Routines', async () => {
    mockInvokeCommand.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_agent_suggestions') {
        return {
          agentId: 'agent-1',
          suggestions: [],
          dismissedTitles: [],
          pendingCount: 0,
        };
      }
      if (cmd === 'load_agent_soul') {
        return {
          schemaVersion: 1,
          agentId: 'agent-1',
          soul: '# Soul\nPrefers small verified slices with clean diffs.',
          revision: 'soul-1',
          updatedAtUnixMs: 1000,
        };
      }
      if (cmd === 'list_agent_knowledge_packs') {
        return {
          agentId: 'agent-1',
          packs: [
            {
              id: 'pack-1',
              name: 'Architecture Docs',
              root: 'docs',
              globs: ['**/*.md'],
              enabled: true,
              createdAtUnixMs: 1000,
            },
          ],
          entries: [
            {
              packId: 'pack-1',
              name: 'Architecture Docs',
              root: 'docs',
              globs: ['**/*.md'],
              indexedAtUnixMs: 1000,
              fileCount: 4,
              chunkCount: 12,
            },
          ],
          totalChunks: 12,
          manifestPreview: '',
        };
      }
      return null;
    });

    const onOpenRoutines = vi.fn();
    render(
      <AgentControlPanel
        defaultViewMode="classic"
        agent={baseAgent}
        profile={{
          ...fullProfile,
          brief: '## Role & Charter\nCoordinates release readiness and verification checks.',
        }}
        mind={{
          ...mockMind,
          linkedSkillRefs: ['workspace:odd-workflow', 'global:kite-delivery-loop'],
        }}
        workspaces={workspaces}
        activeTab="overview"
        onTabChange={vi.fn()}
        onClose={vi.fn()}
        onOpenModule={vi.fn()}
        onOpenRoutines={onOpenRoutines}
        onOpenDryRunEval={vi.fn()}
        onOpenBundleModal={vi.fn()}
      />,
    );

    expect(
      screen.getByText('Coordinates release readiness and verification checks.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Release Gate Check')).toBeInTheDocument();
    expect(screen.getByText('Odd Workflow')).toBeInTheDocument();
    expect(screen.getByText('Kite Delivery Loop')).toBeInTheDocument();
    expect(screen.getAllByText('Linked')).toHaveLength(2);

    await waitFor(() => {
      expect(screen.getByText('1 knowledge pack')).toBeInTheDocument();
      expect(
        screen.getByText(/Prefers small verified slices with clean diffs\./i),
      ).toBeInTheDocument();
    });

    // Also verify onOpenRoutines is passed to AgentSuggestionsPanel
    render(
      <AgentControlPanel
        defaultViewMode="classic"
        agent={baseAgent}
        profile={fullProfile}
        mind={mockMind}
        workspaces={workspaces}
        activeTab="suggestions"
        onTabChange={vi.fn()}
        onClose={vi.fn()}
        onOpenModule={vi.fn()}
        onOpenRoutines={onOpenRoutines}
        onOpenDryRunEval={vi.fn()}
        onOpenBundleModal={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(
        screen.getByRole('button', { name: 'Configure Look-Around Routine' }),
      ).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Configure Look-Around Routine' }));
    expect(onOpenRoutines).toHaveBeenCalledTimes(1);
  });

  it('renders What This Agent Learned card in Overview, refreshes live, and opens Learned on Inspect learnings', async () => {
    let summaryCalls = 0;
    mockInvokeCommand.mockImplementation(async (cmd: string) => {
      if (cmd === 'get_agent_learning_summary') {
        summaryCalls += 1;
        return {
          agentId: 'agent-1',
          activeCount: 2,
          pendingReviewCount: summaryCalls === 1 ? 1 : 2,
          dismissedCount: 0,
          fromOddCount: 3,
          fromPromptCount: summaryCalls === 1 ? 2 : 4,
          fromManualCount: 0,
          pinnedCount: 1,
          lastOddSyncUnixMs: 1000,
          recentEntries: [
            {
              id: 'l-1',
              agentId: 'agent-1',
              text: 'Use semantic tokens for all UI radii.',
              summary: 'Use semantic tokens for all UI radii',
              category: 'convention',
              sourceKind: 'odd',
              sourceRef: 'odd/tasks/design-tokens.md',
              status: 'active',
              confidence: 'explicit',
              learnedAtUnixMs: 1000,
              lastSeenAtUnixMs: 1000,
              seenCount: 2,
              pinned: true,
            },
            {
              id: 'l-2',
              agentId: 'agent-1',
              text: 'Keep replies concise and evidence-backed.',
              summary: 'Keep replies concise and evidence-backed',
              category: 'preference',
              sourceKind: 'prompt',
              sourceRef: 'thread:t-9',
              linkedThreadId: 't-9',
              status: 'active',
              confidence: 'explicit',
              learnedAtUnixMs: 900,
              lastSeenAtUnixMs: 900,
              seenCount: 1,
              pinned: false,
            },
          ],
        };
      }
      return null;
    });

    const onInspectLearnings = vi.fn();
    render(
      <AgentControlPanel
        defaultViewMode="classic"
        agent={baseAgent}
        profile={fullProfile}
        mind={mockMind}
        workspaces={workspaces}
        activeTab="overview"
        onTabChange={vi.fn()}
        onClose={vi.fn()}
        onOpenModule={vi.fn()}
        onInspectLearnings={onInspectLearnings}
        onOpenDryRunEval={vi.fn()}
        onOpenBundleModal={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('overview-learnings-counts')).toHaveTextContent(
        '3 from ODDs · 2 from prompts · 1 pending',
      );
    });
    expect(screen.getByText('From ODD · design-tokens.md')).toBeInTheDocument();
    expect(screen.getByText('Use semantic tokens for all UI radii')).toBeInTheDocument();
    expect(screen.getByText('From Prompt')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Inspect learnings/i }));
    expect(onInspectLearnings).toHaveBeenCalledTimes(1);

    act(() => {
      window.dispatchEvent(
        new CustomEvent('kite:agent-learning-updated', { detail: { agentId: 'agent-1' } }),
      );
    });

    await waitFor(() => {
      expect(screen.getByTestId('overview-learnings-counts')).toHaveTextContent(
        '3 from ODDs · 4 from prompts · 2 pending',
      );
    });
  });

  it('supports drag & keyboard resizing, viewport clamping, and localStorage persistence', () => {
    render(
      <AgentControlPanel
        defaultViewMode="classic"
        agent={baseAgent}
        profile={fullProfile}
        mind={mockMind}
        workspaces={workspaces}
        activeTab="overview"
        onTabChange={vi.fn()}
        onClose={vi.fn()}
        onOpenModule={vi.fn()}
        onOpenDryRunEval={vi.fn()}
        onOpenBundleModal={vi.fn()}
      />,
    );

    const panel = screen.getByTestId('agent-control-panel');
    const handle = screen.getByRole('separator', { name: 'Resize control panel' });
    expect(panel).toHaveStyle({ width: '360px' });
    expect(handle).toHaveAttribute('aria-valuenow', '360');

    // Keyboard ArrowLeft widens by 24px
    fireEvent.keyDown(handle, { key: 'ArrowLeft' });
    expect(panel).toHaveStyle({ width: '384px' });
    expect(window.localStorage.getItem('kite:agent-inspector-width')).toBe('384');

    // Keyboard ArrowRight narrows by 24px
    fireEvent.keyDown(handle, { key: 'ArrowRight' });
    expect(panel).toHaveStyle({ width: '360px' });

    // Pointer drag left widens panel (startX=1000 -> clientX=850 => +150px => 510px)
    fireEvent.pointerDown(handle, { clientX: 1000 });
    fireEvent.pointerMove(window, { clientX: 850 });
    fireEvent.pointerUp(window);
    expect(panel).toHaveStyle({ width: '510px' });
    expect(window.localStorage.getItem('kite:agent-inspector-width')).toBe('510');

    // Clamps to min 280px when dragging far right
    fireEvent.pointerDown(handle, { clientX: 800 });
    fireEvent.pointerMove(window, { clientX: 1300 });
    fireEvent.pointerUp(window);
    expect(panel).toHaveStyle({ width: '280px' });

    // Clamps to 56% of 960px viewport (537px) on window resize
    fireEvent.pointerDown(handle, { clientX: 1000 });
    fireEvent.pointerMove(window, { clientX: 400 });
    fireEvent.pointerUp(window);
    expect(panel).toHaveStyle({ width: '680px' });

    act(() => {
      window.innerWidth = 960;
      window.dispatchEvent(new Event('resize'));
    });
    expect(panel).toHaveStyle({ width: '537px' });

    // Double click resets to 360px
    fireEvent.doubleClick(handle);
    expect(panel).toHaveStyle({ width: '360px' });
    expect(window.localStorage.getItem('kite:agent-inspector-width')).toBe('360');
  });

  it('inspects proposal details with Markdown, copy prompt, modal expand (Escape), and item option descriptions', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    mockInvokeCommand.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_agent_work_items') {
        return {
          agentId: 'agent-1',
          items: [
            {
              id: 'item-1',
              agentId: 'agent-1',
              title: 'Approve macro architecture shift',
              description: 'Move **state** into dedicated worker.',
              status: 'needs_you',
              question: 'Which rollout strategy should we use?',
              options: [
                {
                  id: 'canary',
                  label: 'Canary rollout',
                  description: 'Enable for 10% of workspaces first with telemetry.',
                  recommended: true,
                },
                {
                  id: 'all',
                  label: 'Full rollout',
                  description: 'Enable for all workspaces immediately.',
                },
              ],
              version: 1,
              createdAtUnixMs: Date.now() - 30_000,
              updatedAtUnixMs: Date.now() - 10_000,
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
      if (cmd === 'list_agent_suggestions') {
        return {
          agentId: 'agent-1',
          suggestions: [
            {
              id: 'sug-1',
              agentId: 'agent-1',
              title: 'Trim stale release branches',
              why: 'Three merged branches are **older than 30 days**.',
              ask: 'Run `git branch --merged` and prune stale branches.',
              link: 'docs/release.md',
              status: 'pending',
              createdAtUnixMs: Date.now() - 60_000,
            },
          ],
          dismissedTitles: [],
          pendingCount: 1,
        };
      }
      if (cmd === 'accept_agent_suggestion') {
        return { accepted: true, pendingCount: 0 };
      }
      return null;
    });

    function Harness() {
      const [tab, setTab] = useState<AgentControlPanelTab>('suggestions');
      return (
        <AgentControlPanel
        defaultViewMode="classic"
          agent={baseAgent}
          profile={fullProfile}
          mind={mockMind}
          workspaces={workspaces}
          activeTab={tab}
          onTabChange={setTab}
          onClose={vi.fn()}
          onStartSuggestionInChat={vi.fn()}
          onOpenModule={vi.fn()}
          onOpenDryRunEval={vi.fn()}
          onOpenBundleModal={vi.fn()}
        />
      );
    }

    render(<Harness />);

    await waitFor(() => {
      expect(screen.getByText('Trim stale release branches')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Details' }));
    expect(screen.getByTestId('agent-proposal-detail-suggestion')).toBeInTheDocument();
    expect(screen.getByText('older than 30 days')).toBeInTheDocument();
    expect(screen.getByText('git branch --merged')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /Copy prompt/i }));
    await waitFor(() => {
      expect(writeText).toHaveBeenCalledWith('Run `git branch --merged` and prune stale branches.');
      expect(screen.getByText('Copied')).toBeInTheDocument();
    });

    // Expand modal and close with Escape
    fireEvent.click(screen.getByRole('button', { name: 'Expand proposal details' }));
    expect(screen.getByTestId('agent-proposal-modal')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('agent-proposal-modal')).not.toBeInTheDocument();

    // Back to list and switch to Items tab to inspect Work Item option descriptions
    fireEvent.click(screen.getByRole('button', { name: 'Back to list' }));
    fireEvent.click(screen.getByRole('tab', { name: /Items/i }));

    await waitFor(() => {
      expect(screen.getByText('Approve macro architecture shift')).toBeInTheDocument();
    });
    fireEvent.click(screen.getByRole('button', { name: 'Details' }));

    expect(screen.getByTestId('agent-proposal-detail-item')).toBeInTheDocument();
    expect(
      screen.getByText('Enable for 10% of workspaces first with telemetry.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Enable for all workspaces immediately.')).toBeInTheDocument();
  });

  it('mirrors active-thread live approvals in the lateral panel and shows Overview pending-approval shortcut', async () => {
    const decisionSpy = vi.fn();
    const onDecisionEvent = (ev: Event) => decisionSpy((ev as CustomEvent).detail);
    window.addEventListener(AGENT_LIVE_APPROVAL_DECISION_EVENT, onDecisionEvent);

    function Harness() {
      const [tab, setTab] = useState<AgentControlPanelTab>('overview');
      return (
        <AgentControlPanel
        defaultViewMode="classic"
          agent={baseAgent}
          profile={fullProfile}
          mind={mockMind}
          workspaces={workspaces}
          activeTab={tab}
          onTabChange={setTab}
          needsYouCount={2}
          sensitiveApprovalCount={1}
          sensitiveModules={['Swarm']}
          pendingSuggestionsCount={0}
          onClose={vi.fn()}
          onOpenModule={vi.fn()}
          onOpenRoutines={vi.fn()}
          onOpenDryRunEval={vi.fn()}
          onOpenBundleModal={vi.fn()}
        />
      );
    }

    render(<Harness />);

    // Overview shows calm pending-approvals banner with Review shortcut
    const banner = screen.getByTestId('control-panel-overview-approvals-banner');
    expect(banner).toHaveTextContent('1 sensitive approval waiting');
    expect(banner).toHaveTextContent('Protected: Swarm');

    // Publish a live active-thread approval into the lateral panel
    act(() => {
      publishAgentLiveApproval({
        agentId: 'agent-1',
        threadId: 'thread-live-1',
        approval: {
          id: 'live-req-9',
          toolName: 'shell',
          title: 'Run release build check',
          detail: 'npm run build',
          risk: 'command',
          impact: 'Builds frontend bundle',
        },
      });
    });

    const liveSection = await screen.findByTestId('control-panel-live-approval');
    expect(liveSection).toHaveTextContent('Run release build check');

    fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
    expect(decisionSpy).toHaveBeenCalledWith({
      agentId: 'agent-1',
      threadId: 'thread-live-1',
      decision: 'allowOnce',
      requestId: 'live-req-9',
    });

    // Clicking Review in Overview banner jumps to Items -> Needs You
    fireEvent.click(screen.getByRole('button', { name: 'Review' }));
    await waitFor(() => {
      expect(screen.getByRole('tab', { name: /Needs You/i })).toHaveAttribute(
        'aria-selected',
        'true',
      );
    });

    act(() => {
      publishAgentLiveApproval({ agentId: 'agent-1', threadId: null, approval: null });
    });
    window.removeEventListener(AGENT_LIVE_APPROVAL_DECISION_EVENT, onDecisionEvent);
  });

  it('deduplicates live tool approval mirror in Items list view when a matching live_tool_approval work item exists', async () => {
    mockInvokeCommand.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_agent_work_items') {
        return {
          agentId: 'agent-1',
          items: [
            {
              id: 'item-live-dup',
              agentId: 'agent-1',
              title: 'Edit Swarm state',
              status: 'needs_you',
              gateKind: 'live_tool_approval',
              approvalRequestId: 'req-dup-42',
              sensitiveModules: ['Swarm'],
              question: 'Approve Swarm edit?',
              options: [{ id: 'allow_once', label: 'Approve once', recommended: true }],
              version: 1,
              createdAtUnixMs: Date.now() - 5000,
              updatedAtUnixMs: Date.now() - 1000,
            },
          ],
          summary: {
            needsYouCount: 1,
            sensitiveApprovalCount: 1,
            sensitiveModules: ['Swarm'],
            snoozedCount: 0,
            activeItemCount: 1,
            workingCount: 0,
            waitingCount: 0,
            plannedCount: 0,
            doneCount: 0,
          },
        };
      }
      return null;
    });

    act(() => {
      publishAgentLiveApproval({
        agentId: 'agent-1',
        threadId: 'thread-live-dup',
        approval: {
          id: 'req-dup-42',
          toolName: 'edit',
          title: 'Edit Swarm state',
          detail: 'diff --git a/state.rs b/state.rs',
          risk: 'fileChange',
          impact: 'Edits Swarm module',
          sensitiveGate: { matchedModules: ['Swarm'] },
        },
      });
    });

    render(
      <AgentControlPanel
        defaultViewMode="classic"
        agent={baseAgent}
        profile={fullProfile}
        mind={mockMind}
        workspaces={workspaces}
        activeTab="items"
        onTabChange={vi.fn()}
        needsYouCount={1}
        sensitiveApprovalCount={1}
        sensitiveModules={['Swarm']}
        pendingSuggestionsCount={0}
        onClose={vi.fn()}
        onOpenModule={vi.fn()}
        onOpenRoutines={vi.fn()}
        onOpenDryRunEval={vi.fn()}
        onOpenBundleModal={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('agent-work-item-item-live-dup')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('control-panel-live-approval')).not.toBeInTheDocument();

    act(() => {
      publishAgentLiveApproval({ agentId: 'agent-1', threadId: null, approval: null });
    });
  });

  it('renders 3-segment Proactive Posture radiogroup, supports ArrowLeft/ArrowRight navigation, sends updateAgentProfile IPC, and rolls back on error', async () => {
    const onAgentUpdated = vi.fn();
    const agentsChangedSpy = vi.fn();
    const routinesChangedSpy = vi.fn();
    window.addEventListener('kite:agents-changed', agentsChangedSpy);
    window.addEventListener('kite:routines-changed', routinesChangedSpy);

    let failNextPostureUpdate = false;
    mockInvokeCommand.mockImplementation(async (cmd: string, args?: any) => {
      if (cmd === 'update_agent_profile') {
        if (failNextPostureUpdate) {
          throw new Error('Posture write failed');
        }
        return {
          ...baseAgent,
          proactivePosture: args?.proactivePosture ?? 'on_demand',
        };
      }
      return null;
    });

    try {
      render(
        <AgentControlPanel
        defaultViewMode="classic"
          agent={baseAgent}
          profile={{ ...fullProfile, proactivePosture: 'on_demand' }}
          mind={mockMind}
          workspaces={workspaces}
          activeTab="overview"
          onTabChange={vi.fn()}
          onClose={vi.fn()}
          onOpenModule={vi.fn()}
          onOpenDryRunEval={vi.fn()}
          onOpenBundleModal={vi.fn()}
          onAgentUpdated={onAgentUpdated}
        />,
      );

      const group = screen.getByRole('radiogroup', { name: 'Proactive Posture' });
      expect(group).toBeInTheDocument();

      const onDemandRadio = screen.getByRole('radio', { name: 'On Demand' });
      const proactiveRadio = screen.getByRole('radio', { name: 'Proactive' });
      const autonomousRadio = screen.getByRole('radio', { name: 'Autonomous' });

      expect(onDemandRadio).toHaveAttribute('aria-checked', 'true');
      expect(onDemandRadio).toHaveAttribute('tabindex', '0');
      expect(proactiveRadio).toHaveAttribute('aria-checked', 'false');
      expect(proactiveRadio).toHaveAttribute('tabindex', '-1');
      expect(autonomousRadio).toHaveAttribute('aria-checked', 'false');

      // Click Proactive -> sends update_agent_profile with proactivePosture + syncStarterRoutines
      fireEvent.click(proactiveRadio);
      await waitFor(() => {
        expect(mockInvokeCommand).toHaveBeenCalledWith('update_agent_profile', {
          agentId: 'agent-1',
          proactivePosture: 'proactive',
          syncStarterRoutines: true,
        });
      });
      expect(proactiveRadio).toHaveAttribute('aria-checked', 'true');
      expect(onDemandRadio).toHaveAttribute('aria-checked', 'false');
      expect(onAgentUpdated).toHaveBeenCalledWith(
        expect.objectContaining({ id: 'agent-1', proactivePosture: 'proactive' }),
      );
      expect(agentsChangedSpy).toHaveBeenCalledTimes(1);
      expect(routinesChangedSpy).toHaveBeenCalledTimes(1);

      // ArrowRight from Proactive -> focuses and selects Autonomous
      proactiveRadio.focus();
      fireEvent.keyDown(proactiveRadio, { key: 'ArrowRight' });
      await waitFor(() => {
        expect(mockInvokeCommand).toHaveBeenCalledWith('update_agent_profile', {
          agentId: 'agent-1',
          proactivePosture: 'autonomous',
          syncStarterRoutines: true,
        });
      });
      expect(autonomousRadio).toHaveAttribute('aria-checked', 'true');
      expect(document.activeElement).toBe(autonomousRadio);

      // ArrowRight wraps Autonomous -> On Demand
      fireEvent.keyDown(autonomousRadio, { key: 'ArrowRight' });
      await waitFor(() => {
        expect(mockInvokeCommand).toHaveBeenCalledWith('update_agent_profile', {
          agentId: 'agent-1',
          proactivePosture: 'on_demand',
          syncStarterRoutines: true,
        });
      });
      expect(onDemandRadio).toHaveAttribute('aria-checked', 'true');
      expect(document.activeElement).toBe(onDemandRadio);

      // ArrowLeft wraps On Demand -> Autonomous
      fireEvent.keyDown(onDemandRadio, { key: 'ArrowLeft' });
      await waitFor(() => {
        expect(autonomousRadio).toHaveAttribute('aria-checked', 'true');
      });
      expect(document.activeElement).toBe(autonomousRadio);

      // Error rollback preserves previous posture and shows alert
      failNextPostureUpdate = true;
      fireEvent.click(onDemandRadio);
      await waitFor(() => {
        expect(screen.getByRole('alert')).toHaveTextContent('Posture write failed');
      });
      expect(autonomousRadio).toHaveAttribute('aria-checked', 'true');
      expect(onDemandRadio).toHaveAttribute('aria-checked', 'false');
    } finally {
      window.removeEventListener('kite:agents-changed', agentsChangedSpy);
      window.removeEventListener('kite:routines-changed', routinesChangedSpy);
    }
  });

  it('uses translucent glass tokens across AgentControlPanel and inner cards instead of opaque dark fills', async () => {
    const fsSpecifier = ['node', 'fs'].join(':');
    const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
      readFileSync: (filePath: string, encoding: 'utf8') => string;
    };

    const hubCss = fs.readFileSync('src/components/views/agents/agent-hub.css', 'utf8');
    const itemsCss = fs.readFileSync('src/components/views/agents/agent-items.css', 'utf8');
    const suggestionsCss = fs.readFileSync('src/components/views/agents/agent-suggestions.css', 'utf8');
    const homeCss = fs.readFileSync('src/components/views/agents/agent-home.css', 'utf8');
    const approvalCss = fs.readFileSync('src/components/views/chat/styles/chat-approval.css', 'utf8');

    const panelBlock = hubCss.match(/\.agent-control-panel\s*\{[^}]*\}/)?.[0] ?? '';
    expect(panelBlock).toContain('var(--glass-nested-bg');
    expect(panelBlock).not.toMatch(/color-mix\([^)]*--pane/);

    const overviewCardBlock = hubCss.match(/\.agent-overview-card\s*\{[^}]*\}/)?.[0] ?? '';
    expect(overviewCardBlock).toContain('var(--glass-elevated-bg');
    expect(overviewCardBlock).not.toMatch(/color-mix\([^)]*--composer\)[^;]*--pane/);

    const tabsBlock = hubCss.match(/\.agent-control-panel__tabs\s*\{[^}]*\}/)?.[0] ?? '';
    expect(tabsBlock).not.toMatch(/color-mix\([^)]*var\(--pane\)\s*74%/);

    for (const css of [hubCss, itemsCss, suggestionsCss, approvalCss]) {
      expect(css).not.toMatch(/color-mix\(in srgb,\s*var\(--composer\)\s*(?:82|84|88|96)%,\s*var\(--pane\)\)/);
      expect(css).not.toMatch(/color-mix\(in srgb,\s*var\(--pane\)\s*(?:68|70|72|74|76|78|80|82|84|88)%,\s*transparent\)/);
    }
    expect(homeCss).not.toMatch(/\.agent-overview-learnings__source\s*\{[^}]*background:\s*var\(--pane\);/);
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });

  it('switches Control Panel tabs, Proactive Posture, and Overview labels live between English and Spanish', () => {
    render(
      <AgentControlPanel
        defaultViewMode="classic"
        agent={{ ...baseAgent, placeDisplayNames: [] }}
        profile={{ ...fullProfile, placeDisplayNames: [], proactivePosture: 'on_demand' }}
        mind={mockMind}
        workspaces={workspaces}
        activeTab="overview"
        onTabChange={vi.fn()}
        needsYouCount={2}
        sensitiveApprovalCount={1}
        sensitiveModules={['Swarm']}
        pendingSuggestionsCount={1}
        onClose={vi.fn()}
        onOpenModule={vi.fn()}
        onOpenRoutines={vi.fn()}
        onOpenDryRunEval={vi.fn()}
        onOpenBundleModal={vi.fn()}
      />,
    );

    expect(screen.getByRole('heading', { name: 'Inbox' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Items/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Suggestions/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Overview/i })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'On Demand' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Proactive' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Autonomous' })).toBeInTheDocument();
    expect(screen.getByText('3 memory notes')).toBeInTheDocument();
    expect(screen.getByText('Accept edits')).toBeInTheDocument();
    expect(screen.getByText('1 sensitive approval waiting')).toBeInTheDocument();
    expect(screen.getByText(/No pinned places/i)).toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByRole('heading', { name: 'Bandeja' })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Elementos/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Sugerencias/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Resumen/i })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Bajo demanda' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Proactivo' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Autónomo' })).toBeInTheDocument();
    expect(screen.getByText('3 notas de memoria')).toBeInTheDocument();
    expect(screen.getByText('Aceptar ediciones')).toBeInTheDocument();
    expect(screen.getByText('1 aprobación sensible en espera')).toBeInTheDocument();
    expect(screen.getByText(/Sin lugares fijados/i)).toBeInTheDocument();

    act(() => {
      setAppLocale('en');
    });

    expect(screen.getByRole('heading', { name: 'Inbox' })).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'On Demand' })).toBeInTheDocument();
  });

  it('strips inline markdown in SOUL.md and Identity brief previews and updates posture detail bar attributes (S8)', async () => {
    mockInvokeCommand.mockImplementation(async (cmd: string, args?: any) => {
      if (cmd === 'load_agent_soul') {
        return {
          schemaVersion: 1,
          agentId: 'agent-1',
          soul: '# Soul\nYou are **Ship Guard**. You operate with a **proactive** posture running `verify:gate` before [release notes](https://example.com).',
          revision: 'soul-md-1',
          updatedAtUnixMs: 1000,
        };
      }
      if (cmd === 'list_agent_knowledge_packs') {
        return { agentId: 'agent-1', packs: [], entries: [], totalChunks: 0, manifestPreview: '' };
      }
      if (cmd === 'update_agent_profile') {
        return { ...baseAgent, proactivePosture: args?.proactivePosture ?? 'on_demand' };
      }
      return null;
    });

    render(
      <AgentControlPanel
        defaultViewMode="classic"
        agent={baseAgent}
        profile={{
          ...fullProfile,
          proactivePosture: 'on_demand',
          brief: '## Role & Charter\n- Guard **release slices** and `verify:gate` before [tags](https://example.com).',
        }}
        mind={mockMind}
        workspaces={workspaces}
        activeTab="overview"
        onTabChange={vi.fn()}
        onClose={vi.fn()}
        onOpenModule={vi.fn()}
        onOpenDryRunEval={vi.fn()}
        onOpenBundleModal={vi.fn()}
      />,
    );

    expect(
      screen.getByText('Guard release slices and verify:gate before tags.'),
    ).toBeInTheDocument();

    await waitFor(() => {
      expect(
        screen.getByText(
          'You are Ship Guard. You operate with a proactive posture running verify:gate before release notes.',
        ),
      ).toBeInTheDocument();
    });

    const onDemandRadio = screen.getByRole('radio', { name: 'On Demand' });
    const proactiveRadio = screen.getByRole('radio', { name: 'Proactive' });
    const autonomousRadio = screen.getByRole('radio', { name: 'Autonomous' });
    expect(onDemandRadio).toHaveAttribute('data-posture', 'on_demand');
    expect(proactiveRadio).toHaveAttribute('data-posture', 'proactive');
    expect(autonomousRadio).toHaveAttribute('data-posture', 'autonomous');

    const detail = screen.getByTestId('agent-posture-detail');
    expect(detail).toHaveAttribute('data-posture', 'on_demand');

    fireEvent.click(autonomousRadio);
    await waitFor(() => {
      expect(detail).toHaveAttribute('data-posture', 'autonomous');
      expect(detail).toHaveTextContent(
        'Runs safe routines and guarded work within sandbox & approval-dot rules.',
      );
    });
  });

  it('shows quick-enable Continuous Evolution card in Overview and reveals Evolution tab on enable', async () => {
    const onTabChange = vi.fn();
    const onAgentUpdated = vi.fn();
    mockInvokeCommand.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'list_agent_campaigns') {
        return { campaigns: [] };
      }
      if (cmd === 'update_agent_profile') {
        return {
          ...baseAgent,
          continuousEvolutionEnabled: Boolean(args?.continuousEvolutionEnabled),
        };
      }
      return null;
    });

    render(
      <AgentControlPanel
        defaultViewMode="classic"
        agent={baseAgent}
        profile={fullProfile}
        mind={mockMind}
        workspaces={workspaces}
        activeTab="overview"
        onTabChange={onTabChange}
        onAgentUpdated={onAgentUpdated}
        onClose={vi.fn()}
        onOpenModule={vi.fn()}
        onOpenDryRunEval={vi.fn()}
        onOpenBundleModal={vi.fn()}
      />,
    );

    expect(screen.queryByTestId('control-panel-tab-evolution')).not.toBeInTheDocument();
    const enableBtn = screen.getByTestId('control-panel-enable-evolution');
    fireEvent.click(enableBtn);

    await waitFor(() => {
      expect(mockInvokeCommand).toHaveBeenCalledWith(
        'update_agent_profile',
        expect.objectContaining({
          agentId: 'agent-1',
          continuousEvolutionEnabled: true,
        }),
      );
      expect(onAgentUpdated).toHaveBeenCalled();
      expect(onTabChange).toHaveBeenCalledWith('evolution');
    });
    expect(screen.getByTestId('control-panel-tab-evolution')).toBeInTheDocument();
  });
});

describe('AgentControlPanel (Cockpit default)', () => {
  beforeEach(() => {
    resetAppLocaleForTests('en');
    mockInvokeCommand.mockReset();
  });

  it('defaults to cockpit view mode and toggles cleanly to classic tabbed inspector', async () => {
    mockInvokeCommand.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_agent_work_items') {
        return {
          agentId: 'agent-1',
          items: [
            {
              id: 'item-1',
              agentId: 'agent-1',
              title: 'Review release checklist',
              status: 'needs_you',
              version: 3,
              createdAtUnixMs: 1000,
              updatedAtUnixMs: 1000,
              options: [],
            },
          ],
          summary: { needsYouCount: 1, snoozedCount: 0, activeItemCount: 1, workingCount: 0, waitingCount: 0, plannedCount: 0, doneCount: 0 },
        };
      }
      if (cmd === 'agent_cockpit_summary') {
        return {
          agentId: 'agent-1',
          needsYouCount: 1,
          liveApprovalCount: 0,
          pendingWritesCount: 0,
          openItemsCount: 1,
          snoozedCount: 0,
          staleCount: 0,
          workingCount: 0,
          waitingCount: 0,
          plannedCount: 0,
          doneCount: 0,
          upcomingCount: 0,
          activeWorkLinksCount: 2,
          prWatchCount: 1,
        };
      }
      if (cmd === 'list_agent_work_links') {
        return { agentId: 'agent-1', links: [] };
      }
      if (cmd === 'list_pr_watches') {
        return {
          watches: [
            {
              id: 'pw-1',
              agentId: 'agent-1',
              prSubject: 'feat/cockpit-default (#88)',
              state: 'active',
              ciConflictCycles: 0,
              commentOnlyWakes: 0,
              lastActivityUnixMs: 1000,
              updatedAtUnixMs: 1000,
            },
          ],
        };
      }
      if (cmd === 'pause_pr_watch') {
        return { ok: true, watch: { id: 'pw-1', state: 'paused' } };
      }
      if (cmd === 'update_agent_work_item') {
        return { updated: true, item: { id: "item-1", version: 4 }, summary: { needsYouCount: 0, snoozedCount: 1, activeItemCount: 1, workingCount: 0, waitingCount: 0, plannedCount: 0, doneCount: 0 } };
      }
      return null;
    });

    render(
      <AgentControlPanel
        agent={baseAgent}
        profile={fullProfile}
        mind={mockMind}
        workspaces={workspaces}
        activeTab="overview"
        onTabChange={vi.fn()}
        onClose={vi.fn()}
        onOpenModule={vi.fn()}
        onOpenDryRunEval={vi.fn()}
        onOpenBundleModal={vi.fn()}
      />,
    );

    const toggle = screen.getByTestId('control-panel-cockpit-toggle');
    expect(toggle).toHaveAttribute('aria-pressed', 'true');

    await waitFor(() => {
      expect(screen.getByTestId('ck-active-work-links-chip')).toHaveTextContent('2 active links');
      expect(screen.getByTestId('ck-pr-watch-count-chip')).toHaveTextContent('1 PR watch');
    });

    fireEvent.click(screen.getByRole('button', { name: 'Pause watch for feat/cockpit-default (#88)' }));
    await waitFor(() => {
      expect(mockInvokeCommand).toHaveBeenCalledWith('pause_pr_watch', {
        agentId: 'agent-1',
        watchId: 'pw-1',
        reason: 'manual_stop',
      });
    });

    fireEvent.click(screen.getByRole('button', { name: 'Snooze Review release checklist Tomorrow' }));
    await waitFor(() => {
      expect(mockInvokeCommand).toHaveBeenCalledWith('update_agent_work_item', expect.objectContaining({
        agentId: 'agent-1',
        itemId: 'item-1',
        expectedVersion: 3,
        snoozePreset: 'tomorrow',
      }));
    });

    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-pressed', 'false');
    expect(screen.getByRole('tab', { name: /Overview/i })).toBeInTheDocument();
  });

  it('surfaces inline close guard banner on item_has_open_work and sends force + forceReason', async () => {
    mockInvokeCommand.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      if (cmd === 'list_agent_work_items') {
        return {
          agentId: 'agent-1',
          items: [
            {
              id: 'item-guarded',
              agentId: 'agent-1',
              title: 'Ship PR #99',
              status: 'needs_you',
              version: 2,
              createdAtUnixMs: 1000,
              updatedAtUnixMs: 1000,
              options: [],
            },
          ],
          summary: { needsYouCount: 1, snoozedCount: 0, activeItemCount: 1, workingCount: 0, waitingCount: 0, plannedCount: 0, doneCount: 0 },
        };
      }
      if (cmd === 'update_agent_work_item') {
        if (!args?.force) {
          throw new Error('item_has_open_work: active dispatch is still running');
        }
        return { updated: true, item: { id: "item-guarded", version: 3, status: "done" }, summary: { needsYouCount: 0, snoozedCount: 0, activeItemCount: 0, workingCount: 0, waitingCount: 0, plannedCount: 0, doneCount: 1 } };
      }
      return null;
    });

    render(
      <AgentControlPanel
        agent={baseAgent}
        profile={fullProfile}
        mind={mockMind}
        workspaces={workspaces}
        activeTab="items"
        onTabChange={vi.fn()}
        onClose={vi.fn()}
        onOpenModule={vi.fn()}
        onOpenDryRunEval={vi.fn()}
        onOpenBundleModal={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByRole('button', { name: 'Mark Ship PR #99 done' })).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Mark Ship PR #99 done' }));
    await waitFor(() => {
      expect(screen.getByTestId('ck-close-guard-banner')).toHaveTextContent('item_has_open_work');
    });

    fireEvent.change(screen.getByLabelText('Force close reason'), { target: { value: 'Manual override after verification' } });
    fireEvent.click(screen.getByRole('button', { name: 'Force close' }));

    await waitFor(() => {
      expect(mockInvokeCommand).toHaveBeenCalledWith('update_agent_work_item', expect.objectContaining({
        agentId: 'agent-1',
        itemId: 'item-guarded',
        expectedVersion: 2,
        status: 'done',
        force: true,
        forceReason: 'Manual override after verification',
      }));
    });
  });
});
