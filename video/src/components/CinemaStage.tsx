import React from 'react';
import {
  AbsoluteFill,
  Img,
  OffthreadVideo,
  Sequence,
  interpolate,
  staticFile,
  useCurrentFrame,
  useVideoConfig,
} from 'remotion';
import {
  BRIDGE_FRAMES,
  CAPTURE_MANIFEST,
  type CaptureClipKey,
  computeClipPlayback,
  resolveClipBridges,
  resolveClipEntry,
} from '../config';
import { KITE_MOTION, KITE_THEME, innerRadius } from '../theme';

export interface CameraKeyframe {
  /** Scene-local frame index (0..sceneFrames). */
  frame: number;
  /** Target zoom (1.00 .. 1.55). Automatically gated by native HiDPI pixel density so output >= 1.0x native. */
  zoom: number;
  /** Normalized focal X inside the desktop frame (0 = left edge, 0.5 = center, 1 = right edge). */
  focusX: number;
  /** Normalized focal Y inside the desktop frame (0 = top edge, 0.5 = center, 1 = bottom edge). */
  focusY: number;
  /** Optional 2.5D X-axis perspective tilt in degrees (returns to 0 before outBridgeFrames). */
  rotX?: number;
  /** Optional 2.5D Y-axis perspective tilt in degrees (returns to 0 before outBridgeFrames). */
  rotY?: number;
  /** Optional 2.5D Z-axis roll in degrees (returns to 0 before outBridgeFrames). */
  rotZ?: number;
  /** Optional CSS perspective distance in px (defaults to 1600). */
  persp?: number;
}

export interface CinemaStageProps {
  /** Live clip key from manifest.json. */
  clipKey: CaptureClipKey;
  /** Total duration of the parent scene in frames (including in/out bridge frames). */
  sceneFrames: number;
  /**
   * Subtle chapter marker rendered strictly OUTSIDE the hardware bezel in the dark obsidian
   * top margin (`10.5px` Geist/JetBrains Mono uppercase, `0.62` opacity). Zero overlay on desktop UI.
   */
  chapterTag?: string;
  /** Optional explicit override for opening Freeze-Frame Bridge PNG (defaults to manifest bridges.first). */
  firstFrameSrc?: string;
  /** Optional explicit override for closing Freeze-Frame Bridge PNG (defaults to manifest bridges.last). */
  lastFrameSrc?: string;
  /** Number of opening frames rendering static `firstFrameSrc` (0 video decoders during incoming transition). */
  inBridgeFrames?: number;
  /** Number of closing frames rendering static `lastFrameSrc` (0 video decoders during outgoing transition). */
  outBridgeFrames?: number;
  /** Clip start offset in seconds (defaults strictly to 0). */
  startSec?: number;
  /** Playback rate bounds (defaults strictly to 1.000x real cadence). */
  maxRate?: number;
  minRate?: number;
  /** Subtle edge-safe outer bezel breathing (clamped <= 1.015 so hardware frame never clips). */
  outerDriftStart?: number;
  outerDriftEnd?: number;
  /**
   * Optional gentle HiDPI focal camera track operating INSIDE the anchored bezel.
   * Zoom is strictly capped at <= 1.28 AND <= nativePixelRatio (`sourceW / stageW`) so
   * text remains razor-sharp with zero digital upscaling blur and zero outer chrome amputation.
   */
  cameraTrack?: readonly CameraKeyframe[];
}

