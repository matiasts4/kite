import { afterEach, describe, expect, it, vi } from 'vitest';

const fsSpecifier = ['node', 'fs'].join(':');
const pathSpecifier = ['node', 'path'].join(':');
const fs = (await import(/* @vite-ignore */ fsSpecifier)) as {
  existsSync: (filePath: string) => boolean;
};
const path = (await import(/* @vite-ignore */ pathSpecifier)) as {
  resolve: (...segments: string[]) => string;
  join: (...segments: string[]) => string;
};
import { act, cleanup, render, waitFor } from '@testing-library/react';
import { resetAppLocaleForTests, setAppLocale } from '../../lib/i18n';
import rigManifestJson from '../../../public/assets/pack/rig/rig-manifest.json';
import {
  PACK_GAIT_CYCLE_SECONDS,
  PACK_RIG_MAX_FPS_CEILING,
  blendPackRigPoses,
  evaluatePackRigPose,
  renderPackRigFrame,
  resolvePackRigTargetFps,
  transformTorsoSocket,
  type PackBreedId,
  type PackRigBreedManifest,
  type PackRigImageMap,
  type PackRigManifest,
} from '../../lib/pack/packRigKinematics';
import { PackRigCanvas } from './PackRigCanvas';

const EXPECTED_BREEDS: PackBreedId[] = [
  'b1-prowl',
  'b2-alpha',
  'b3-tracker',
  'b4-arctic',
  'b5-hunter',
  'b6-sentinel',
];

const DISK_MANIFEST = rigManifestJson as unknown as PackRigManifest;
const DISK_RIG_PARTS = import.meta.glob('../../../public/assets/pack/rig/*/parts/*.png');
const PUBLIC_PACK_DIR = path.resolve('public', 'assets', 'pack');

function createFakeImageMap(breed: PackRigBreedManifest): PackRigImageMap {
  const files = [
    'torso.png',
    'body.png',
    'head.png',
    breed.tail.base,
    breed.tail.tip,
    breed.legs.frontNear.upper,
    breed.legs.frontNear.mid,
    breed.legs.frontNear.paw,
    breed.legs.frontFar.upper,
    breed.legs.frontFar.mid,
    breed.legs.frontFar.paw,
    breed.legs.hindNear.upper,
    breed.legs.hindNear.mid,
    breed.legs.hindNear.paw,
    breed.legs.hindFar.upper,
    breed.legs.hindFar.mid,
    breed.legs.hindFar.paw,
  ];
  return Object.fromEntries(files.map((f) => [f, { src: f } as unknown as HTMLImageElement]));
}

function createMockCanvasContext() {
  const drawnImages: unknown[] = [];
  const ctx = {
    imageSmoothingEnabled: false,
    imageSmoothingQuality: 'low',
    strokeStyle: '',
    lineWidth: 1,
    clearRect: vi.fn(),
    save: vi.fn(),
    restore: vi.fn(),
    translate: vi.fn(),
    rotate: vi.fn(),
    setTransform: vi.fn(),
    setLineDash: vi.fn(),
    beginPath: vi.fn(),
    moveTo: vi.fn(),
    lineTo: vi.fn(),
    stroke: vi.fn(),
    drawImage: vi.fn((img: unknown) => {
      drawnImages.push(img);
    }),
  };
  return { ctx: ctx as unknown as CanvasRenderingContext2D, drawnImages };
}

afterEach(() => {
  document.documentElement.removeAttribute('data-window-state');
  resetAppLocaleForTests();
  cleanup();
  vi.restoreAllMocks();
});

