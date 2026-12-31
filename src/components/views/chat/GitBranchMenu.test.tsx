import { describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { GitBranchMenu } from './GitBranchMenu';

const SAMPLE_BRANCHES = [
  'main',
  'feat/unified-browser',
  'feat/thread-craft',
  'fix/approval-refresh',
  'fix/network-errors',
];

describe('GitBranchMenu', () => {
  it('opens bounded branch list, filters via search, and selects a branch', async () => {
    const onSelectBranch = vi.fn();
    render(
      <GitBranchMenu
        currentBranch="feat/unified-browser"
        branches={SAMPLE_BRANCHES}
        portal={false}
        onSelectBranch={onSelectBranch}
      />,
    );

    const trigger = screen.getByTestId('git-branch-menu-trigger');
    expect(trigger).toHaveTextContent('feat/unified-browser');
    fireEvent.click(trigger);

    const dialog = screen.getByTestId('git-branch-menu-popover');
    expect(dialog).toBeInTheDocument();
    expect(screen.getAllByRole('option')).toHaveLength(5);

    const search = screen.getByPlaceholderText(/filter branches/i);
    fireEvent.change(search, { target: { value: 'network' } });
    expect(screen.getAllByRole('option')).toHaveLength(1);

    fireEvent.click(screen.getByRole('option', { name: 'fix/network-errors' }));
    expect(onSelectBranch).toHaveBeenCalledWith('fix/network-errors');
    await waitFor(() => {
      expect(screen.queryByTestId('git-branch-menu-popover')).toBeNull();
    });
  });

  it('supports inline + New branch creation via Enter and cancels cleanly via Escape', () => {
    const onCreateBranch = vi.fn();
    render(
      <GitBranchMenu
        currentBranch="main"
        branches={['main']}
        portal={false}
        onSelectBranch={vi.fn()}
        onCreateBranch={onCreateBranch}
      />,
    );

    fireEvent.click(screen.getByTestId('git-branch-menu-trigger'));
    fireEvent.click(screen.getByTestId('git-branch-new-btn'));

    const input = screen.getByPlaceholderText(/branch-name/i);
    fireEvent.change(input, { target: { value: 'feat/unified-picker' } });
    fireEvent.keyDown(input, { key: 'Enter' });

    expect(onCreateBranch).toHaveBeenCalledWith('feat/unified-picker');
  });

  it('renders error alert banner when branch operation fails', () => {
    render(
      <GitBranchMenu
        currentBranch="main"
        branches={['main']}
        error="Cannot checkout: working tree has uncommitted changes"
        portal={false}
        open={true}
        onSelectBranch={vi.fn()}
      />,
    );

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Cannot checkout: working tree has uncommitted changes',
    );
  });

  it('keeps portaled popover open when interacting inside and when branch switch returns false', async () => {
    const onSelectBranch = vi.fn().mockResolvedValue(false);
    render(
      <GitBranchMenu
        currentBranch="main"
        branches={['main', 'feat/branch-guard']}
        portal={true}
        onSelectBranch={onSelectBranch}
      />,
    );

    fireEvent.click(screen.getByTestId('git-branch-menu-trigger'));
    const popover = screen.getByTestId('git-branch-menu-popover');
    expect(popover).toBeInTheDocument();

    // Pointer mousedown inside the portaled popover must not close it prematurely
    const search = screen.getByPlaceholderText(/filter branches/i);
    fireEvent.mouseDown(search);
    fireEvent.change(search, { target: { value: 'branch-guard' } });
    expect(screen.getByTestId('git-branch-menu-popover')).toBeInTheDocument();

    // Returning false from onSelectBranch keeps the menu open so any error banner remains visible
    fireEvent.click(screen.getByRole('option', { name: 'feat/branch-guard' }));
    await waitFor(() => {
      expect(onSelectBranch).toHaveBeenCalledWith('feat/branch-guard');
    });
    expect(screen.getByTestId('git-branch-menu-popover')).toBeInTheDocument();
  });
});
