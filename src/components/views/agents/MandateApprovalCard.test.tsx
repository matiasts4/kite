import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';

const { mockInvoke } = vi.hoisted(() => ({
  mockInvoke: vi.fn(),
}));

vi.mock('../../../lib/ipc/core', () => ({
  invokeCommand: mockInvoke,
  invokeFlatCommand: mockInvoke,
  isTauriEnvironment: () => true,
}));

import {
  MandateApprovalCard,
  normalizeMandatePayload,
} from './MandateApprovalCard';
import type { MandateRecord } from '../../../lib/ipc/mandates';

const BASE_PROPOSED_MANDATE: MandateRecord = {
  id: 'mandate-1',
  title: 'Add mandate worktrees & integration merge',
  scope: 'Create per-mandate worktrees and auto-merge ready slices into integration.',
  lane: 'proposal',
  linkedOdd: 'odd/tasks/argos-chief-agent-mandates-and-integration.md',
  budgetTokens: 150000,
  budgetMinutes: 45,
  budgetUsd: 3.5,
  spentTokens: 0,
  spentMinutes: 0,
  spentUsd: 0,
  host: 'local',
  worktreePath: null,
  worktreeBranch: null,
  status: 'proposed',
  estimatedCostUsd: 2.25,
  estimatedTokens: 120000,
  estimatedMinutes: 35,
  proposedByAgentId: 'argos',
  approvedBy: null,
  needsYouItemId: null,
  createdAtUnixMs: 1765555200000,
  updatedAtUnixMs: 1765555200000,
};

describe('MandateApprovalCard', () => {
  beforeEach(() => {
    mockInvoke.mockReset();
  });

  it('renders proposed mandate details and authorizes via IPC', async () => {
    const user = userEvent.setup();
    const onAuthorized = vi.fn();
    mockInvoke.mockResolvedValueOnce({
      mandate: {
        ...BASE_PROPOSED_MANDATE,
        status: 'active',
        approvedBy: 'builder',
      },
    });

    render(
      <MandateApprovalCard
        mandate={BASE_PROPOSED_MANDATE}
        onAuthorized={onAuthorized}
      />,
    );

    expect(screen.getByText('Add mandate worktrees & integration merge')).toBeInTheDocument();
    expect(screen.getByText(/Create per-mandate worktrees/)).toBeInTheDocument();
    expect(screen.getByText('Proposal')).toBeInTheDocument();
    expect(screen.getByText('odd/tasks/argos-chief-agent-mandates-and-integration.md')).toBeInTheDocument();
    expect(screen.getByText('$2.25')).toBeInTheDocument();
    expect(screen.getByText('35 min')).toBeInTheDocument();
    expect(screen.getByText('120,000 tok')).toBeInTheDocument();
    expect(screen.getByText('local')).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Authorize Mandate' }));

    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith('approve_mandate', { id: 'mandate-1' });
    });
    expect(onAuthorized).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'mandate-1', status: 'active' }),
    );
    expect(screen.getByText('Active')).toBeInTheDocument();
  });

  it('declines a proposed mandate via IPC and calls onDeclined', async () => {
    const user = userEvent.setup();
    const onDeclined = vi.fn();
    mockInvoke.mockResolvedValueOnce({
      mandate: {
        ...BASE_PROPOSED_MANDATE,
        status: 'canceled',
      },
    });

    render(
      <MandateApprovalCard
        mandate={BASE_PROPOSED_MANDATE}
        onDeclined={onDeclined}
      />,
    );

    await user.click(screen.getByRole('button', { name: 'Decline' }));

    await waitFor(() => {
      expect(mockInvoke).toHaveBeenCalledWith('reject_mandate', { id: 'mandate-1' });
    });
    expect(onDeclined).toHaveBeenCalledWith(
      expect.objectContaining({ id: 'mandate-1', status: 'canceled' }),
    );
    expect(screen.getByText('Canceled')).toBeInTheDocument();
  });

  it('surfaces visible error when authorize fails', async () => {
    const user = userEvent.setup();
    mockInvoke.mockRejectedValueOnce(new Error('Mandate database locked'));

    render(<MandateApprovalCard mandate={BASE_PROPOSED_MANDATE} />);

    await user.click(screen.getByRole('button', { name: 'Authorize Mandate' }));

    expect(await screen.findByRole('alert')).toHaveTextContent('Mandate database locked');
  });

  it('renders budget progress bar for active and paused_budget mandates', () => {
    render(
      <MandateApprovalCard
        mandate={{
          ...BASE_PROPOSED_MANDATE,
          status: 'paused_budget',
          host: 'vps-eu-1',
          spentTokens: 150000,
          spentMinutes: 40,
          spentUsd: 3.5,
        }}
      />,
    );

    expect(screen.getByText('Paused (Budget)')).toBeInTheDocument();
    expect(screen.getByText('vps-eu-1')).toBeInTheDocument();
    expect(screen.getByRole('progressbar')).toHaveAttribute('aria-valuenow', '100');
    expect(screen.getByText(/\$3\.50 \/ \$3\.50/)).toBeInTheDocument();
  });

  it('normalizes mobile and voice RPC mandate payloads consistently', () => {
    const normalized = normalizeMandatePayload({
      id: 'mandate-mobile-1',
      title: 'Voice proposed cleanup',
      scope: 'Run cleanup via remote node',
      lane: 'proposal',
      linked_odd: 'odd/tasks/sample.md',
      budget_tokens: 80000,
      budget_minutes: 20,
      budget_usd: 1.5,
      spent_tokens: 10000,
      spent_minutes: 5,
      spent_usd: 0.25,
      host: 'vps-1',
      status: 'proposed',
      estimated_cost_usd: 1.2,
      estimated_tokens: 60000,
      estimated_minutes: 15,
      created_at_unix_ms: 1000,
      updated_at_unix_ms: 2000,
    });

    expect(normalized).not.toBeNull();
    expect(normalized?.linkedOdd).toBe('odd/tasks/sample.md');
    expect(normalized?.budgetTokens).toBe(80000);
    expect(normalized?.estimatedCostUsd).toBe(1.2);
    expect(normalized?.host).toBe('vps-1');
  });
});