describe('packRigKinematics', () => {
  it('evaluates finite, wrap-invariant poses for idle, walk, and run', () => {
    expect(PACK_GAIT_CYCLE_SECONDS.walk).toBeGreaterThan(PACK_GAIT_CYCLE_SECONDS.run);

    for (const gait of ['idle', 'walk', 'run'] as const) {
      const p0 = evaluatePackRigPose(0, gait);
      const p1 = evaluatePackRigPose(1, gait);
      expect(p0.pitchDeg).toBeCloseTo(p1.pitchDeg, 6);
      expect(p0.tailBaseDeg).toBeCloseTo(p1.tailBaseDeg, 6);
      expect(p0.tailTipDeg).toBeCloseTo(p1.tailTipDeg, 6);
      expect(p0.headWorldDeg).toBeCloseTo(p1.headWorldDeg, 6);

      const neg = evaluatePackRigPose(-0.25, gait);
      const pos = evaluatePackRigPose(0.75, gait);
      expect(neg.frontNear.upperDeg).toBeCloseTo(pos.frontNear.upperDeg, 6);
      expect(neg.hindFar.midDeg).toBeCloseTo(pos.hindFar.midDeg, 6);
    }
  });

  it('maintains 4-beat symmetry in walk and gimbal head stabilization in run', () => {
    const walkStart = evaluatePackRigPose(0, 'walk');
    const walkHalf = evaluatePackRigPose(0.5, 'walk');
    expect(walkStart.frontNear.upperDeg).toBeCloseTo(walkHalf.frontFar.upperDeg, 5);
    expect(walkStart.hindFar.upperDeg).toBeCloseTo(walkHalf.hindNear.upperDeg, 5);

    let maxTorsoPitch = 0;
    let maxHeadPitch = 0;
    let maxTailTip = 0;
    for (let i = 0; i < 60; i++) {
      const pose = evaluatePackRigPose(i / 60, 'run');
      maxTorsoPitch = Math.max(maxTorsoPitch, Math.abs(pose.pitchDeg));
      maxHeadPitch = Math.max(maxHeadPitch, Math.abs(pose.headWorldDeg));
      maxTailTip = Math.max(maxTailTip, Math.abs(pose.tailTipDeg));
    }
    expect(maxTorsoPitch).toBeGreaterThan(4.5);
    expect(maxHeadPitch).toBeLessThan(0.7);
    expect(maxTailTip).toBeGreaterThan(12);
  });

  it('smoothly blends poses between gaits at alpha endpoints and midpoint', () => {
    const walk = evaluatePackRigPose(0.2, 'walk');
    const run = evaluatePackRigPose(0.2, 'run');

    const atZero = blendPackRigPoses(walk, run, 0);
    const atOne = blendPackRigPoses(walk, run, 1);
    const atMid = blendPackRigPoses(walk, run, 0.5);

    expect(atZero.pitchDeg).toBeCloseTo(walk.pitchDeg, 6);
    expect(atOne.pitchDeg).toBeCloseTo(run.pitchDeg, 6);
    expect(atMid.pitchDeg).toBeCloseTo((walk.pitchDeg + run.pitchDeg) / 2, 6);
    expect(atMid.frontNear.upperDeg).toBeCloseTo(
      (walk.frontNear.upperDeg + run.frontNear.upperDeg) / 2,
      6
    );
  });

  it('keeps tail and neck sockets strictly welded at constant radius under torso pitch', () => {
    const worldPivX = 140;
    const worldPivY = 120;
    const torsoW = 170;
    const torsoH = 88;

    const pivot = transformTorsoSocket(worldPivX, worldPivY, torsoW, torsoH, 12, 0.45, 0.5);
    expect(pivot.x).toBeCloseTo(worldPivX, 6);
    expect(pivot.y).toBeCloseTo(worldPivY, 6);

    const tailRest = transformTorsoSocket(worldPivX, worldPivY, torsoW, torsoH, 0, 0.115, 0.45);
    const restDist = Math.hypot(tailRest.x - worldPivX, tailRest.y - worldPivY);

    for (const pitch of [-8, -4.8, 4.8, 11]) {
      const rotated = transformTorsoSocket(worldPivX, worldPivY, torsoW, torsoH, pitch, 0.115, 0.45);
      const dist = Math.hypot(rotated.x - worldPivX, rotated.y - worldPivY);
      expect(dist).toBeCloseTo(restDist, 5);
    }
  });

  it('draws torso.png in unified mode and body.png + head.png in Option 3 separated-head mode', () => {
    const breed = DISK_MANIFEST.breeds[0];
    const images = createFakeImageMap(breed);
    const pose = evaluatePackRigPose(0.5, 'run');

    const unified = createMockCanvasContext();
    renderPackRigFrame(unified.ctx, breed, images, 256, pose, { separateHead: false });
    const unifiedSrcs = unified.drawnImages.map((img) => (img as { src: string }).src);
    expect(unifiedSrcs).toContain('torso.png');
    expect(unifiedSrcs).not.toContain('body.png');
    expect(unifiedSrcs).not.toContain('head.png');
    expect(unifiedSrcs).toContain('tail-base.png');
    expect(unifiedSrcs).toContain('tail-tip.png');
    expect(unifiedSrcs).toHaveLength(15); // 4 legs * 3 bones + 2 tail bones + 1 torso

    const separated = createMockCanvasContext();
    renderPackRigFrame(separated.ctx, breed, images, 256, pose, {
      separateHead: true,
      headExtraDeg: 6,
      showGroundGuide: true,
    });
    const sepSrcs = separated.drawnImages.map((img) => (img as { src: string }).src);
    expect(sepSrcs).not.toContain('torso.png');
    expect(sepSrcs).toContain('body.png');
    expect(sepSrcs).toContain('head.png');
    expect(sepSrcs).toHaveLength(16); // 4 legs * 3 bones + 2 tail bones + body + head
  });

  it('computes adaptive FPS budgets with a hard 60 FPS ceiling', () => {
    expect(PACK_RIG_MAX_FPS_CEILING).toBe(60);
    // Idle always runs at low-power 15 FPS regardless of canvas size
    expect(resolvePackRigTargetFps('idle', 64)).toBe(15);
    expect(resolvePackRigTargetFps('idle', 280)).toBe(15);
    // Compact walk (Swarm nodes <=128px) runs at 30 FPS; hero walk (>=160px) runs at 60 FPS
    expect(resolvePackRigTargetFps('walk', 64)).toBe(30);
    expect(resolvePackRigTargetFps('walk', 128)).toBe(30);
    expect(resolvePackRigTargetFps('walk', 160)).toBe(60);
    // Run gets full 60 FPS by default
    expect(resolvePackRigTargetFps('run', 96)).toBe(60);
    // Caller maxFps acts as a ceiling and never exceeds 60 FPS (blocks 120/144Hz waste)
    expect(resolvePackRigTargetFps('run', 280, 144)).toBe(60);
    expect(resolvePackRigTargetFps('run', 96, 30)).toBe(30);
    expect(resolvePackRigTargetFps('walk', 96, 20)).toBe(20);
    expect(resolvePackRigTargetFps('idle', 96, 30)).toBe(15);
  });
});

