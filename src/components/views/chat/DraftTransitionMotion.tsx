import React, { useCallback, useEffect, useLayoutEffect, useRef } from 'react';
import { motion, useIsPresent } from 'motion/react';
import { eases, shift, tweens } from '../../../motion/standard/tokens';

/** Unified GPU-composited choreography timing & easing constants. */
export const COMPOSER_DOCK_DURATION_MS = 260;
export const PROMPT_LAUNCH_DURATION_MS = 260;
export const DRAFT_HERO_EXIT_DURATION_S = 0.11;
export const CONTEXT_STRIP_EXIT_DURATION_S = 0.09;
export const ACTIVITY_HANDOFF_DELAY_MS = 110;
export const MOTION_EASE_OUT_EXPO = 'cubic-bezier(0.22, 1, 0.36, 1)';
export const PROMPT_LAUNCH_MAX_DISTANCE_PX = 420;
export const PROMPT_LAUNCH_FALLBACK_OFFSET_PX = 24;

export interface PromptLaunchGeometry {
  bubbleTop: number;
  bubbleHeight: number;
  composerTop: number | null;
  scrollerBottom: number | null;
  enteredFromDraft: boolean;
}

/**
 * Computes bottom-anchored FLIP translation (`deltaY <= 0`) for the composer dock glide.
 * Anchoring to `.kite-composer-main.bottom` guarantees 0px upward jump on the model-selector
 * footer even when a multiline draft textarea collapses to 1 line on send.
 */
export function computeComposerDockDeltaY(beforeBottom: number, afterBottom: number): number {
  if (!Number.isFinite(beforeBottom) || !Number.isFinite(afterBottom)) return 0;
  const deltaY = Math.round(beforeBottom - afterBottom);
  if (deltaY > -2) return 0;
  return deltaY;
}

/**
 * Computes the upward GPU launch offset (`translate3d(0, deltaY, 0) -> 0`) for a newly
 * submitted user bubble so it lifts smoothly out of the composer in both draft->conversation
 * handoffs and active-conversation follow-ups without starting clipped below the scrollport.
 */
export function computePromptLaunchDeltaY({
  bubbleTop,
  bubbleHeight,
  composerTop,
  scrollerBottom,
}: PromptLaunchGeometry): number {
  if (composerTop === null || !Number.isFinite(composerTop)) {
    return PROMPT_LAUNCH_FALLBACK_OFFSET_PX;
  }
  const safeHeight = Number.isFinite(bubbleHeight) && bubbleHeight > 0 ? bubbleHeight : 24;
  const visibleSlice = Math.min(Math.max(safeHeight * 0.65, 24), 48);
  const hasScrollerBottom = scrollerBottom !== null && Number.isFinite(scrollerBottom);
  const maxStartTop = hasScrollerBottom ? scrollerBottom - visibleSlice : composerTop;
  const startTop = Math.min(composerTop, maxStartTop);
  const rawDelta = Math.round(startTop - bubbleTop);

  if (rawDelta <= 0) {
    if (hasScrollerBottom) {
      const headroom = Math.round(scrollerBottom - visibleSlice - bubbleTop);
      if (headroom > 0) {
        return Math.min(headroom, PROMPT_LAUNCH_MAX_DISTANCE_PX);
      }
    }
    return PROMPT_LAUNCH_FALLBACK_OFFSET_PX;
  }

  return Math.min(rawDelta, PROMPT_LAUNCH_MAX_DISTANCE_PX);
}

interface VerticalRect {
  top: number;
  bottom: number;
}

function measureComposerMain(region: HTMLElement | null): VerticalRect | null {
  if (!region) return null;
  const target = region.querySelector<HTMLElement>('.kite-composer-main') ?? region;
  const rect = target.getBoundingClientRect();
  if (!Number.isFinite(rect.top) || !Number.isFinite(rect.bottom)) return null;
  if (rect.top === 0 && rect.bottom === 0 && rect.height === 0) return null;
  return { top: rect.top, bottom: rect.bottom };
}

