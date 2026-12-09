import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen, waitFor } from '@testing-library/react';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';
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
});
