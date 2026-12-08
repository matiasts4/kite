import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, act } from '@testing-library/react';
import { ArgosOrb } from './ArgosOrb';

const mockRender = vi.fn();
const mockDispose = vi.fn();
const mockResize = vi.fn();

vi.mock('./orbRenderer', () => ({
  OrbRenderer: class {
    isReady() {
      return true;
    }
    resize(...args: unknown[]) {
      return mockResize(...args);
    }
    render(...args: unknown[]) {
      return mockRender(...args);
    }
    dispose(...args: unknown[]) {
      return mockDispose(...args);
    }
  },
}));

describe('ArgosOrb — rAF Pause/Resume & Compositor Invariants', () => {
  let rafCallbacks: Map<number, FrameRequestCallback>;
  let nextRafId: number;
  let nowMs: number;
  let originalRaf: typeof window.requestAnimationFrame;
  let originalCancelRaf: typeof window.cancelAnimationFrame;

  const flushRaf = (stepMs = 18) => {
    nowMs += stepMs;
    const pending = Array.from(rafCallbacks.entries());
    rafCallbacks.clear();
    for (const [, cb] of pending) {
      cb(nowMs);
    }
  };

  beforeEach(() => {
    nowMs = 1000;
    nextRafId = 1;
    rafCallbacks = new Map();
    vi.spyOn(performance, 'now').mockImplementation(() => nowMs);
    originalRaf = window.requestAnimationFrame;
    originalCancelRaf = window.cancelAnimationFrame;

    window.requestAnimationFrame = vi.fn((cb: FrameRequestCallback) => {
      const id = nextRafId++;
      rafCallbacks.set(id, cb);
      return id;
    });
    window.cancelAnimationFrame = vi.fn((id: number) => {
      rafCallbacks.delete(id);
    });

    document.documentElement.removeAttribute('data-motion');
    document.documentElement.removeAttribute('data-window-state');
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
    mockRender.mockClear();
    mockDispose.mockClear();
    mockResize.mockClear();
  });

  afterEach(() => {
    window.requestAnimationFrame = originalRaf;
    window.cancelAnimationFrame = originalCancelRaf;
    document.documentElement.removeAttribute('data-motion');
    document.documentElement.removeAttribute('data-window-state');
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
    vi.restoreAllMocks();
  });

  it('pauses rAF immediately on html[data-window-state="minimized"] and document.hidden, resuming without timestamp jump', async () => {
    render(<ArgosOrb figure="optical-aperture" state="speaking" size={72} level={0.4} />);
    expect(rafCallbacks.size).toBeGreaterThan(0);

    act(() => {
      flushRaf(20);
    });
    const timeBeforePause = mockRender.mock.calls[mockRender.mock.calls.length - 1]?.[0]?.time ?? 0;

    // Minimize window -> cancels pending rAF immediately
    await act(async () => {
      document.documentElement.setAttribute('data-window-state', 'minimized');
      await Promise.resolve();
    });
    expect(window.cancelAnimationFrame).toHaveBeenCalled();
    expect(rafCallbacks.size).toBe(0);

    // Simulate 45 seconds elapsed while minimized
    nowMs += 45_000;

    // Restore window -> resumes rAF without a 45s timestamp jump
    await act(async () => {
      document.documentElement.setAttribute('data-window-state', 'normal');
      await Promise.resolve();
    });
    expect(rafCallbacks.size).toBeGreaterThan(0);

    act(() => {
      flushRaf(20);
    });
    const timeAfterResume = mockRender.mock.calls[mockRender.mock.calls.length - 1]?.[0]?.time ?? 0;
    expect(timeAfterResume - timeBeforePause).toBeLessThan(0.2);

    // Pause on document.hidden === true
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(rafCallbacks.size).toBe(0);

    // Restore visibility
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(rafCallbacks.size).toBeGreaterThan(0);
  });

  it('renders a single static frame with zero rAF when reduced motion is enabled', () => {
    document.documentElement.setAttribute('data-motion', 'reduce');
    render(<ArgosOrb figure="visor-monolith" state="listening" size={72} level={0.3} />);
    expect(mockRender).toHaveBeenCalled();
    expect(rafCallbacks.size).toBe(0);
  });

  it('renders default argos-emblem with zero WebGL contexts while still honoring reduced motion', () => {
    document.documentElement.setAttribute('data-motion', 'reduce');
    const { container } = render(<ArgosOrb state="listening" size={72} level={0.3} />);
    expect(container.querySelector('canvas')).toBeNull();
    expect(container.querySelector('.argos-emblem')).not.toBeNull();
    expect(mockRender).not.toHaveBeenCalled();
    expect(rafCallbacks.size).toBe(0);
  });
});
