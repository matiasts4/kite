import type * as THREE_NS from 'three';
import type { AvatarMood, AvatarState } from '../types';
import { disposeCachedStudioEnvMap } from './studioMaterials';
import {
  assembleBotRig,
  configureStudioRenderer,
  createStudioCamera,
  createStudioLighting,
  loadThreeModule,
  type AssembledBotRig,
  type ThreeModule,
} from './studio3dSceneBuilder';
import {
  recordStudio3DContextCreated,
  recordStudio3DContextDisposed,
  recordStudio3DFrameTiming,
  recordStudio3DPauseChange,
  resetStudio3DFrameCadence,
  setStudio3DWebGLAvailable,
} from './studio3dTelemetry';
import {
  resolveFeatureInkColor,
  serializeStudioBot3DConfig,
  type StudioBot3DConfig,
  type StudioBotEmotion,
} from './types';

let cachedWebGLSupport: boolean | null = null;

/** Intentional 60 FPS ceiling to keep GPU wattage & thermals low on 120Hz/144Hz/240Hz monitors. */
export const STUDIO3D_TARGET_FPS = 60;
const STUDIO3D_FRAME_BUDGET_MS = 1000 / STUDIO3D_TARGET_FPS;
const STUDIO3D_PACER_JITTER_MS = 2.6;

export function isWebGLSupported(): boolean {
  if (cachedWebGLSupport !== null) return cachedWebGLSupport;
  if (
    typeof document === 'undefined' ||
    typeof window === 'undefined' ||
    (typeof navigator !== 'undefined' && /jsdom/i.test(navigator.userAgent))
  ) {
    cachedWebGLSupport = false;
    setStudio3DWebGLAvailable(false);
    return false;
  }
  try {
    const canvas = document.createElement('canvas');
    const gl =
      canvas.getContext('webgl2', { failIfMajorPerformanceCaveat: false }) ||
      canvas.getContext('webgl', { failIfMajorPerformanceCaveat: false });
    const supported = Boolean(gl);
    if (gl && 'getExtension' in gl) {
      const lose = gl.getExtension('WEBGL_lose_context');
      lose?.loseContext();
    }
    cachedWebGLSupport = supported;
    setStudio3DWebGLAvailable(supported);
    return supported;
  } catch {
    cachedWebGLSupport = false;
    setStudio3DWebGLAvailable(false);
    return false;
  }
}

export function resetWebGLSupportCacheForTests(): void {
  cachedWebGLSupport = null;
}

export function resolveEffectiveEmotion(
  emotion: StudioBotEmotion | undefined,
  state: AvatarState,
  mood: AvatarMood
): StudioBotEmotion {
  if (emotion && emotion !== 'neutral') return emotion;
  if (state === 'error') return 'error';
  if (state === 'needsYou') return 'alert';
  if (state === 'running') return 'working';
  if (mood === 'greeting' || mood === 'excited') return 'happy';
  if (mood === 'curious') return 'curious';
  return emotion ?? 'neutral';
}

function isWindowMinimizedOrReducedMotion(): {
  minimized: boolean;
  reducedMotion: boolean;
} {
  if (typeof document === 'undefined' || typeof window === 'undefined') {
    return { minimized: false, reducedMotion: true };
  }
  const root = document.documentElement;
  const minimized =
    document.hidden || root.getAttribute('data-window-state') === 'minimized';
  const reducedAttr = root.getAttribute('data-motion') === 'reduce';
  const reducedMedia =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  return { minimized, reducedMotion: reducedAttr || reducedMedia };
}

interface SpringState {
  value: number;
  velocity: number;
}

function stepSpring(
  spring: SpringState,
  target: number,
  stiffness: number,
  damping: number,
  dt: number
): number {
  const force = (target - spring.value) * stiffness;
  const accel = force - spring.velocity * damping;
  spring.velocity += accel * dt;
  spring.value += spring.velocity * dt;
  return spring.value;
}

function clamp(v: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, v));
}

export interface LiveStudio3DOptions {
  canvas: HTMLCanvasElement;
  config: StudioBot3DConfig;
  size: number;
  state: AvatarState;
  mood: AvatarMood;
  emotion?: StudioBotEmotion;
  allowOrbit: boolean;
  onReady?: () => void;
  onUnavailable?: () => void;
}

