import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { isDockedFailure, ThreadErrorBanner } from './ThreadErrorBanner';

describe('ThreadErrorBanner', () => {
  it('dismisses an error and schedules resume at reset', () => {
    const onDismiss = vi.fn();
    const onResumeAtReset = vi.fn();
    const resetAt = Date.parse('2026-11-09T22:00:00');
    render(
      <ThreadErrorBanner
        failure={{ kind: 'usageLimit', message: 'quota', resetAtUnixMs: resetAt }}
        onDismiss={onDismiss}
        onResumeAtReset={onResumeAtReset}
      />
    );
    expect(screen.getByText(/Resets/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Resume at reset' }));
    expect(onResumeAtReset).toHaveBeenCalledWith(resetAt);
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }));
    expect(onDismiss).toHaveBeenCalledOnce();
  });

  it('docks networkError failures with human-friendly copy, collapsible details, and Retry action', () => {
    const onResume = vi.fn();
    const failure = {
      kind: 'networkError' as const,
      provider: 'antigravity',
      message: 'API error (attempt 3): request failed: Post "https://api.test": dial tcp: i/o timeout',
    };
    expect(isDockedFailure(failure)).toBe(true);

    render(
      <ThreadErrorBanner
        failure={failure}
        onDismiss={vi.fn()}
        onResume={onResume}
      />
    );

    expect(screen.getByText('Connection interrupted')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Details' }));
    expect(screen.getByText(/dial tcp: i\/o timeout/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Retry' }));
    expect(onResume).toHaveBeenCalledOnce();
  });

  it('dispatches kite:usage-limit-detected when rendering a usageLimit failure', () => {
    const listener = vi.fn();
    window.addEventListener('kite:usage-limit-detected', listener);
    try {
      render(
        <ThreadErrorBanner
          failure={{
            kind: 'usageLimit',
            provider: 'antigravity',
            message: 'Individual quota reached on Gemini 4 Argon',
            resetAtUnixMs: 1_800_000_000_000,
          }}
          onDismiss={vi.fn()}
        />
      );
      expect(listener).toHaveBeenCalledTimes(1);
      const evt = listener.mock.calls[0]?.[0] as CustomEvent;
      expect(evt.detail).toMatchObject({
        provider: 'antigravity',
        message: 'Individual quota reached on Gemini 4 Argon',
        resetAtUnixMs: 1_800_000_000_000,
      });
    } finally {
      window.removeEventListener('kite:usage-limit-detected', listener);
    }
  });
});
