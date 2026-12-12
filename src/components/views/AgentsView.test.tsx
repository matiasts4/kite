import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { AgentsView } from './AgentsView';
import { AgentProactiveBriefing } from './agents/AgentProactiveBriefing';
import type { AgentProfile } from '../../types';

const mockInvokeCommand = vi.fn();

vi.mock('../../lib/ipc', () => ({
  invokeCommand: (...args: unknown[]) => mockInvokeCommand(...args),
}));

vi.mock('../../lib/ipc/core', () => ({
  invokeCommand: (...args: unknown[]) => mockInvokeCommand(...args),
}));

vi.mock('./ChatView', () => ({
  ChatView: (props: {
    unifiedHeader?: {
      inspectorVisible: boolean;
      needsYouCount: number;
      sensitiveApprovalCount: number;
      pendingSuggestionsCount: number;
      onToggleInspector: () => void;
      onToggleEdit: () => void;
    };
  }) => (
    <div data-testid="mock-chat-view">
      {props.unifiedHeader ? (
        <button
          type="button"
          aria-label="Toggle agent inspector"
          aria-pressed={props.unifiedHeader.inspectorVisible}
          onClick={props.unifiedHeader.onToggleInspector}
        >
          <span>Inbox</span>
          {props.unifiedHeader.needsYouCount > 0 || props.unifiedHeader.sensitiveApprovalCount > 0 ? (
            <span data-testid="agent-inspector-approval-count">
              {props.unifiedHeader.sensitiveApprovalCount > 0
                ? props.unifiedHeader.sensitiveApprovalCount
                : props.unifiedHeader.needsYouCount}
            </span>
          ) : null}
        </button>
      ) : null}
      ChatView
    </div>
  ),
}));

const sampleAgent: AgentProfile = {
  id: 'agent-evo',
  name: 'Evolution Architect',
  engine: 'antigravity',
  purpose: 'Proposes architectural improvements.',
  avatar: null,
  createdAtUnixMs: 1000,
  pinned: false,
  order: 0,
  defaultMode: 'acceptEdits',
  defaultModel: 'gemini-2.5-pro',
  placeDisplayNames: ['kite'],
};