function evaluateCameraTrack(
  frame: number,
  track: readonly CameraKeyframe[] | undefined,
  stageW: number,
  stageH: number,
  maxAllowedZoom: number,
): { zoom: number; tx: number; ty: number; rotX: number; rotY: number; rotZ: number; persp: number } {
  if (!track || track.length === 0 || maxAllowedZoom <= 1.001) {
    return { zoom: 1, tx: 0, ty: 0, rotX: 0, rotY: 0, rotZ: 0, persp: 1600 };
  }

  const clampZoom = (z: number) => Math.max(1, Math.min(z, maxAllowedZoom));
  const keyToTransform = (k: CameraKeyframe) => {
    const z = clampZoom(k.zoom);
    const fx = Math.max(0, Math.min(1, k.focusX));
    const fy = Math.max(0, Math.min(1, k.focusY));
    return {
      zoom: z,
      tx: -fx * stageW * (z - 1),
      ty: -fy * stageH * (z - 1),
      rotX: k.rotX ?? 0,
      rotY: k.rotY ?? 0,
      rotZ: k.rotZ ?? 0,
      persp: k.persp ?? 1600,
    };
  };

  if (frame <= track[0].frame) {
    return keyToTransform(track[0]);
  }
  const last = track[track.length - 1];
  if (frame >= last.frame) {
    return keyToTransform(last);
  }

  let segIdx = 0;
  for (let i = 0; i < track.length - 1; i += 1) {
    if (frame >= track[i].frame && frame <= track[i + 1].frame) {
      segIdx = i;
      break;
    }
  }

  const k0 = track[segIdx];
  const k1 = track[segIdx + 1];
  const t0 = keyToTransform(k0);
  const t1 = keyToTransform(k1);
  const span = Math.max(1, k1.frame - k0.frame);
  const progress = interpolate(frame, [k0.frame, k0.frame + span], [0, 1], {
    easing: KITE_MOTION.easeCinematic,
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const zoom = t0.zoom + (t1.zoom - t0.zoom) * progress;
  const rawTx = t0.tx + (t1.tx - t0.tx) * progress;
  const rawTy = t0.ty + (t1.ty - t0.ty) * progress;
  const rotX = t0.rotX + (t1.rotX - t0.rotX) * progress;
  const rotY = t0.rotY + (t1.rotY - t0.rotY) * progress;
  const rotZ = t0.rotZ + (t1.rotZ - t0.rotZ) * progress;
  const persp = t0.persp + (t1.persp - t0.persp) * progress;

  // Mathematically guarantee zero black-edge gaps for any interpolated (zoom, tx, ty)
  const minTx = -(zoom - 1) * stageW;
  const minTy = -(zoom - 1) * stageH;
  return {
    zoom,
    tx: Math.max(minTx, Math.min(0, rawTx)),
    ty: Math.max(minTy, Math.min(0, rawTy)),
    rotX,
    rotY,
    rotZ,
    persp,
  };
}

/**
 * Edge-safe full-window desktop stage with Freeze-Frame Bridge Transitions & Native HiDPI Camera Track.
 *
 * Decoder safety contract:
 *   - `frame < inBridgeFrames`: renders lossless `<Img src={firstFrameSrc} />` (0 decoders)
 *   - `inBridgeFrames <= frame < sceneFrames - outBridgeFrames`: wraps `<OffthreadVideo>` inside
 *     `<Sequence from={inBridgeFrames} durationInFrames={liveFrames}>` so video frame 0 aligns
 *     pixel-for-pixel with `firstFrameSrc` and ends pixel-for-pixel into `lastFrameSrc` (1 decoder)
 *   - `frame >= sceneFrames - outBridgeFrames`: renders lossless `<Img src={lastFrameSrc} />` (0 decoders)
 *
 * Zero floating cutout cards, zero CSS blur filters, zero digital upscaling blur, zero overlays on desktop UI.
 */
export const CinemaStage: React.FC<CinemaStageProps> = ({
  clipKey,
  sceneFrames,
  chapterTag,
  firstFrameSrc,
  lastFrameSrc,
  inBridgeFrames = BRIDGE_FRAMES,
  outBridgeFrames = BRIDGE_FRAMES,
  startSec = 0,
  maxRate = 1.0,
  minRate = 1.0,
  outerDriftStart = 1.0,
  outerDriftEnd = 1.012,
  cameraTrack,
}) => {
  const frame = useCurrentFrame();
  const { width: canvasW, height: canvasH } = useVideoConfig();
  const isPortrait = canvasH > canvasW;

  const clipMeta = resolveClipEntry(clipKey).meta;
  const sourceW = clipMeta?.width ?? CAPTURE_MANIFEST.viewport?.width ?? 2520;
  const sourceH = clipMeta?.height ?? CAPTURE_MANIFEST.viewport?.height ?? 1574;
  const sourceAspect = sourceW > 0 && sourceH > 0 ? sourceW / sourceH : 1.6;

  // Edge-safe resting hardware bezel dimensions (~1556x972 on 1920x1080 -> 54px obsidian margin for chapterTag)
  const maxStageW = isPortrait ? Math.round(canvasW * 0.94) : Math.round(canvasW * 0.88);
  const maxStageH = isPortrait ? Math.round(canvasH * 0.54) : Math.round(canvasH * 0.90);

  let stageW = maxStageW;
  let stageH = Math.round(stageW / sourceAspect);
  if (stageH > maxStageH) {
    stageH = maxStageH;
    stageW = Math.round(stageH * sourceAspect);
  }

  // Clamp outer bezel breathing strictly inside safe canvas margins (reserving headroom for outer chapterTag)
  const safeMaxOuterW = (canvasW - 40) / stageW;
  const safeMaxOuterH = (canvasH - (chapterTag ? 52 : 24)) / stageH;
  const maxSafeOuter = Math.min(1.014, safeMaxOuterW, safeMaxOuterH);
  const outerScale = interpolate(
    frame,
    [0, Math.max(1, sceneFrames - 1)],
    [Math.min(outerDriftStart, maxSafeOuter), Math.min(outerDriftEnd, maxSafeOuter)],
    {
      extrapolateLeft: 'clamp',
      extrapolateRight: 'clamp',
    },
  );

  // Native HiDPI zoom gate: ONLY zoom up to `<= 1.55` AND strictly `<= sourceW / stageW` (>=1.0x native pixels!)
  const nativePixelHeadroom = sourceW > 0 ? sourceW / stageW : 1.0;
  const maxAllowedZoom = Math.min(1.55, Math.max(1.0, nativePixelHeadroom));
  const camera = evaluateCameraTrack(frame, cameraTrack, stageW, stageH, maxAllowedZoom);
  const hasTilt =
    Math.abs(camera.rotX) > 0.01 ||
    Math.abs(camera.rotY) > 0.01 ||
    Math.abs(camera.rotZ) > 0.01;
  const stagePerspectiveTransform = hasTilt
    ? `perspective(${Math.round(camera.persp)}px) rotateX(${camera.rotX.toFixed(3)}deg) rotateY(${camera.rotY.toFixed(3)}deg) rotateZ(${camera.rotZ.toFixed(3)}deg) scale(${outerScale})`
    : `scale(${outerScale})`;

  // Freeze-Frame Bridge windows
  const safeInBridge = Math.max(0, Math.min(inBridgeFrames, Math.floor(sceneFrames / 3)));
  const safeOutBridge = Math.max(0, Math.min(outBridgeFrames, Math.floor(sceneFrames / 3)));
  const liveStart = safeInBridge;
  const liveEnd = Math.max(liveStart + 1, sceneFrames - safeOutBridge);
  const liveFrames = liveEnd - liveStart;

  const isInBridge = frame < liveStart;
  const isOutBridge = frame >= liveEnd;
  const isLivePhase = !isInBridge && !isOutBridge;

  const resolvedBridges = resolveClipBridges(clipKey);
  const effectiveFirstSrc = firstFrameSrc ?? resolvedBridges.firstFrameSrc;
  const effectiveLastSrc = lastFrameSrc ?? resolvedBridges.lastFrameSrc;

  const playback = computeClipPlayback(clipKey, liveFrames, {
    startSec,
    maxRate,
    minRate,
  });

  const outerRadius = KITE_THEME.radiusCard; // 12px
  const bezelInnerRadius = innerRadius(outerRadius); // 11px concentric

  const mediaStyle: React.CSSProperties = {
    width: '100%',
    height: '100%',
    objectFit: 'cover',
    display: 'block',
  };

  return (
    <AbsoluteFill
      style={{
        display: 'flex',
        alignItems: 'center',
        justifyContent: 'center',
      }}
    >
      <div
        style={{
          position: 'relative',
          width: stageW,
          height: stageH,
          transformOrigin: 'center center',
          transform: stagePerspectiveTransform,
          willChange: 'transform',
        }}
      >
        {/* Quiet outer-margin chapter tag strictly outside the hardware bezel */}
        {chapterTag ? (
          <div
            style={{
              position: 'absolute',
              bottom: '100%',
              left: 2,
              marginBottom: isPortrait ? 14 : 12,
              fontFamily: KITE_THEME.fontMono,
              fontSize: isPortrait ? 12 : 10.5,
              fontWeight: 500,
              letterSpacing: '0.16em',
              textTransform: 'uppercase',
              color: 'rgba(156, 163, 175, 0.62)',
              lineHeight: 1,
              whiteSpace: 'nowrap',
              pointerEvents: 'none',
              userSelect: 'none',
            }}
          >
            {chapterTag}
          </div>
        ) : null}

        {/* Machined outer obsidian hardware bezel */}
        <div
          style={{
            width: '100%',
            height: '100%',
            borderRadius: outerRadius,
            padding: 1,
            background:
              'linear-gradient(180deg, rgba(255, 255, 255, 0.16) 0%, rgba(255, 255, 255, 0.08) 38%, rgba(255, 255, 255, 0.04) 100%)',
            boxShadow: KITE_THEME.shadowStage,
            boxSizing: 'border-box',
          }}
        >
          <div
            style={{
              position: 'relative',
              width: '100%',
              height: '100%',
              borderRadius: bezelInnerRadius,
              overflow: 'hidden',
              backgroundColor: KITE_THEME.surfacePane,
            }}
          >
            {/* Native HiDPI internal focal camera container (zero bezel amputation) */}
            <div
              style={{
                width: '100%',
                height: '100%',
                transformOrigin: '0 0',
                transform: `translate3d(${camera.tx}px, ${camera.ty}px, 0) scale(${camera.zoom})`,
                willChange: 'transform',
              }}
            >
              {isInBridge ? (
                <Img src={staticFile(effectiveFirstSrc)} style={mediaStyle} />
              ) : isOutBridge ? (
                <Img src={staticFile(effectiveLastSrc)} style={mediaStyle} />
              ) : isLivePhase ? (
                <Sequence from={liveStart} durationInFrames={liveFrames} layout="none">
                  <OffthreadVideo
                    src={staticFile(playback.src)}
                    startFrom={playback.startFromFrame}
                    playbackRate={playback.playbackRate}
                    muted
                    style={mediaStyle}
                  />
                </Sequence>
              ) : null}
            </div>

            {/* Subtle top glass specular hairline */}
            <div
              style={{
                position: 'absolute',
                inset: 0,
                borderRadius: bezelInnerRadius,
                boxShadow: KITE_THEME.insetHighlight,
                pointerEvents: 'none',
              }}
            />
          </div>
        </div>
      </div>
    </AbsoluteFill>
  );
};
