import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import { SubagentRoleIcon } from './SubagentRoleIcon';

describe('SubagentRoleIcon', () => {
  it('defaults scope to subagent and renders normalized BrandLogo with semantic status ring', () => {
    render(
      <SubagentRoleIcon
        provider="claude"
        role="Code Reviewer"
        typeName="review"
        status="running"
        variant="badge"
        size={20}
      />,
    );

    const icon = screen.getByTestId('subagent-role-icon');
    expect(icon).toHaveAttribute('data-visual-scope', 'subagent');
    expect(icon).toHaveAttribute('data-visual-mode', 'provider');
    expect(icon).toHaveAttribute('data-brand-engine', 'claude-code');
    expect(icon).toHaveAttribute('data-role-kind', 'review');
    expect(icon).toHaveAttribute('data-status-ring', 'running');
    expect(icon).toHaveAttribute('data-ring-style', 'pulse');
    expect(icon).not.toHaveAttribute('data-pack-render');
    expect(icon.querySelector('.brand-logo')).not.toBeNull();

    const dot = screen.getByTestId('subagent-status-dot');
    expect(dot).toHaveAttribute('data-status-dot', 'running');
    expect(dot).toHaveAttribute('data-pulse', 'true');
  });

  it('infers provider engine from model prefix when provider is omitted', () => {
    render(
      <SubagentRoleIcon
        model="claude-sonnet-4-5"
        role="Frontend Worker"
        status="completed"
        size={18}
      />,
    );

    const icon = screen.getByTestId('subagent-role-icon');
    expect(icon).toHaveAttribute('data-visual-mode', 'provider');
    expect(icon).toHaveAttribute('data-brand-engine', 'claude-code');
    expect(icon).toHaveAttribute('data-status-ring', 'completed');
    expect(icon).not.toHaveAttribute('data-pack-render');
    expect(screen.queryByTestId('subagent-status-dot')).toBeNull();
  });

  it('falls back to semantic Lucide role icon when provider and model are unknown', () => {
    render(
      <SubagentRoleIcon
        provider="unknown"
        model="mystery-v1"
        typeName="explore"
        role="Codebase Explorer"
        status="failed"
        size={18}
      />,
    );

    const icon = screen.getByTestId('subagent-role-icon');
    expect(icon).toHaveAttribute('data-visual-scope', 'subagent');
    expect(icon).toHaveAttribute('data-visual-mode', 'role');
    expect(icon).toHaveAttribute('data-role-kind', 'explore');
    expect(icon).toHaveAttribute('data-status-ring', 'failed');
    expect(icon).not.toHaveAttribute('data-pack-render');
    expect(icon.querySelector('.brand-logo')).toBeNull();
    expect(icon.querySelector('svg')).not.toBeNull();

    const dot = screen.getByTestId('subagent-status-dot');
    expect(dot).toHaveAttribute('data-status-dot', 'failed');
    expect(dot).toHaveAttribute('data-pulse', 'false');
  });

  it('maps pending approval, pending input, and stopped states to semantic rings', () => {
    const { rerender } = render(
      <SubagentRoleIcon
        provider="codex"
        role="Patch Builder"
        status="running"
        hasPendingApproval
        size={18}
      />,
    );

    let icon = screen.getByTestId('subagent-role-icon');
    expect(icon).toHaveAttribute('data-status-ring', 'waiting_approval');
    expect(icon).toHaveAttribute('data-ring-style', 'pulse');
    expect(screen.getByTestId('subagent-status-dot')).toHaveAttribute('data-pulse', 'true');

    rerender(
      <SubagentRoleIcon
        provider="codex"
        role="Patch Builder"
        status="running"
        hasPendingUserInput
        size={18}
      />,
    );
    icon = screen.getByTestId('subagent-role-icon');
    expect(icon).toHaveAttribute('data-status-ring', 'waiting_input');
    expect(icon).toHaveAttribute('data-ring-style', 'solid');

    rerender(
      <SubagentRoleIcon
        provider="codex"
        role="Patch Builder"
        status="cancelled"
        size={18}
      />,
    );
    icon = screen.getByTestId('subagent-role-icon');
    expect(icon).toHaveAttribute('data-status-ring', 'stopped');
    expect(icon).toHaveAttribute('data-ring-style', 'dashed');
    expect(screen.queryByTestId('subagent-status-dot')).toBeNull();
  });

  it('preserves Character Pack pixel sprites strictly for swarm and autonomous-agent scopes', () => {
    const { rerender } = render(
      <SubagentRoleIcon
        scope="swarm"
        provider="claude"
        typeName="orchestrator"
        role="Coordinator"
        status="running"
        size={20}
      />,
    );

    let icon = screen.getByTestId('subagent-role-icon');
    expect(icon).toHaveAttribute('data-visual-scope', 'swarm');
    expect(icon).toHaveAttribute('data-visual-mode', 'pack');
    expect(icon).toHaveAttribute('data-pack-render', 'studio3d');
    expect(icon).toHaveAttribute('data-pack-preset', 'studio3d');

    rerender(
      <SubagentRoleIcon
        scope="autonomous-agent"
        provider="gemini"
        typeName="research"
        role="Explorer"
        status="running"
        size={16}
      />,
    );
    icon = screen.getByTestId('subagent-role-icon');
    expect(icon).toHaveAttribute('data-visual-scope', 'autonomous-agent');
    expect(icon).toHaveAttribute('data-visual-mode', 'pack');
    expect(icon).toHaveAttribute('data-pack-render', 'studio3d');

    rerender(
      <SubagentRoleIcon
        scope="subagent"
        provider="claude"
        role="Worker"
        debugOptInPack
        size={16}
      />,
    );
    icon = screen.getByTestId('subagent-role-icon');
    expect(icon).toHaveAttribute('data-visual-mode', 'provider');
    expect(icon).not.toHaveAttribute('data-pack-render');

    rerender(
      <SubagentRoleIcon
        scope="subagent"
        provider="claude"
        role="Worker"
        debugSurface
        debugOptInPack
        size={16}
      />,
    );
    icon = screen.getByTestId('subagent-role-icon');
    expect(icon).toHaveAttribute('data-visual-mode', 'pack');
    expect(icon).toHaveAttribute('data-pack-render', 'studio3d');
  });
});
