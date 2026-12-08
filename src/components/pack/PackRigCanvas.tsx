import React, { useEffect, useRef, useState } from 'react';
import { useMessages } from '../../lib/i18n';
import { modsPrimaryMessages } from '../../lib/i18n/messages/modsPrimary';
import {
  PACK_GAIT_CYCLE_SECONDS,
  blendPackRigPoses,
  evaluatePackRigPose,
  renderPackRigFrame,
  resolvePackRigTargetFps,
  type PackBreedId,
  type PackRigBreedManifest,
  type PackRigGait,
  type PackRigImageMap,
  type PackRigManifest,
} from '../../lib/pack/packRigKinematics';

export interface PackRigCanvasProps {
  breed: PackBreedId;
  gait?: PackRigGait;
  separateHead?: boolean;
  headExtraDeg?: number;
  size?: number;
  speed?: number;
  maxFps?: number;
  paused?: boolean;
  showGroundGuide?: boolean;
  className?: string;
  ariaLabel?: string;
}

let cachedManifestPromise: Promise<PackRigManifest> | null = null;
const cachedBreedImages = new Map<PackBreedId, Promise<PackRigImageMap>>();

function loadPackManifest(): Promise<PackRigManifest> {
  if (!cachedManifestPromise) {
    cachedManifestPromise = fetch('/assets/pack/rig/rig-manifest.json')
      .then((res) => {
        if (!res.ok) throw new Error(`Failed to load Pack rig manifest (${res.status})`);
        return res.json() as Promise<PackRigManifest>;
      })
      .catch((err) => {
        cachedManifestPromise = null;
        throw err;
      });
  }
  return cachedManifestPromise;
}

function loadImage(src: string): Promise<HTMLImageElement> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.decoding = 'async';
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error(`Failed to load Pack rig part: ${src}`));
    img.src = src;
  });
}

function loadBreedImages(breed: PackRigBreedManifest): Promise<PackRigImageMap> {
  const existing = cachedBreedImages.get(breed.id);
  if (existing) return existing;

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

  const promise = Promise.all(
    files.map((file) => loadImage(`${breed.basePath}${file}`).then((img) => [file, img] as const))
  ).then((entries) => Object.fromEntries(entries) as PackRigImageMap);

  cachedBreedImages.set(breed.id, promise);
  return promise;
}

/**
 * Native 60 FPS HTML5 Canvas renderer for Kite's La Manada 2D articulated rigs.
 * Supports smooth live gait crossfading (idle <-> walk <-> run), welded 2-bone tails,
 * 3-bone foot-roll legs, and optional Option 3 separated gimbal-stabilized head.
 */
