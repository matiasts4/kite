import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import {
  AgentControlPanel,
  type AgentControlPanelTab,
} from './AgentControlPanel';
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

    fireEvent.click(screen.getByRole('button', { name: 'Close agent inspector' }));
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
});
