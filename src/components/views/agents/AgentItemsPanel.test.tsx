import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { AgentItemsPanel } from './AgentItemsPanel';

const mockInvokeCommand = vi.fn();

vi.mock('../../../lib/ipc/core', () => ({
  invokeCommand: (...args: unknown[]) => mockInvokeCommand(...args),
}));

const makeSummary = (overrides = {}) => ({
  needsYouCount: 1,
  snoozedCount: 0,
  activeItemCount: 3,
  workingCount: 1,
  waitingCount: 1,
  plannedCount: 0,
  doneCount: 1,
  ...overrides,
});

describe('AgentItemsPanel (S2)', () => {
  beforeEach(() => {
    mockInvokeCommand.mockReset();
    mockInvokeCommand.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_agent_work_items') {
        return {
          agentId: 'agent-1',
          items: [
            {
              id: 'item-needs',
              agentId: 'agent-1',
              title: 'Approve database index',
              description: 'Adds composite index on runs(agent_id, created_at).',
              status: 'needs_you',
              question: 'Create index concurrently in production?',
              options: [
                { id: 'yes', label: 'Yes, concurrently', recommended: true },
                { id: 'defer', label: 'Defer to next release', recommended: false },
              ],
              linkedThreadId: 'thread-99',
              version: 1,
              createdAtUnixMs: Date.now() - 120_000,
              updatedAtUnixMs: Date.now() - 60_000,
            },
            {
              id: 'item-wait',
              agentId: 'agent-1',
              title: 'Wait for CI build',
              status: 'waiting',
              options: [],
              waitNote: 'Linux release pipeline',
              version: 2,
              createdAtUnixMs: Date.now() - 240_000,
              updatedAtUnixMs: Date.now() - 120_000,
            },
            {
              id: 'item-done',
              agentId: 'agent-1',
              title: 'Shipped auth refactor',
              status: 'done',
              options: [],
              answer: 'Approved',
              version: 3,
              createdAtUnixMs: Date.now() - 360_000,
              updatedAtUnixMs: Date.now() - 300_000,
            },
          ],
          summary: makeSummary(),
        };
      }
      if (cmd === 'answer_agent_work_item') {
        return {
          answered: true,
          item: {
            id: 'item-needs',
            agentId: 'agent-1',
            title: 'Approve database index',
            status: 'working',
            question: 'Create index concurrently in production?',
            options: [],
            answer: 'Yes, concurrently',
            selectedOptionId: 'yes',
            version: 2,
            createdAtUnixMs: Date.now() - 120_000,
            updatedAtUnixMs: Date.now(),
          },
          summary: makeSummary({ needsYouCount: 0, workingCount: 2 }),
        };
      }
      if (cmd === 'create_agent_work_item') {
        return {
          created: true,
          item: {
            id: 'item-new',
            agentId: 'agent-1',
            title: 'Write migration guide',
            status: 'planned',
            options: [],
            version: 1,
            createdAtUnixMs: Date.now(),
            updatedAtUnixMs: Date.now(),
          },
          summary: makeSummary({ activeItemCount: 4, plannedCount: 1 }),
        };
      }
      return null;
    });
  });

  it('filters items by Needs You, Waiting, and Done tabs', async () => {
    render(<AgentItemsPanel agentId="agent-1" />);

    await waitFor(() => {
      expect(screen.getByText('Approve database index')).toBeInTheDocument();
      expect(screen.getByText('Wait for CI build')).toBeInTheDocument();
    });
    expect(screen.queryByText('Shipped auth refactor')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: /Waiting/i }));
    expect(screen.getByText('Wait for CI build')).toBeInTheDocument();
    expect(screen.queryByText('Approve database index')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('tab', { name: /Done/i }));
    expect(screen.getByText('Shipped auth refactor')).toBeInTheDocument();
  });

  it('submits quick-reply recommended option and jumps to linked thread', async () => {
    const onOpenThread = vi.fn();
    render(<AgentItemsPanel agentId="agent-1" onOpenThread={onOpenThread} />);

    await waitFor(() => {
      expect(screen.getByText('Create index concurrently in production?')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Jump to thread' }));
    expect(onOpenThread).toHaveBeenCalledWith('thread-99');

    fireEvent.click(screen.getByRole('button', { name: /Yes, concurrently/i }));

    await waitFor(() => {
      expect(mockInvokeCommand).toHaveBeenCalledWith('answer_agent_work_item', {
        agentId: 'agent-1',
        itemId: 'item-needs',
        expectedVersion: 1,
        optionId: 'yes',
      });
      expect(screen.getByText('Decision: Yes, concurrently')).toBeInTheDocument();
    });
  });

  it('creates a new work item inline and surfaces version_conflict errors', async () => {
    render(<AgentItemsPanel agentId="agent-1" />);

    await waitFor(() => {
      expect(screen.getByText('Approve database index')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'New Item' }));
    fireEvent.change(screen.getByLabelText('Work item title'), {
      target: { value: 'Write migration guide' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Create Item' }));

    await waitFor(() => {
      expect(mockInvokeCommand).toHaveBeenCalledWith(
        'create_agent_work_item',
        expect.objectContaining({
          agentId: 'agent-1',
          title: 'Write migration guide',
          status: 'planned',
        }),
      );
      expect(screen.getByText('Write migration guide')).toBeInTheDocument();
    });

    mockInvokeCommand.mockImplementationOnce(async () => {
      throw new Error(
        JSON.stringify({
          code: 'version_conflict',
          message: 'Work item was modified concurrently',
          expectedVersion: 1,
          currentVersion: 2,
        }),
      );
    });

    fireEvent.click(screen.getByRole('button', { name: /Yes, concurrently/i }));

    await waitFor(() => {
      expect(screen.getByRole('alert')).toHaveTextContent(/Version conflict/i);
    });
  });

  it('refreshes live on items-changed, turn-settled, and focus events and shows resume notice', async () => {
    let listCalls = 0;
    mockInvokeCommand.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_agent_work_items') {
        listCalls += 1;
        return {
          agentId: 'agent-1',
          items: [
            {
              id: 'item-needs',
              agentId: 'agent-1',
              title: listCalls > 1 ? 'Approve updated deploy' : 'Approve database index',
              status: 'needs_you',
              question: 'Proceed?',
              options: [{ id: 'yes', label: 'Proceed', recommended: true }],
              linkedThreadId: 'thread-99',
              version: 1,
              createdAtUnixMs: Date.now() - 10_000,
              updatedAtUnixMs: Date.now() - 5_000,
            },
          ],
          summary: makeSummary(),
        };
      }
      if (cmd === 'answer_agent_work_item') {
        return {
          answered: true,
          dispatched: true,
          resumedThreadId: 'thread-99',
          item: {
            id: 'item-needs',
            agentId: 'agent-1',
            title: 'Approve updated deploy',
            status: 'working',
            question: 'Proceed?',
            options: [],
            answer: 'Proceed',
            selectedOptionId: 'yes',
            linkedThreadId: 'thread-99',
            version: 2,
            createdAtUnixMs: Date.now() - 10_000,
            updatedAtUnixMs: Date.now(),
          },
          summary: makeSummary({ needsYouCount: 0, workingCount: 1 }),
        };
      }
      return null;
    });

    const onOpenThread = vi.fn();
    render(<AgentItemsPanel agentId="agent-1" onOpenThread={onOpenThread} />);

    await waitFor(() => {
      expect(screen.getByText('Approve database index')).toBeInTheDocument();
    });
    expect(listCalls).toBe(1);

    window.dispatchEvent(
      new CustomEvent('kite:agent-items-changed', { detail: { agentId: 'agent-1' } }),
    );
    await waitFor(() => {
      expect(screen.getByText('Approve updated deploy')).toBeInTheDocument();
    });
    expect(listCalls).toBe(2);

    window.dispatchEvent(
      new CustomEvent('kite:agent-turn-settled', { detail: { agentId: 'agent-1' } }),
    );
    await waitFor(() => {
      expect(listCalls).toBe(3);
    });

    window.dispatchEvent(new Event('focus'));
    await waitFor(() => {
      expect(listCalls).toBe(4);
    });

    fireEvent.click(screen.getByRole('button', { name: /Proceed/i }));
    await waitFor(() => {
      expect(screen.getByRole('status')).toHaveTextContent(/resumed linked thread/i);
    });
    fireEvent.click(screen.getByRole('button', { name: 'Open thread' }));
    expect(onOpenThread).toHaveBeenCalledWith('thread-99');
  });
});
