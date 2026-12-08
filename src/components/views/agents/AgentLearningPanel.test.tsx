import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AgentLearningPanel, formatLearningSourceLabel } from './AgentLearningPanel';
import { AgentMemoryTab } from './AgentMemoryTab';
import { AgentReflectionCard } from '../chat/AgentReflectionCard';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';
import type {
  AgentLearningRecord,
  AgentLearningSummary,
} from '../../../lib/ipc/agentLearning';
import type { AgentMindSnapshot } from './types';

const mockInvokeCommand = vi.fn();

vi.mock('../../../lib/ipc/core', () => ({
  invokeCommand: (...args: unknown[]) => mockInvokeCommand(...args),
}));

vi.mock('@tauri-apps/api/core', () => ({
  invoke: (...args: unknown[]) => mockInvokeCommand(...args),
}));

vi.mock('../../../lib/ipc', () => ({
  loadAgentMind: vi.fn(async () => ({
    schemaVersion: 1,
    agentId: 'agent-1',
    memory: '',
    user: '',
    skills: [],
    memoryUpdatedAtUnixMs: null,
    userUpdatedAtUnixMs: null,
    memoryRevision: 'rev-1',
    userRevision: 'rev-u',
    readIssues: [],
  })),
  writeAgentMemory: vi.fn(),
}));

const now = Date.now();

const sampleEntries: AgentLearningRecord[] = [
  {
    id: 'learn-1',
    agentId: 'agent-1',
    text: 'Always run verify:design before committing CSS edits.',
    summary: 'Run verify:design before committing CSS edits',
    category: 'convention',
    sourceKind: 'odd',
    sourceRef: 'odd/tasks/proactive-agents-v2.md',
    status: 'active',
    confidence: 'explicit',
    learnedAtUnixMs: now - 3600_000,
    lastSeenAtUnixMs: now - 120_000,
    seenCount: 3,
    pinned: true,
  },
  {
    id: 'learn-2',
    agentId: 'agent-1',
    text: 'Avoid raw HTML select elements in settings drawers.',
    summary: 'Avoid raw HTML select elements',
    category: 'dislike',
    sourceKind: 'prompt',
    sourceRef: 'thread:thread-42',
    linkedThreadId: 'thread-42',
    status: 'pending_review',
    confidence: 'inferred',
    learnedAtUnixMs: now - 1800_000,
    lastSeenAtUnixMs: now - 60_000,
    seenCount: 1,
    pinned: false,
  },
  {
    id: 'learn-3',
    agentId: 'agent-1',
    text: 'Prefer compact 28px controls in side panels.',
    summary: 'Prefer compact 28px controls in side panels',
    category: 'preference',
    sourceKind: 'manual',
    sourceRef: 'manual',
    status: 'active',
    confidence: 'explicit',
    learnedAtUnixMs: now - 7200_000,
    lastSeenAtUnixMs: now - 7200_000,
    seenCount: 2,
    pinned: false,
  },
];

const sampleSummary: AgentLearningSummary = {
  agentId: 'agent-1',
  activeCount: 2,
  pendingReviewCount: 1,
  dismissedCount: 0,
  fromOddCount: 1,
  fromPromptCount: 1,
  fromManualCount: 1,
  pinnedCount: 1,
  lastOddSyncUnixMs: now - 3600_000,
  recentEntries: sampleEntries.slice(0, 2),
};