export interface LiveStudio3DController {
  update: (next: {
    config: StudioBot3DConfig;
    size: number;
    state: AvatarState;
    mood: AvatarMood;
    emotion?: StudioBotEmotion;
    allowOrbit: boolean;
  }) => void;
  poke: () => void;
  setPointerOrbit: (deltaX: number, deltaY: number) => void;
  endPointerOrbit: () => void;
  setCursorGaze: (nx: number, ny: number) => void;
  clearCursorGaze: () => void;
  dispose: () => void;
}

export function mountLiveStudio3D(options: LiveStudio3DOptions): LiveStudio3DController {
  let disposed = false;
  let THREE: ThreeModule | null = null;
  let renderer: THREE_NS.WebGLRenderer | null = null;
  let scene: THREE_NS.Scene | null = null;
  let camera: THREE_NS.PerspectiveCamera | null = null;
  let rig: AssembledBotRig | null = null;

  let currentConfig = options.config;
  let currentSize = options.size;
  let currentState = options.state;
  let currentMood = options.mood;
  let currentEmotion = options.emotion;
  let currentConfigKey = '';
  let currentStructureKey = '';
  let currentResolvedInk = resolveFeatureInkColor(options.config.color, options.config.featureInk);
  let currentResolvedEmotion: StudioBotEmotion = resolveEffectiveEmotion(
    options.emotion,
    options.state,
    options.mood
  );

  let rafId: number | null = null;
  let isVisibleInViewport = true;
  let reportedPaused = false;
  let isDragging = false;
  let orbitHoldTimer = 0;

  // Damped spring states for silky turntable orbit, poke bounce, accessory lag, fur/jelly inertia & gaze
  const yawSpring: SpringState = { value: 0.22, velocity: 0 };
  const pitchSpring: SpringState = { value: 0.04, velocity: 0 };
  let dragTargetYaw = 0.22;
  let dragTargetPitch = 0.04;

  const hopSpring: SpringState = { value: 0, velocity: 0 };
  const squishSpring: SpringState = { value: 0, velocity: 0 };
  const accLagY: SpringState = { value: 0, velocity: 0 };
  const accLagZ: SpringState = { value: 0, velocity: 0 };
  const jellySpring: SpringState = { value: 0, velocity: 0 };

  const gazeXSpring: SpringState = { value: 0, velocity: 0 };
  const gazeYSpring: SpringState = { value: 0, velocity: 0 };
  let cursorGazeActive = false;
  let cursorTargetX = 0;
  let cursorTargetY = 0;

  let saccadeTimer = 2.1 + Math.random() * 2.4;
  let saccadeX = 0;
  let saccadeY = 0;
  let blinkTimer = 2.6 + Math.random() * 2.4;
  let blinkPhase = 0;
  let doubleBlinkQueued = false;
  let elapsed = Math.random() * 10;
  let lastTickMs = 0;
  let nextFrameDueMs = 0;
  let skipNextRafDelta = true;

  let intersectionObserver: IntersectionObserver | null = null;
  let attrObserver: MutationObserver | null = null;
  let mediaQuery: MediaQueryList | null = null;

  const syncRendererSize = () => {
    if (!renderer || !camera) return;
    // Balanced supersample floor (1.5x..2.0x) keeps silhouettes crisp with MSAA while avoiding excess fill-rate cost
    const dpr = Math.min(Math.max(window.devicePixelRatio || 1, 1.5), 2.0);
    renderer.setPixelRatio(dpr);
    renderer.setSize(currentSize, currentSize, false);
    options.canvas.style.imageRendering = '';
    camera.aspect = 1;
    camera.updateProjectionMatrix();
  };

  const rebuildRigIfNeeded = () => {
    if (!THREE || !renderer || !scene) return;
    const nextEmotion = resolveEffectiveEmotion(currentEmotion, currentState, currentMood);
    const nextKey = `${serializeStudioBot3DConfig(currentConfig)}::${nextEmotion}`;
    if (nextKey === currentConfigKey && rig) return;

    const nextStructureKey = `${serializeStudioBot3DConfig({ ...currentConfig, color: '#000000' })}::${nextEmotion}`;
    const nextInk = resolveFeatureInkColor(currentConfig.color, currentConfig.featureInk);

    // Fast 0.05ms in-place color update while dragging color wheel (skips geometry teardown & GC churn)
    if (
      rig &&
      nextStructureKey === currentStructureKey &&
      nextInk === currentResolvedInk &&
      currentConfig.material !== 'pixel'
    ) {
      currentConfigKey = nextKey;
      rig.setColor(currentConfig.color);
      return;
    }

    const materialChanged =
      rig !== null &&
      currentStructureKey !== '' &&
      nextStructureKey !== currentStructureKey;

    if (rig) {
      scene.remove(rig.root);
      rig.dispose();
      rig = null;
    }

    currentConfigKey = nextKey;
    currentStructureKey = nextStructureKey;
    currentResolvedInk = nextInk;
    currentResolvedEmotion = nextEmotion;
    rig = assembleBotRig(THREE, renderer, currentConfig, nextEmotion);
    scene.add(rig.root);
    if (materialChanged) {
      resetStudio3DFrameCadence();
      skipNextRafDelta = true;
    }
    // Subtle micro-pop when material or accessory changes so edits feel tactile
    squishSpring.velocity += 1.65;
    syncRendererSize();
  };

  const renderSingleFrame = (dtSec: number, rafDeltaMs?: number) => {
    if (!renderer || !scene || !camera || !rig) return;
    const startMs = performance.now();
    elapsed += dtSec;

    const cadenceSpeed =
      currentConfig.personality === 'energetic'
        ? 1.38
        : currentConfig.personality === 'playful'
          ? 1.18
          : currentConfig.personality === 'calm'
            ? 0.72
            : currentConfig.personality === 'focused'
              ? 0.9
              : 1.0;

    // Micro eye saccades when idle without active pointer focus
    saccadeTimer -= dtSec;
    if (saccadeTimer <= 0) {
      saccadeTimer = 1.9 + Math.random() * 2.8;
      if (Math.random() < 0.65) {
        saccadeX = (Math.random() - 0.5) * 0.55;
        saccadeY = (Math.random() - 0.5) * 0.35;
      } else {
        saccadeX = 0;
        saccadeY = 0;
      }
    }

    const desiredGazeX = cursorGazeActive ? cursorTargetX : saccadeX;
    const desiredGazeY = cursorGazeActive ? cursorTargetY : saccadeY;
    const gx = stepSpring(gazeXSpring, desiredGazeX, 58, 12, dtSec);
    const gy = stepSpring(gazeYSpring, desiredGazeY, 58, 12, dtSec);

    // Orbit rotation spring: smooth inertia when spun, holds briefly, then eases home
    if (isDragging) {
      stepSpring(yawSpring, dragTargetYaw, 210, 22, dtSec);
      stepSpring(pitchSpring, dragTargetPitch, 210, 22, dtSec);
    } else if (orbitHoldTimer > 0) {
      orbitHoldTimer = Math.max(0, orbitHoldTimer - dtSec);
      // Free-spin momentum glide with gentle fluid drag
      yawSpring.value += yawSpring.velocity * dtSec;
      yawSpring.velocity *= Math.exp(-3.4 * dtSec);
      pitchSpring.value += pitchSpring.velocity * dtSec;
      pitchSpring.velocity *= Math.exp(-4.5 * dtSec);
      pitchSpring.value = clamp(pitchSpring.value, -0.58, 0.58);
      dragTargetYaw = yawSpring.value;
      dragTargetPitch = pitchSpring.value;
    } else {
      const restYawBase =
        currentResolvedEmotion === 'curious'
          ? 0.28
          : Math.sin(elapsed * 0.62 * cadenceSpeed) * 0.11;
      const restPitchBase = currentResolvedEmotion === 'working' ? 0.07 : 0.03;
      const headGazeYaw = gx * 0.24;
      const headGazePitch = -gy * 0.13;
      // Keep yaw wrap nearest to rest angle so 360-degree spins settle cleanly without unwinding 5 turns
      const twoPi = Math.PI * 2;
      const wrappedYaw = ((yawSpring.value + Math.PI) % twoPi + twoPi) % twoPi - Math.PI;
      yawSpring.value = wrappedYaw;
      stepSpring(yawSpring, restYawBase + headGazeYaw, 22, 8.2, dtSec);
      stepSpring(pitchSpring, restPitchBase + headGazePitch, 26, 9.0, dtSec);
    }

    // Physical hop + squash-and-stretch springs
    const hopVal = stepSpring(hopSpring, 0, 125, 11.5, dtSec);
    const squishVal = stepSpring(squishSpring, 0, 180, 11.2, dtSec);

    // Breathing + emotion choreography
    const breatheFreq = currentResolvedEmotion === 'working' ? 3.1 : 1.75 * cadenceSpeed;
    const breatheAmp = currentResolvedEmotion === 'working' ? 0.042 : 0.028;
    let bobY = Math.sin(elapsed * breatheFreq) * breatheAmp + Math.max(-0.04, hopVal);
    let rollZ = Math.sin(elapsed * 0.9 * cadenceSpeed) * 0.022 - gx * 0.045;

    let scaleY = 1 + clamp(squishVal * 0.08, -0.18, 0.22);
    let jellyWobble = 0;
    if (currentConfig.material === 'jelly') {
      const jellyImpulse =
        clamp(Math.abs(yawSpring.velocity) * 0.02, 0, 0.14) +
        Math.sin(elapsed * 3.0 * cadenceSpeed) * 0.03;
      jellyWobble = stepSpring(jellySpring, jellyImpulse, 92, 5.2, dtSec);
      scaleY -= jellyWobble * 0.45;
    }

    if (currentResolvedEmotion === 'alert') {
      rollZ += Math.sin(elapsed * 5.0) * 0.075;
      bobY += Math.abs(Math.sin(elapsed * 5.0)) * 0.038;
    } else if (currentResolvedEmotion === 'error') {
      rollZ += Math.sin(elapsed * 14.0) * 0.042;
    } else if (currentResolvedEmotion === 'curious') {
      rollZ -= 0.095;
    } else if (currentResolvedEmotion === 'happy') {
      bobY += Math.abs(Math.sin(elapsed * 4.0)) * 0.055;
    }

    // Volume-preserving squash & stretch
    const invSqrtScaleY = 1 / Math.sqrt(Math.max(0.75, scaleY));
    const scaleX = invSqrtScaleY;
    const scaleZ = invSqrtScaleY;

    // Subtle tactile micro-settle on accessories without ever breaking socket alignment or clipping
    const targetAccY = clamp(-hopSpring.velocity * 0.004, -0.01, 0.012);
    const targetAccZ = clamp(-yawSpring.velocity * 0.004, -0.014, 0.014);
    const aY = stepSpring(accLagY, targetAccY, 200, 18, dtSec);
    const aZ = stepSpring(accLagZ, targetAccZ, 190, 18, dtSec);
    rig.accessoriesGroup.position.y = aY;
    rig.accessoriesGroup.rotation.z = aZ;

    // Live plush fur physics inertia (hairs sway smoothly as you drag or bounce the bot!)
    if (rig.furRig) {
      const bendX = clamp(-yawSpring.velocity * 0.028, -0.085, 0.085);
      const bendY = clamp(-hopSpring.velocity * 0.025, -0.075, 0.075);
      const bendZ = clamp(pitchSpring.velocity * 0.02, -0.05, 0.05);
      rig.furRig.setBend(bendX, bendY, bendZ);
    }

    // Live jelly suspended bubbles float softly with buoyant drift + jiggle physics
    if (rig.jellyRig) {
      rig.jellyRig.update(elapsed, jellyWobble);
    }

    // Natural eye gaze tracking & realistic blink cadence (including occasional double-blinks)
    const eyeShiftX = clamp(gx * 0.032, -0.038, 0.038);
    const eyeShiftY = clamp(gy * 0.024, -0.028, 0.028);
    for (const target of rig.gazeTargets) {
      target.position.x = eyeShiftX;
      target.position.y = eyeShiftY;
    }

    if (currentResolvedEmotion !== 'happy' && currentResolvedEmotion !== 'error') {
      blinkTimer -= dtSec;
      if (blinkTimer <= 0) {
        blinkPhase = 1;
        if (doubleBlinkQueued) {
          doubleBlinkQueued = false;
          blinkTimer = 2.8 + Math.random() * 3.0;
        } else if (Math.random() < 0.22) {
          doubleBlinkQueued = true;
          blinkTimer = 0.22;
        } else {
          blinkTimer = 2.6 + Math.random() * 3.2;
        }
      }
      if (blinkPhase > 0) {
        blinkPhase = Math.max(0, blinkPhase - dtSec * 8.2);
        const closed = 1 - Math.sin(blinkPhase * Math.PI) * 0.9;
        rig.eyesGroup.scale.y = Math.max(0.1, closed);
      } else {
        rig.eyesGroup.scale.y = 1;
      }
    } else {
      rig.eyesGroup.scale.y = 1;
    }

    rig.bodyGroup.position.y = bobY;
    rig.bodyGroup.rotation.set(pitchSpring.value, yawSpring.value, rollZ);
    rig.bodyGroup.scale.set(scaleX, scaleY, scaleZ);

    // Dynamic ground contact shadow shrinks and softens as the bot floats/hops
    const shadowScale = clamp(1.0 - bobY * 0.45, 0.72, 1.08);
    rig.contactShadow.scale.set(shadowScale * scaleX, shadowScale * scaleZ, 1);
    const shadowMat = rig.contactShadow.material as THREE_NS.MeshBasicMaterial;
    shadowMat.opacity = clamp(0.74 - bobY * 0.55, 0.34, 0.8);

    renderer.render(scene, camera);
    recordStudio3DFrameTiming(performance.now() - startMs, rafDeltaMs);
  };

  const setPausedTelemetry = (paused: boolean) => {
    if (reportedPaused === paused) return;
    reportedPaused = paused;
    recordStudio3DPauseChange(paused);
  };

  const stopLoop = () => {
    if (rafId !== null) {
      window.cancelAnimationFrame(rafId);
      rafId = null;
    }
  };

  const evaluatePlayback = (renderOnceIfStatic = false) => {
    if (disposed || !renderer) return;
    const { minimized, reducedMotion } = isWindowMinimizedOrReducedMotion();
    const shouldPause = minimized || !isVisibleInViewport || reducedMotion;

    if (shouldPause) {
      stopLoop();
      setPausedTelemetry(true);
      if (renderOnceIfStatic && !minimized && isVisibleInViewport) {
        renderSingleFrame(0);
      }
      return;
    }

    setPausedTelemetry(false);
    if (rafId === null) {
      const startNow = performance.now();
      lastTickMs = startNow;
      nextFrameDueMs = startNow;
      skipNextRafDelta = true;
      resetStudio3DFrameCadence();
      const tick = (now: number) => {
        if (disposed) return;
        // Phase-accumulating 60 FPS pacer: locks to ~60 FPS on 60Hz, 120Hz, 144Hz, and 240Hz displays
        if (!skipNextRafDelta && now + STUDIO3D_PACER_JITTER_MS < nextFrameDueMs) {
          rafId = window.requestAnimationFrame(tick);
          return;
        }
        const rawDeltaMs = now - lastTickMs;
        lastTickMs = now;
        nextFrameDueMs =
          now - nextFrameDueMs > STUDIO3D_FRAME_BUDGET_MS * 2
            ? now + STUDIO3D_FRAME_BUDGET_MS
            : nextFrameDueMs + STUDIO3D_FRAME_BUDGET_MS;
        const dt = Math.min(0.045, Math.max(0.001, rawDeltaMs / 1000));
        const measuredRafDelta = skipNextRafDelta ? undefined : rawDeltaMs;
        skipNextRafDelta = false;
        renderSingleFrame(dt, measuredRafDelta);
        rafId = window.requestAnimationFrame(tick);
      };
      rafId = window.requestAnimationFrame(tick);
    }
  };

  const onVisibilityOrMotionChange = () => evaluatePlayback(true);

  if (!isWebGLSupported()) {
    options.onUnavailable?.();
    return {
      update: () => {},
      poke: () => {},
      setPointerOrbit: () => {},
      endPointerOrbit: () => {},
      setCursorGaze: () => {},
      clearCursorGaze: () => {},
      dispose: () => {
        disposed = true;
      },
    };
  }

  void loadThreeModule()
    .then((mod) => {
      if (disposed) return;
      THREE = mod;
      try {
        renderer = new THREE.WebGLRenderer({
          canvas: options.canvas,
          alpha: true,
          antialias: true,
          powerPreference: 'default',
          preserveDrawingBuffer: false,
        });
      } catch {
        setStudio3DWebGLAvailable(false);
        options.onUnavailable?.();
        return;
      }

      configureStudioRenderer(THREE, renderer);
      recordStudio3DContextCreated('live');

      scene = new THREE.Scene();
      camera = createStudioCamera(THREE, 1);
      createStudioLighting(THREE, scene);

      rebuildRigIfNeeded();

      if (typeof IntersectionObserver !== 'undefined') {
        intersectionObserver = new IntersectionObserver(
          (entries) => {
            isVisibleInViewport = entries.some((e) => e.isIntersecting);
            evaluatePlayback(false);
          },
          { threshold: 0.05 }
        );
        intersectionObserver.observe(options.canvas);
      }

      document.addEventListener('visibilitychange', onVisibilityOrMotionChange);
      if (typeof MutationObserver !== 'undefined') {
        attrObserver = new MutationObserver(onVisibilityOrMotionChange);
        attrObserver.observe(document.documentElement, {
          attributes: true,
          attributeFilter: ['data-window-state', 'data-motion'],
        });
      }
      if (typeof window.matchMedia === 'function') {
        mediaQuery = window.matchMedia('(prefers-reduced-motion: reduce)');
        mediaQuery.addEventListener?.('change', onVisibilityOrMotionChange);
      }

      renderSingleFrame(0);
      options.onReady?.();
      evaluatePlayback(false);
    })
    .catch(() => {
      if (!disposed) {
        options.onUnavailable?.();
      }
    });

  return {
    update: (next) => {
      if (disposed) return;
      const sizeChanged = next.size !== currentSize;
      currentConfig = next.config;
      currentSize = next.size;
      currentState = next.state;
      currentMood = next.mood;
      currentEmotion = next.emotion;
      rebuildRigIfNeeded();
      if (sizeChanged) {
        syncRendererSize();
      }
      if (reportedPaused) {
        renderSingleFrame(0);
      }
    },
    poke: () => {
      hopSpring.velocity = Math.max(hopSpring.velocity, 2.35);
      squishSpring.velocity += 4.2;
      if (currentConfig.material === 'jelly') {
        jellySpring.velocity += 3.2;
      }
      if (reportedPaused) {
        renderSingleFrame(0.016);
      }
    },
    setPointerOrbit: (deltaX: number, deltaY: number) => {
      isDragging = true;
      orbitHoldTimer = 2.0;
      dragTargetYaw += deltaX * 0.0125;
      dragTargetPitch = clamp(dragTargetPitch + deltaY * 0.01, -0.58, 0.58);
      yawSpring.velocity = clamp(deltaX * 0.24, -14, 14);
      pitchSpring.velocity = clamp(deltaY * 0.16, -8, 8);
      if (reportedPaused) {
        yawSpring.value = dragTargetYaw;
        pitchSpring.value = dragTargetPitch;
        renderSingleFrame(0);
      }
    },
    endPointerOrbit: () => {
      isDragging = false;
      orbitHoldTimer = 1.65;
    },
    setCursorGaze: (nx: number, ny: number) => {
      cursorGazeActive = true;
      cursorTargetX = clamp(nx, -1, 1);
      cursorTargetY = clamp(ny, -1, 1);
    },
    clearCursorGaze: () => {
      cursorGazeActive = false;
      cursorTargetX = 0;
      cursorTargetY = 0;
    },
    dispose: () => {
      if (disposed) return;
      disposed = true;
      stopLoop();
      if (reportedPaused) {
        setPausedTelemetry(false);
      }
      intersectionObserver?.disconnect();
      attrObserver?.disconnect();
      document.removeEventListener('visibilitychange', onVisibilityOrMotionChange);
      mediaQuery?.removeEventListener?.('change', onVisibilityOrMotionChange);

      if (rig && scene) {
        scene.remove(rig.root);
        rig.dispose();
        rig = null;
      }
      if (renderer) {
        disposeCachedStudioEnvMap(renderer);
        renderer.dispose();
        try {
          renderer.forceContextLoss();
        } catch {
          // Safe ignore on environments where context is already lost
        }
        renderer = null;
        recordStudio3DContextDisposed('live');
      }
      scene = null;
      camera = null;
    },
  };
}
