import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, act, screen } from '@testing-library/react';
import { LiveElapsedClock } from './LiveElapsedClock';
import { resetAppLocaleForTests, setAppLocale } from '../../../lib/i18n';

describe('LiveElapsedClock shared interval ticker', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-04T12:00:10.000Z'));
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    resetAppLocaleForTests();
  });

  it('shares a single setInterval across multiple running clocks and clears it when all unmount', () => {
    const setIntervalSpy = vi.spyOn(window, 'setInterval');
    const clearIntervalSpy = vi.spyOn(window, 'clearInterval');
    const startMs = Date.now() - 5_000;

    const { unmount } = render(
      <div>
        <LiveElapsedClock running={true} startedAtUnixMs={startMs} />
        <LiveElapsedClock running={true} startedAtUnixMs={startMs - 2_000} />
        <LiveElapsedClock running={true} startedAtUnixMs={startMs - 4_000} />
        <LiveElapsedClock running={false} startedAtUnixMs={startMs} completedAtUnixMs={startMs + 3_000} />
      </div>,
    );

    expect(setIntervalSpy).toHaveBeenCalledTimes(1);

    act(() => {
      vi.advanceTimersByTime(2_000);
    });
    expect(setIntervalSpy).toHaveBeenCalledTimes(1);

    unmount();
    expect(clearIntervalSpy).toHaveBeenCalledTimes(1);
  });

  it('switches default idle label live between English and Spanish', () => {
    render(<LiveElapsedClock running={false} />);
    expect(screen.getByText('Live')).toBeInTheDocument();

    act(() => {
      setAppLocale('es');
    });
    expect(screen.getByText('En vivo')).toBeInTheDocument();
  });
});