describe('AgentLearningPanel (S2)', () => {
  beforeEach(() => {
    resetAppLocaleForTests();
    mockInvokeCommand.mockReset();
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });

  it('renders provenance badges, filters, syncs ODDs, jumps to thread, and executes review actions', async () => {
    const onOpenThread = vi.fn();
    const onMindChanged = vi.fn();

    mockInvokeCommand.mockImplementation(async (cmd: string, args?: Record<string, unknown>) => {
      const req = (args ?? {}) as Record<string, unknown>;
      if (cmd === 'list_agent_learnings') {
        return {
          schemaVersion: 1,
          agentId: 'agent-1',
          entries: sampleEntries,
          summary: sampleSummary,
        };
      }
      if (cmd === 'sync_agent_odd_learnings') {
        const added: AgentLearningRecord = {
          id: 'learn-4',
          agentId: 'agent-1',
          text: 'Never push from background routines.',
          summary: 'Never push from background routines',
          category: 'constraint',
          sourceKind: 'odd',
          sourceRef: 'odd/tasks/routines-guard.md',
          status: 'active',
          confidence: 'explicit',
          learnedAtUnixMs: now,
          lastSeenAtUnixMs: now,
          seenCount: 1,
          pinned: false,
        };
        return {
          schemaVersion: 1,
          agentId: 'agent-1',
          syncedFiles: 2,
          skippedFiles: 1,
          addedCount: 1,
          updatedCount: 0,
          entries: [...sampleEntries, added],
          summary: {
            ...sampleSummary,
            activeCount: 3,
            fromOddCount: 2,
          },
        };
      }
      if (cmd === 'review_agent_learning') {
        const id = String(req.learningId ?? '');
        const action = String(req.action ?? '');
        const target = sampleEntries.find((e) => e.id === id) ?? sampleEntries[0];
        if (action === 'approve') {
          return {
            ok: true,
            agentId: 'agent-1',
            entry: { ...target, status: 'active' },
            summary: { ...sampleSummary, activeCount: 3, pendingReviewCount: 0 },
          };
        }
        if (action === 'unpin') {
          return {
            ok: true,
            agentId: 'agent-1',
            entry: { ...target, pinned: false },
            summary: { ...sampleSummary, pinnedCount: 0 },
          };
        }
        if (action === 'forget') {
          return {
            ok: true,
            agentId: 'agent-1',
            entry: null,
            summary: { ...sampleSummary, activeCount: 1 },
          };
        }
        return {
          ok: true,
          agentId: 'agent-1',
          entry: target,
          summary: sampleSummary,
        };
      }
      return null;
    });

    render(
      <AgentLearningPanel
        agentId="agent-1"
        agentName="Architect"
        workspaceId="ws-1"
        onOpenThread={onOpenThread}
        onMindChanged={onMindChanged}
      />,
    );

    await waitFor(() => {
      expect(screen.getByTestId('agent-learning-summary')).toHaveTextContent(
        '1 from ODDs · 1 from prompts · 1 pending review',
      );
    });

    // Provenance, category, status, and recurrence badges
    expect(screen.getByText('From ODD · proactive-agents-v2.md')).toBeInTheDocument();
    expect(screen.getByText('From Prompt')).toBeInTheDocument();
    expect(screen.getByText('Manual')).toBeInTheDocument();
    expect(screen.getByText('Convention')).toBeInTheDocument();
    expect(screen.getByText('Dislike')).toBeInTheDocument();
    expect(screen.getByText('Preference')).toBeInTheDocument();
    expect(screen.getByText('Pending review')).toBeInTheDocument();
    expect(screen.getByText('Seen 3×')).toBeInTheDocument();

    // Jump to thread from prompt learning
    fireEvent.click(screen.getByRole('button', { name: /Jump to thread/i }));
    expect(onOpenThread).toHaveBeenCalledWith('thread-42');

    // Filter chips & search
    fireEvent.click(screen.getByRole('button', { name: /From ODDs/i }));
    expect(screen.getByText('Run verify:design before committing CSS edits')).toBeInTheDocument();
    expect(screen.queryByText('Avoid raw HTML select elements')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: /^All/i }));
    fireEvent.change(screen.getByLabelText('Search learnings'), {
      target: { value: '28px' },
    });
    expect(screen.getByText('Prefer compact 28px controls in side panels')).toBeInTheDocument();
    expect(screen.queryByText('Avoid raw HTML select elements')).not.toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Search learnings'), { target: { value: '' } });

    // Confirm pending learning
    fireEvent.click(screen.getByRole('button', { name: 'Confirm' }));
    await waitFor(() => {
      expect(mockInvokeCommand).toHaveBeenCalledWith('review_agent_learning', {
        agentId: 'agent-1',
        learningId: 'learn-2',
        action: 'approve',
        confirmedByBuilder: true,
      });
    });
    expect(onMindChanged).toHaveBeenCalledTimes(1);

    // Sync ODDs
    fireEvent.click(screen.getByRole('button', { name: /Sync ODDs/i }));
    await waitFor(() => {
      expect(mockInvokeCommand).toHaveBeenCalledWith('sync_agent_odd_learnings', {
        agentId: 'agent-1',
        workspaceId: 'ws-1',
        force: true,
      });
      expect(screen.getByText('From ODD · routines-guard.md')).toBeInTheDocument();
    });

    // Forget first item removes it
    const forgetButtons = screen.getAllByRole('button', { name: 'Forget' });
    fireEvent.click(forgetButtons[0]);
    await waitFor(() => {
      expect(mockInvokeCommand).toHaveBeenCalledWith(
        'review_agent_learning',
        expect.objectContaining({ action: 'forget', confirmedByBuilder: true }),
      );
    });
  });

  it('auto-refreshes live on kite:agent-learning-updated and kite:agent-turn-settled', async () => {
    let calls = 0;
    mockInvokeCommand.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_agent_learnings') {
        calls += 1;
        return {
          schemaVersion: 1,
          agentId: 'agent-1',
          entries: calls === 1 ? [sampleEntries[0]] : sampleEntries,
          summary: sampleSummary,
        };
      }
      return null;
    });

    render(<AgentLearningPanel agentId="agent-1" />);

    await waitFor(() => {
      expect(screen.getByText('Run verify:design before committing CSS edits')).toBeInTheDocument();
    });
    expect(screen.queryByText('Avoid raw HTML select elements')).not.toBeInTheDocument();

    act(() => {
      window.dispatchEvent(
        new CustomEvent('kite:agent-learning-updated', { detail: { agentId: 'agent-1' } }),
      );
    });

    await waitFor(() => {
      expect(screen.getByText('Avoid raw HTML select elements')).toBeInTheDocument();
    });
    expect(calls).toBe(2);

    act(() => {
      window.dispatchEvent(
        new CustomEvent('kite:agent-turn-settled', { detail: { agentId: 'agent-1' } }),
      );
    });

    await waitFor(() => {
      expect(calls).toBe(3);
    });
  });

  it('mounts Learned sub-tab in AgentMemoryTab and supports initialView="learned"', async () => {
    mockInvokeCommand.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_agent_learnings') {
        return {
          schemaVersion: 1,
          agentId: 'agent-1',
          entries: [sampleEntries[0]],
          summary: sampleSummary,
        };
      }
      return null;
    });

    const mind: AgentMindSnapshot = {
      schemaVersion: 1,
      agentId: 'agent-1',
      memory: 'Keep diffs focused.',
      user: '',
      skills: [],
      memoryUpdatedAtUnixMs: null,
      userUpdatedAtUnixMs: null,
      memoryRevision: 'rev-1',
      userRevision: null,
      readIssues: [],
    };

    render(<AgentMemoryTab agentName="Architect" mind={mind} initialView="learned" />);

    const learnedTab = screen.getByRole('tab', { name: /Learned/i });
    expect(learnedTab).toHaveAttribute('aria-selected', 'true');
    await waitFor(() => {
      expect(screen.getByTestId('agent-learning-panel')).toBeInTheDocument();
      expect(screen.getByText('Run verify:design before committing CSS edits')).toBeInTheDocument();
    });
  });

  it('routes AgentReflectionCard Save and Dismiss through reviewAgentLearning when learningId is present', async () => {
    const onDismiss = vi.fn();
    mockInvokeCommand.mockResolvedValue({
      ok: true,
      agentId: 'agent-1',
      entry: sampleEntries[1],
      summary: sampleSummary,
    });

    render(
      <AgentReflectionCard
        candidate={{
          agentId: 'agent-1',
          note: '- Dislike: Avoid raw HTML select elements.',
          summary: 'Avoid raw HTML select elements',
          learningId: 'learn-2',
          category: 'dislike',
          sourceKind: 'prompt',
          sourceRef: 'thread:thread-42',
        }}
        onDismiss={onDismiss}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /Save to memory/i }));
    await waitFor(() => {
      expect(mockInvokeCommand).toHaveBeenCalledWith('review_agent_learning', {
        agentId: 'agent-1',
        learningId: 'learn-2',
        action: 'approve',
        confirmedByBuilder: true,
      });
    });
    expect(onDismiss).toHaveBeenCalledTimes(1);

    onDismiss.mockClear();
    fireEvent.click(screen.getByRole('button', { name: /Dismiss/i }));
    await waitFor(() => {
      expect(mockInvokeCommand).toHaveBeenCalledWith('review_agent_learning', {
        agentId: 'agent-1',
        learningId: 'learn-2',
        action: 'dismiss',
        confirmedByBuilder: true,
      });
    });
    expect(onDismiss).toHaveBeenCalledTimes(1);
  });

  it('switches live between en and es locales and localizes formatLearningSourceLabel', async () => {
    mockInvokeCommand.mockResolvedValue({
      schemaVersion: 1,
      agentId: 'agent-1',
      entries: sampleEntries,
      summary: sampleSummary,
    });

    render(<AgentLearningPanel agentId="agent-1" agentName="Architect" />);

    await waitFor(() => {
      expect(screen.getByText('What Architect learned')).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: /Sync ODDs/i })).toBeInTheDocument();
    expect(formatLearningSourceLabel(sampleEntries[1])).toBe('From Prompt');

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByText('Lo que aprendió Architect')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Sincronizar ODD/i })).toBeInTheDocument();
    expect(screen.getByText('Desde ODD · proactive-agents-v2.md')).toBeInTheDocument();
    expect(screen.getByText('Desde prompt')).toBeInTheDocument();
    expect(formatLearningSourceLabel(sampleEntries[1])).toBe('Desde prompt');

    act(() => {
      setAppLocale('en');
    });

    expect(screen.getByText('What Architect learned')).toBeInTheDocument();
  });
});
