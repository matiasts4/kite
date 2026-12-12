import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act, render, screen } from '@testing-library/react';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';
import { AgentProposalDetailView } from './AgentProposalDetailView';
import type { AgentSuggestion } from '../../../lib/ipc/agentSuggestions';

vi.mock('../../../lib/ipc/core', () => ({
  invokeCommand: vi.fn().mockResolvedValue({}),
}));

vi.mock('../chat/MarkdownMessage', () => ({
  MarkdownMessage: ({ text }: { text: string }) => <div>{text}</div>,
}));

describe('AgentProposalDetailView (suggestion 2-layer presentation)', () => {
  beforeEach(() => {
    resetAppLocaleForTests('en');
  });

  afterEach(() => {
    resetAppLocaleForTests();
  });

  it('renders behavior summary separately from technical details, spec prompt, and reference link in EN and ES', () => {
    const suggestion: AgentSuggestion = {
      id: 'sug-detail-1',
      agentId: 'agent-evo',
      title: 'Improve context engine recall',
      summary: 'Long coding sessions keep relevant context active without manual restarts.',
      why: 'Fallback rationale',
      technicalDetails: 'Adjust token decay weights in src-tauri/crates/kite-ctx/src/crusher.rs.',
      ask: 'Update crusher scoring weights and add regression unit tests in kite-ctx.',
      impact: 'high',
      link: 'src-tauri/crates/kite-ctx/src/crusher.rs',
      workspaceId: 'ws-1',
      status: 'pending',
      createdAtUnixMs: Date.now() - 60_000,
    };

    render(
      <AgentProposalDetailView
        agentId="agent-evo"
        entry={{ kind: 'suggestion', suggestion }}
        onBack={vi.fn()}
      />,
    );

    expect(screen.getByTestId('detail-suggestion-impact-high')).toHaveTextContent('High impact');
    expect(screen.getByTestId('detail-suggestion-summary')).toHaveTextContent(
      'Long coding sessions keep relevant context active without manual restarts.',
    );
    expect(screen.getByTestId('detail-suggestion-technical')).toHaveTextContent(
      'Adjust token decay weights in src-tauri/crates/kite-ctx/src/crusher.rs.',
    );
    expect(screen.getByText('What changes')).toBeInTheDocument();
    expect(screen.getByText('Technical Details & Evidence')).toBeInTheDocument();
    expect(screen.getByText('Technical Specification')).toBeInTheDocument();
    expect(screen.getByText('src-tauri/crates/kite-ctx/src/crusher.rs')).toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByTestId('detail-suggestion-impact-high')).toHaveTextContent('Alto impacto');
    expect(screen.getByText('Qué cambia')).toBeInTheDocument();
    expect(screen.getByText('Detalle técnico y evidencia')).toBeInTheDocument();
    expect(screen.getByText('Especificación técnica')).toBeInTheDocument();
  });

  it('falls back cleanly to legacy why/ask headings when summary and technicalDetails are absent', () => {
    const legacySuggestion: AgentSuggestion = {
      id: 'sug-legacy-1',
      agentId: 'agent-1',
      title: 'Legacy proposal title',
      why: 'Legacy rationale text.',
      ask: 'Legacy execution prompt.',
      status: 'pending',
      createdAtUnixMs: Date.now() - 60_000,
    };

    render(
      <AgentProposalDetailView
        agentId="agent-1"
        entry={{ kind: 'suggestion', suggestion: legacySuggestion }}
        onBack={vi.fn()}
      />,
    );

    expect(screen.queryByTestId('detail-suggestion-summary')).not.toBeInTheDocument();
    expect(screen.queryByTestId('detail-suggestion-impact-high')).not.toBeInTheDocument();
    expect(screen.getByText('Why / Rationale')).toBeInTheDocument();
    expect(screen.getByText('Execution Plan / Kickoff Prompt')).toBeInTheDocument();
    expect(screen.getByText('Legacy rationale text.')).toBeInTheDocument();
  });
});