function escapeAttrValue(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value);
  }
  return value.replace(/["\\]/g, '\\$&');
}

function safeCancelAnimation(anim: Animation | null): void {
  if (!anim) return;
  try {
    anim.cancel();
  } catch {
    // Ignore cancellation errors on detached nodes or test stubs.
  }
}

export interface DraftAndTurnTransitionOptions {
  threadId: string | null;
  isDraft: boolean;
  userItemIds: readonly string[];
  reducedMotion: boolean;
  transcriptRef: React.RefObject<HTMLElement | null>;
  composerRegionRef: React.RefObject<HTMLElement | null>;
}

export interface DraftAndTurnTransitionResult {
  enteredFromDraft: boolean;
  capturePreSendGeometry: () => void;
}

/**
 * Unified GPU-composited WAAPI choreography for both draft-to-conversation dock +
 * prompt handoff and active-conversation follow-up prompt launches.
 *
 * Call strictly AFTER `useTranscriptLiveEdge` so the transcript scroll position is
 * already pinned to the live edge before this hook measures the newly submitted bubble.
 */
export function useDraftAndTurnTransition({
  threadId,
  isDraft,
  userItemIds,
  reducedMotion,
  transcriptRef,
  composerRegionRef,
}: DraftAndTurnTransitionOptions): DraftAndTurnTransitionResult {
  const initializedRef = useRef(false);
  const wasDraftRef = useRef(isDraft);
  const prevThreadIdRef = useRef<string | null>(threadId);
  const materializedMapRef = useRef<Map<string, string>>(new Map());
  const knownUserIdsRef = useRef<Set<string>>(new Set(userItemIds));
  const lastMainRectRef = useRef<VerticalRect | null>(null);
  const preSendMainRectRef = useRef<VerticalRect | null>(null);
  const pendingSendRef = useRef(false);
  const activeDockAnimRef = useRef<Animation | null>(null);
  const activeBubbleAnimRef = useRef<Animation | null>(null);
  const restoreClipRef = useRef<(() => void) | null>(null);

  const enteredFromDraft = !isDraft && wasDraftRef.current;
  const userItemIdsKey = userItemIds.join('\u0000');

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onMaterialized = (event: Event) => {
      const detail = (event as CustomEvent<{ draftId?: string; realId?: string }>).detail;
      if (detail?.draftId && detail?.realId) {
        materializedMapRef.current.set(detail.draftId, detail.realId);
      }
    };
    window.addEventListener('kite:thread-materialized', onMaterialized);
    return () => window.removeEventListener('kite:thread-materialized', onMaterialized);
  }, []);

  useEffect(() => {
    return () => {
      safeCancelAnimation(activeDockAnimRef.current);
      safeCancelAnimation(activeBubbleAnimRef.current);
      activeDockAnimRef.current = null;
      activeBubbleAnimRef.current = null;
      restoreClipRef.current?.();
      restoreClipRef.current = null;
    };
  }, []);

  const capturePreSendGeometry = useCallback(() => {
    const rect = measureComposerMain(composerRegionRef.current);
    if (rect) {
      preSendMainRectRef.current = rect;
      lastMainRectRef.current = rect;
    }
    pendingSendRef.current = true;
  }, [composerRegionRef]);

  useLayoutEffect(() => {
    const composerRegion = composerRegionRef.current;
    const afterRect = measureComposerMain(composerRegion);

    if (!initializedRef.current) {
      initializedRef.current = true;
      wasDraftRef.current = isDraft;
      prevThreadIdRef.current = threadId;
      knownUserIdsRef.current = new Set(userItemIds);
      lastMainRectRef.current = afterRect;
      return;
    }

    const prevThreadId = prevThreadIdRef.current;
    const isMaterializedSameThread =
      prevThreadId !== null &&
      threadId !== null &&
      materializedMapRef.current.get(prevThreadId) === threadId;
    const isSameLogicalThread = prevThreadId === threadId || isMaterializedSameThread;
    const justExitedDraft = wasDraftRef.current && !isDraft;
    const isDraftSend = justExitedDraft && (isSameLogicalThread || pendingSendRef.current);

    if (reducedMotion) {
      safeCancelAnimation(activeDockAnimRef.current);
      safeCancelAnimation(activeBubbleAnimRef.current);
      activeDockAnimRef.current = null;
      activeBubbleAnimRef.current = null;
      restoreClipRef.current?.();
      restoreClipRef.current = null;
      wasDraftRef.current = isDraft;
      prevThreadIdRef.current = threadId;
      knownUserIdsRef.current = new Set(userItemIds);
      lastMainRectRef.current = afterRect;
      preSendMainRectRef.current = null;
      pendingSendRef.current = false;
      return;
    }

    // Switching to an unrelated historical thread cancels in-flight motion and resets known rows.
    if (!isSameLogicalThread && !isDraftSend) {
      safeCancelAnimation(activeDockAnimRef.current);
      safeCancelAnimation(activeBubbleAnimRef.current);
      activeDockAnimRef.current = null;
      activeBubbleAnimRef.current = null;
      restoreClipRef.current?.();
      restoreClipRef.current = null;
      wasDraftRef.current = isDraft;
      prevThreadIdRef.current = threadId;
      knownUserIdsRef.current = new Set(userItemIds);
      lastMainRectRef.current = afterRect;
      preSendMainRectRef.current = null;
      pendingSendRef.current = false;
      return;
    }

    const preRect = preSendMainRectRef.current ?? lastMainRectRef.current;

    // 1. Draft -> active composer dock glide (bottom-anchored GPU FLIP, zero footer snap).
    if (isDraftSend && composerRegion && preRect && afterRect && typeof composerRegion.animate === 'function') {
      const dockDeltaY = computeComposerDockDeltaY(preRect.bottom, afterRect.bottom);
      if (dockDeltaY !== 0) {
        safeCancelAnimation(activeDockAnimRef.current);
        const anim = composerRegion.animate(
          [
            { transform: `translate3d(0, ${dockDeltaY}px, 0)` },
            { transform: 'translate3d(0, 0, 0)' },
          ],
          {
            duration: COMPOSER_DOCK_DURATION_MS,
            easing: MOTION_EASE_OUT_EXPO,
          },
        );
        activeDockAnimRef.current = anim;
        anim.onfinish = () => {
          if (activeDockAnimRef.current === anim) {
            activeDockAnimRef.current = null;
          }
        };
      }
    }

    // 2. User prompt bubble launch (unified across draft->active and active follow-up turns).
    const latestUserId = userItemIds.length > 0 ? userItemIds[userItemIds.length - 1] : null;
    const isNewlyAppendedUserBubble =
      !isDraft &&
      latestUserId !== null &&
      !knownUserIdsRef.current.has(latestUserId) &&
      (isDraftSend || knownUserIdsRef.current.size > 0 || pendingSendRef.current);

    if (isNewlyAppendedUserBubble && latestUserId) {
      const transcriptEl = transcriptRef.current;
      const bubbleEl = transcriptEl?.querySelector<HTMLElement>(
        `[data-turn-user-id="${escapeAttrValue(latestUserId)}"]`,
      );
      if (bubbleEl && typeof bubbleEl.animate === 'function') {
        const bubbleRect = bubbleEl.getBoundingClientRect();
        const scrollerRect = transcriptEl ? transcriptEl.getBoundingClientRect() : null;
        const scrollerBottom =
          scrollerRect && (scrollerRect.bottom > 0 || scrollerRect.height > 0)
            ? scrollerRect.bottom
            : null;
        const composerTop = preRect?.top ?? afterRect?.top ?? null;
        const launchDeltaY = computePromptLaunchDeltaY({
          bubbleTop: bubbleRect.top,
          bubbleHeight: bubbleRect.height,
          composerTop,
          scrollerBottom,
          enteredFromDraft: isDraftSend,
        });
        if (launchDeltaY > 0) {
          safeCancelAnimation(activeBubbleAnimRef.current);
          restoreClipRef.current?.();
          restoreClipRef.current = null;

          // Prevent the downward-translated bubble from inflating parent `.chat-transcript`
          // scrollHeight during flight, which would otherwise trigger live-edge scroll bounce.
          const clipColumn =
            transcriptEl?.querySelector<HTMLElement>('.chat-transcript__column') ?? null;
          if (clipColumn) {
            const prevOverflowY = clipColumn.style.overflowY;
            clipColumn.style.overflowY = 'clip';
            restoreClipRef.current = () => {
              clipColumn.style.overflowY = prevOverflowY;
            };
          }

          const anim = bubbleEl.animate(
            [
              { transform: `translate3d(0, ${launchDeltaY}px, 0) scale(0.985)`, opacity: 1 },
              { transform: 'translate3d(0, 0, 0) scale(1)', opacity: 1 },
            ],
            {
              duration: PROMPT_LAUNCH_DURATION_MS,
              easing: MOTION_EASE_OUT_EXPO,
            },
          );
          activeBubbleAnimRef.current = anim;
          anim.onfinish = () => {
            if (activeBubbleAnimRef.current === anim) {
              activeBubbleAnimRef.current = null;
              restoreClipRef.current?.();
              restoreClipRef.current = null;
            }
          };
        }
      }
    }

    wasDraftRef.current = isDraft;
    prevThreadIdRef.current = threadId;
    knownUserIdsRef.current = new Set(userItemIds);
    lastMainRectRef.current = afterRect;
    preSendMainRectRef.current = null;
    pendingSendRef.current = false;
  }, [threadId, isDraft, userItemIdsKey, reducedMotion, transcriptRef, composerRegionRef]);

  return { enteredFromDraft, capturePreSendGeometry };
}

