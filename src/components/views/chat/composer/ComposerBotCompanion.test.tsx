import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ComposerBotCompanion } from './ComposerBotCompanion';

describe('ComposerBotCompanion', () => {
  beforeEach(() => {
    window.localStorage.clear();
  });

  afterEach(() => {
    window.localStorage.clear();
  });

  it('renders nothing when no agent identity is provided or when top dock is obstructed', () => {
    const { container, rerender } = render(<ComposerBotCompanion />);
    expect(container.firstChild).toBeNull();

    rerender(
      <ComposerBotCompanion
        agentId="agent-argos"
        agentName="Argos"
        dockObstructed
      />
    );
    expect(screen.queryByTestId('composer-bot-companion')).toBeNull();
  });

  it('mirrors idle, typing, running, needsAttention, error, and completion states cleanly', () => {
    const { rerender } = render(
      <ComposerBotCompanion agentId="agent-argos" agentName="Argos" />
    );

    const wrap = screen.getByTestId('composer-bot-companion');
    expect(wrap).toHaveAttribute('data-companion-state', 'idle');
    expect(wrap).toHaveAttribute('data-companion-emotion', 'neutral');

    rerender(
      <ComposerBotCompanion agentId="agent-argos" agentName="Argos" isTyping />
    );
    expect(screen.getByTestId('composer-bot-companion')).toHaveAttribute(
      'data-companion-emotion',
      'curious'
    );

    rerender(
      <ComposerBotCompanion agentId="agent-argos" agentName="Argos" running />
    );
    expect(screen.getByTestId('composer-bot-companion')).toHaveAttribute(
      'data-companion-state',
      'running'
    );
    expect(screen.getByTestId('composer-bot-companion')).toHaveAttribute(
      'data-companion-emotion',
      'working'
    );

    // Completing a run triggers happy celebration state
    rerender(
      <ComposerBotCompanion agentId="agent-argos" agentName="Argos" running={false} />
    );
    expect(screen.getByTestId('composer-bot-companion')).toHaveAttribute(
      'data-companion-emotion',
      'happy'
    );

    rerender(
      <ComposerBotCompanion
        agentId="agent-argos"
        agentName="Argos"
        needsAttention
      />
    );
    expect(screen.getByTestId('composer-bot-companion')).toHaveAttribute(
      'data-companion-state',
      'needsYou'
    );
    expect(screen.getByTestId('composer-bot-companion')).toHaveAttribute(
      'data-companion-emotion',
      'alert'
    );

    rerender(
      <ComposerBotCompanion agentId="agent-argos" agentName="Argos" hasError />
    );
    expect(screen.getByTestId('composer-bot-companion')).toHaveAttribute(
      'data-companion-state',
      'error'
    );
    expect(screen.getByTestId('composer-bot-companion')).toHaveAttribute(
      'data-companion-emotion',
      'error'
    );
  });

  it('persists hide and restore preference cleanly', () => {
    const { unmount } = render(
      <ComposerBotCompanion agentId="agent-argos" agentName="Argos" />
    );

    fireEvent.click(screen.getByTestId('composer-bot-companion-hide'));
    expect(screen.queryByTestId('composer-bot-companion')).toBeNull();
    expect(screen.getByTestId('composer-bot-companion-restore')).toBeInTheDocument();
    unmount();

    // Remounting preserves hidden preference until restored
    render(<ComposerBotCompanion agentId="agent-argos" agentName="Argos" />);
    expect(screen.queryByTestId('composer-bot-companion')).toBeNull();
    fireEvent.click(screen.getByTestId('composer-bot-companion-restore'));
    expect(screen.getByTestId('composer-bot-companion')).toBeInTheDocument();
  });
});
