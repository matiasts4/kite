import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { VoiceWaveRibbon } from './VoiceWaveRibbon';
import { getVoicePalette, normalizeVoiceRgb } from '../../../../lib/operator/config/voicePalettes';

function createMock2dContext() {
  const linearGradient = { addColorStop: vi.fn() };
  return {
    save: vi.fn(),
    restore: vi.fn(),
    setTransform: vi.fn(),
    clearRect: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    closePath: vi.fn(),
    stroke: vi.fn(),
    fill: vi.fn(),
    createLinearGradient: vi.fn(() => linearGradient),
    globalCompositeOperation: 'source-over',
    strokeStyle: '',
    fillStyle: '',
    lineWidth: 1,
    lineCap: 'butt',
    lineJoin: 'miter',
    shadowColor: '',
    shadowBlur: 0,
  };
}

describe('VoiceWaveRibbon', () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    document.documentElement.removeAttribute('data-motion');
  });

  it('renders hero and compact horizon modes with DPR-scaled backing dimensions', () => {
    const ctx = createMock2dContext();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D);
    const palette = normalizeVoiceRgb(getVoicePalette('Fenrir').palette);

    const { rerender } = render(
      <VoiceWaveRibbon
        active
        level={0.62}
        speaking
        speaker="agent"
        palette={palette}
      />,
    );

    const canvas = screen.getByTestId('voice-wave-ribbon') as HTMLCanvasElement;
    expect(canvas.getAttribute('data-mode')).toBe('hero');
    expect(canvas.getAttribute('data-speaker')).toBe('agent');
    expect(canvas.style.height).toBe('68px');
    expect(ctx.stroke).toHaveBeenCalledTimes(3);
    expect(ctx.shadowBlur).toBe(0);

    rerender(
      <VoiceWaveRibbon
        active
        compact
        level={0.45}
        speaking
        speaker="you"
        palette={palette}
      />,
    );

    expect(canvas.getAttribute('data-mode')).toBe('horizon');
    expect(canvas.getAttribute('data-speaker')).toBe('you');
    expect(canvas.style.height).toBe('22px');
  });

  it('draws a single calm frame without scheduling an animation loop when reduced motion is enabled', () => {
    document.documentElement.setAttribute('data-motion', 'reduce');
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(42);
    const ctx = createMock2dContext();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D);

    render(<VoiceWaveRibbon active level={0.2} speaking={false} muted />);

    const canvas = screen.getByTestId('voice-wave-ribbon');
    expect(canvas.getAttribute('data-muted')).toBe('true');
    expect(ctx.stroke).toHaveBeenCalled();
    expect(rafSpy).not.toHaveBeenCalled();
  });

  it('degrades gracefully without throwing when Canvas 2D context is unavailable', () => {
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(null);

    expect(() => {
      render(<VoiceWaveRibbon active level={0.5} speaking />);
    }).not.toThrow();
    expect(screen.getByTestId('voice-wave-ribbon')).toBeTruthy();
  });

  it('T18: draws a single calm frame with zero continuous RAF when muted', () => {
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockReturnValue(99);
    const ctx = createMock2dContext();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D);

    render(<VoiceWaveRibbon active level={0.1} speaking={false} muted />);

    expect(ctx.stroke).toHaveBeenCalledTimes(3);
    expect(rafSpy).not.toHaveBeenCalled();
  });

  it('pauses rAF on document.hidden and html[data-window-state="minimized"] and resumes cleanly', async () => {
    const rafCallbacks = new Map<number, FrameRequestCallback>();
    let nextId = 1;
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      const id = nextId++;
      rafCallbacks.set(id, cb);
      return id;
    });
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      rafCallbacks.delete(id);
    });
    const ctx = createMock2dContext();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D);

    render(<VoiceWaveRibbon active level={0.35} speaking />);
    expect(rafCallbacks.size).toBeGreaterThan(0);

    // Minimize via data-window-state -> immediately cancels pending rAF
    document.documentElement.setAttribute('data-window-state', 'minimized');
    await Promise.resolve();
    expect(cancelSpy).toHaveBeenCalled();
    expect(rafCallbacks.size).toBe(0);

    // Restore -> resumes rAF
    document.documentElement.setAttribute('data-window-state', 'normal');
    await Promise.resolve();
    expect(rafCallbacks.size).toBeGreaterThan(0);

    // Hidden via document.hidden -> cancels pending rAF
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(rafCallbacks.size).toBe(0);

    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(rafCallbacks.size).toBeGreaterThan(0);
    document.documentElement.removeAttribute('data-window-state');
  });

  it('distinguishes listening, thinking, speaking, and error voice states', () => {
    const ctx = createMock2dContext();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx as unknown as CanvasRenderingContext2D);

    const { rerender } = render(<VoiceWaveRibbon active level={0.2} speaking={false} state="listening" />);
    const canvas = screen.getByTestId('voice-wave-ribbon');
    expect(canvas).toHaveAttribute('data-voice-state', 'listening');
    expect(canvas.style.contain).toBe('layout style paint');

    rerender(<VoiceWaveRibbon active level={0.2} speaking={false} state="thinking" />);
    expect(canvas).toHaveAttribute('data-voice-state', 'thinking');

    rerender(<VoiceWaveRibbon active level={0.6} speaking state="speaking" />);
    expect(canvas).toHaveAttribute('data-voice-state', 'speaking');

    rerender(<VoiceWaveRibbon active level={0.1} speaking={false} state="error" />);
    expect(canvas).toHaveAttribute('data-voice-state', 'error');
  });
});