describe('Pack rig manifest & exported assets', () => {
  it('ships all 6 breeds, zero-CORS manifest JS, interactive 60 FPS lab, and every split PNG on disk', () => {
    expect(DISK_MANIFEST.version).toBe(1);
    expect(DISK_MANIFEST.breeds.map((b) => b.id)).toEqual(EXPECTED_BREEDS);

    expect(fs.existsSync(path.join(PUBLIC_PACK_DIR, 'rig/rig-manifest.js'))).toBe(true);
    expect(fs.existsSync(path.join(PUBLIC_PACK_DIR, 'rig-lab-60fps.html'))).toBe(true);

    for (const breed of DISK_MANIFEST.breeds) {
      const requiredFiles = [
        'torso.png',
        'body.png',
        'head.png',
        breed.tail.base,
        breed.tail.tip,
        breed.legs.frontNear.upper,
        breed.legs.frontNear.mid,
        breed.legs.frontNear.paw,
        breed.legs.frontFar.upper,
        breed.legs.frontFar.mid,
        breed.legs.frontFar.paw,
        breed.legs.hindNear.upper,
        breed.legs.hindNear.mid,
        breed.legs.hindNear.paw,
        breed.legs.hindFar.upper,
        breed.legs.hindFar.mid,
        breed.legs.hindFar.paw,
      ];
      for (const file of requiredFiles) {
        const key = `../../../public/assets/pack/rig/${breed.id}/parts/${file}`;
        expect(DISK_RIG_PARTS[key], `${breed.id}/${file}`).toBeDefined();
      }
    }
  });
});

