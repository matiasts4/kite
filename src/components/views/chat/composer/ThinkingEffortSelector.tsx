import React, {
  useState,
  useRef,
  useMemo,
  useCallback,
  useEffect,
  type CSSProperties,
} from 'react';
import {
  animate,
  motion,
  useMotionValue,
  useSpring,
  useTransform,
  type AnimationPlaybackControls,
} from 'motion/react';
import type { DriverChoice } from '../../../../lib/session/types';
import { EFFORT_DETAILS, EFFORT_LABELS } from '../types';
import {
  resolveEffortGlyph,
  resolveEffortTone,
  type EffortIntensityTone,
} from '../effortGlyph';
import { useMessages } from '../../../../lib/i18n/react';
import {
  chatComposerToolsMessages,
  type ChatComposerToolsKey,
} from '../../../../lib/i18n/messages/chatComposerTools';
import { useReduceMotion } from '../../../../motion/standard/context';
import { tweens } from '../../../../motion/standard/tokens';

export const EFFORT_LABEL_KEYS: Record<string, ChatComposerToolsKey> = {
  none: 'effortOff',
  off: 'effortOff',
  minimal: 'effortMinimal',
  min: 'effortMinimal',
  low: 'effortLow',
  medium: 'effortMedium',
  med: 'effortMedium',
  high: 'effortHigh',
  xhigh: 'effortVeryHigh',
  'x-high': 'effortVeryHigh',
  'extra-high': 'effortVeryHigh',
  extra_high: 'effortVeryHigh',
  'extra high': 'effortVeryHigh',
  'very-high': 'effortVeryHigh',
  'very high': 'effortVeryHigh',
  overthinking: 'effortOverthinking',
  overthink: 'effortOverthinking',
  max: 'effortMax',
  maximum: 'effortMax',
  ultra: 'effortUltra',
};

export const EFFORT_DETAIL_KEYS: Record<string, ChatComposerToolsKey> = {
  none: 'effortDetailOff',
  off: 'effortDetailOff',
  minimal: 'effortDetailMinimal',
  min: 'effortDetailMinimal',
  low: 'effortDetailLow',
  medium: 'effortDetailMedium',
  med: 'effortDetailMedium',
  high: 'effortDetailHigh',
  xhigh: 'effortDetailVeryHigh',
  'x-high': 'effortDetailVeryHigh',
  'extra-high': 'effortDetailVeryHigh',
  extra_high: 'effortDetailVeryHigh',
  'extra high': 'effortDetailVeryHigh',
  'very-high': 'effortDetailVeryHigh',
  'very high': 'effortDetailVeryHigh',
  overthinking: 'effortDetailOverthinking',
  overthink: 'effortDetailOverthinking',
  max: 'effortDetailMax',
  maximum: 'effortDetailMax',
  ultra: 'effortDetailUltra',
};

export function localizeEffortLabelText(
  effortId: string,
  t: (key: ChatComposerToolsKey) => string,
  fallback?: string,
): string {
  const lower = effortId.trim().toLowerCase();
  const key = EFFORT_LABEL_KEYS[lower];
  return key ? t(key) : EFFORT_LABELS[lower] || fallback || effortId;
}

export function localizeEffortDetailText(
  effortId: string,
  t: (key: ChatComposerToolsKey) => string,
  fallback?: string,
): string {
  const lower = effortId.trim().toLowerCase();
  const key = EFFORT_DETAIL_KEYS[lower];
  return key ? t(key) : EFFORT_DETAILS[lower] || fallback || '';
}

export const EffortBarsSvg: React.FC<{
  heights: readonly number[];
  filledUntil: number;
  height?: number;
  tone?: EffortIntensityTone;
  className?: string;
}> = ({ heights, filledUntil, height = 12, tone, className = '' }) => {
  const width = Math.max(heights.length * 4 - 2, 0);
  const scale = height / 14;
  return (
    <svg
      className={`effort-glyph shrink-0 ${className}`.trim()}
      data-tone={tone}
      width={width}
      height={height}
      aria-hidden="true"
    >
      {heights.map((barHeight, index) => {
        const scaledHeight = Math.max(2, Math.round(barHeight * scale));
        const active = index <= filledUntil;
        return (
          <rect
            key={index}
            x={index * 4}
            y={height - scaledHeight}
            width={2}
            height={scaledHeight}
            rx={1}
            fill="currentColor"
            className="effort-glyph__bar"
            opacity={active ? 1 : 0.24}
          />
        );
      })}
    </svg>
  );
};

