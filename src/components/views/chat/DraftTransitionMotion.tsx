import React, { useEffect, useLayoutEffect, useRef } from 'react';
import { motion, useIsPresent } from 'motion/react';
import { shift, tweens } from '../../../motion/standard/tokens';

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
 * disables pointer interaction and marks the node inert immediately on exit.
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
            : { opacity: 0, y: -12, scale: 0.98, transition: tweens.swap }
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
 * Exits the draft-only lower context strip out of flow inside its relative
 * anchor so the composer box retains its final resting height on frame 1.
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
          : { opacity: 0, y: -8, transition: tweens.swap }
      }
      style={isPresent ? undefined : { pointerEvents: 'none' }}
    >
      {children}
    </motion.div>
  );
});