describe('AgentsView inspector click-to-inspect and non-obstructive briefing (S1/S3)', () => {
  beforeEach(() => {
    window.localStorage.setItem('kite:agent-inspector-open', 'false');
    Object.defineProperty(window, 'innerWidth', {
      configurable: true,
      writable: true,
      value: 1366,
    });
    mockInvokeCommand.mockReset();
    mockInvokeCommand.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_agent_work_items') {
        return {
          agentId: 'agent-evo',
          items: [
            {
              id: 'item-macro-1',
              agentId: 'agent-evo',
              title: 'Propuesta de refactor de memoria',
              description: 'Separar **memoria** de corto y largo plazo.',
              status: 'needs_you',
              question: '¿Aprobamos este cambio arquitectónico?',
              options: [
                {
                  id: 'approve',
                  label: 'Aprobar plan',
                  description: 'Ejecuta el refactor completo con tests.',
                  recommended: true,
                },
              ],
              version: 1,
              createdAtUnixMs: Date.now() - 20_000,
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
          agentId: 'agent-evo',
          suggestions: [
            {
              id: 'sug-evo-1',
              agentId: 'agent-evo',
              title: 'Consolidar tokens CSS',
              why: 'Reduce duplicación en `agent-hub.css`.',
              ask: 'Audita las clases repetidas y unifica variables.',
              status: 'pending',
              createdAtUnixMs: Date.now() - 30_000,
            },
          ],
          dismissedTitles: [],
          pendingCount: 1,
        };
      }
      if (cmd === 'list_agent_group_rooms') {
        return [];
      }
      return null;
    });
  });

  it('stays collapsed on active threads and opens AgentControlPanel directly into detail via Review in panel or expanded card', async () => {
    render(
      <>
        <AgentProactiveBriefing
          agentId="agent-evo"
          agentName="Evolution Architect"
          isDraft={false}
          onStartPrompt={vi.fn()}
        />
        <AgentsView
          agents={[sampleAgent]}
          selectedAgentId="agent-evo"
          onSelectAgent={vi.fn()}
        />
      </>,
    );

    const toggle = await screen.findByTestId('agent-proactive-briefing-toggle');
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByTestId('briefing-suggestion-sug-evo-1')).not.toBeInTheDocument();

    // Header inspector button shows pending approval count pill
    await waitFor(() => {
      expect(screen.getByTestId('agent-inspector-approval-count')).toHaveTextContent('1');
    });

    // Control panel starts closed
    expect(screen.queryByTestId('agent-control-panel')).not.toBeInTheDocument();

    // Clicking Review in panel opens lateral AgentControlPanel directly into the pending approval detail
    fireEvent.click(screen.getByTestId('agent-proactive-review-in-panel'));
    await waitFor(() => {
      expect(screen.getByTestId('agent-control-panel')).toBeInTheDocument();
      expect(screen.getByTestId('agent-proposal-detail-item')).toBeInTheDocument();
    });
    expect(screen.getByText('Ejecuta el refactor completo con tests.')).toBeInTheDocument();

    // Expanding briefing manually still lets user click proposal card into detail view
    fireEvent.click(toggle);
    await waitFor(() => {
      expect(screen.getByTestId('briefing-suggestion-sug-evo-1')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByTestId('briefing-suggestion-sug-evo-1'));
    await waitFor(() => {
      expect(screen.getByTestId('agent-proposal-detail-suggestion')).toBeInTheDocument();
    });
    expect(screen.getByText('Audita las clases repetidas y unifica variables.')).toBeInTheDocument();

    // Click Needs You card in briefing
    act(() => {
      fireEvent.click(screen.getByTestId('briefing-needs-you-item-macro-1'));
    });
    await waitFor(() => {
      expect(screen.getByTestId('agent-proposal-detail-item')).toBeInTheDocument();
    });
  });

  it('renders up to 3 proposals inline, routes 4+ pure proposals to the side panel, and keeps sensitive approvals inline', async () => {
    const makeSug = (idx: number) => ({
      id: `sug-${idx}`,
      agentId: 'agent-evo',
      title: `Propuesta ${idx}`,
      why: `Razón ${idx}`,
      ask: `Ejecutar ${idx}`,
      status: 'pending',
      createdAtUnixMs: Date.now() - idx * 1000,
    });

    // Case 1: 3 pure proposals expand inline cleanly
    mockInvokeCommand.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_agent_work_items') return { agentId: 'agent-evo', items: [], summary: {} };
      if (cmd === 'list_agent_suggestions') {
        return {
          agentId: 'agent-evo',
          suggestions: [makeSug(1), makeSug(2), makeSug(3)],
          dismissedTitles: [],
          pendingCount: 3,
        };
      }
      return null;
    });

    const threeView = render(
      <AgentProactiveBriefing
        agentId="agent-evo"
        agentName="Evolution Architect"
        isDraft={true}
        onStartPrompt={vi.fn()}
      />,
    );
    await waitFor(() => {
      expect(screen.getByTestId('briefing-suggestion-sug-1')).toBeInTheDocument();
      expect(screen.getByTestId('briefing-suggestion-sug-2')).toBeInTheDocument();
      expect(screen.getByTestId('briefing-suggestion-sug-3')).toBeInTheDocument();
    });
    threeView.unmount();

    // Case 2: 4 pure proposals stay collapsed on draft and route bar click directly to Control Panel
    mockInvokeCommand.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_agent_work_items') return { agentId: 'agent-evo', items: [], summary: {} };
      if (cmd === 'list_agent_suggestions') {
        return {
          agentId: 'agent-evo',
          suggestions: [makeSug(1), makeSug(2), makeSug(3), makeSug(4)],
          dismissedTitles: [],
          pendingCount: 4,
        };
      }
      return null;
    });

    const inspectorListener = vi.fn();
    window.addEventListener('kite:open-agent-inspector', inspectorListener);
    const fourView = render(
      <AgentProactiveBriefing
        agentId="agent-evo"
        agentName="Evolution Architect"
        isDraft={true}
        onStartPrompt={vi.fn()}
      />,
    );
    const barToggle = await screen.findByTestId('agent-proactive-briefing-toggle');
    expect(barToggle).toHaveTextContent('4 proposals');
    expect(screen.queryByTestId('briefing-suggestion-sug-1')).not.toBeInTheDocument();
    fireEvent.click(barToggle);
    expect(inspectorListener).toHaveBeenCalledTimes(1);
    const ev = inspectorListener.mock.calls[0]?.[0] as CustomEvent<{ tab?: string }>;
    expect(ev?.detail?.tab).toBe('suggestions');
    window.removeEventListener('kite:open-agent-inspector', inspectorListener);
    fourView.unmount();

    // Case 3: Sensitive approval stays visible inline even when paired with 4 suggestions
    mockInvokeCommand.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_agent_work_items') {
        return {
          agentId: 'agent-evo',
          items: [
            {
              id: 'item-sens-1',
              agentId: 'agent-evo',
              title: 'Approve sensitive deploy step',
              description: 'Requires review.',
              status: 'needs_you',
              gateKind: 'live_tool_approval',
              sensitiveModules: ['deploy'],
              options: [{ id: 'approve', label: 'Approve', recommended: true }],
              version: 1,
              createdAtUnixMs: Date.now(),
              updatedAtUnixMs: Date.now(),
            },
          ],
          summary: {},
        };
      }
      if (cmd === 'list_agent_suggestions') {
        return {
          agentId: 'agent-evo',
          suggestions: [makeSug(1), makeSug(2), makeSug(3), makeSug(4)],
          dismissedTitles: [],
          pendingCount: 4,
        };
      }
      return null;
    });

    render(
      <AgentProactiveBriefing
        agentId="agent-evo"
        agentName="Evolution Architect"
        isDraft={true}
        onStartPrompt={vi.fn()}
      />,
    );
    await waitFor(() => {
      expect(screen.getByTestId('briefing-needs-you-item-sens-1')).toBeInTheDocument();
    });
    expect(screen.queryByTestId('briefing-suggestion-sug-1')).not.toBeInTheDocument();
  });
});