describe('<PackRigCanvas />', () => {
  it('renders canvas metadata attributes and updates gait and separateHead props', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new Error('offline-test')))
    );

    const { getByTestId, rerender } = render(
      <PackRigCanvas breed="b2-alpha" gait="walk" separateHead={false} size={140} />
    );

    const canvas = getByTestId('pack-rig-canvas-b2-alpha');
    expect(canvas.tagName).toBe('CANVAS');
    expect(canvas.getAttribute('role')).toBe('img');
    expect(canvas.getAttribute('data-pack-breed')).toBe('b2-alpha');
    expect(canvas.getAttribute('data-pack-gait')).toBe('walk');
    expect(canvas.getAttribute('data-pack-head-separated')).toBe('false');

    await waitFor(() => {
      expect(canvas.getAttribute('data-pack-status')).toBe('error');
    });

    rerender(<PackRigCanvas breed="b2-alpha" gait="run" separateHead={true} size={140} />);
    expect(canvas.getAttribute('data-pack-gait')).toBe('run');
    expect(canvas.getAttribute('data-pack-head-separated')).toBe('true');
  });

  it('defaults to Option 3 separated head, exposes adaptive target FPS, and pauses when hidden or off-screen', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new Error('offline-test')))
    );

    let observerCallback: ((entries: Array<{ isIntersecting: boolean }>) => void) | null = null;
    class MockIntersectionObserver {
      constructor(cb: (entries: Array<{ isIntersecting: boolean }>) => void) {
        observerCallback = cb;
      }
      observe = vi.fn();
      disconnect = vi.fn();
    }
    vi.stubGlobal('IntersectionObserver', MockIntersectionObserver);

    const { getByTestId, rerender } = render(
      <PackRigCanvas breed="b1-prowl" gait="walk" size={96} />
    );

    const canvas = getByTestId('pack-rig-canvas-b1-prowl');
    expect(canvas.getAttribute('data-pack-head-separated')).toBe('true');
    expect(canvas.getAttribute('data-pack-target-fps')).toBe('30');
    expect(canvas.getAttribute('data-pack-active')).toBe('true');

    await waitFor(() => {
      expect(canvas.getAttribute('data-pack-status')).toBe('error');
    });

    // Switch to idle -> drops budget to 15 FPS and pauses continuous rAF loop
    rerender(<PackRigCanvas breed="b1-prowl" gait="idle" size={96} />);
    expect(canvas.getAttribute('data-pack-target-fps')).toBe('15');
    expect(canvas.getAttribute('data-pack-active')).toBe('false');

    // Switch to run with explicit maxFps=30 -> capped at 30 FPS
    rerender(<PackRigCanvas breed="b1-prowl" gait="run" maxFps={30} size={220} />);
    expect(canvas.getAttribute('data-pack-target-fps')).toBe('30');

    // Leaving viewport pauses loop automatically
    act(() => {
      observerCallback?.([{ isIntersecting: false }]);
    });
    expect(canvas.getAttribute('data-pack-active')).toBe('false');

    // Returning to viewport resumes loop
    act(() => {
      observerCallback?.([{ isIntersecting: true }]);
    });
    expect(canvas.getAttribute('data-pack-active')).toBe('true');

    // Document hidden pauses loop automatically
    const originalVisibility = Object.getOwnPropertyDescriptor(document, 'visibilityState');
    Object.defineProperty(document, 'visibilityState', {
      configurable: true,
      get: () => 'hidden',
    });
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(canvas.getAttribute('data-pack-active')).toBe('false');

    if (originalVisibility) {
      Object.defineProperty(document, 'visibilityState', originalVisibility);
    } else {
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => 'visible',
      });
    }
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(canvas.getAttribute('data-pack-active')).toBe('true');
  });

  it('pauses requestAnimationFrame loop when data-window-state="minimized" and resumes on restore', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          ...DISK_MANIFEST,
          breeds: [DISK_MANIFEST.breeds[0]],
        }),
      }))
    );

    class MockImage {
      decoding = 'async';
      naturalWidth = 64;
      naturalHeight = 64;
      width = 64;
      height = 64;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => {
          this.onload?.();
        });
      }
    }
    vi.stubGlobal('Image', MockImage);

    const { ctx } = createMockCanvasContext();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx);

    let nextRafId = 1;
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation(() => nextRafId++);
    const cancelRafSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});

    document.documentElement.setAttribute('data-window-state', 'minimized');
    const { getByTestId } = render(<PackRigCanvas breed="b1-prowl" gait="walk" size={96} />);
    const canvas = getByTestId('pack-rig-canvas-b1-prowl');

    await waitFor(() => {
      expect(canvas.getAttribute('data-pack-status')).toBe('ready');
    });
    expect(canvas.getAttribute('data-pack-active')).toBe('false');
    expect(rafSpy).not.toHaveBeenCalled();

    // Restoring window state resumes rAF scheduling
    act(() => {
      document.documentElement.removeAttribute('data-window-state');
    });
    await waitFor(() => {
      expect(canvas.getAttribute('data-pack-active')).toBe('true');
      expect(rafSpy).toHaveBeenCalledTimes(1);
    });

    // Minimizing again cancels active rAF and schedules 0 new frames
    rafSpy.mockClear();
    cancelRafSpy.mockClear();
    act(() => {
      document.documentElement.setAttribute('data-window-state', 'minimized');
    });
    await waitFor(() => {
      expect(canvas.getAttribute('data-pack-active')).toBe('false');
    });
    expect(cancelRafSpy).toHaveBeenCalledWith(1);
    expect(rafSpy).not.toHaveBeenCalled();
  });

  it('uses medium imageSmoothingQuality for small canvases (<=96px) and high for larger canvases', () => {
    const breed = DISK_MANIFEST.breeds[0];
    const images = createFakeImageMap(breed);
    const pose = evaluatePackRigPose(0.25, 'walk');

    const small = createMockCanvasContext();
    renderPackRigFrame(small.ctx, breed, images, 64, pose);
    expect(small.ctx.imageSmoothingQuality).toBe('medium');

    const large = createMockCanvasContext();
    renderPackRigFrame(large.ctx, breed, images, 128, pose);
    expect(large.ctx.imageSmoothingQuality).toBe('high');
  });

  it('draws one static pose with zero rAF for idle gait, and timer-paces low-FPS walk loops', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          ...DISK_MANIFEST,
          breeds: [DISK_MANIFEST.breeds[0]],
        }),
      }))
    );

    class MockImage {
      decoding = 'async';
      naturalWidth = 64;
      naturalHeight = 64;
      width = 64;
      height = 64;
      onload: (() => void) | null = null;
      onerror: (() => void) | null = null;
      set src(_value: string) {
        queueMicrotask(() => {
          this.onload?.();
        });
      }
    }
    vi.stubGlobal('Image', MockImage);

    const { ctx } = createMockCanvasContext();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx);

    let nextRafId = 1;
    const rafCallbacks = new Map<number, FrameRequestCallback>();
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      const id = nextRafId++;
      rafCallbacks.set(id, cb);
      return id;
    });
    const cancelRafSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation((id) => {
      rafCallbacks.delete(id);
    });

    const { getByTestId, rerender, unmount } = render(
      <PackRigCanvas breed="b1-prowl" gait="idle" size={96} />
    );
    const canvas = getByTestId('pack-rig-canvas-b1-prowl');

    await waitFor(() => {
      expect(canvas.getAttribute('data-pack-status')).toBe('ready');
    });

    expect(canvas.getAttribute('data-pack-active')).toBe('false');
    expect(rafSpy).not.toHaveBeenCalled();
    expect(ctx.clearRect).toHaveBeenCalledTimes(1);

    let nextTimerId = 100;
    const timerCallbacks = new Map<number, () => void>();
    const setTimeoutSpy = vi.spyOn(window, 'setTimeout').mockImplementation(((cb: TimerHandler) => {
      const id = nextTimerId++;
      if (typeof cb === 'function') timerCallbacks.set(id, cb as () => void);
      return id;
    }) as typeof window.setTimeout);
    const clearTimeoutSpy = vi.spyOn(window, 'clearTimeout').mockImplementation(((id?: number) => {
      if (typeof id === 'number') timerCallbacks.delete(id);
    }) as typeof window.clearTimeout);

    // Switch to walk at 96px (targetFps = 30 < 60): initial frame via rAF, subsequent via setTimeout -> rAF
    rerender(<PackRigCanvas breed="b1-prowl" gait="walk" size={96} />);
    expect(canvas.getAttribute('data-pack-active')).toBe('true');
    expect(rafSpy).toHaveBeenCalledTimes(1);

    const firstCb = rafCallbacks.get(1);
    rafCallbacks.delete(1);
    act(() => {
      firstCb?.(100);
    });

    expect(setTimeoutSpy).toHaveBeenCalledTimes(1);
    const scheduledDelay = setTimeoutSpy.mock.calls[0]?.[1];
    expect(typeof scheduledDelay).toBe('number');
    expect(scheduledDelay as number).toBeGreaterThan(0);

    unmount();
    expect(clearTimeoutSpy).toHaveBeenCalledWith(100);
    expect(cancelRafSpy).not.toHaveBeenCalled();
  });

  it('switches PackRigCanvas aria-label gait text live between en and es', async () => {
    resetAppLocaleForTests('en');
    const { ctx } = createMockCanvasContext();
    vi.spyOn(HTMLCanvasElement.prototype, 'getContext').mockReturnValue(ctx);
    vi.stubGlobal(
      'fetch',
      vi.fn(() => Promise.reject(new Error('offline-test')))
    );

    const { getByTestId } = render(<PackRigCanvas breed="b1-prowl" gait="run" size={96} />);
    const canvas = getByTestId('pack-rig-canvas-b1-prowl');
    await waitFor(() => {
      expect(canvas.getAttribute('data-pack-status')).not.toBe('loading');
    });
    expect(canvas.getAttribute('aria-label')).toMatch(/\(Run\)$/);

    act(() => {
      setAppLocale('es');
    });
    expect(canvas.getAttribute('aria-label')).toMatch(/\(Corriendo\)$/);

    act(() => {
      setAppLocale('en');
    });
    expect(canvas.getAttribute('aria-label')).toMatch(/\(Run\)$/);
  });
});
