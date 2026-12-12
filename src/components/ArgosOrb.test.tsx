import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, act } from '@testing-library/react';
import { ArgosOrb } from './ArgosOrb';
import { ArgosEmblemOrb } from './ArgosEmblemOrb';
import {
  PIXELFX_BUDGET_STORAGE_KEY,
  writeStoredPixelFxBudget,
} from '../lib/pixelfx/pixelFxPrefs';
import {
  PACK_PIXEL_PRESET_STORAGE_KEY,
  writeStoredPackPixelPreset,
} from '../lib/pack/packPixelPack';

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
    window.localStorage.removeItem(PIXELFX_BUDGET_STORAGE_KEY);
    window.localStorage.removeItem(PACK_PIXEL_PRESET_STORAGE_KEY);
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
    const emblem = container.querySelector('.argos-emblem');
    expect(emblem).not.toBeNull();
    expect(emblem).toHaveAttribute('data-pack-engine', 'v2-sculpted');
    expect(container.querySelector('[data-testid="pixelfx-char-v2-coordinator"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="pixelfx-argos-listening-back"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="pixelfx-argos-listening-front"]')).not.toBeNull();
    expect(mockRender).not.toHaveBeenCalled();
    expect(rafCallbacks.size).toBe(0);
  });

  it('honors PixelFX budget off, thumbnail static mode, and alternate presets in ArgosEmblemOrb', () => {
    const { container, rerender } = render(<ArgosEmblemOrb state="speaking" size={72} />);
    expect(container.querySelector('[data-testid="pixelfx-argos-speaking-front"]')).not.toBeNull();
    expect(container.querySelector('.kite-pxchar-v2.kite-pxfx--playing')).not.toBeNull();

    // Thumbnail freezes both character and FX
    rerender(<ArgosEmblemOrb state="listening" size={52} thumbnail />);
    expect(container.querySelector('.kite-pxchar-v2.kite-pxfx--static')).not.toBeNull();
    expect(container.querySelector('.kite-pxfx.kite-pxfx--static')).not.toBeNull();

    // Budget = off removes PixelFX sprites cleanly
    rerender(<ArgosEmblemOrb state="speaking" size={72} />);
    act(() => {
      writeStoredPixelFxBudget('off');
    });
    expect(container.querySelector('[data-testid="pixelfx-argos-speaking-front"]')).toBeNull();
    expect(container.querySelector('.kite-pxchar-v2.kite-pxfx--static')).not.toBeNull();

    // Alternate preset switches actor cleanly while keeping PixelFX working when re-enabled
    act(() => {
      writeStoredPixelFxBudget('balanced');
      writeStoredPackPixelPreset('kittens');
    });
    const emblem = container.querySelector('.argos-emblem');
    expect(emblem).toHaveAttribute('data-pack-preset', 'kittens');
    expect(emblem).toHaveAttribute('data-pack-engine', 'preset-svg');
    expect(container.querySelector('img.argos-emblem__img--pixel')).not.toBeNull();
    expect(container.querySelector('[data-testid="pixelfx-argos-speaking-front"]')).not.toBeNull();
  });
});
