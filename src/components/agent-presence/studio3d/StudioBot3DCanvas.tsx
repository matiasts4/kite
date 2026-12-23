import React, { useEffect, useMemo, useRef, useState } from 'react';
import type { AvatarMood, AvatarState } from '../types';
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
  type StudioBotEmotion,
} from './types';

export interface StudioBot3DCanvasProps {
  config: StudioBot3DConfig;
  size: number;
  mode: 'live' | 'snapshot';
  state?: AvatarState;
  mood?: AvatarMood;
  emotion?: StudioBotEmotion;
  allowOrbit?: boolean;
  triggerKey?: string | number;
  fallback?: React.ReactNode;
  onPoke?: () => void;
  onReady?: () => void;
  className?: string;
}

export const StudioBot3DCanvas: React.FC<StudioBot3DCanvasProps> = ({
  config,
  size,
  mode,
  state = 'idle',
  mood = 'idle',
  emotion,
  allowOrbit = false,
  triggerKey,
  fallback = null,
  onPoke,
  onReady,
  className = '',
}) => {
  const webglSupported = useMemo(() => isWebGLSupported(), []);
  const effectiveEmotion = resolveEffectiveEmotion(emotion, state, mood);
  const configKey = useMemo(() => serializeStudioBot3DConfig(config), [config]);

  const bucket = resolveSnapshotBucket(size);
  const snapKey = useMemo(
    () => buildSnapshotCacheKey(config, bucket, effectiveEmotion),
    [bucket, config, effectiveEmotion]
  );

  const [snapshotUrl, setSnapshotUrl] = useState<string | null>(() =>
    mode === 'snapshot' ? getCachedStudio3DSnapshot(snapKey) : null
  );
  const [liveReady, setLiveReady] = useState(false);
  const [liveUnavailable, setLiveUnavailable] = useState(!webglSupported);

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const controllerRef = useRef<LiveStudio3DController | null>(null);
  const dragRef = useRef<{
    active: boolean;
    moved: boolean;
    lastX: number;
    lastY: number;
    startX: number;
    startY: number;
  }>({ active: false, moved: false, lastX: 0, lastY: 0, startX: 0, startY: 0 });
  const prevTriggerRef = useRef<string | number | undefined>(triggerKey);

  // Snapshot mode: render via shared offscreen LRU pool (0 per-row WebGL contexts, cancellable on rapid edits)
  useEffect(() => {
    if (mode !== 'snapshot') return;
    const cached = getCachedStudio3DSnapshot(snapKey);
    if (cached) {
      setSnapshotUrl(cached);
      return;
    }
    if (!webglSupported) return;

    const controller = new AbortController();
    void requestStudio3DSnapshot(config, size, effectiveEmotion, { signal: controller.signal }).then(
      (url) => {
        if (!controller.signal.aborted && url) {
          setSnapshotUrl(url);
        }
      }
    );
    return () => {
      controller.abort();
    };
  }, [config, configKey, effectiveEmotion, mode, size, snapKey, webglSupported]);

  const onReadyRef = useRef(onReady);
  onReadyRef.current = onReady;

  // Live mode: mount interactive Three.js renderer with full cleanup on unmount
  useEffect(() => {
    if (mode !== 'live') return;
    if (!webglSupported) {
      onReadyRef.current?.();
      return;
    }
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
    // Intentionally mount/dispose only on mode/support toggle; live config updates flow via controller.update()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [mode, webglSupported]);

  useEffect(() => {
    if (mode !== 'live' || !controllerRef.current) return;
    controllerRef.current.update({
      config,
      size,
      state,
      mood,
      emotion,
      allowOrbit,
    });
  }, [allowOrbit, config, configKey, emotion, mode, mood, size, state]);

  useEffect(() => {
    if (prevTriggerRef.current !== triggerKey) {
      prevTriggerRef.current = triggerKey;
      controllerRef.current?.poke();
    }
  }, [triggerKey]);

  // Subtle cursor gaze tracking while live 3D bot is mounted (zero React re-renders)
  useEffect(() => {
    if (mode !== 'live' || !liveReady || typeof window === 'undefined') return;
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
  }, [liveReady, mode]);

  const handlePointerDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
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

  if (liveUnavailable || !webglSupported) {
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

  return (
    <span
      className={`studio3d-bot__live-wrap ${allowOrbit ? 'studio3d-bot__live-wrap--orbit' : ''} ${className}`.trim()}
      data-studio3d-render={liveReady ? 'live' : 'loading'}
      data-studio3d-material={config.material}
    >
      {!liveReady && fallback ? (
        <span className="studio3d-bot__placeholder" aria-hidden="true">
          {fallback}
        </span>
      ) : null}
      <canvas
        ref={canvasRef}
        className="studio3d-bot__canvas"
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
                controllerRef.current?.poke();
                onPoke?.();
              }
        }
      />
    </span>
  );
};