/**
 * Tracks whether the current render just transitioned out of draft state so the
 * incoming transcript can mount at full opacity on frame 0 without hiding the
 * newly submitted user prompt.
 */
export function useEnteredFromDraft(isDraft: boolean): boolean {
  const wasDraftRef = useRef(isDraft);

  useEffect(() => {
    wasDraftRef.current = isDraft;
  }, [isDraft]);

  return !isDraft && wasDraftRef.current;
}

function assignRef<T>(ref: React.ForwardedRef<T>, value: T | null): void {
  if (typeof ref === 'function') {
    ref(value);
  } else if (ref) {
    ref.current = value;
  }
}

export interface DraftHeroMotionProps {
  reducedMotion: boolean;
  className: string;
  children: React.ReactNode;
}

/**
 * Shared draft hero container for `AnimatePresence mode="popLayout"` that
 * disables pointer interaction and marks the node inert immediately on exit,
 * clearing upward ahead of the incoming user prompt flight.
 */
export const DraftHeroMotion = React.forwardRef<HTMLDivElement, DraftHeroMotionProps>(
  function DraftHeroMotion({ reducedMotion, className, children }, forwardedRef) {
    const isPresent = useIsPresent();
    const localRef = useRef<HTMLDivElement | null>(null);

    useLayoutEffect(() => {
      const node = localRef.current as (HTMLDivElement & { inert?: boolean }) | null;
      if (node) {
        node.inert = !isPresent;
      }
    }, [isPresent]);

    return (
      <motion.div
        ref={(node) => {
          localRef.current = node;
          assignRef(forwardedRef, node);
        }}
        aria-hidden={!isPresent || undefined}
        data-motion-present={isPresent ? 'true' : 'false'}
        initial={reducedMotion ? false : { opacity: 0, y: shift.handoff }}
        animate={{ opacity: 1, y: 0 }}
        exit={
          reducedMotion
            ? { opacity: 0, transition: tweens.instant }
            : {
                opacity: 0,
                y: -16,
                scale: 0.96,
                transition: { duration: DRAFT_HERO_EXIT_DURATION_S, ease: eases.leave },
              }
        }
        transition={reducedMotion ? tweens.instant : tweens.fade}
        className={className}
        style={isPresent ? undefined : { pointerEvents: 'none', zIndex: 0 }}
      >
        {children}
      </motion.div>
    );
  },
);

