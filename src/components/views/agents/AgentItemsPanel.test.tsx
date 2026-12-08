import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';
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
    resetAppLocaleForTests('en');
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

  it('pins sensitive approval items first with module pills, diff/command preview, Inspect thread, and expectedVersion actions', async () => {
    mockInvokeCommand.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_agent_work_items') {
        return {
          agentId: 'agent-1',
          items: [
            {
              id: 'item-normal',
              agentId: 'agent-1',
              title: 'Regular decision',
              status: 'needs_you',
              question: 'Pick color token?',
              options: [{ id: 'a', label: 'Accent' }],
              version: 1,
              createdAtUnixMs: 1000,
              updatedAtUnixMs: 1000,
            },
            {
              id: 'item-sensitive',
              agentId: 'agent-1',
              title: 'Modify Swarm state coordinator',
              status: 'needs_you',
              gateKind: 'live_tool_approval',
              sensitiveModules: ['Swarm', 'Chat'],
              targetPaths: ['src-tauri/src/chat/swarm/state.rs'],
              commandPreview: 'cargo check --bins',
              diffStat: '1 file changed (+12/-4)',
              linkedThreadId: 'thread-swarm-7',
              question: 'Allow editing protected Swarm module?',
              options: [
                { id: 'allow_once', label: 'Approve once', recommended: true },
                { id: 'deny', label: 'Deny' },
                { id: 'deny_and_stop', label: 'Deny & Stop' },
              ],
              version: 4,
              createdAtUnixMs: 2000,
              updatedAtUnixMs: 2000,
            },
          ],
          summary: makeSummary({ needsYouCount: 2, sensitiveApprovalCount: 1, sensitiveModules: ['Swarm', 'Chat'] }),
        };
      }
      if (cmd === 'answer_agent_work_item') {
        return {
          answered: true,
          item: {
            id: 'item-sensitive',
            agentId: 'agent-1',
            title: 'Modify Swarm state coordinator',
            status: 'working',
            options: [],
            answer: 'Approve once',
            selectedOptionId: 'allow_once',
            version: 5,
            createdAtUnixMs: 2000,
            updatedAtUnixMs: 3000,
          },
          summary: makeSummary({ needsYouCount: 1, sensitiveApprovalCount: 0 }),
        };
      }
      return null;
    });

    const onOpenThread = vi.fn();
    render(<AgentItemsPanel agentId="agent-1" onOpenThread={onOpenThread} />);

    await waitFor(() => {
      expect(screen.getByText('Sensitive: Swarm')).toBeInTheDocument();
    });

    expect(screen.getByText('Sensitive: Chat')).toBeInTheDocument();
    expect(screen.getByText('src-tauri/src/chat/swarm/state.rs')).toBeInTheDocument();
    expect(screen.getByText('cargo check --bins')).toBeInTheDocument();
    expect(screen.getByText('1 file changed (+12/-4)')).toBeInTheDocument();

    const cards = document.querySelectorAll('.agent-items__card');
    expect(cards[0]).toHaveAttribute('data-testid', 'agent-work-item-item-sensitive');
    expect(cards[1]).toHaveAttribute('data-testid', 'agent-work-item-item-normal');

    fireEvent.click(screen.getByRole('button', { name: 'Inspect thread' }));
    expect(onOpenThread).toHaveBeenCalledWith('thread-swarm-7');

    fireEvent.click(screen.getByRole('button', { name: /Approve once/i }));
    await waitFor(() => {
      expect(mockInvokeCommand).toHaveBeenCalledWith('answer_agent_work_item', {
        agentId: 'agent-1',
        itemId: 'item-sensitive',
        expectedVersion: 4,
        optionId: 'allow_once',
      });
    });
  });

  it('calls onSelectItem when clicking card or Details without firing on quick-reply buttons', async () => {
    const onSelectItem = vi.fn();
    render(<AgentItemsPanel agentId="agent-1" onSelectItem={onSelectItem} />);

    await waitFor(() => {
      expect(screen.getByText('Approve database index')).toBeInTheDocument();
    });

    fireEvent.click(screen.getAllByRole('button', { name: 'Details' })[0]);
    expect(onSelectItem).toHaveBeenCalledTimes(1);
    expect(onSelectItem.mock.calls[0][0].id).toBe('item-needs');

    fireEvent.click(screen.getByRole('button', { name: /Yes, concurrently/i }));
    await waitFor(() => {
      expect(mockInvokeCommand).toHaveBeenCalledWith('answer_agent_work_item', {
        agentId: 'agent-1',
        itemId: 'item-needs',
        expectedVersion: 1,
        optionId: 'yes',
      });
    });
    expect(onSelectItem).toHaveBeenCalledTimes(1);
  });

  it('reveals custom reply on demand, exposes Snooze/Delete in overflow menu, and honors filterRequest', async () => {
    render(
      <AgentItemsPanel
        agentId="agent-1"
        filterRequest={{ filter: 'needs_you', seq: 1 }}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('Approve database index')).toBeInTheDocument();
    });
    expect(screen.getByRole('tab', { name: /Needs You/i })).toHaveAttribute(
      'aria-selected',
      'true',
    );
    expect(screen.queryByText('Wait for CI build')).not.toBeInTheDocument();

    // Overflow menu exposes native status radio items, Snooze & Delete cleanly
    fireEvent.click(screen.getByTestId('agent-item-more-item-needs'));
    expect(screen.getByTestId('agent-item-menu-item-needs')).toBeInTheDocument();
    expect(screen.getByRole('menuitemradio', { name: 'Needs You' })).toHaveAttribute(
      'aria-checked',
      'true',
    );
    expect(screen.getByRole('menuitem', { name: 'Snooze 1h' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Delete' })).toBeInTheDocument();

    // Selecting a status inside the overflow menu fires update_agent_work_item without closing early
    mockInvokeCommand.mockImplementationOnce(async () => ({
      item: {
        id: 'item-needs',
        agentId: 'agent-1',
        title: 'Approve database index',
        status: 'needs_you',
        options: [],
        version: 1,
        createdAtUnixMs: Date.now() - 120_000,
        updatedAtUnixMs: Date.now(),
      },
      summary: makeSummary(),
    }));
    fireEvent.click(screen.getByRole('menuitemradio', { name: 'Waiting' }));
    await waitFor(() => {
      expect(mockInvokeCommand).toHaveBeenCalledWith(
        'update_agent_work_item',
        expect.objectContaining({
          agentId: 'agent-1',
          itemId: 'item-needs',
          status: 'waiting',
        }),
      );
    });
    expect(screen.queryByTestId('agent-item-menu-item-needs')).not.toBeInTheDocument();

    // Custom reply is progressively disclosed
    expect(
      screen.queryByLabelText('Custom reply for Approve database index'),
    ).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('agent-item-custom-reply-toggle-item-needs'));
    const input = screen.getByLabelText('Custom reply for Approve database index');
    fireEvent.change(input, { target: { value: 'Run after midnight' } });
    fireEvent.click(screen.getByRole('button', { name: 'Reply' }));

    await waitFor(() => {
      expect(mockInvokeCommand).toHaveBeenCalledWith('answer_agent_work_item', {
        agentId: 'agent-1',
        itemId: 'item-needs',
        expectedVersion: 1,
        answer: 'Run after midnight',
      });
    });
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });

  it('switches filter tabs, status pills, actions, and overflow menu live between English and Spanish', async () => {
    render(
      <AgentItemsPanel
        agentId="agent-1"
        onOpenThread={vi.fn()}
        onSelectItem={vi.fn()}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('Approve database index')).toBeInTheDocument();
    });

    expect(screen.getByRole('tab', { name: /Needs You/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Active/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Waiting/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Done/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'New Item' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Details' })[0]).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Jump to thread' })).toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByRole('tab', { name: /Requiere tu atención/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Activos/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /En espera/i })).toBeInTheDocument();
    expect(screen.getByRole('tab', { name: /Completados/i })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Nuevo elemento' })).toBeInTheDocument();
    expect(screen.getAllByRole('button', { name: 'Detalles' })[0]).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Ir al hilo' })).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('agent-item-more-item-needs'));
    expect(screen.getByRole('menuitemradio', { name: 'Requiere tu atención' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Posponer 1 h' })).toBeInTheDocument();
    expect(screen.getByRole('menuitem', { name: 'Eliminar' })).toBeInTheDocument();

    act(() => {
      setAppLocale('en');
    });

    expect(screen.getByRole('button', { name: 'New Item' })).toBeInTheDocument();
  });
});