function prefersReducedMotion(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return false;
  }
  return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}

const SNAP_SPRING = {
  type: 'spring' as const,
  stiffness: 380,
  damping: 30,
  mass: 0.72,
  restDelta: 0.0005,
  restSpeed: 0.002,
};

const FLOW_PARTICLES = [
  { id: 'p1', y: '26%', size: 5, duration: 2.9, delay: -0.4, drift: -2, hue: 'lavender' },
  { id: 'p2', y: '68%', size: 4.5, duration: 3.5, delay: -1.7, drift: 2, hue: 'sapphire' },
  { id: 'p3', y: '44%', size: 5.5, duration: 2.6, delay: -0.9, drift: -1.5, hue: 'violet' },
  { id: 'p4', y: '76%', size: 4.5, duration: 3.9, delay: -2.6, drift: -2, hue: 'lavender' },
  { id: 'p5', y: '32%', size: 5, duration: 3.2, delay: -2.1, drift: 2.5, hue: 'amethyst' },
  { id: 'p6', y: '56%', size: 4.5, duration: 2.8, delay: -1.2, drift: -2, hue: 'sapphire' },
  { id: 'p7', y: '24%', size: 4.5, duration: 3.7, delay: -3.0, drift: 2, hue: 'violet' },
  { id: 'p8', y: '70%', size: 5.5, duration: 3.0, delay: -0.2, drift: -1.5, hue: 'amethyst' },
  { id: 'p9', y: '48%', size: 5, duration: 3.4, delay: -2.4, drift: 2, hue: 'lavender' },
] as const;

export interface ThinkingEffortSelectorProps {
  choices: readonly DriverChoice[];
  value?: string | null;
  defaultValue?: string | null;
  onChange: (effortId: string) => void;
  title?: string;
  subtitle?: string | null;
  ariaLabel?: string;
  disabled?: boolean;
  compact?: boolean;
  showHeader?: boolean;
  showDescription?: boolean;
  testId?: string;
  className?: string;
}