export interface ComposerContextStripMotionProps {
  reduceMotion: boolean;
  children: React.ReactNode;
}

/**
 * Retracts the draft-only lower context strip cleanly behind `.kite-composer-main`
 * (`z-index: 10`) on frame 0 so it never drags underneath the docking composer.
 */
export const ComposerContextStripMotion = React.forwardRef<
  HTMLDivElement,
  ComposerContextStripMotionProps
>(function ComposerContextStripMotion({ reduceMotion, children }, forwardedRef) {
  const isPresent = useIsPresent();
  const localRef = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    const node = localRef.current as (HTMLDivElement & { inert?: boolean }) | null;
    if (node) {
      node.inert = !isPresent;
    }
  }, [isPresent]);

  return (
    <motion.div
      ref={(node) => {
        localRef.current = node;
        assignRef(forwardedRef, node);
      }}
      className="kite-composer-context-strip-wrap"
      aria-hidden={!isPresent || undefined}
      initial={reduceMotion ? false : { opacity: 0, y: -6 }}
      animate={{
        opacity: 1,
        y: 0,
        transition: reduceMotion ? tweens.instant : tweens.disclosure,
      }}
      exit={
        reduceMotion
          ? { opacity: 0, transition: tweens.instant }
          : {
              opacity: 0,
              y: -22,
              transition: { duration: CONTEXT_STRIP_EXIT_DURATION_S, ease: eases.leave },
            }
      }
      style={isPresent ? undefined : { pointerEvents: 'none' }}
    >
      {children}
    </motion.div>
  );
});
