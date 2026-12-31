import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { AvatarMood, AvatarState } from '../types';
import {
  registerLiveStudio3DLease,
  type LiveStudio3DLeaseHandle,
  type Studio3DLivePriority,
} from './studio3dLiveBudget';
import { getStudio3DQualityProfile, useStudio3DPrefs } from './studio3dPrefs';
import {
  isWebGLSupported,
  mountLiveStudio3D,
  resolveEffectiveEmotion,
  type LiveStudio3DController,
} from './studio3dRenderer';
import {
  buildSnapshotCacheKey,
  getCachedStudio3DSnapshot,
  requestStudio3DSnapshot,
  resolveSnapshotBucket,
} from './studio3dSnapshotPool';
import {
  serializeStudioBot3DConfig,
  type StudioBot3DConfig,
  type StudioBotAction,
  type StudioBotActivityState,
  type StudioBotCameraPreset,
  type StudioBotEmotion,
} from './types';

export interface StudioBotActionRequest {
  action: StudioBotAction;
  seq: number;
}

export interface StudioBot3DCanvasProps {
  config: StudioBot3DConfig;
  size: number;
  mode: 'live' | 'snapshot';
  livePriority?: Studio3DLivePriority;
  state?: AvatarState;
  mood?: AvatarMood;
  emotion?: StudioBotEmotion;
  activityState?: StudioBotActivityState;
  voiceLevel?: number;
  cameraPreset?: StudioBotCameraPreset;
  allowOrbit?: boolean;
  triggerKey?: string | number;
  actionRequest?: StudioBotActionRequest | null;
  fallback?: React.ReactNode;
  onPoke?: () => void;
  onReady?: () => void;
  className?: string;
}