export const PackRigCanvas: React.FC<PackRigCanvasProps> = ({
  breed,
  gait = 'walk',
  separateHead = true,
  headExtraDeg = 0,
  size = 128,
  speed = 1,
  maxFps,
  paused = false,
  showGroundGuide = false,
  className = '',
  ariaLabel,
}) => {
  const { t } = useMessages(modsPrimaryMessages);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const [status, setStatus] = useState<'loading' | 'ready' | 'error'>('loading');
  const [loaded, setLoaded] = useState<{
    manifest: PackRigBreedManifest;
    images: PackRigImageMap;
  } | null>(null);
  const [isDocumentVisible, setIsDocumentVisible] = useState<boolean>(() =>
    typeof document === 'undefined' ? true : document.visibilityState !== 'hidden'
  );
  const [isWindowMinimized, setIsWindowMinimized] = useState<boolean>(() =>
    typeof document === 'undefined'
      ? false
      : document.documentElement?.getAttribute('data-window-state') === 'minimized'
  );
  const [isInViewport, setIsInViewport] = useState<boolean>(true);

  const prefersReduced =
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;

  const targetFps = resolvePackRigTargetFps(gait, size, maxFps);
  const isLoopActive =
    gait !== 'idle' &&
    !paused &&
    !prefersReduced &&
    isDocumentVisible &&
    !isWindowMinimized &&
    isInViewport;

  const animRef = useRef<{
    phase: number;
    prevGait: PackRigGait;
    curGait: PackRigGait;
    blend: number;
    lastDrawTs: number | null;
  }>({
    phase: 0,
    prevGait: gait,
    curGait: gait,
    blend: 1,
    lastDrawTs: null,
  });

  useEffect(() => {
    if (typeof document === 'undefined') return;
    const handleVisibilityChange = () => {
      setIsDocumentVisible(document.visibilityState !== 'hidden');
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
    };
  }, []);

  useEffect(() => {
    if (typeof document === 'undefined' || !document.documentElement) return;
    const root = document.documentElement;
    const syncWindowState = () => {
      setIsWindowMinimized(root.getAttribute('data-window-state') === 'minimized');
    };
    syncWindowState();
    if (typeof MutationObserver !== 'function') return;
    const observer = new MutationObserver(syncWindowState);
    observer.observe(root, {
      attributes: true,
      attributeFilter: ['data-window-state'],
    });
    return () => {
      observer.disconnect();
    };
  }, []);

  useEffect(() => {
    const el = canvasRef.current;
    if (!el || typeof IntersectionObserver !== 'function') return;
    const observer = new IntersectionObserver(
      (entries) => {
        const entry = entries[0];
        if (entry) {
          setIsInViewport(entry.isIntersecting);
        }
      },
      { threshold: 0.01 }
    );
    observer.observe(el);
    return () => {
      observer.disconnect();
    };
  }, []);

  useEffect(() => {
    let active = true;
    setStatus('loading');
    loadPackManifest()
      .then((manifest) => {
        const breedSpec = manifest.breeds.find((b) => b.id === breed) ?? manifest.breeds[0];
        if (!breedSpec) {
          if (active) setStatus('error');
          return;
        }
        return loadBreedImages(breedSpec).then((images) => {
          if (active) {
            setLoaded({ manifest: breedSpec, images });
            setStatus('ready');
          }
        });
      })
      .catch(() => {
        if (active) setStatus('error');
      });
    return () => {
      active = false;
    };
  }, [breed]);

  useEffect(() => {
    if (animRef.current.curGait !== gait) {
      animRef.current.prevGait = animRef.current.curGait;
      animRef.current.curGait = gait;
      animRef.current.blend = 0;
    }
  }, [gait]);

  useEffect(() => {
    if (!loaded || !canvasRef.current) return;
    const canvas = canvasRef.current;
    const ctx = canvas.getContext('2d');
    if (!ctx) return;

    const dpr = Math.max(1, Math.min(2, window.devicePixelRatio || 1));
    canvas.width = Math.round(size * dpr);
    canvas.height = Math.round(size * dpr);

    const minFrameIntervalMs = 1000 / targetFps;
    let rafId = 0;
    let timerId = 0;
    let disposed = false;

    const scheduleNextFrame = (delayMs: number) => {
      if (disposed || !isLoopActive) return;
      if (targetFps < 60 && delayMs > 0) {
        timerId = window.setTimeout(() => {
          timerId = 0;
          if (disposed) return;
          rafId = window.requestAnimationFrame(renderFrame);
        }, delayMs);
      } else {
        rafId = window.requestAnimationFrame(renderFrame);
      }
    };

    const drawCurrentPose = () => {
      const state = animRef.current;
      const targetPose = evaluatePackRigPose(state.phase, state.curGait);
      const pose =
        state.blend < 1
          ? blendPackRigPoses(
              evaluatePackRigPose(state.phase, state.prevGait),
              targetPose,
              state.blend
            )
          : targetPose;

      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      renderPackRigFrame(ctx, loaded.manifest, loaded.images, size, pose, {
        separateHead,
        headExtraDeg,
        showGroundGuide,
      });
      ctx.restore();
    };

    const renderFrame = (ts: number) => {
      rafId = 0;
      if (disposed) return;
      const state = animRef.current;
      if (state.lastDrawTs !== null && ts - state.lastDrawTs < minFrameIntervalMs - 0.5) {
        if (isLoopActive) {
          const remainingMs = Math.max(1, Math.round(minFrameIntervalMs - (ts - state.lastDrawTs)));
          scheduleNextFrame(remainingMs);
        }
        return;
      }

      const dt =
        state.lastDrawTs === null
          ? 0
          : Math.min(0.05, Math.max(0, (ts - state.lastDrawTs) / 1000));
      state.lastDrawTs = ts;

      if (isLoopActive && dt > 0) {
        const cycleSec = PACK_GAIT_CYCLE_SECONDS[state.curGait] / Math.max(0.2, speed);
        state.phase = (state.phase + dt / cycleSec) % 1;
        if (state.blend < 1) {
          state.blend = Math.min(1, state.blend + dt / 0.22);
        }
      }

      drawCurrentPose();

      if (isLoopActive) {
        const delayMs = targetFps < 60 ? Math.max(1, Math.round(minFrameIntervalMs - 4)) : 0;
        scheduleNextFrame(delayMs);
      }
    };

    animRef.current.lastDrawTs = null;
    if (isLoopActive) {
      scheduleNextFrame(0);
    } else {
      drawCurrentPose();
    }

    return () => {
      disposed = true;
      if (timerId) window.clearTimeout(timerId);
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [loaded, gait, size, speed, targetFps, isLoopActive, separateHead, headExtraDeg, showGroundGuide]);

  const gaitLabel =
    gait === 'idle'
      ? t('packRigGaitIdle')
      : gait === 'run'
        ? t('packRigGaitRun')
        : t('packRigGaitWalk');

  return (
    <canvas
      aria-label={ariaLabel ?? t('packRigCanvasAria', { label: loaded?.manifest.label ?? breed, gait: gaitLabel })}
      className={className}
      data-pack-active={isLoopActive ? 'true' : 'false'}
      data-pack-breed={breed}
      data-pack-gait={gait}
      data-pack-head-separated={separateHead ? 'true' : 'false'}
      data-pack-status={status}
      data-pack-target-fps={String(targetFps)}
      data-testid={`pack-rig-canvas-${breed}`}
      ref={canvasRef}
      role="img"
      style={{ width: size, height: size, display: 'block' }}
    />
  );
};
