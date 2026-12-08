import React from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { ZedOrb } from './ZedOrb';
import { sanitizeZedFigure, ZED_FIGURE_OPTIONS } from '../lib/operator/operatorConfig';
import type { OrbRenderParams } from './orbRenderer';

const orbRendererSpies = vi.hoisted(() => ({
  constructed: vi.fn(),
  dispose: vi.fn(),
  resize: vi.fn(),
  render: vi.fn<(params: OrbRenderParams) => void>(),
}));

vi.mock('./orbRenderer', () => ({
  OrbRenderer: class MockOrbRenderer {
    constructor(canvas: HTMLCanvasElement) {
      orbRendererSpies.constructed(canvas);
    }
    isReady() {
      return true;
    }
    resize(w: number, h: number) {
      orbRendererSpies.resize(w, h);
    }
    render(params: OrbRenderParams) {
      orbRendererSpies.render(params);
    }
    dispose() {
      orbRendererSpies.dispose();
    }
  },
}));

describe('ZedOrb — Interactive Multi-Mode Living Figures & Low-Resource Pacing', () => {
  beforeEach(() => {
    localStorage.clear();
    document.documentElement.removeAttribute('data-motion');
    vi.clearAllMocks();
  });

  it('supports all 8 replacement non-spherical persona figures and migrates retired sphere IDs cleanly', () => {
    expect(ZED_FIGURE_OPTIONS.map((o) => o.id)).toEqual([
      'argos-emblem',
      'optical-aperture',
      'dot-matrix',
      'radial-scope',
      'particle-swarm',
      'acoustic-ribbons',
      'ink-flux',
      'visor-monolith',
    ]);
    // Retired sphere modes migrate cleanly
    expect(sanitizeZedFigure('plasma-orb')).toBe('argos-emblem');
    expect(sanitizeZedFigure('ferrofluid')).toBe('ink-flux');
    expect(sanitizeZedFigure('frosted-sphere')).toBe('visor-monolith');
    expect(sanitizeZedFigure('eclipse-halo')).toBe('optical-aperture');
    expect(sanitizeZedFigure('silk-wave')).toBe('acoustic-ribbons');
    expect(sanitizeZedFigure('crystal-prism')).toBe('argos-emblem');
    expect(sanitizeZedFigure('orbital-gyro')).toBe('radial-scope');
    expect(sanitizeZedFigure('chromatic-pearl')).toBe('particle-swarm');
    // Older legacy IDs migrate cleanly
    expect(sanitizeZedFigure('theme-sync')).toBe('argos-emblem');
    expect(sanitizeZedFigure('aurora-ring')).toBe('radial-scope');
    expect(sanitizeZedFigure('acoustic-pulse')).toBe('acoustic-ribbons');
    expect(sanitizeZedFigure('kinetic-ring')).toBe('radial-scope');
    expect(sanitizeZedFigure('kite-crest')).toBe('argos-emblem');
    expect(sanitizeZedFigure('pixel-companion')).toBe('dot-matrix');
    expect(sanitizeZedFigure('editorial-botanical')).toBe('ink-flux');
    expect(sanitizeZedFigure('unknown')).toBe('argos-emblem');

    const { rerender, container } = render(<ZedOrb figure="argos-emblem" size={72} state="connected" />);
    expect(screen.getByTestId('zed-orb')).toHaveAttribute('data-figure', 'argos-emblem');
    expect(screen.getByTestId('zed-orb')).toHaveAttribute('data-shader-mode', '0');
    expect(container.querySelector('.argos-emblem')).not.toBeNull();
    expect(container.querySelector('canvas')).toBeNull();

    for (const opt of ZED_FIGURE_OPTIONS) {
      rerender(<ZedOrb figure={opt.id} size={72} state="listening" />);
      const orb = screen.getByTestId('zed-orb');
      expect(orb).toHaveAttribute('data-figure', opt.id);
      expect(orb).toHaveAttribute('data-shader-mode', String(opt.shaderMode));
    }
  });

  it('renders a single static frame with zero continuous RAF loop under reduced motion', () => {
    document.documentElement.setAttribute('data-motion', 'reduce');
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame');

    const lastRenderParams = () => {
      const calls = orbRendererSpies.render.mock.calls;
      return calls[calls.length - 1]?.[0];
    };

    const { rerender } = render(<ZedOrb figure="optical-aperture" size={72} state="connected" />);
    expect(rafSpy).not.toHaveBeenCalled();
    expect(orbRendererSpies.render).toHaveBeenCalled();
    expect(lastRenderParams()?.mode).toBe(1);

    rerender(<ZedOrb figure="visor-monolith" size={72} state="thinking" />);
    expect(lastRenderParams()?.mode).toBe(7);
    expect(lastRenderParams()?.thinking).toBe(1);
    rafSpy.mockRestore();
  });

  it('pauses continuous requestAnimationFrame in calm idle/connected state and wakes on hover or active voice states', () => {
    let rafCallback: FrameRequestCallback | null = null;
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafCallback = cb;
      return 1;
    });

    try {
      const { rerender } = render(<ZedOrb figure="dot-matrix" size={72} state="idle" />);
      // Renders one crisp static frame on mount without scheduling a continuous RAF loop
      expect(orbRendererSpies.render).toHaveBeenCalledTimes(1);
      expect(rafSpy).toHaveBeenCalledTimes(0);

      // Entering an active voice state wakes the RAF loop immediately
      rerender(<ZedOrb figure="dot-matrix" size={72} state="thinking" />);
      expect(rafSpy).toHaveBeenCalledTimes(1);
      expect(rafCallback).not.toBeNull();
      rafCallback!(performance.now() + 32);
      expect(orbRendererSpies.render).toHaveBeenCalledTimes(2);
      expect(rafSpy).toHaveBeenCalledTimes(2);

      // Returning to calm idle stops scheduling new RAF frames after rendering the settled frame
      rerender(<ZedOrb figure="dot-matrix" size={72} state="idle" />);
      const rafCountBeforeSettle = rafSpy.mock.calls.length;
      rafCallback!(performance.now() + 64);
      expect(rafSpy).toHaveBeenCalledTimes(rafCountBeforeSettle);

      // Minimized window state blocks RAF scheduling even when hovered
      document.documentElement.setAttribute('data-window-state', 'minimized');
      const orb = screen.getByTestId('zed-orb');
      fireEvent.pointerEnter(orb);
      expect(rafSpy).toHaveBeenCalledTimes(rafCountBeforeSettle);

      document.documentElement.removeAttribute('data-window-state');
      fireEvent.pointerEnter(orb);
      expect(rafSpy).toHaveBeenCalledTimes(rafCountBeforeSettle + 1);
    } finally {
      document.documentElement.removeAttribute('data-window-state');
      rafSpy.mockRestore();
    }
  });

  it('forwards external pointerTargetRef hover, 3D tilt, and click ripple events into OrbRenderer', () => {
    let rafCallback: FrameRequestCallback | null = null;
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafCallback = cb;
      return 1;
    });

    const HostHarness: React.FC = () => {
      const hostRef = React.useRef<HTMLDivElement | null>(null);
      return (
        <div ref={hostRef} data-testid="orb-host">
          <ZedOrb figure="radial-scope" size={72} state="connected" pointerTargetRef={hostRef} />
        </div>
      );
    };

    try {
      render(<HostHarness />);
      const host = screen.getByTestId('orb-host');
      vi.spyOn(host, 'getBoundingClientRect').mockReturnValue({
        left: 0,
        top: 0,
        width: 100,
        height: 100,
        right: 100,
        bottom: 100,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });

      fireEvent.pointerMove(host, { clientX: 90, clientY: 20 });
      fireEvent.pointerDown(host, { clientX: 90, clientY: 20 });

      expect(rafCallback).not.toBeNull();
      rafCallback!(performance.now() + 80);

      const calls = orbRendererSpies.render.mock.calls;
      const lastCall = calls[calls.length - 1]?.[0];
      expect(lastCall).toBeDefined();
      expect(lastCall?.mode).toBe(3);
      expect(lastCall?.hover).toBeGreaterThan(0);
      expect(lastCall?.tiltX).toBeGreaterThan(0);
      expect(lastCall?.ripple).toBeGreaterThan(0);
    } finally {
      rafSpy.mockRestore();
    }
  });
});