export const StudioBot3DCanvas: React.FC<StudioBot3DCanvasProps> = ({
  config,
  size,
  mode,
  livePriority = 'hero',
  state = 'idle',
  mood = 'idle',
  emotion,
  activityState,
  voiceLevel = 0,
  cameraPreset,
  allowOrbit = false,
  triggerKey,
  actionRequest = null,
  fallback = null,
  onPoke,
  onReady,
  className = '',
}) => {
  const prefs = useStudio3DPrefs();
  const qualityProfile = getStudio3DQualityProfile(prefs.qualityMode);
  const engineEnabled = qualityProfile.allow3D;
  const webglSupported = useMemo(
    () => (engineEnabled ? isWebGLSupported() : false),
    [engineEnabled]
  );
  const qualityAllowsLive =
    engineEnabled && (livePriority === 'studio' || qualityProfile.allowLiveHero);
  const wantsLive = engineEnabled && mode === 'live' && webglSupported && qualityAllowsLive;

  const effectiveEmotion = resolveEffectiveEmotion(emotion, state, mood);
  const configKey = useMemo(() => serializeStudioBot3DConfig(config), [config]);

  const bucket = resolveSnapshotBucket(size);
  const snapKey = useMemo(
    () => buildSnapshotCacheKey(config, bucket, effectiveEmotion),
    [bucket, config, effectiveEmotion]
  );

  const [snapshotUrl, setSnapshotUrl] = useState<string | null>(() =>
    getCachedStudio3DSnapshot(snapKey)
  );
  const [leaseGranted, setLeaseGranted] = useState(false);
  const [liveReady, setLiveReady] = useState(false);
  const [liveUnavailable, setLiveUnavailable] = useState(!webglSupported);

  const wrapRef = useRef<HTMLSpanElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const controllerRef = useRef<LiveStudio3DController | null>(null);
  const leaseRef = useRef<LiveStudio3DLeaseHandle | null>(null);
  const dragRef = useRef<{
    active: boolean;
    moved: boolean;
    lastX: number;
    lastY: number;
    startX: number;
    startY: number;
  }>({ active: false, moved: false, lastX: 0, lastY: 0, startX: 0, startY: 0 });
  const prevTriggerRef = useRef<string | number | undefined>(triggerKey);
  const prevActionSeqRef = useRef<number | null>(actionRequest?.seq ?? null);
  const configRef = useRef(config);
  configRef.current = config;
  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;

  const shouldRunLive = engineEnabled && wantsLive && !liveUnavailable && leaseGranted;
  const needsSnapshot =
    engineEnabled && (mode === 'snapshot' || (mode === 'live' && !shouldRunLive));

  // Register visibility-gated priority WebGL lease when live mode is requested
  useEffect(() => {
    if (!wantsLive) {
      setLeaseGranted(false);
      if (mode === 'live') {
        onReadyRef.current?.();
      }
      return;
    }

    const lease = registerLiveStudio3DLease(livePriority, (granted) => {
      setLeaseGranted(granted);
    });
    leaseRef.current = lease;

    const el = wrapRef.current;
    let isIntersecting = true;
    const syncVisibility = () => {
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const hasBox = rect.width > 1 && rect.height > 1;
      const inViewport =
        rect.bottom > -40 &&
        rect.right > -40 &&
        rect.top < (window.innerHeight || 1200) + 40 &&
        rect.left < (window.innerWidth || 1800) + 40;
      lease.setVisible(hasBox && isIntersecting && inViewport);
    };

    syncVisibility();

    let io: IntersectionObserver | null = null;
    if (el && typeof IntersectionObserver !== 'undefined') {
      io = new IntersectionObserver(
        (entries) => {
          isIntersecting = entries.some((entry) => entry.isIntersecting);
          syncVisibility();
        },
        { threshold: 0.02 }
      );
      io.observe(el);
    }

    let ro: ResizeObserver | null = null;
    if (el && typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => syncVisibility());
      ro.observe(el);
    }

    return () => {
      io?.disconnect();
      ro?.disconnect();
      lease.dispose();
      leaseRef.current = null;
      setLeaseGranted(false);
    };
  }, [livePriority, mode, wantsLive]);

  // Snapshot mode (and parked/eco fallback for live canvases): shared offscreen LRU pool (0 extra WebGL contexts)
  useEffect(() => {
    if (!needsSnapshot) return;
    const cached = getCachedStudio3DSnapshot(snapKey);
    if (cached) {
      setSnapshotUrl((prev) => (prev === cached ? prev : cached));
      return;
    }
    if (!webglSupported) return;

    const controller = new AbortController();
    void requestStudio3DSnapshot(configRef.current, size, effectiveEmotion, {
      signal: controller.signal,
    }).then((url) => {
      if (!controller.signal.aborted && url) {
        setSnapshotUrl((prev) => (prev === url ? prev : url));
      }
    });
    return () => {
      controller.abort();
    };
  }, [configKey, effectiveEmotion, needsSnapshot, size, snapKey, webglSupported]);

  // Live mode: mount interactive Three.js renderer strictly while lease is granted, with full disposal on unmount/preemption
  useEffect(() => {
    if (!shouldRunLive) return;
    const canvas = canvasRef.current;
    if (!canvas) return;

    setLiveUnavailable(false);
    const controller = mountLiveStudio3D({
      canvas,
      config,
      size,
      state,
      mood,
      emotion,
      activityState,
      voiceLevel,
      cameraPreset,
      allowOrbit,
      onReady: () => {
        setLiveReady(true);
        onReadyRef.current?.();
      },
      onUnavailable: () => {
        setLiveUnavailable(true);
        onReadyRef.current?.();
      },
    });
    controllerRef.current = controller;

    return () => {
      controller.dispose();
      controllerRef.current = null;
      setLiveReady(false);
    };
    // Intentionally mount/dispose only on lease/support transitions; live prop edits flow via controller.update()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shouldRunLive]);

  useEffect(() => {
    if (!shouldRunLive || !controllerRef.current) return;
    controllerRef.current.update({
      config,
      size,
      state,
      mood,
      emotion,
      activityState,
      voiceLevel,
      cameraPreset,
      allowOrbit,
    });
  }, [
    activityState,
    allowOrbit,
    cameraPreset,
    config,
    configKey,
    emotion,
    mood,
    shouldRunLive,
    size,
    state,
    voiceLevel,
  ]);

  useEffect(() => {
    if (prevTriggerRef.current !== triggerKey) {
      prevTriggerRef.current = triggerKey;
      controllerRef.current?.poke();
    }
  }, [triggerKey]);

  useEffect(() => {
    if (!actionRequest) return;
    if (prevActionSeqRef.current !== actionRequest.seq) {
      prevActionSeqRef.current = actionRequest.seq;
      controllerRef.current?.triggerAction(actionRequest.action);
    }
  }, [actionRequest]);

  // Subtle cursor gaze tracking while live 3D bot is mounted (zero React re-renders)
  useEffect(() => {
    if (!shouldRunLive || !liveReady || typeof window === 'undefined') return;
    const onPointerMove = (e: PointerEvent) => {
      const canvas = canvasRef.current;
      const ctrl = controllerRef.current;
      if (!canvas || !ctrl) return;
      const rect = canvas.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const cx = rect.left + rect.width * 0.5;
      const cy = rect.top + rect.height * 0.5;
      const span = Math.max(260, rect.width * 2.1);
      const nx = (e.clientX - cx) / span;
      const ny = -(e.clientY - cy) / span;
      ctrl.setCursorGaze(nx, ny);
    };
    const onPointerLeave = () => {
      controllerRef.current?.clearCursorGaze();
    };
    window.addEventListener('pointermove', onPointerMove, { passive: true });
    document.addEventListener('pointerleave', onPointerLeave, { passive: true });
    return () => {
      window.removeEventListener('pointermove', onPointerMove);
      document.removeEventListener('pointerleave', onPointerLeave);
    };
  }, [liveReady, shouldRunLive]);

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    leaseRef.current?.touch();
    if (!allowOrbit) return;
    dragRef.current = {
      active: true,
      moved: false,
      lastX: e.clientX,
      lastY: e.clientY,
      startX: e.clientX,
      startY: e.clientY,
    };
    e.currentTarget.setPointerCapture?.(e.pointerId);
  };

  const handlePointerMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = dragRef.current;
    if (!d.active) return;
    const dx = e.clientX - d.lastX;
    const dy = e.clientY - d.lastY;
    d.lastX = e.clientX;
    d.lastY = e.clientY;
    if (!d.moved && Math.hypot(e.clientX - d.startX, e.clientY - d.startY) > 5) {
      d.moved = true;
    }
    controllerRef.current?.setPointerOrbit(dx, dy);
  };

  const handlePointerEnd = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const d = dragRef.current;
    if (!d.active) return;
    d.active = false;
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    controllerRef.current?.endPointerOrbit();
    if (!d.moved) {
      controllerRef.current?.poke();
      onPoke?.();
    }
  };

  if (mode === 'snapshot') {
    if (snapshotUrl) {
      return (
        <img
          src={snapshotUrl}
          alt=""
          aria-hidden="true"
          width={size}
          height={size}
          draggable={false}
          className={`studio3d-bot__snapshot ${className}`.trim()}
          data-studio3d-render="snapshot"
          data-studio3d-material={config.material}
        />
      );
    }
    return (
      <span
        className={`studio3d-bot__fallback ${className}`.trim()}
        data-studio3d-render="fallback"
        data-studio3d-material={config.material}
      >
        {fallback}
      </span>
    );
  }

  if (!engineEnabled) {
    return (
      <span
        className={`studio3d-bot__fallback ${className}`.trim()}
        data-studio3d-render="disabled"
        data-studio3d-material={config.material}
      >
        {fallback}
      </span>
    );
  }

  if (liveUnavailable || !webglSupported) {
    return (
      <span
        ref={wrapRef}
        className={`studio3d-bot__fallback ${className}`.trim()}
        data-studio3d-render="fallback"
        data-studio3d-material={config.material}
      >
        {fallback}
      </span>
    );
  }

  return (
    <span
      ref={wrapRef}
      className={`studio3d-bot__live-wrap ${
        !shouldRunLive
          ? 'studio3d-bot__live-wrap--parked'
          : allowOrbit
            ? 'studio3d-bot__live-wrap--orbit'
            : ''
      } ${className}`.trim()}
      data-studio3d-render={
        !shouldRunLive
          ? snapshotUrl
            ? 'snapshot-parked'
            : 'fallback'
          : liveReady
            ? 'live'
            : 'loading'
      }
      data-studio3d-material={config.material}
      data-studio3d-priority={livePriority}
      onPointerEnter={!shouldRunLive ? () => leaseRef.current?.touch() : undefined}
      onClick={
        !shouldRunLive
          ? () => {
              leaseRef.current?.touch();
              onPoke?.();
            }
          : undefined
      }
    >
      {!shouldRunLive ? (
        snapshotUrl ? (
          <img
            src={snapshotUrl}
            alt=""
            aria-hidden="true"
            width={size}
            height={size}
            draggable={false}
            className="studio3d-bot__snapshot"
          />
        ) : (
          fallback
        )
      ) : (
        <>
          {!liveReady ? (
            <span className="studio3d-bot__placeholder" aria-hidden="true">
              {snapshotUrl ? (
                <img
                  src={snapshotUrl}
                  alt=""
                  width={size}
                  height={size}
                  draggable={false}
                  className="studio3d-bot__snapshot"
                />
              ) : (
                <span
                  className="studio3d-bot__shimmer"
                  style={{ '--studio3d-tint': config.color } as React.CSSProperties}
                />
              )}
            </span>
          ) : null}
          <canvas
            ref={canvasRef}
            className={`studio3d-bot__canvas${liveReady ? ' studio3d-bot__canvas--ready' : ''}`}
            width={size}
            height={size}
            onPointerDown={allowOrbit ? handlePointerDown : undefined}
            onPointerMove={allowOrbit ? handlePointerMove : undefined}
            onPointerUp={allowOrbit ? handlePointerEnd : undefined}
            onPointerCancel={allowOrbit ? handlePointerEnd : undefined}
            onClick={
              allowOrbit
                ? undefined
                : () => {
                    leaseRef.current?.touch();
                    controllerRef.current?.poke();
                    onPoke?.();
                  }
            }
          />
        </>
      )}
    </span>
  );
};
