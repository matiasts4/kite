import React, { useEffect, useRef } from 'react';
import { DEFAULT_VOICE_GLOW_PALETTE, type VoiceGlowPalette } from './composerVoiceGlowShader';

export type VoiceWaveState = 'listening' | 'thinking' | 'speaking' | 'error' | 'idle' | 'muted';

export interface VoiceWaveRibbonProps {
  active?: boolean;
  level: number;
  getLevel?: () => number;
  subscribeAudioLevels?: (cb: () => void) => () => void;
  speaking: boolean;
  speaker?: 'you' | 'agent' | 'idle';
  muted?: boolean;
  compact?: boolean;
  state?: VoiceWaveState;
  palette?: VoiceGlowPalette;
  className?: string;
}

type RgbTuple = [number, number, number];

interface HarmonicLayer {
  freqA: number;
  freqB: number;
  speedA: number;
  speedB: number;
  ampScale: number;
  phaseOffset: number;
  lineWidthHero: number;
  lineWidthCompact: number;
  alphaHero: number;
  alphaCompact: number;
  tone: 'deep' | 'core' | 'glint';
  fillUnderneath?: boolean;
}

const HARMONIC_LAYERS: readonly HarmonicLayer[] = [
  {
    freqA: 2.1,
    freqB: 4.3,
    speedA: 1.55,
    speedB: -2.1,
    ampScale: 0.96,
    phaseOffset: 0.0,
    lineWidthHero: 2.6,
    lineWidthCompact: 1.9,
    alphaHero: 0.42,
    alphaCompact: 0.38,
    tone: 'deep',
    fillUnderneath: true,
  },
  {
    freqA: 3.15,
    freqB: 6.4,
    speedA: 2.4,
    speedB: 3.1,
    ampScale: 1.0,
    phaseOffset: 1.45,
    lineWidthHero: 2.2,
    lineWidthCompact: 1.65,
    alphaHero: 0.94,
    alphaCompact: 0.88,
    tone: 'core',
  },
  {
    freqA: 4.9,
    freqB: 8.6,
    speedA: -3.25,
    speedB: 4.35,
    ampScale: 0.64,
    phaseOffset: 2.85,
    lineWidthHero: 1.2,
    lineWidthCompact: 1.0,
    alphaHero: 0.82,
    alphaCompact: 0.72,
    tone: 'glint',
  },
];

function clamp01(value: number): number {
  return Number.isFinite(value) ? Math.max(0, Math.min(1, value)) : 0;
}

function toRgba(tuple: RgbTuple, alpha: number, isDark: boolean): string {
  const boost = isDark ? 1.0 : 0.84;
  const r = Math.round(clamp01(tuple[0] * boost) * 255);
  const g = Math.round(clamp01(tuple[1] * boost) * 255);
  const b = Math.round(clamp01(tuple[2] * boost) * 255);
  return `rgba(${r}, ${g}, ${b}, ${clamp01(alpha).toFixed(3)})`;
}

function mixTuples(a: RgbTuple, b: RgbTuple, weight: number): RgbTuple {
  const w = clamp01(weight);
  return [a[0] + (b[0] - a[0]) * w, a[1] + (b[1] - a[1]) * w, a[2] + (b[2] - a[2]) * w];
}

function isReducedMotionPreferred(): boolean {
  if (typeof window === 'undefined') return true;
  if (typeof document !== 'undefined' && document.documentElement.getAttribute('data-motion') === 'reduce') {
    return true;
  }
  return Boolean(window.matchMedia?.('(prefers-reduced-motion: reduce)').matches);
}

const ERROR_PALETTE: VoiceGlowPalette = {
  deep: [0.92, 0.28, 0.28],
  core: [0.98, 0.45, 0.38],
  glint: [1.0, 0.72, 0.64],
};

