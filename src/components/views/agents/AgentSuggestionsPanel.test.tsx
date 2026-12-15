import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, fireEvent, waitFor } from '@testing-library/react';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';
import { AgentSuggestionsPanel } from './AgentSuggestionsPanel';

const mockInvokeCommand = vi.fn();

vi.mock('../../../lib/ipc/core', () => ({
  invokeCommand: (...args: unknown[]) => mockInvokeCommand(...args),
}));

describe('AgentSuggestionsPanel (S3)', () => {
  beforeEach(() => {
    resetAppLocaleForTests('en');
    mockInvokeCommand.mockReset();
    mockInvokeCommand.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_agent_suggestions') {
        return {
          agentId: 'agent-1',
          suggestions: [
            {
              id: 'sug-1',
              agentId: 'agent-1',
              title: 'Add unit tests for precheck skips',
              why: 'Precheck exit non-zero path had no regression assertion.',
              ask: 'Add Rust unit tests verifying skipped run creation.',
              link: 'src-tauri/src/routines.rs',
              workspaceId: 'ws-1',
              sourceRoutineId: 'r-1',
              status: 'pending',
              createdAtUnixMs: Date.now() - 120_000,
              decidedAtUnixMs: null,
            },
          ],
          dismissedTitles: ['Old dismissed suggestion'],
          pendingCount: 1,
        };
      }
      if (cmd === 'accept_agent_suggestion') {
        return {
          accepted: true,
          suggestion: {
            id: 'sug-1',
            agentId: 'agent-1',
            title: 'Add unit tests for precheck skips',
            why: 'Precheck exit non-zero path had no regression assertion.',
            ask: 'Add Rust unit tests verifying skipped run creation.',
            status: 'accepted',
            createdAtUnixMs: Date.now() - 120_000,
            decidedAtUnixMs: Date.now(),
          },
          pendingCount: 0,
        };
      }
      if (cmd === 'dismiss_agent_suggestion') {
        return {
          dismissed: true,
          suggestion: {
            id: 'sug-1',
            agentId: 'agent-1',
            title: 'Add unit tests for precheck skips',
            why: 'Precheck exit non-zero path had no regression assertion.',
            ask: 'Add Rust unit tests verifying skipped run creation.',
            status: 'dismissed',
            createdAtUnixMs: Date.now() - 120_000,
            decidedAtUnixMs: Date.now(),
          },
          dismissedTitles: ['Old dismissed suggestion', 'Add unit tests for precheck skips'],
          pendingCount: 0,
        };
      }
      if (cmd === 'clear_dismissed_suggestions') {
        return {
          cleared: true,
          clearedCount: 1,
          dismissedTitles: [],
          pendingCount: 1,
        };
      }
      return null;
    });
  });

  it('renders pending suggestions with plain summary without raw local path clutter and starts chat on accept', async () => {
    const onStartInChat = vi.fn();
    render(<AgentSuggestionsPanel agentId="agent-1" onStartInChat={onStartInChat} />);

    await waitFor(() => {
      expect(screen.getByText('Add unit tests for precheck skips')).toBeInTheDocument();
      expect(
        screen.getByText('Precheck exit non-zero path had no regression assertion.'),
      ).toBeInTheDocument();
      // Raw local file paths stay inside Detail View instead of cluttering the summary card
      expect(screen.queryByText('src-tauri/src/routines.rs')).not.toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Start in chat' }));

    await waitFor(() => {
      expect(mockInvokeCommand).toHaveBeenCalledWith('accept_agent_suggestion', {
        agentId: 'agent-1',
        suggestionId: 'sug-1',
      });
      expect(onStartInChat).toHaveBeenCalledTimes(1);
      expect(screen.getByText('No pending suggestions')).toBeInTheDocument();
    });
  });

  it('prefers simplified behavior summary on the card face, shows high-impact pill, and forwards technicalDetails to campaign', async () => {
    mockInvokeCommand.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_agent_suggestions') {
        return {
          agentId: 'agent-1',
          suggestions: [
            {
              id: 'sug-beh-1',
              agentId: 'agent-1',
              title: 'Mejorar precisión del motor de contexto',
              summary: 'Las sesiones largas conservan mejor el contexto relevante sin ruido.',
              why: 'Fallback rationale',
              technicalDetails: 'Tune kite-ctx recall weights in src-tauri/crates/kite-ctx/src/crusher.rs.',
              ask: 'Implement recall tuning and regression tests in kite-ctx.',
              impact: 'high',
              link: 'src-tauri/crates/kite-ctx/src/crusher.rs',
              workspaceId: 'ws-1',
              status: 'pending',
              createdAtUnixMs: Date.now() - 60_000,
            },
          ],
          dismissedTitles: [],
          pendingCount: 1,
        };
      }
      if (cmd === 'list_agent_campaigns') {
        return { campaigns: [{ id: 'camp-evo', status: 'idle' }] };
      }
      if (cmd === 'upsert_campaign_focus') {
        return { campaign: { id: 'camp-evo' } };
      }
      return null;
    });

    render(<AgentSuggestionsPanel agentId="agent-1" />);

    await waitFor(() => {
      expect(screen.getByTestId('suggestion-impact-high')).toHaveTextContent('High impact');
      expect(screen.getByTestId('suggestion-summary-sug-beh-1')).toHaveTextContent(
        'Las sesiones largas conservan mejor el contexto relevante sin ruido.',
      );
    });

    // Technical internals and file paths must NOT pollute the scanning card
    expect(screen.queryByText(/crusher\.rs/)).not.toBeInTheDocument();

    // Forwarding to Evolution Campaign still carries the full technical details
    fireEvent.click(screen.getByTestId('suggestion-to-campaign-sug-beh-1'));
    await waitFor(() => {
      expect(mockInvokeCommand).toHaveBeenCalledWith('upsert_campaign_focus', {
        campaignId: 'camp-evo',
        focus: {
          title: 'Mejorar precisión del motor de contexto',
          goal: 'Tune kite-ctx recall weights in src-tauri/crates/kite-ctx/src/crusher.rs.',
          oddFilters: [],
          scopePaths: [],
        },
      });
    });
  });

  it('dismisses suggestion and clears dismissed memory', async () => {
    render(<AgentSuggestionsPanel agentId="agent-1" />);

    await waitFor(() => {
      expect(screen.getByText('Add unit tests for precheck skips')).toBeInTheDocument();
    });

    const clearBtn = screen.getByRole('button', { name: /Clear dismissed memory/i });
    expect(clearBtn).toHaveTextContent('Clear dismissed memory (1)');

    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));

    await waitFor(() => {
      expect(mockInvokeCommand).toHaveBeenCalledWith('dismiss_agent_suggestion', {
        agentId: 'agent-1',
        suggestionId: 'sug-1',
      });
      expect(screen.getByText('No pending suggestions')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: /Clear dismissed memory/i })).toHaveTextContent(
        'Clear dismissed memory (2)',
      );
    });

    fireEvent.click(screen.getByRole('button', { name: /Clear dismissed memory/i }));

    await waitFor(() => {
      expect(mockInvokeCommand).toHaveBeenCalledWith('clear_dismissed_suggestions', {
        agentId: 'agent-1',
      });
      expect(screen.getByRole('button', { name: /Clear dismissed memory/i })).toBeDisabled();
    });
  });

  it('refreshes live on suggestion/turn/focus events and renders Routines CTA when empty', async () => {
    let calls = 0;
    mockInvokeCommand.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_agent_suggestions') {
        calls += 1;
        return {
          agentId: 'agent-1',
          suggestions: [],
          dismissedTitles: [],
          pendingCount: 0,
        };
      }
      return null;
    });

    const onOpenRoutines = vi.fn();
    render(<AgentSuggestionsPanel agentId="agent-1" onOpenRoutines={onOpenRoutines} />);

    await waitFor(() => {
      expect(screen.getByText('No pending suggestions')).toBeInTheDocument();
    });
    expect(calls).toBe(1);

    fireEvent.click(screen.getByRole('button', { name: 'Configure Look-Around Routine' }));
    expect(onOpenRoutines).toHaveBeenCalledTimes(1);

    window.dispatchEvent(
      new CustomEvent('kite:agent-suggestions-changed', { detail: { agentId: 'agent-1' } }),
    );
    await waitFor(() => {
      expect(calls).toBe(2);
    });

    window.dispatchEvent(
      new CustomEvent('kite:agent-turn-settled', { detail: { agentId: 'agent-1' } }),
    );
    await waitFor(() => {
      expect(calls).toBe(3);
    });

    window.dispatchEvent(new Event('focus'));
    await waitFor(() => {
      expect(calls).toBe(4);
    });
  });

  it('calls onSelectSuggestion when clicking card or Details without firing on Start in chat/Dismiss', async () => {
    const onSelectSuggestion = vi.fn();
    const onStartInChat = vi.fn();
    render(
      <AgentSuggestionsPanel
        agentId="agent-1"
        onStartInChat={onStartInChat}
        onSelectSuggestion={onSelectSuggestion}
      />,
    );

    await waitFor(() => {
      expect(screen.getByText('Add unit tests for precheck skips')).toBeInTheDocument();
    });

    fireEvent.click(screen.getByRole('button', { name: 'Details' }));
    expect(onSelectSuggestion).toHaveBeenCalledTimes(1);
    expect(onSelectSuggestion.mock.calls[0][0].id).toBe('sug-1');

    fireEvent.click(screen.getByRole('button', { name: 'Start in chat' }));
    await waitFor(() => {
      expect(onStartInChat).toHaveBeenCalledTimes(1);
    });
    expect(onSelectSuggestion).toHaveBeenCalledTimes(1);
  });

  it('renders a compact embedded toolbar without redundant heading clutter inside Control Panel (S6)', async () => {
    render(<AgentSuggestionsPanel agentId="agent-1" embedded />);

    await waitFor(() => {
      expect(screen.getByText('Add unit tests for precheck skips')).toBeInTheDocument();
    });

    expect(screen.queryByRole('heading', { name: 'Suggestions' })).not.toBeInTheDocument();
    expect(screen.getByText('Proposals')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Clear dismissed memory/i })).toBeInTheDocument();
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });

  it('switches Suggestions header, proposal card, and action labels live between English and Spanish', async () => {
    render(<AgentSuggestionsPanel agentId="agent-1" onSelectSuggestion={vi.fn()} />);

    await waitFor(() => {
      expect(screen.getByText('Add unit tests for precheck skips')).toBeInTheDocument();
    });

    expect(screen.getByRole('heading', { name: 'Suggestions' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Refresh' })).toBeInTheDocument();
    expect(screen.getByText('Proposal')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start in chat' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Details' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Dismiss' })).toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByRole('heading', { name: 'Sugerencias' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Actualizar' })).toBeInTheDocument();
    expect(screen.getByText('Propuesta')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Iniciar en chat' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Detalles' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Descartar' })).toBeInTheDocument();

    act(() => {
      setAppLocale('en');
    });

    expect(screen.getByRole('heading', { name: 'Suggestions' })).toBeInTheDocument();
  });

  it('reflects live agent edits with localized updated timestamp and removes resolved/deleted suggestions without polluting dismissedTitles', async () => {
    const now = Date.now();
    let currentSuggestions = [
      {
        id: 'sug-1',
        agentId: 'agent-1',
        title: 'Initial suggestion title',
        why: 'Initial rationale.',
        ask: 'Run initial check.',
        status: 'pending',
        createdAtUnixMs: now - 300_000,
        updatedAtUnixMs: null as number | null,
        decidedAtUnixMs: null,
      },
      {
        id: 'sug-2',
        agentId: 'agent-1',
        title: 'Newer created suggestion',
        why: 'Created more recently.',
        ask: 'Run newer check.',
        status: 'pending',
        createdAtUnixMs: now - 180_000,
        updatedAtUnixMs: null as number | null,
        decidedAtUnixMs: null,
      },
    ];
    const dismissedTitles = ['Old dismissed suggestion'];

    mockInvokeCommand.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_agent_suggestions') {
        return {
          agentId: 'agent-1',
          suggestions: currentSuggestions,
          dismissedTitles,
          pendingCount: currentSuggestions.length,
        };
      }
      return null;
    });

    render(<AgentSuggestionsPanel agentId="agent-1" />);

    await waitFor(() => {
      expect(screen.getByText('Initial suggestion title')).toBeInTheDocument();
      expect(screen.getByText('Newer created suggestion')).toBeInTheDocument();
    });

    // Agent updates sug-1 with a newer updatedAtUnixMs (2m ago) -> should sort first and show updated badge
    currentSuggestions = [
      {
        ...currentSuggestions[0],
        title: 'Edited suggestion title',
        why: 'Updated rationale from agent.',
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
      expect(screen.getByText('Edited suggestion title')).toBeInTheDocument();
      expect(screen.getByText('Updated rationale from agent.')).toBeInTheDocument();
      expect(screen.getByTestId('suggestion-updated-sug-1')).toHaveTextContent('Updated 2m ago');
    });

    const headings = screen.getAllByRole('heading', { level: 3 });
    expect(headings[0]).toHaveTextContent('Edited suggestion title');
    expect(headings[1]).toHaveTextContent('Newer created suggestion');

    // Bilingual ES/EN check for updated timestamp
    act(() => {
      setAppLocale('es');
    });
    expect(screen.getByTestId('suggestion-updated-sug-1')).toHaveTextContent(
      'Actualizada hace 2 min',
    );
    act(() => {
      setAppLocale('en');
    });

    // Agent resolves/deletes sug-1 -> disappears live without incrementing dismissedTitles
    currentSuggestions = [currentSuggestions[1]];
    act(() => {
      window.dispatchEvent(
        new CustomEvent('kite:agent-suggestions-changed', { detail: { agentId: 'agent-1' } }),
      );
    });

    await waitFor(() => {
      expect(screen.queryByText('Edited suggestion title')).not.toBeInTheDocument();
      expect(screen.getByText('Newer created suggestion')).toBeInTheDocument();
    });
    expect(screen.getByRole('button', { name: /Clear dismissed memory/i })).toHaveTextContent(
      'Clear dismissed memory (1)',
    );
  });

  it('queues a pending suggestion into an idle/paused/running campaign or creates a new campaign, starts/resumes it, and resolves the card (S7)', async () => {
    const campaignEvents: Array<{ agentId?: string; campaignId?: string | null }> = [];
    const suggestionEvents: Array<{ agentId?: string }> = [];
    const onCampaignsChanged = (ev: Event) => {
      campaignEvents.push((ev as CustomEvent<{ agentId?: string; campaignId?: string | null }>).detail);
    };
    const onSuggestionsChanged = (ev: Event) => {
      suggestionEvents.push((ev as CustomEvent<{ agentId?: string }>).detail);
    };
    window.addEventListener('kite:agent-campaigns-changed', onCampaignsChanged);
    window.addEventListener('kite:agent-suggestions-changed', onSuggestionsChanged);

    let campaignsList: Array<{ id: string; status: string }> = [{ id: 'camp-active', status: 'idle' }];
    let currentSuggestions = [
      {
        id: 'sug-1',
        agentId: 'agent-1',
        title: 'Add unit tests for precheck skips',
        why: 'Precheck exit non-zero path had no regression assertion.',
        ask: 'Add Rust unit tests verifying skipped run creation.',
        workspaceId: null as string | null,
        status: 'pending',
        createdAtUnixMs: Date.now() - 120_000,
      },
    ];
    mockInvokeCommand.mockImplementation(async (cmd: string) => {
      if (cmd === 'list_agent_suggestions') {
        return {
          agentId: 'agent-1',
          suggestions: currentSuggestions,
          dismissedTitles: [],
          pendingCount: currentSuggestions.length,
        };
      }
      if (cmd === 'list_agent_campaigns') {
        return { campaigns: campaignsList };
      }
      if (cmd === 'upsert_campaign_focus') {
        return { campaign: { id: 'camp-active' } };
      }
      if (cmd === 'save_agent_campaign') {
        return { campaign: { id: 'camp-created' } };
      }
      if (cmd === 'start_agent_campaign') {
        return { campaign: { id: 'camp-active', status: 'running' } };
      }
      if (cmd === 'resume_agent_campaign') {
        return { campaign: { id: 'camp-active', status: 'running' } };
      }
      if (cmd === 'accept_agent_suggestion') {
        currentSuggestions = [];
        return { accepted: true, pendingCount: 0 };
      }
      return null;
    });

    try {
      // 1. Idle existing campaign -> upsert focus + start + accept + remove card
      const { unmount } = render(
        <AgentSuggestionsPanel agentId="agent-1" activeWorkspaceId="ws-active" />,
      );
      await waitFor(() => {
        expect(screen.getByTestId('suggestion-to-campaign-sug-1')).toHaveTextContent('To campaign');
      });

      fireEvent.click(screen.getByTestId('suggestion-to-campaign-sug-1'));
      await waitFor(() => {
        expect(mockInvokeCommand).toHaveBeenCalledWith('upsert_campaign_focus', {
          campaignId: 'camp-active',
          focus: {
            title: 'Add unit tests for precheck skips',
            goal: 'Precheck exit non-zero path had no regression assertion.',
            oddFilters: [],
            scopePaths: [],
          },
        });
        expect(mockInvokeCommand).toHaveBeenCalledWith('start_agent_campaign', {
          campaignId: 'camp-active',
        });
        expect(mockInvokeCommand).toHaveBeenCalledWith('accept_agent_suggestion', {
          agentId: 'agent-1',
          suggestionId: 'sug-1',
        });
        expect(screen.queryByTestId('suggestion-to-campaign-sug-1')).not.toBeInTheDocument();
      });
      unmount();

      // 2. No campaign exists -> save_agent_campaign with activeWorkspaceId fallback + start + accept
      mockInvokeCommand.mockClear();
      campaignsList = [];
      currentSuggestions = [
        {
          id: 'sug-2',
          agentId: 'agent-1',
          title: 'Create new campaign from suggestion',
          why: 'Needs dedicated campaign.',
          ask: 'Launch campaign.',
          workspaceId: null,
          status: 'pending',
          createdAtUnixMs: Date.now() - 60_000,
        },
      ];
      const view2 = render(
        <AgentSuggestionsPanel agentId="agent-1" activeWorkspaceId="ws-active" />,
      );
      await waitFor(() => {
        expect(screen.getByTestId('suggestion-to-campaign-sug-2')).toBeInTheDocument();
      });
      fireEvent.click(screen.getByTestId('suggestion-to-campaign-sug-2'));
      await waitFor(() => {
        expect(mockInvokeCommand).toHaveBeenCalledWith('save_agent_campaign', {
          campaign: {
            name: 'Create new campaign from suggestion',
            goal: 'Needs dedicated campaign.',
            agentId: 'agent-1',
            workspaceId: 'ws-active',
            executionMode: 'autonomous',
            debateMode: 'adaptive',
          },
        });
        expect(mockInvokeCommand).toHaveBeenCalledWith('start_agent_campaign', {
          campaignId: 'camp-created',
        });
        expect(mockInvokeCommand).toHaveBeenCalledWith('accept_agent_suggestion', {
          agentId: 'agent-1',
          suggestionId: 'sug-2',
        });
        expect(screen.queryByTestId('suggestion-to-campaign-sug-2')).not.toBeInTheDocument();
      });
      view2.unmount();

      // 3. Already running campaign -> upsert focus + accept WITHOUT calling start_agent_campaign
      mockInvokeCommand.mockClear();
      campaignsList = [{ id: 'camp-running', status: 'running' }];
      currentSuggestions = [
        {
          id: 'sug-3',
          agentId: 'agent-1',
          title: 'Append to running campaign',
          why: 'Already active.',
          ask: 'Queue focus.',
          workspaceId: 'ws-1',
          status: 'pending',
          createdAtUnixMs: Date.now() - 30_000,
        },
      ];
      render(<AgentSuggestionsPanel agentId="agent-1" activeWorkspaceId="ws-active" />);
      await waitFor(() => {
        expect(screen.getByTestId('suggestion-to-campaign-sug-3')).toBeInTheDocument();
      });
      fireEvent.click(screen.getByTestId('suggestion-to-campaign-sug-3'));
      await waitFor(() => {
        expect(mockInvokeCommand).toHaveBeenCalledWith('upsert_campaign_focus', {
          campaignId: 'camp-running',
          focus: {
            title: 'Append to running campaign',
            goal: 'Already active.',
            oddFilters: [],
            scopePaths: [],
          },
        });
        expect(mockInvokeCommand).toHaveBeenCalledWith('accept_agent_suggestion', {
          agentId: 'agent-1',
          suggestionId: 'sug-3',
        });
        expect(screen.queryByTestId('suggestion-to-campaign-sug-3')).not.toBeInTheDocument();
      });
      expect(mockInvokeCommand).not.toHaveBeenCalledWith('start_agent_campaign', expect.anything());
      expect(campaignEvents).toEqual([
        { agentId: 'agent-1', campaignId: 'camp-active' },
        { agentId: 'agent-1', campaignId: 'camp-created' },
        { agentId: 'agent-1', campaignId: 'camp-running' },
      ]);
      expect(suggestionEvents).toEqual([
        { agentId: 'agent-1' },
        { agentId: 'agent-1' },
        { agentId: 'agent-1' },
      ]);
    } finally {
      window.removeEventListener('kite:agent-campaigns-changed', onCampaignsChanged);
      window.removeEventListener('kite:agent-suggestions-changed', onSuggestionsChanged);
    }
  });
});