export const ThinkingEffortSelector: React.FC<ThinkingEffortSelectorProps> = ({
  choices,
  value,
  defaultValue = null,
  onChange,
  title,
  subtitle = null,
  ariaLabel,
  disabled = false,
  compact = false,
  showHeader = true,
  showDescription = true,
  testId,
  className = '',
}) => {
  const { locale, t } = useMessages(chatComposerToolsMessages);
  const reduceMotion = useReduceMotion() || prefersReducedMotion();

  const channelRef = useRef<HTMLDivElement | null>(null);
  const activeAnimRef = useRef<AnimationPlaybackControls | null>(null);
  const recoilAnimRef = useRef<AnimationPlaybackControls | null>(null);
  const pointerActiveRef = useRef(false);
  const activePointerIdRef = useRef<number | null>(null);
  const dragMovedRef = useRef(false);
  const startedStopIndexRef = useRef<number | null>(null);
  const suppressNextClickRef = useRef(false);
  const dragStartXRef = useRef(0);
  const lastMoveRef = useRef<{ ratio: number; time: number }>({ ratio: 0, time: 0 });
  const velocityRef = useRef(0);

  const [isDragging, setIsDragging] = useState(false);
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [optimisticIndex, setOptimisticIndex] = useState<number | null>(null);
  const [hoveredIndex, setHoveredIndex] = useState<number | null>(null);
  const [isRailHovered, setIsRailHovered] = useState(false);
  const [pulseNonce, setPulseNonce] = useState(0);
  const [elevatedWaveNonce, setElevatedWaveNonce] = useState(0);

  const localizedSteps = useMemo(
    () =>
      choices.map((step) => ({
        ...step,
        localizedLabel: localizeEffortLabelText(step.id, t, step.label),
        localizedDetail: localizeEffortDetailText(step.id, t, step.detail),
      })),
    [choices, t],
  );

  const stepCount = localizedSteps.length;
  const resolvedDefaultId = useMemo(() => {
    if (defaultValue) {
      const found = localizedSteps.find(
        (s) => s.id.toLowerCase() === defaultValue.toLowerCase(),
      );
      if (found) return found.id;
    }
    return (
      localizedSteps.find((s) => s.id.toLowerCase() === 'medium')?.id ??
      localizedSteps[0]?.id ??
      null
    );
  }, [defaultValue, localizedSteps]);

  const propActiveIndex = useMemo(() => {
    if (stepCount === 0) return 0;
    const target = (value || resolvedDefaultId || '').toLowerCase();
    const idx = localizedSteps.findIndex((s) => s.id.toLowerCase() === target);
    return idx >= 0 ? idx : 0;
  }, [localizedSteps, resolvedDefaultId, stepCount, value]);

  // Clear optimistic override once parent value prop catches up or choice list changes
  useEffect(() => {
    setOptimisticIndex(null);
  }, [value, stepCount]);

  const activeIndex =
    optimisticIndex !== null && optimisticIndex < stepCount
      ? optimisticIndex
      : propActiveIndex;

  const restingRatio = stepCount > 1 ? activeIndex / (stepCount - 1) : 0.5;

  // MotionValues drive 120fps drag tracking & velocity-aware spring settling without React re-renders
  const progressMv = useMotionValue(restingRatio);
  const fillClipPath = useTransform(progressMv, (v) => {
    const p = Math.max(0, Math.min(1, v));
    const remain = (1 - p).toFixed(5);
    return `inset(0 calc(${remain} * (100% - var(--thinking-track-h, 1.625rem))) 0 0 round 9999px)`;
  });
  const thumbLeftPct = useTransform(progressMv, (v) => `${Math.max(0, Math.min(1, v)) * 100}%`);
  const thumbScaleTarget = useSpring(1, { stiffness: 460, damping: 28, mass: 0.65 });
  const impactRecoilX = useMotionValue(0);

  const animateProgressTo = useCallback(
    (targetRatio: number, initialVelocity = 0) => {
      activeAnimRef.current?.stop();
      const clamped = Math.max(0, Math.min(1, targetRatio));
      if (reduceMotion) {
        progressMv.set(clamped);
        return;
      }
      activeAnimRef.current = animate(progressMv, clamped, {
        ...SNAP_SPRING,
        velocity: Math.max(-4, Math.min(4, initialVelocity)),
      });
    },
    [progressMv, reduceMotion],
  );

  // Sync motion progress whenever activeIndex changes from outside (prop, model switch, keyboard)
  useEffect(() => {
    if (isDragging) return;
    animateProgressTo(restingRatio, 0);
  }, [animateProgressTo, isDragging, restingRatio]);

  // Smooth thumb scale response to drag / hover states (kept concentric inside capsule track)
  useEffect(() => {
    if (reduceMotion) {
      thumbScaleTarget.jump(1);
      return;
    }
    thumbScaleTarget.set(isDragging ? 1.1 : isRailHovered ? 1.05 : 1);
  }, [isDragging, isRailHovered, reduceMotion, thumbScaleTarget]);

  // Stop any running animation on unmount
  useEffect(() => {
    return () => {
      activeAnimRef.current?.stop();
      recoilAnimRef.current?.stop();
    };
  }, []);

  // Reset transient indices if step count shrinks dynamically on model switch
  useEffect(() => {
    if (hoveredIndex !== null && hoveredIndex >= stepCount) {
      setHoveredIndex(null);
    }
    if (dragIndex !== null && dragIndex >= stepCount) {
      setDragIndex(null);
      setIsDragging(false);
    }
  }, [dragIndex, hoveredIndex, stepCount]);

  const activeVisualIndex = isDragging && dragIndex !== null ? dragIndex : activeIndex;
  const displayIndex =
    isDragging && dragIndex !== null
      ? dragIndex
      : hoveredIndex !== null
        ? hoveredIndex
        : activeIndex;

  const activeStep = localizedSteps[activeIndex] ?? localizedSteps[0];
  const displayStep = localizedSteps[displayIndex] ?? activeStep;

  const displayGlyph = useMemo(
    () =>
      resolveEffortGlyph(
        localizedSteps.map((s) => s.id),
        displayStep?.id ?? null,
        locale,
      ),
    [displayStep?.id, locale, localizedSteps],
  );

  const displayTone = resolveEffortTone(displayStep?.id, displayIndex, stepCount);
  const railTone = resolveEffortTone(
    localizedSteps[activeVisualIndex]?.id,
    activeVisualIndex,
    stepCount,
  );
  const isElevated = railTone === 'peak' || railTone === 'overdrive';

  const prevRailToneRef = useRef<EffortIntensityTone>(railTone);
  useEffect(() => {
    const prev = prevRailToneRef.current;
    prevRailToneRef.current = railTone;
    if ((railTone === 'peak' || railTone === 'overdrive') && prev !== railTone) {
      setElevatedWaveNonce((n) => n + 1);
      if (!reduceMotion) {
        recoilAnimRef.current?.stop();
        recoilAnimRef.current = animate(impactRecoilX, [0, 1.5, -0.4, 0], {
          duration: 0.2,
          ease: [0.22, 1, 0.36, 1],
        });
      }
    }
  }, [impactRecoilX, railTone, reduceMotion]);

  const commitIndex = useCallback(
    (index: number, releaseVelocity = 0) => {
      if (disabled || stepCount === 0) return;
      const clamped = Math.max(0, Math.min(stepCount - 1, index));
      const target = localizedSteps[clamped];
      if (!target) return;
      const targetRatio = stepCount > 1 ? clamped / (stepCount - 1) : 0.5;
      setOptimisticIndex(clamped);
      animateProgressTo(targetRatio, releaseVelocity);
      if (target.id.toLowerCase() !== (activeStep?.id ?? '').toLowerCase()) {
        setPulseNonce((n) => n + 1);
      }
      onChange(target.id);
    },
    [activeStep?.id, animateProgressTo, disabled, localizedSteps, onChange, stepCount],
  );

  const computeFromClientX = useCallback(
    (clientX: number): { ratio: number; index: number } => {
      const channel = channelRef.current;
      if (!channel || stepCount <= 1) {
        return { ratio: 0.5, index: 0 };
      }
      const channelRect = channel.getBoundingClientRect();
      let left = channelRect.left;
      let usableWidth = channelRect.width;
      if (usableWidth <= 1) {
        const railEl = channel.closest('.kite-thinking-rail') ?? channel.parentElement;
        if (railEl) {
          const parentRect = railEl.getBoundingClientRect();
          const halfTrack = compact ? 11 : 13;
          left = parentRect.left + halfTrack;
          usableWidth = Math.max(parentRect.width - halfTrack * 2, 1);
        }
      } else {
        usableWidth = Math.max(usableWidth, 1);
      }
      const ratio = Math.max(0, Math.min(1, (clientX - left) / usableWidth));
      const index = Math.max(0, Math.min(stepCount - 1, Math.round(ratio * (stepCount - 1))));
      return { ratio, index };
    },
    [compact, stepCount],
  );

  const handleRailPointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
    if (disabled || stepCount <= 1 || e.button !== 0) return;
    const stopEl = (e.target as HTMLElement | null)?.closest?.('[data-stop-index]') as
      | HTMLElement
      | null;
    const stopIdxAttr = stopEl?.getAttribute('data-stop-index');
    const parsedStopIdx =
      stopIdxAttr !== null && stopIdxAttr !== undefined ? Number(stopIdxAttr) : NaN;
    startedStopIndexRef.current = Number.isInteger(parsedStopIdx) ? parsedStopIdx : null;

    const computed = computeFromClientX(e.clientX);
    pointerActiveRef.current = true;
    activePointerIdRef.current = e.pointerId;
    dragStartXRef.current = e.clientX;
    dragMovedRef.current = false;
    suppressNextClickRef.current = true;
    velocityRef.current = 0;
    lastMoveRef.current = { ratio: computed.ratio, time: performance.now() };

    e.currentTarget.setPointerCapture?.(e.pointerId);

    // If pressing directly on empty rail space (not a stop dot), engage drag immediately
    if (startedStopIndexRef.current === null) {
      activeAnimRef.current?.stop();
      setIsDragging(true);
      setDragIndex(computed.index);
      progressMv.set(computed.ratio);
    }
  };

  const handleRailPointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
    if (disabled || stepCount <= 1) return;
    if (!pointerActiveRef.current || activePointerIdRef.current !== e.pointerId) return;

    const { ratio, index } = computeFromClientX(e.clientX);
    const now = performance.now();
    const dtSec = Math.max((now - lastMoveRef.current.time) / 1000, 0.004);
    const rawVel = (ratio - lastMoveRef.current.ratio) / dtSec;
    velocityRef.current = velocityRef.current * 0.45 + rawVel * 0.55;
    lastMoveRef.current = { ratio, time: now };

    if (!dragMovedRef.current && Math.abs(e.clientX - dragStartXRef.current) > 3) {
      dragMovedRef.current = true;
      activeAnimRef.current?.stop();
      setIsDragging(true);
    }

    if (dragMovedRef.current || isDragging) {
      progressMv.set(ratio);
      setDragIndex((prev) => (prev === index ? prev : index));
    }
  };

  const finishDrag = (e: React.PointerEvent<HTMLDivElement>, cancelled = false) => {
    if (!pointerActiveRef.current || activePointerIdRef.current !== e.pointerId) return;
    e.currentTarget.releasePointerCapture?.(e.pointerId);
    pointerActiveRef.current = false;
    activePointerIdRef.current = null;

    const wasDragging = dragMovedRef.current || isDragging;
    const { index } = computeFromClientX(e.clientX);
    const releaseVelocity = wasDragging ? velocityRef.current * 0.45 : 0;

    // Always commit the exact stop highlighted under the thumb on release;
    // carry damped release velocity into the spring curve so settling feels fluid.
    const finalIndex = dragMovedRef.current
      ? index
      : (startedStopIndexRef.current ?? dragIndex ?? index);

    startedStopIndexRef.current = null;
    setIsDragging(false);
    setDragIndex(null);

    if (!cancelled) {
      commitIndex(finalIndex, releaseVelocity);
    } else {
      animateProgressTo(restingRatio, 0);
    }

    window.setTimeout(() => {
      suppressNextClickRef.current = false;
      dragMovedRef.current = false;
    }, 0);
  };

  const handleGroupKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (disabled || stepCount <= 1) return;
    if (e.key === 'ArrowRight' || e.key === 'ArrowUp') {
      e.preventDefault();
      commitIndex(activeIndex + 1);
    } else if (e.key === 'ArrowLeft' || e.key === 'ArrowDown') {
      e.preventDefault();
      commitIndex(activeIndex - 1);
    } else if (e.key === 'Home') {
      e.preventDefault();
      commitIndex(0);
    } else if (e.key === 'End') {
      e.preventDefault();
      commitIndex(stepCount - 1);
    }
  };

  if (stepCount === 0) {
    return null;
  }

  const showAllStepLabels = stepCount <= 4;
  const hasAnyDetail = useMemo(
    () => localizedSteps.some((step) => Boolean(step.localizedDetail)),
    [localizedSteps],
  );
  const isDisplayDefault = Boolean(
    resolvedDefaultId &&
      displayStep &&
      displayStep.id.toLowerCase() === resolvedDefaultId.toLowerCase(),
  );

  return (
    <div
      data-testid={testId}
      data-tone={railTone}
      data-display-tone={displayTone}
      data-elevated={isElevated ? 'true' : undefined}
      data-dragging={isDragging ? 'true' : undefined}
      className={`kite-thinking-selector${compact ? ' kite-thinking-selector--compact' : ''}${
        className ? ` ${className}` : ''
      }`}
    >
      {showHeader && (
        <div className="kite-thinking-selector__header">
          <span className="kite-thinking-selector__lead">
            <EffortBarsSvg
              heights={displayGlyph.heights}
              filledUntil={displayGlyph.filledUntil}
              height={compact ? 11 : 12}
              tone={displayTone}
              className="kite-thinking-selector__glyph"
            />
            <span className="kite-thinking-selector__title">
              {title ?? t('thinking')}
            </span>
            {subtitle && (
              <span className="kite-thinking-selector__subtitle">{subtitle}</span>
            )}
          </span>
        </div>
      )}

      {/* Encapsulating rounded pill rail with continuous Low->High gradient & peak wave effects */}
      <div
        role="radiogroup"
        aria-label={ariaLabel ?? t('reasoningEffort')}
        data-testid={testId ? `${testId}-rail` : undefined}
        data-tone={railTone}
        data-elevated={isElevated ? 'true' : undefined}
        data-dragging={isDragging ? 'true' : undefined}
        data-disabled={disabled ? 'true' : undefined}
        className="kite-thinking-rail"
        onPointerDown={handleRailPointerDown}
        onPointerMove={handleRailPointerMove}
        onPointerUp={(e) => finishDrag(e, false)}
        onPointerCancel={(e) => finishDrag(e, true)}
        onMouseEnter={() => !disabled && setIsRailHovered(true)}
        onMouseLeave={() => {
          setIsRailHovered(false);
          setHoveredIndex(null);
        }}
        onKeyDown={handleGroupKeyDown}
      >
        {/* Lightweight GPU stage: zero filter:blur passes for lag-free 120fps WebView2 transitions */}
        <motion.div className="kite-thinking-rail__stage" style={{ x: impactRecoilX }}>
          {/* Quiet gradient resting glow (no filter:blur) */}
          <span
            aria-hidden="true"
            className="kite-thinking-rail__aura"
            data-tone={railTone}
            data-elevated={isElevated ? 'true' : undefined}
            data-testid={testId ? `${testId}-elevated-aura` : undefined}
          />
          {isElevated && !reduceMotion && elevatedWaveNonce > 0 && (
            /* Single smooth radial-gradient transient aura (~1.65s, zero blur pass) */
            <span
              key={`chroma-aura-${elevatedWaveNonce}`}
              aria-hidden="true"
              className="kite-thinking-rail__chroma-aura"
              data-tone={railTone}
              data-testid={testId ? `${testId}-chroma-aura` : undefined}
            />
          )}

          {/* Full-width rounded capsule track housing the clipped continuous gradient, particles & glass sheen */}
          <div className="kite-thinking-rail__track" aria-hidden="true">
            <motion.div
              className="kite-thinking-rail__fill-clip"
              data-tone={railTone}
              data-elevated={isElevated ? 'true' : undefined}
              style={{ clipPath: fillClipPath }}
            >
              <span className="kite-thinking-rail__fill-base" />
              <span className="kite-thinking-rail__fill-elevated" data-tone={railTone} />
              {/* Flowing interior luminous micro-particles in Very High / Overthinking (pure radial-gradient, zero box-shadow) */}
              {isElevated && !reduceMotion && (
                <span
                  className="kite-thinking-rail__flow-field"
                  data-testid={testId ? `${testId}-flow-particles` : undefined}
                >
                  {FLOW_PARTICLES.map((particle) => (
                    <span
                      key={particle.id}
                      className="kite-thinking-rail__flow-lane"
                      style={
                        {
                          top: particle.y,
                          '--p-drift': `${particle.drift}px`,
                          animationDuration: `${particle.duration}s`,
                          animationDelay: `${particle.delay}s`,
                        } as CSSProperties
                      }
                    >
                      <span
                        className="kite-thinking-rail__flow-dot"
                        data-hue={particle.hue}
                        style={{ width: particle.size, height: particle.size }}
                      />
                    </span>
                  ))}
                </span>
              )}
              {/* Soft diagonal glass-reflection sheen sweeping across the filled bar (zero filter:blur) */}
              {!reduceMotion && pulseNonce > 0 && (
                <span
                  key={`sheen-commit-${pulseNonce}`}
                  className="kite-thinking-rail__sheen kite-thinking-rail__sheen--commit"
                  data-elevated={isElevated ? 'true' : undefined}
                />
              )}
              {isElevated && !reduceMotion && (
                <span
                  className="kite-thinking-rail__sheen kite-thinking-rail__sheen--ambient"
                  data-testid={testId ? `${testId}-ambient-sheen` : undefined}
                />
              )}
            </motion.div>
          </div>

          <div ref={channelRef} className="kite-thinking-rail__channel">
            {/* Clickable discrete accessible radio stops */}
            {localizedSteps.map((step, index) => {
              const stopPct = stepCount > 1 ? (index / (stepCount - 1)) * 100 : 50;
              const isSelected = index === activeIndex;
              const isPassed = index <= activeVisualIndex;
              const isCurrentVisual = index === activeVisualIndex;
              const isHovered = hoveredIndex === index;
              const stopTone = resolveEffortTone(step.id, index, stepCount);

              return (
                <button
                  key={step.id}
                  type="button"
                  role="radio"
                  aria-checked={isSelected}
                  aria-label={step.localizedLabel}
                  tabIndex={isSelected ? 0 : -1}
                  disabled={disabled}
                  title={
                    step.localizedDetail
                      ? `${step.localizedLabel} — ${step.localizedDetail}`
                      : step.localizedLabel
                  }
                  data-effort-id={step.id}
                  data-stop-index={index}
                  data-tone={stopTone}
                  data-passed={isPassed ? 'true' : undefined}
                  data-current={isCurrentVisual ? 'true' : undefined}
                  data-hovered={isHovered ? 'true' : undefined}
                  className="kite-thinking-rail__stop"
                  style={{ left: `${stopPct}%` } as CSSProperties}
                  onMouseEnter={() => !disabled && setHoveredIndex(index)}
                  onFocus={() => !disabled && setHoveredIndex(index)}
                  onBlur={() => setHoveredIndex((prev) => (prev === index ? null : prev))}
                  onClick={(e) => {
                    if (suppressNextClickRef.current || dragMovedRef.current) {
                      e.preventDefault();
                      suppressNextClickRef.current = false;
                      dragMovedRef.current = false;
                      return;
                    }
                    commitIndex(index);
                  }}
                >
                  <span className="kite-thinking-rail__dot" aria-hidden="true" />
                </button>
              );
            })}

            {/* Concentric circular draggable thumb nestled cleanly inside the rounded capsule */}
            <motion.span
              aria-hidden="true"
              className="kite-thinking-rail__thumb"
              data-tone={railTone}
              data-elevated={isElevated ? 'true' : undefined}
              data-dragging={isDragging ? 'true' : undefined}
              style={{ left: thumbLeftPct, scale: thumbScaleTarget }}
            >
              <span className="kite-thinking-rail__thumb-halo" />
              {/* Clean, lightweight single shockwave ring around the Very High thumb (zero blur/shadow) */}
              {isElevated && !reduceMotion && elevatedWaveNonce > 0 && (
                <span
                  key={`impact-${elevatedWaveNonce}`}
                  className="kite-thinking-rail__impact-burst"
                  data-testid={testId ? `${testId}-impact-burst` : undefined}
                >
                  <span className="kite-thinking-rail__shock-ring" data-tone={railTone} />
                </span>
              )}
              {!isElevated && !reduceMotion && pulseNonce > 0 && (
                <motion.span
                  key={`pulse-${pulseNonce}`}
                  className="kite-thinking-rail__thumb-ripple"
                  initial={{ opacity: 0.45, scale: 0.94 }}
                  animate={{ opacity: 0, scale: 1.56 }}
                  transition={{ duration: 0.36, ease: [0.23, 1, 0.32, 1] }}
                />
              )}
              <span className="kite-thinking-rail__thumb-core" />
            </motion.span>
          </div>
        </motion.div>
      </div>

      {/* Adaptive crisp stop labels below rail (zero truncation) */}
      <div
        aria-hidden="true"
        className={`kite-thinking-labels${
          showAllStepLabels ? ' kite-thinking-labels--spread' : ' kite-thinking-labels--anchored'
        }`}
      >
        {showAllStepLabels ? (
          localizedSteps.map((step, index) => {
            const isSelected = index === activeVisualIndex;
            const isHovered = hoveredIndex === index;
            const align =
              index === 0
                ? 'start'
                : index === stepCount - 1
                  ? 'end'
                  : 'center';
            const stopRatio = stepCount > 1 ? index / (stepCount - 1) : 0.5;
            const stopTone = resolveEffortTone(step.id, index, stepCount);
            return (
              <button
                key={step.id}
                type="button"
                tabIndex={-1}
                disabled={disabled}
                data-align={align}
                data-tone={stopTone}
                data-active={isSelected ? 'true' : undefined}
                data-hovered={isHovered ? 'true' : undefined}
                className="kite-thinking-labels__item"
                style={
                  align === 'center'
                    ? ({
                        left: `calc(var(--thinking-track-h, 1.625rem) / 2 + (100% - var(--thinking-track-h, 1.625rem)) * ${stopRatio})`,
                      } as CSSProperties)
                    : undefined
                }
                onMouseEnter={() => !disabled && setHoveredIndex(index)}
                onMouseLeave={() => setHoveredIndex((prev) => (prev === index ? null : prev))}
                onClick={() => commitIndex(index)}
              >
                {step.localizedLabel}
              </button>
            );
          })
        ) : (
          <>
            <button
              type="button"
              tabIndex={-1}
              disabled={disabled}
              data-align="start"
              data-tone={resolveEffortTone(localizedSteps[0]?.id, 0, stepCount)}
              data-active={displayIndex === 0 ? 'true' : undefined}
              data-dimmed={displayIndex > 0 && displayIndex === 1 ? 'true' : undefined}
              className="kite-thinking-labels__item"
              onClick={() => commitIndex(0)}
            >
              {localizedSteps[0]?.localizedLabel}
            </button>
            {displayIndex > 0 && displayIndex < stepCount - 1 && (
              <span
                className="kite-thinking-labels__floating"
                data-tone={displayTone}
                style={
                  {
                    left: `calc(var(--thinking-track-h, 1.625rem) / 2 + (100% - var(--thinking-track-h, 1.625rem)) * ${
                      displayIndex / (stepCount - 1)
                    })`,
                  } as CSSProperties
                }
              >
                {displayStep?.localizedLabel}
              </span>
            )}
            <button
              type="button"
              tabIndex={-1}
              disabled={disabled}
              data-align="end"
              data-tone={resolveEffortTone(
                localizedSteps[stepCount - 1]?.id,
                stepCount - 1,
                stepCount,
              )}
              data-active={displayIndex === stepCount - 1 ? 'true' : undefined}
              data-dimmed={
                displayIndex < stepCount - 1 && displayIndex === stepCount - 2
                  ? 'true'
                  : undefined
              }
              className="kite-thinking-labels__item"
              onClick={() => commitIndex(stepCount - 1)}
            >
              {localizedSteps[stepCount - 1]?.localizedLabel}
            </button>
          </>
        )}
      </div>

      {/* Animated concise single-line description caption (fixed height prevents popover jitter) */}
      {showDescription && hasAnyDetail && (
        <div className="kite-thinking-caption-row">
          <motion.p
            key={displayStep?.id ?? 'empty'}
            initial={reduceMotion ? false : { opacity: 0.35, y: 3 }}
            animate={{ opacity: 1, y: 0 }}
            transition={reduceMotion ? tweens.instant : tweens.swap}
            className="kite-thinking-caption"
            title={displayStep?.localizedDetail || undefined}
          >
            {displayStep?.localizedDetail ?? ''}
          </motion.p>
          {isDisplayDefault && (
            <span className="kite-thinking-default-tag">{t('effortDefaultBadge')}</span>
          )}
        </div>
      )}
    </div>
  );
};