function isWindowPaused(): boolean {
  if (typeof document === 'undefined') return false;
  return (
    document.hidden ||
    document.visibilityState === 'hidden' ||
    document.documentElement.getAttribute('data-window-state') === 'minimized'
  );
}

/**
 * Animated multi-harmonic Canvas 2D acoustic wave ribbon rendered inside the
 * Voice Teleprompter dock in both idle centerpiece (`hero`) and active lyrics (`horizon`) modes.
 */
export const VoiceWaveRibbon: React.FC<VoiceWaveRibbonProps> = ({
  active = true,
  level,
  getLevel,
  subscribeAudioLevels,
  speaking,
  speaker = 'idle',
  muted = false,
  compact = false,
  state,
  palette = DEFAULT_VOICE_GLOW_PALETTE,
  className = '',
}) => {
  const effectiveState: VoiceWaveState =
    state ?? (muted ? 'muted' : !active ? 'idle' : speaking ? 'speaking' : 'listening');

  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const stateRef = useRef({
    level: clamp01(level),
    getLevel,
    speaking,
    speaker,
    muted,
    compact,
    active,
    effectiveState,
    palette,
    smoothAmp: muted ? 0.08 : speaking ? 0.56 : 0.24,
    smoothGlow: speaking ? 0.85 : 0.35,
    phase: 0,
  });

  stateRef.current.level = clamp01(level);
  stateRef.current.getLevel = getLevel;
  stateRef.current.speaking = speaking;
  stateRef.current.speaker = speaker;
  stateRef.current.muted = muted;
  stateRef.current.compact = compact;
  stateRef.current.active = active;
  stateRef.current.effectiveState = effectiveState;
  stateRef.current.palette = palette;

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return undefined;
    let ctx: CanvasRenderingContext2D | null = null;
    try {
      ctx = canvas.getContext('2d');
    } catch {
      ctx = null;
    }
    if (!ctx) return undefined;

    let rafId = 0;
    let disposed = false;
    let lastTime = typeof performance !== 'undefined' ? performance.now() : Date.now();
    let lastRenderAt = 0;

    const drawFrame = (dtSec: number) => {
      if (disposed || !ctx) return;
      const s = stateRef.current;
      const liveLevel = clamp01(s.getLevel ? s.getLevel() : s.level);
      const isDark = typeof document === 'undefined' || document.documentElement.getAttribute('data-theme') !== 'light';
      const heightCss = s.compact ? 22 : 68;
      const measuredW = canvas.clientWidth || canvas.parentElement?.clientWidth || 0;
      const widthCss = Math.max(240, Math.round(measuredW || (s.compact ? 460 : 520)));
      const dpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 1.25) : 1;
      const targetW = Math.round(widthCss * dpr);
      const targetH = Math.round(heightCss * dpr);

      if (canvas.width !== targetW || canvas.height !== targetH) {
        canvas.width = targetW;
        canvas.height = targetH;
      }

      const isThinking = s.effectiveState === 'thinking';
      const isError = s.effectiveState === 'error';
      const isSpeakingState = s.effectiveState === 'speaking' || s.speaking;

      const targetAmp = !s.active || s.effectiveState === 'idle'
        ? 0.04
        : s.muted || s.effectiveState === 'muted'
          ? 0.07
          : isError
            ? 0.18
            : isThinking
              ? 0.32 + 0.08 * Math.sin(s.phase * 1.6)
              : isSpeakingState
                ? Math.min(0.96, 0.44 + liveLevel * 0.52)
                : 0.24 + liveLevel * 0.3;
      const targetGlow =
        !s.active || s.muted || s.effectiveState === 'muted' || s.effectiveState === 'idle'
          ? 0.14
          : isError
            ? 0.65
            : isThinking
              ? 0.68
              : isSpeakingState
                ? 0.92
                : 0.44;
      const lerpFactor = Math.min(1, dtSec * 8.5);
      s.smoothAmp += (targetAmp - s.smoothAmp) * lerpFactor;
      s.smoothGlow += (targetGlow - s.smoothGlow) * lerpFactor;
      s.phase +=
        dtSec *
        (s.muted || s.effectiveState === 'muted'
          ? 0.55
          : isError
            ? 0.9
            : isThinking
              ? 1.95
              : isSpeakingState
                ? 2.55 + liveLevel * 1.45
                : 1.15);

      ctx.save();
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, widthCss, heightCss);

      const midY = heightCss * 0.52;
      const maxAmpPx = (s.compact ? 7.5 : 22) * s.smoothAmp;
      const userWarmTint: RgbTuple = [0.98, 0.88, 0.72];
      const thinkingTint: RgbTuple = [0.68, 0.56, 0.98];
      const speakerMix = s.speaker === 'you' ? 0.34 : 0;
      const basePalette = isError ? ERROR_PALETTE : s.palette;
      const tones: Record<'deep' | 'core' | 'glint', RgbTuple> = {
        deep: isThinking
          ? mixTuples(basePalette.deep, thinkingTint, 0.28)
          : mixTuples(basePalette.deep, userWarmTint, speakerMix * 0.5),
        core: isThinking
          ? mixTuples(basePalette.core, thinkingTint, 0.35)
          : mixTuples(basePalette.core, userWarmTint, speakerMix),
        glint: isThinking
          ? mixTuples(basePalette.glint, thinkingTint, 0.25)
          : mixTuples(basePalette.glint, userWarmTint, speakerMix * 0.8),
      };

      const steps = s.compact ? 48 : 64;
      ctx.globalCompositeOperation = isDark ? 'screen' : 'source-over';

      for (const layer of HARMONIC_LAYERS) {
        const primary = tones[layer.tone];
        const nextTone = layer.tone === 'deep' ? tones.core : tones.glint;
        const grad = ctx.createLinearGradient(0, 0, widthCss, 0);
        grad.addColorStop(0, toRgba(primary, 0, isDark));
        grad.addColorStop(0.22, toRgba(primary, (s.compact ? layer.alphaCompact : layer.alphaHero) * 0.85, isDark));
        grad.addColorStop(0.5, toRgba(nextTone, s.compact ? layer.alphaCompact : layer.alphaHero, isDark));
        grad.addColorStop(0.78, toRgba(primary, (s.compact ? layer.alphaCompact : layer.alphaHero) * 0.85, isDark));
        grad.addColorStop(1, toRgba(primary, 0, isDark));

        ctx.beginPath();
        for (let i = 0; i <= steps; i += 1) {
          const u = i / steps;
          const x = u * widthCss;
          const envelope = Math.pow(Math.sin(Math.PI * u), 1.45);
          const waveA = Math.sin(u * Math.PI * layer.freqA - s.phase * layer.speedA + layer.phaseOffset);
          const waveB = Math.cos(u * Math.PI * layer.freqB + s.phase * layer.speedB + layer.phaseOffset * 0.6);
          const y = midY + (waveA * 0.68 + waveB * 0.32) * maxAmpPx * layer.ampScale * envelope;
          if (i === 0) ctx.moveTo(x, y);
          else ctx.lineTo(x, y);
        }

        if (layer.fillUnderneath && !s.compact) {
          ctx.save();
          ctx.lineTo(widthCss, heightCss);
          ctx.lineTo(0, heightCss);
          ctx.closePath();
          const areaGrad = ctx.createLinearGradient(0, midY - maxAmpPx, 0, heightCss);
          areaGrad.addColorStop(0, toRgba(tones.core, 0.16 * s.smoothGlow, isDark));
          areaGrad.addColorStop(1, toRgba(tones.deep, 0, isDark));
          ctx.fillStyle = areaGrad;
          ctx.fill();
          ctx.restore();
          ctx.beginPath();
          for (let i = 0; i <= steps; i += 1) {
            const u = i / steps;
            const x = u * widthCss;
            const envelope = Math.pow(Math.sin(Math.PI * u), 1.45);
            const waveA = Math.sin(u * Math.PI * layer.freqA - s.phase * layer.speedA + layer.phaseOffset);
            const waveB = Math.cos(u * Math.PI * layer.freqB + s.phase * layer.speedB + layer.phaseOffset * 0.6);
            const y = midY + (waveA * 0.68 + waveB * 0.32) * maxAmpPx * layer.ampScale * envelope;
            if (i === 0) ctx.moveTo(x, y);
            else ctx.lineTo(x, y);
          }
        }

        ctx.strokeStyle = grad;
        ctx.lineWidth = s.compact ? layer.lineWidthCompact : layer.lineWidthHero;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
        ctx.shadowColor = 'transparent';
        ctx.shadowBlur = 0;
        ctx.stroke();
      }
      ctx.restore();
    };

    const shouldRunLoop = (): boolean => {
      const s = stateRef.current;
      return (
        s.active &&
        !s.muted &&
        !isReducedMotionPreferred() &&
        !isWindowPaused()
      );
    };

    const pauseLoop = () => {
      if (rafId) {
        window.cancelAnimationFrame(rafId);
        rafId = 0;
      }
    };

    const tick = (now: number) => {
      if (disposed || !shouldRunLoop()) {
        rafId = 0;
        return;
      }
      const s = stateRef.current;
      const curLevel = clamp01(s.getLevel ? s.getLevel() : s.level);
      const minIntervalMs = s.speaking || s.effectiveState === 'speaking' || s.effectiveState === 'thinking' || curLevel > 0.05 ? 33 : 66;
      if (lastRenderAt > 0 && now - lastRenderAt < minIntervalMs) {
        rafId = window.requestAnimationFrame(tick);
        return;
      }
      const dtSec = Math.min(0.05, Math.max(0.008, (now - lastTime) / 1000));
      lastTime = now;
      lastRenderAt = now;
      drawFrame(dtSec);
      if (shouldRunLoop()) {
        rafId = window.requestAnimationFrame(tick);
      } else {
        rafId = 0;
      }
    };

    const ensureLoop = () => {
      if (disposed || rafId || !shouldRunLoop()) return;
      lastTime = typeof performance !== 'undefined' ? performance.now() : Date.now();
      lastRenderAt = 0;
      rafId = window.requestAnimationFrame(tick);
    };

    drawFrame(0.016);
    ensureLoop();

    const unsubAudio = subscribeAudioLevels ? subscribeAudioLevels(() => ensureLoop()) : undefined;

    const onPauseStateChange = () => {
      if (isWindowPaused()) {
        pauseLoop();
      } else {
        ensureLoop();
      }
    };
    document.addEventListener('visibilitychange', onPauseStateChange);
    const windowStateObserver =
      typeof MutationObserver !== 'undefined'
        ? new MutationObserver(onPauseStateChange)
        : null;
    windowStateObserver?.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-window-state'],
    });

    return () => {
      disposed = true;
      unsubAudio?.();
      document.removeEventListener('visibilitychange', onPauseStateChange);
      windowStateObserver?.disconnect();
      pauseLoop();
    };
  }, [active, compact, muted, subscribeAudioLevels]);

  const heightPx = compact ? 22 : 68;
  return (
    <canvas
      ref={canvasRef}
      data-testid="voice-wave-ribbon"
      data-mode={compact ? 'horizon' : 'hero'}
      data-speaker={speaker}
      data-voice-state={effectiveState}
      data-muted={muted ? 'true' : 'false'}
      aria-hidden="true"
      className={className ? `kite-voice-wave-ribbon ${className}` : 'kite-voice-wave-ribbon'}
      style={{ width: '100%', height: `${heightPx}px`, display: 'block', contain: 'layout style paint' }}
    />
  );
};
