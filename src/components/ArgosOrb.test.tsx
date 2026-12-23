import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, act, fireEvent } from '@testing-library/react';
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
import {
  BUILT_IN_CANINE_ARCHETYPE_META,
  clearInstalledCharacterPacksForTest,
  registerInstalledCharacterPackRuntime,
} from '../lib/pack/characterPackRegistry';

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

  it('renders default Studio 3D argos-emblem with zero live WebGL contexts while still honoring reduced motion', () => {
    document.documentElement.setAttribute('data-motion', 'reduce');
    const { container } = render(<ArgosOrb state="listening" size={72} level={0.3} />);
    expect(container.querySelector('canvas')).toBeNull();
    const emblem = container.querySelector('.argos-emblem');
    expect(emblem).not.toBeNull();
    expect(emblem).toHaveAttribute('data-pack-render', 'studio3d');
    expect(emblem).toHaveAttribute('data-pack-preset', 'studio3d');
    expect(emblem).toHaveAttribute('data-pack-engine', 'studio3d');
    expect(container.querySelector('[data-testid="studio3d-pack-actor-coordinator"]')).not.toBeNull();
    expect(mockRender).not.toHaveBeenCalled();
    expect(rafCallbacks.size).toBe(0);
  });

  it('honors PixelFX budget off, thumbnail static mode, and alternate presets in ArgosEmblemOrb', () => {
    act(() => {
      writeStoredPackPixelPreset('pack');
    });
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

    // Side Prowl preset renders baked 48x36 PixelFX quadruped strip cleanly inside ArgosEmblemOrb
    act(() => {
      writeStoredPixelFxBudget('balanced');
      writeStoredPackPixelPreset('prowl');
    });
    const prowlEmblem = container.querySelector('.argos-emblem');
    expect(prowlEmblem).toHaveAttribute('data-pack-preset', 'prowl');
    expect(prowlEmblem).toHaveAttribute('data-pack-engine', 'pixelfx-prowl');
    expect(container.querySelector('[data-testid="pixelfx-char-v2-coordinator"]')).toHaveAttribute(
      'data-char-preset',
      'prowl',
    );
    expect(container.querySelector('[data-testid="pixelfx-argos-speaking-front"]')).not.toBeNull();

    // Uninstalled alternate preset falls back cleanly to SVG while keeping PixelFX working
    act(() => {
      writeStoredPackPixelPreset('kittens');
    });
    expect(container.querySelector('.argos-emblem')).toHaveAttribute('data-pack-engine', 'preset-svg');
    expect(container.querySelector('[data-testid="pixelfx-argos-speaking-front"]')).not.toBeNull();

    // Installed Marketplace pack upgrades live to baked 48x48 strip inside ArgosEmblemOrb
    const makeStates = (arch: string) => ({
      working: `sprites/${arch}-working.png`,
      waiting: `sprites/${arch}-waiting.png`,
      needs_you: `sprites/${arch}-needs_you.png`,
      done: `sprites/${arch}-done.png`,
      issue: `sprites/${arch}-issue.png`,
      retired: `sprites/${arch}-retired.png`,
    });
    act(() => {
      registerInstalledCharacterPackRuntime(
        {
          id: 'anime-legends',
          name: 'Anime Legends',
          version: '1.0.0',
          description: 'Anime pack',
          author: 'Kite Studio',
          minKiteVersion: '0.1.128',
          category: 'anime',
          tags: ['anime'],
          frameWidth: 48,
          frameHeight: 48,
          frames: 8,
          fps: 8,
          archetypes: { ...BUILT_IN_CANINE_ARCHETYPE_META },
          swatches: ['#f59e0b'],
          diskSizeBytes: 102_000,
          sha256: 'c'.repeat(64),
          installedAtMs: 1_700_000_000_000,
        },
        {
          schemaVersion: 1,
          id: 'anime-legends',
          name: 'Anime Legends',
          version: '1.0.0',
          description: 'Anime pack',
          author: 'Kite Studio',
          minKiteVersion: '0.1.128',
          category: 'anime',
          tags: ['anime'],
          frameWidth: 48,
          frameHeight: 48,
          frames: 8,
          fps: 8,
          archetypes: { ...BUILT_IN_CANINE_ARCHETYPE_META },
          sprites: {
            coordinator: makeStates('coordinator'),
            alpha: makeStates('alpha'),
            tracker: makeStates('tracker'),
            hunter: makeStates('hunter'),
            sentinel: makeStates('sentinel'),
            arctic: makeStates('arctic'),
            watcher: makeStates('watcher'),
          },
          preview: { previewImage: 'preview.png', swatches: ['#f59e0b'] },
        },
      );
      writeStoredPackPixelPreset('anime-legends');
    });
    const emblem = container.querySelector('.argos-emblem');
    expect(emblem).toHaveAttribute('data-pack-preset', 'anime-legends');
    expect(emblem).toHaveAttribute('data-pack-engine', 'v2-sculpted');
    const charEl = container.querySelector('[data-testid="pixelfx-char-v2-coordinator"]');
    expect(charEl).toHaveAttribute('data-char-preset', 'anime-legends');
    expect(charEl?.querySelector('img')?.getAttribute('src')).toContain(
      'anime-legends/sprites/coordinator-working.png',
    );
    expect(container.querySelector('[data-testid="pixelfx-argos-speaking-front"]')).not.toBeNull();
    clearInstalledCharacterPacksForTest();
  });

  it('replaces generic Argos PixelFX with character-pack phase auras, harmonizes emblem tone, and forwards click castTrigger from interactive ArgosOrb', () => {
    const makeStates = (arch: string) => ({
      working: `sprites/${arch}-working.png`,
      waiting: `sprites/${arch}-waiting.png`,
      needs_you: `sprites/${arch}-needs_you.png`,
      done: `sprites/${arch}-done.png`,
      issue: `sprites/${arch}-issue.png`,
      retired: `sprites/${arch}-retired.png`,
      special: `sprites/${arch}-special.png`,
    });
    act(() => {
      registerInstalledCharacterPackRuntime(
        {
          id: 'z-warriors',
          name: 'Z Warriors',
          version: '2.0.0',
          description: 'Aura-enabled pack',
          author: 'Kite Studio',
          minKiteVersion: '0.1.135',
          category: 'anime',
          tags: ['anime'],
          frameWidth: 48,
          frameHeight: 48,
          frames: 8,
          fps: 8,
          archetypes: {
            ...BUILT_IN_CANINE_ARCHETYPE_META,
            coordinator: {
              label: 'Kakarot',
              subtitle: 'Golden Ki · Coordinator',
              power: { name: 'Kamehameha', accent: '#38bdf8' },
            },
          },
          swatches: ['#facc15', '#38bdf8'],
          diskSizeBytes: 140_000,
          sha256: 'e'.repeat(64),
          installedAtMs: 1_700_000_000_000,
        },
        {
          schemaVersion: 1,
          id: 'z-warriors',
          name: 'Z Warriors',
          version: '2.0.0',
          description: 'Aura-enabled pack',
          author: 'Kite Studio',
          minKiteVersion: '0.1.135',
          category: 'anime',
          tags: ['anime'],
          frameWidth: 48,
          frameHeight: 48,
          frames: 8,
          fps: 8,
          archetypes: {
            ...BUILT_IN_CANINE_ARCHETYPE_META,
            coordinator: {
              label: 'Kakarot',
              subtitle: 'Golden Ki · Coordinator',
              power: { name: 'Kamehameha', accent: '#38bdf8' },
            },
          },
          sprites: {
            coordinator: makeStates('coordinator'),
            alpha: makeStates('alpha'),
            tracker: makeStates('tracker'),
            hunter: makeStates('hunter'),
            sentinel: makeStates('sentinel'),
            arctic: makeStates('arctic'),
            watcher: makeStates('watcher'),
          },
          auras: {
            coordinator: {
              active: {
                back: 'auras/coord-active-back.png',
                front: 'auras/coord-active-front.png',
                accent: '#facc15',
              },
              surge: {
                back: 'auras/coord-surge-back.png',
                front: 'auras/coord-surge-front.png',
                accent: '#38bdf8',
              },
            },
          },
          preview: { previewImage: 'preview.png', swatches: ['#facc15'] },
        },
      );
      writeStoredPackPixelPreset('z-warriors');
    });

    const onClick = vi.fn();
    const { container, rerender } = render(
      <ArgosOrb state="listening" size={72} interactive onClick={onClick} />,
    );

    const emblem = container.querySelector('.argos-emblem') as HTMLElement | null;
    expect(emblem).not.toBeNull();
    expect(emblem).toHaveAttribute('data-pixelfx-aura-phase', 'active');
    expect(emblem).toHaveAttribute('data-pixelfx-aura-source', 'character-pack');
    expect(emblem?.style.getPropertyValue('--argos-emblem-tone')).toBe('#facc15');

    // Custom aura renders instead of generic Argos listening FX
    const backAura = container.querySelector('[data-testid="pixelfx-char-aura-active-back"]');
    const frontAura = container.querySelector('[data-testid="pixelfx-char-aura-active-front"]');
    expect(backAura).not.toBeNull();
    expect(frontAura).not.toBeNull();
    expect(backAura).toHaveAttribute('data-pixelfx-source', 'character-pack');
    expect(container.querySelector('[data-testid="pixelfx-argos-listening-back"]')).toBeNull();
    expect(container.querySelector('[data-testid="pixelfx-argos-listening-front"]')).toBeNull();

    // Thinking maps to surge aura and updates tone
    rerender(<ArgosOrb state="thinking" size={72} interactive onClick={onClick} />);
    expect(container.querySelector('[data-testid="pixelfx-char-aura-surge-back"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="pixelfx-argos-thinking-back"]')).toBeNull();
    expect(
      (container.querySelector('.argos-emblem') as HTMLElement | null)?.style.getPropertyValue(
        '--argos-emblem-tone',
      ),
    ).toBe('#38bdf8');

    // Clicking interactive ArgosOrb forwards castTrigger to ArgosEmblemOrb
    const orbButton = container.querySelector('[data-testid="zed-orb"]') as HTMLElement;
    fireEvent.click(orbButton);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(container.querySelector('.argos-emblem')).toHaveAttribute('data-casting-power', 'true');
    expect(container.querySelector('.argos-emblem')).toHaveAttribute('data-power-name', 'Kamehameha');

    clearInstalledCharacterPacksForTest();
  });
});
