import { afterEach, describe, it, expect, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { ChatApprovalCard, ChatApprovalSlimBar } from './ChatApprovalCard';
import type { ApprovalRequest } from './types';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';

const DIFF_DETAIL = [
  'diff --git a/src/example.ts b/src/example.ts',
  'index 1111111..2222222 100644',
  '--- a/src/example.ts',
  '+++ b/src/example.ts',
  '@@ -1,3 +1,3 @@',
  ' export function value() {',
  '-  return 1;',
  '+  return 2;',
  ' }',
].join('\n');

function makeApproval(overrides: Partial<ApprovalRequest> = {}): ApprovalRequest {
  return {
    id: 'req-1',
    toolName: 'edit',
    title: 'Edit src/example.ts',
    detail: DIFF_DETAIL,
    risk: 'fileChange',
    impact: 'Modifies 1 file',
    ...overrides,
  };
}

describe('ChatApprovalCard', () => {
  afterEach(() => {
    resetAppLocaleForTests();
  });

  it('renders unified diff approval detail with a single line-number gutter via @pierre/diffs', async () => {
    const { container } = render(
      <ChatApprovalCard approval={makeApproval()} onDecision={vi.fn()} />,
    );

    expect(screen.queryByTestId('chat-approval-detail')).not.toBeInTheDocument();

    await waitFor(() => {
      const shadowRoot = container.querySelector('diffs-container')?.shadowRoot;
      expect(shadowRoot).toBeTruthy();
      expect(shadowRoot?.querySelector('[data-diff-type="single"]')).toBeTruthy();
      expect(shadowRoot?.querySelectorAll('[data-gutter]').length).toBe(1);
      const code = shadowRoot?.querySelector('[data-code]');
      expect(code?.textContent).toContain('return 2;');
    }, { timeout: 5000 });
  });

  it('keeps non-patch prose detail on fileChange approvals as raw code text', () => {
    render(
      <ChatApprovalCard
        approval={makeApproval({
          toolName: 'write',
          title: 'Write README notes',
          detail: 'Append onboarding instructions to README.md',
        })}
        onDecision={vi.fn()}
      />,
    );

    const rawDetail = screen.getByTestId('chat-approval-detail');
    expect(rawDetail).toHaveTextContent('Append onboarding instructions to README.md');
    expect(document.querySelector('diffs-container')).toBeNull();
    expect(screen.queryByText('No changes in this diff.')).not.toBeInTheDocument();
  });

  it('opens split scope menu and dispatches allowOnce, allowForSession, alwaysAllow, deny, and denyAndStop', () => {
    const onDecision = vi.fn();
    render(<ChatApprovalCard approval={makeApproval()} onDecision={onDecision} />);

    fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
    expect(onDecision).toHaveBeenLastCalledWith('allowOnce', 'req-1');

    fireEvent.click(screen.getByTestId('chat-approval-scope-trigger'));
    expect(screen.getByTestId('chat-approval-scope-menu')).toBeInTheDocument();

    fireEvent.click(screen.getByRole('menuitem', { name: /Always allow/i }));
    expect(onDecision).toHaveBeenLastCalledWith('alwaysAllow', 'req-1');
    expect(screen.queryByTestId('chat-approval-scope-menu')).not.toBeInTheDocument();

    fireEvent.click(screen.getByTestId('chat-approval-scope-trigger'));
    fireEvent.click(screen.getByRole('menuitem', { name: /Allow for session/i }));
    expect(onDecision).toHaveBeenLastCalledWith('allowForSession', 'req-1');

    fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
    expect(onDecision).toHaveBeenLastCalledWith('deny', 'req-1');

    fireEvent.click(screen.getByRole('button', { name: /Deny & stop/i }));
    expect(onDecision).toHaveBeenLastCalledWith('denyAndStop', 'req-1');
  });

  it('starts compact in docked mode with 1-line preview and supports icon-only minimize/expand without Inline/Dock header clutter', () => {
    render(
      <ChatApprovalCard
        approval={makeApproval({
          toolName: 'shell',
          title: 'Run cargo check',
          detail: 'cargo check --manifest-path src-tauri/Cargo.toml',
          risk: 'command',
        })}
        variant="docked"
        placement="docked"
        onChangePlacement={vi.fn()}
        onDecision={vi.fn()}
      />,
    );

    expect(screen.queryByTestId('chat-approval-placement-toggle')).not.toBeInTheDocument();
    expect(screen.queryByTestId('chat-approval-detail')).not.toBeInTheDocument();
    const preview = screen.getByTestId('chat-approval-detail-preview');
    expect(preview).toHaveTextContent('cargo check --manifest-path src-tauri/Cargo.toml');

    fireEvent.click(preview);
    expect(screen.getByTestId('chat-approval-detail')).toBeInTheDocument();

    fireEvent.click(screen.getByTestId('chat-approval-minimize'));
    expect(screen.getByTestId('chat-approval-minimized')).toBeInTheDocument();
    expect(screen.queryByTestId('chat-approval-card')).not.toBeInTheDocument();

    const expandBtn = screen.getByTestId('chat-approval-expand');
    expect(expandBtn).toHaveAttribute('aria-label', 'Expand approval');
    expect(expandBtn.textContent?.trim()).toBe('');
    fireEvent.click(expandBtn);
    expect(screen.getByTestId('chat-approval-card')).toBeInTheDocument();
  });

  it('renders sensitiveGate module pills and restricts scope menu to single approval', () => {
    const onDecision = vi.fn();
    render(
      <ChatApprovalCard
        approval={makeApproval({
          title: 'Edit Swarm coordinator',
          sensitiveGate: {
            matchedModules: ['Swarm', 'Chat'],
            reason: 'Protected module edit',
          },
        })}
        onDecision={onDecision}
      />,
    );

    expect(screen.getByText('Sensitive gate')).toBeInTheDocument();
    expect(screen.getByText('Sensitive: Swarm')).toBeInTheDocument();
    expect(screen.getByText('Sensitive: Chat')).toBeInTheDocument();
    expect(screen.queryByTestId('chat-approval-scope-trigger')).not.toBeInTheDocument();

    fireEvent.click(screen.getByRole('button', { name: 'Approve once' }));
    expect(onDecision).toHaveBeenCalledWith('allowOnce', 'req-1');
    expect(screen.queryByTestId('chat-approval-allow-all-commands')).not.toBeInTheDocument();
  });

  it('shows extra Allow all commands button on sensitive risky-command approvals only in fullAccess and hides it in acceptEdits/readOnly', () => {
    const onDecision = vi.fn();
    const riskyApproval = makeApproval({
      toolName: 'bash',
      title: 'Inspect .env configuration',
      detail: 'cat .env',
      risk: 'command',
      sensitiveGate: {
        matchedModules: ['Sensitive Paths'],
        matchedPaths: ['.env'],
        reason: 'Touches protected Sensitive Paths module (.env*)',
        allowRiskyCommandsForSession: true,
      },
    });

    const { rerender } = render(
      <ChatApprovalCard
        approval={riskyApproval}
        threadMode="fullAccess"
        onDecision={onDecision}
      />,
    );

    const allowAllBtn = screen.getByTestId('chat-approval-allow-all-commands');
    expect(allowAllBtn).toHaveTextContent('Allow all commands');
    expect(screen.queryByTestId('chat-approval-scope-trigger')).not.toBeInTheDocument();

    fireEvent.click(allowAllBtn);
    expect(onDecision).toHaveBeenCalledWith('allowRiskyCommandsForSession', 'req-1');

    act(() => {
      setAppLocale('es');
    });
    expect(screen.getByTestId('chat-approval-allow-all-commands')).toHaveTextContent(
      'Permitir todos los comandos',
    );
    act(() => {
      setAppLocale('en');
    });

    rerender(
      <ChatApprovalCard
        approval={riskyApproval}
        threadMode="acceptEdits"
        onDecision={onDecision}
      />,
    );
    expect(screen.queryByTestId('chat-approval-allow-all-commands')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Approve once' })).toBeInTheDocument();

    rerender(
      <ChatApprovalCard
        approval={riskyApproval}
        threadMode="readOnly"
        onDecision={onDecision}
      />,
    );
    expect(screen.queryByTestId('chat-approval-allow-all-commands')).not.toBeInTheDocument();
  });

  it('keeps Approve once label consistent when sensitive approval is minimized in docked mode and restores focus on Escape', () => {
    const onDecision = vi.fn();
    const { rerender } = render(
      <ChatApprovalCard
        approval={makeApproval({
          title: 'Edit Swarm coordinator',
          sensitiveGate: { matchedModules: ['Swarm'] },
        })}
        variant="docked"
        onDecision={onDecision}
      />,
    );

    fireEvent.click(screen.getByTestId('chat-approval-minimize'));
    expect(screen.getByTestId('chat-approval-minimized')).toHaveTextContent('Approve once');

    rerender(<ChatApprovalCard approval={makeApproval()} onDecision={onDecision} />);
    const trigger = screen.getByTestId('chat-approval-scope-trigger');
    fireEvent.click(trigger);
    expect(screen.getByTestId('chat-approval-scope-menu')).toBeInTheDocument();
    fireEvent.keyDown(window, { key: 'ArrowDown' });
    expect(document.activeElement).toHaveAttribute('role', 'menuitem');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(screen.queryByTestId('chat-approval-scope-menu')).not.toBeInTheDocument();
    expect(document.activeElement).toBe(trigger);
  });

  it('renders ChatApprovalSlimBar with quick Allow, Deny, and Jump to card controls', () => {
    const onDecision = vi.fn();
    const onJump = vi.fn();
    render(
      <ChatApprovalSlimBar
        approval={makeApproval({ title: 'Run database migration' })}
        onDecision={onDecision}
        onJumpToCard={onJump}
      />,
    );

    expect(screen.getByTestId('chat-approval-slim-bar')).toHaveTextContent('Run database migration');
    fireEvent.click(screen.getByRole('button', { name: 'Allow' }));
    expect(onDecision).toHaveBeenLastCalledWith('allowOnce', 'req-1');

    fireEvent.click(screen.getByRole('button', { name: 'Deny' }));
    expect(onDecision).toHaveBeenLastCalledWith('deny', 'req-1');

    fireEvent.click(screen.getByTestId('chat-approval-slim-jump'));
    expect(onJump).toHaveBeenCalledTimes(1);
  });

  it('switches live between English and Spanish labels', () => {
    render(<ChatApprovalCard approval={makeApproval()} onDecision={vi.fn()} />);

    expect(screen.getByRole('button', { name: 'Allow' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Deny' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Deny & stop' })).toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });

    expect(screen.getByRole('button', { name: 'Permitir' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Rechazar' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Rechazar y detener' })).toBeInTheDocument();

    act(() => {
      setAppLocale('en');
    });
    expect(screen.getByRole('button', { name: 'Allow' })).toBeInTheDocument();
  });

  it('renders deciding label and reason in EN and ES when present and hides why strip when absent', () => {
    const { rerender } = render(
      <ChatApprovalCard approval={makeApproval()} onDecision={vi.fn()} />,
    );
    expect(screen.queryByTestId('approval-why-reason')).not.toBeInTheDocument();
    expect(screen.queryByTestId('approval-provider-clamp')).not.toBeInTheDocument();

    rerender(
      <ChatApprovalCard
        approval={makeApproval({
          decidingLayer: 'agent_tool_policy_ask',
          decidingLabel: 'agent tool policy: ask',
          decisionReason: 'Tool family "terminal" is configured to ask before running.',
        })}
        onDecision={vi.fn()}
      />,
    );

    const whyStrip = screen.getByTestId('approval-why-reason');
    expect(whyStrip).toHaveTextContent('Why:');
    expect(whyStrip).toHaveTextContent('agent tool policy: ask');
    expect(whyStrip).toHaveTextContent(
      'Tool family "terminal" is configured to ask before running.',
    );
    expect(screen.queryByTestId('approval-provider-clamp')).not.toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });
    expect(screen.getByTestId('approval-why-reason')).toHaveTextContent('Motivo:');
  });

  it('renders explicit provider clamp warning badge when providerClampNotice is set', () => {
    render(
      <ChatApprovalCard
        approval={makeApproval({
          decidingLayer: 'provider_clamp',
          decidingLabel: 'provider clamp',
          decisionReason: 'Provider fx cannot honor fullAccess and requires interactive confirmation.',
          providerClampNotice: 'Provider fx clamped fullAccess -> supervised',
        })}
        onDecision={vi.fn()}
      />,
    );

    const whyStrip = screen.getByTestId('approval-why-reason');
    const clampBadge = screen.getByTestId('approval-provider-clamp');
    expect(whyStrip).toContainElement(clampBadge);
    expect(clampBadge).toHaveTextContent('Provider fx clamped fullAccess -> supervised');
  });
});
