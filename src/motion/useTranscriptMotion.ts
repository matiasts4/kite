import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useRef,
  type MutableRefObject,
  type RefObject,
  type UIEvent,
} from 'react';
import { LIVE_EDGE_THRESHOLD_PX, isAtLiveEdge } from './contract';

/**
 * Tracks which transcript rows appeared after their thread mounted.
 *
 * The returned predicate answers "is this row new and should animate in?".
 * Rows already present when the thread mounted stay at rest; rows that arrive
 * later report `true` once and keep reporting `true` while they stay mounted,
 * so a re-render never restarts their entrance.
 */
export function useTranscriptMotion(threadId: string | null, itemIds: string[]) {
  const seededThreadRef = useRef<string | null>(null);
  const seededIdsRef = useRef<Set<string>>(new Set());
  const enterIdsRef = useRef<Set<string>>(new Set());

  if (seededThreadRef.current !== threadId) {
    seededThreadRef.current = threadId;
    seededIdsRef.current = new Set(itemIds);
    enterIdsRef.current = new Set();
  }

  return useCallback((id: string): boolean => {
    if (seededIdsRef.current.has(id) || enterIdsRef.current.has(id)) {
      return enterIdsRef.current.has(id);
    }
    enterIdsRef.current.add(id);
    return true;
  }, []);
}

export interface TranscriptScrollKeys {
  contentKey: string;
  followTrigger: string;
}

export interface TranscriptScrollItemLike {
  id: string;
  kind?: string;
  text?: string | null;
  detail?: string | null;
  status?: string | null;
  streaming?: boolean;
  internalDispatch?: boolean;
}

/** Computes lightweight scroll signature keys for a transcript item array. */
export function buildTranscriptScrollKeys(
  items: readonly TranscriptScrollItemLike[],
  extra = '',
): TranscriptScrollKeys {
  let totalChars = 0;
  let activeCount = 0;
  let lastUserId = '';
  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (!item) continue;
    totalChars += (item.text?.length ?? 0) + (item.detail?.length ?? 0);
    if (
      item.streaming ||
      item.status === 'running' ||
      item.status === 'inProgress' ||
      item.status === 'pending'
    ) {
      activeCount += 1;
    }
    if (item.kind === 'user' && !item.internalDispatch) {
      lastUserId = item.id;
    }
  }
  const last = items[items.length - 1];
  return {
    contentKey: `${items.length}:${totalChars}:${activeCount}:${last?.id ?? ''}:${last?.status ?? ''}:${extra}`,
    followTrigger: lastUserId,
  };
}

export interface UseTranscriptLiveEdgeOptions {
  /** Opaque value changing whenever rendered transcript content or status updates. */
  contentKey?: unknown;
  /** Changes when a new user/voice turn starts on the current thread, snapping back to bottom. */
  followTrigger?: unknown;
  /** Selector for the inner content column (defaults to '.chat-transcript__column'). */
  columnSelector?: string;
  /** Maximum distance from bottom treated as pinned (defaults to LIVE_EDGE_THRESHOLD_PX). */
  edgeThresholdPx?: number;
  /** Minimum overflow required before reporting paused state (defaults to 0). */
  overflowPauseMinPx?: number;
  /** True while the thread is rendering a temporary tail-hydration skeleton before items land. */
  hydrating?: boolean;
  /** Attach a passive native scroll listener on `transcriptRef` (coalesced per animation frame). */
  passiveScroll?: boolean;
  /** Called whenever scroll-away pause state changes. */
  onPauseChange?: (paused: boolean) => void;
}

export interface TranscriptLiveEdgeResult {
  handleScroll: (e: UIEvent<HTMLElement>) => void;
  scrollToBottom: () => void;
  /** Explicitly pauses live-edge following (e.g., before jumping to an earlier turn). */
  pauseLiveEdge: () => void;
  /** Synchronously re-pins the transcript when an adjacent panel (e.g., composer) resizes before paint. */
  syncLiveEdge: () => void;
}

function hasActiveSelectionIn(scroller: HTMLElement, pointerSelecting: boolean): boolean {
  if (pointerSelecting) return true;
  if (typeof window === 'undefined' || typeof window.getSelection !== 'function') return false;
  const selection = window.getSelection();
  if (!selection || selection.isCollapsed || selection.rangeCount === 0) return false;
  const anchor = selection.anchorNode;
  const focus = selection.focusNode;
  return Boolean((anchor && scroller.contains(anchor)) || (focus && scroller.contains(focus)));
}

const HIDDEN_ANCESTOR_SELECTOR =
  '.mode-layer:not(.mode-layer--visible), [aria-hidden="true"], [style*="display: none"], [style*="display:none"], [hidden]';

export function useTranscriptLiveEdge(
  transcriptRef: RefObject<HTMLElement | null>,
  threadId: string | null,
  atLiveEdgeRef: MutableRefObject<boolean>,
  options: UseTranscriptLiveEdgeOptions = {},
): TranscriptLiveEdgeResult {
  const {
    contentKey,
    followTrigger,
    columnSelector = '.chat-transcript__column',
    edgeThresholdPx = LIVE_EDGE_THRESHOLD_PX,
    overflowPauseMinPx = 0,
    hydrating = false,
    passiveScroll = false,
    onPauseChange,
  } = options;

  const observedRef = useRef<{
    threadId: string | null;
    scroller: HTMLElement;
    column: HTMLElement;
    observer: ResizeObserver;
  } | null>(null);
  const threadIdRef = useRef(threadId);
  threadIdRef.current = threadId;
  const columnSelectorRef = useRef(columnSelector);
  columnSelectorRef.current = columnSelector;
  const pointerSelectingRef = useRef(false);
  const hadSelectionInScrollerRef = useRef(false);
  const isAdjustingScrollRef = useRef(false);
  const expectedScrollTopRef = useRef<number | null>(null);
  const lastPinnedScrollHeightRef = useRef<number | null>(null);
  const lastPinnedClientHeightRef = useRef<number | null>(null);
  const adjustFrameRef = useRef<number | null>(null);
  const adjustFrame2Ref = useRef<number | null>(null);
  const settleFrameRef = useRef<number | null>(null);
  const scrollRafRef = useRef<number | null>(null);
  const scrollPendingElRef = useRef<HTMLElement | null>(null);
  const lastReportedPausedRef = useRef<boolean | null>(null);
  const passiveScrollRef = useRef(passiveScroll);
  passiveScrollRef.current = passiveScroll;
  const prevFollowRef = useRef<{ threadId: string | null; trigger: unknown; hydrating: boolean }>({
    threadId,
    trigger: followTrigger,
    hydrating,
  });
  const hydratingRef = useRef(hydrating);
  hydratingRef.current = hydrating;
  const onPauseChangeRef = useRef(onPauseChange);
  onPauseChangeRef.current = onPauseChange;
  const thresholdRef = useRef(edgeThresholdPx);
  thresholdRef.current = edgeThresholdPx;
  const overflowMinRef = useRef(overflowPauseMinPx);
  overflowMinRef.current = overflowPauseMinPx;

  const emitPauseChange = useCallback((nextPaused: boolean) => {
    if (lastReportedPausedRef.current === nextPaused) return;
    lastReportedPausedRef.current = nextPaused;
    onPauseChangeRef.current?.(nextPaused);
  }, []);

  const cancelScrollRaf = useCallback(() => {
    if (scrollRafRef.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(scrollRafRef.current);
      scrollRafRef.current = null;
    }
    scrollPendingElRef.current = null;
  }, []);

  const cancelProgrammaticGuard = useCallback(() => {
    if (adjustFrameRef.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(adjustFrameRef.current);
      adjustFrameRef.current = null;
    }
    if (adjustFrame2Ref.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(adjustFrame2Ref.current);
      adjustFrame2Ref.current = null;
    }
    isAdjustingScrollRef.current = false;
    expectedScrollTopRef.current = null;
  }, []);

  const cancelSettleFrame = useCallback(() => {
    if (settleFrameRef.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(settleFrameRef.current);
      settleFrameRef.current = null;
    }
  }, []);

  const clearProgrammaticFlag = useCallback(() => {
    if (adjustFrameRef.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(adjustFrameRef.current);
      adjustFrameRef.current = null;
    }
    if (adjustFrame2Ref.current !== null && typeof cancelAnimationFrame === 'function') {
      cancelAnimationFrame(adjustFrame2Ref.current);
      adjustFrame2Ref.current = null;
    }
    if (typeof requestAnimationFrame === 'function') {
      // Keep the programmatic scroll guard across two frames so async Chromium
      // scroll notifications triggered by scrollTop writes never falsely unpin.
      adjustFrameRef.current = requestAnimationFrame(() => {
        adjustFrameRef.current = null;
        adjustFrame2Ref.current = requestAnimationFrame(() => {
          adjustFrame2Ref.current = null;
          isAdjustingScrollRef.current = false;
          expectedScrollTopRef.current = null;
        });
      });
    } else {
      isAdjustingScrollRef.current = false;
      expectedScrollTopRef.current = null;
    }
  }, []);

  const writeScrollBottom = useCallback(
    (scroller: HTMLElement) => {
      const maxScroll = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      const needsScroll =
        scroller.clientHeight > 0
          ? Math.abs(scroller.scrollTop - maxScroll) > 1
          : scroller.scrollTop !== scroller.scrollHeight;
      if (!needsScroll) {
        lastPinnedScrollHeightRef.current = scroller.scrollHeight;
        lastPinnedClientHeightRef.current = scroller.clientHeight;
        return;
      }
      isAdjustingScrollRef.current = true;
      lastPinnedScrollHeightRef.current = scroller.scrollHeight;
      lastPinnedClientHeightRef.current = scroller.clientHeight;
      scroller.scrollTop = scroller.scrollHeight;
      expectedScrollTopRef.current = scroller.scrollTop;
      clearProgrammaticFlag();
    },
    [clearProgrammaticFlag],
  );

  const pinIfAtEdge = useCallback(() => {
    const scroller = transcriptRef.current;
    if (!scroller || !atLiveEdgeRef.current) return;
    if (hasActiveSelectionIn(scroller, pointerSelectingRef.current)) {
      if (hasActiveSelectionIn(scroller, false)) {
        hadSelectionInScrollerRef.current = true;
      }
      return;
    }
    writeScrollBottom(scroller);
  }, [transcriptRef, atLiveEdgeRef, writeScrollBottom]);

  const pinIfAtEdgeRef = useRef(pinIfAtEdge);
  pinIfAtEdgeRef.current = pinIfAtEdge;

  const schedulePostPaintPin = useCallback(() => {
    cancelSettleFrame();
    if (typeof requestAnimationFrame !== 'function') return;
    settleFrameRef.current = requestAnimationFrame(() => {
      settleFrameRef.current = null;
      if (!atLiveEdgeRef.current) return;
      pinIfAtEdgeRef.current();
    });
  }, [atLiveEdgeRef, cancelSettleFrame]);

  const pauseLiveEdge = useCallback(() => {
    cancelProgrammaticGuard();
    cancelSettleFrame();
    cancelScrollRaf();
    atLiveEdgeRef.current = false;
    const scroller = transcriptRef.current;
    if (scroller && scroller.clientHeight > 0) {
      const overflows = scroller.scrollHeight - scroller.clientHeight > overflowMinRef.current;
      emitPauseChange(overflows);
    }
  }, [atLiveEdgeRef, cancelProgrammaticGuard, cancelScrollRaf, cancelSettleFrame, emitPauseChange, transcriptRef]);

  const scrollToBottom = useCallback(() => {
    pointerSelectingRef.current = false;
    hadSelectionInScrollerRef.current = false;
    cancelScrollRaf();
    atLiveEdgeRef.current = true;
    emitPauseChange(false);
    const scroller = transcriptRef.current;
    if (scroller) {
      writeScrollBottom(scroller);
      if (scroller.scrollHeight > 0) {
        schedulePostPaintPin();
      }
    }
  }, [transcriptRef, atLiveEdgeRef, cancelScrollRaf, emitPauseChange, writeScrollBottom, schedulePostPaintPin]);

  const evaluateScrollElement = useCallback(
    (el: HTMLElement) => {
      if (el.clientHeight <= 0 || hydratingRef.current) return;

      // Ignore asynchronous scroll notifications caused by our own programmatic pin,
      // even if new content arrived or height settled before the scroll event flushed.
      const matchesExpected =
        expectedScrollTopRef.current !== null &&
        Math.abs(el.scrollTop - expectedScrollTopRef.current) <= 2;
      const clampedAtBottom = isAtLiveEdge(el.scrollHeight, el.scrollTop, el.clientHeight, 2);
      if (isAdjustingScrollRef.current && (matchesExpected || clampedAtBottom)) {
        if (
          atLiveEdgeRef.current &&
          el.scrollHeight !== lastPinnedScrollHeightRef.current &&
          !hasActiveSelectionIn(el, pointerSelectingRef.current)
        ) {
          writeScrollBottom(el);
        }
        return;
      }

      cancelProgrammaticGuard();
      const overflows = el.scrollHeight - el.clientHeight > overflowMinRef.current;
      const nearBottom = isAtLiveEdge(
        el.scrollHeight,
        el.scrollTop,
        el.clientHeight,
        thresholdRef.current,
      );
      if (!nearBottom) {
        cancelSettleFrame();
      }
      atLiveEdgeRef.current = nearBottom;
      emitPauseChange(overflows && !nearBottom);
    },
    [atLiveEdgeRef, cancelProgrammaticGuard, cancelSettleFrame, emitPauseChange, writeScrollBottom],
  );

  // Leading + trailing rAF coalescing: evaluates immediately on the first scroll event in a frame
  // (keeping transition latency at 0ms and synchronous tests deterministic) and coalesces any
  // additional 120Hz scroll ticks arriving within the same frame to a single trailing rAF check.
  const handleScrollElement = useCallback(
    (el: HTMLElement) => {
      if (typeof requestAnimationFrame !== 'function') {
        evaluateScrollElement(el);
        return;
      }
      if (scrollRafRef.current !== null) {
        scrollPendingElRef.current = el;
        return;
      }
      evaluateScrollElement(el);
      scrollPendingElRef.current = null;
      scrollRafRef.current = requestAnimationFrame(() => {
        scrollRafRef.current = null;
        const pending = scrollPendingElRef.current;
        scrollPendingElRef.current = null;
        if (pending && pending.isConnected) {
          evaluateScrollElement(pending);
        }
      });
    },
    [evaluateScrollElement],
  );
  const handleScrollElementRef = useRef(handleScrollElement);
  handleScrollElementRef.current = handleScrollElement;

  const handleScroll = useCallback(
    (e: UIEvent<HTMLElement>) => {
      handleScrollElement(e.currentTarget);
    },
    [handleScrollElement],
  );

  const syncObservedAndPin = useCallback(
    (scroller: HTMLElement | null): boolean => {
      const activeThreadId = threadIdRef.current;
      const current = observedRef.current;
      if (
        scroller &&
        current &&
        current.scroller === scroller &&
        current.threadId === activeThreadId &&
        current.column &&
        current.column.isConnected
      ) {
        // Fast pointer-equality path: zero DOM queries on steady-state commits.
        return false;
      }
      if (scroller?.closest(HIDDEN_ANCESTOR_SELECTOR)) {
        return false;
      }
      const activeColumnSelector = columnSelectorRef.current;
      const column = (() => {
        const found =
          activeColumnSelector === ':self'
            ? scroller
            : (scroller?.querySelector(activeColumnSelector) ?? null);
        return found instanceof HTMLElement ? found : null;
      })();

      const wasPaused = !atLiveEdgeRef.current;
      current?.observer.disconnect();
      observedRef.current = null;
      cancelSettleFrame();
      cancelScrollRaf();
      pointerSelectingRef.current = false;
      hadSelectionInScrollerRef.current = false;
      lastPinnedScrollHeightRef.current = null;
      lastPinnedClientHeightRef.current = null;
      if (!scroller || !column) {
        if (current || wasPaused) {
          atLiveEdgeRef.current = true;
          emitPauseChange(false);
        }
        return false;
      }
      atLiveEdgeRef.current = true;
      if (current || wasPaused) {
        emitPauseChange(false);
      }
      // Always arm the programmatic scroll guard on thread switch, even when the
      // new thread opens as a collapsed hydration shell (`maxScroll === 0`), so any
      // queued browser clamp scroll event from the previous thread never unpins it.
      isAdjustingScrollRef.current = true;
      expectedScrollTopRef.current = scroller.scrollTop;
      writeScrollBottom(scroller);
      clearProgrammaticFlag();
      if (scroller.scrollHeight > scroller.clientHeight) {
        schedulePostPaintPin();
      }
      if (typeof ResizeObserver === 'undefined') return true;
      const observer = new ResizeObserver(() => {
        pinIfAtEdge();
      });
      observer.observe(column);
      if (column !== scroller) {
        observer.observe(scroller);
      }
      observedRef.current = { threadId: activeThreadId, scroller, column, observer };
      return true;
    },
    [
      atLiveEdgeRef,
      cancelScrollRaf,
      cancelSettleFrame,
      clearProgrammaticFlag,
      emitPauseChange,
      pinIfAtEdge,
      schedulePostPaintPin,
      writeScrollBottom,
    ],
  );

  // RetainedSurfaceHost reparents the active pane through a display:none parking bin
  // when workbench group ids change on thread switch, which resets scrollTop to 0
  // synchronously without changing box dimensions (so ResizeObserver does not fire).
  const handleRetainedAttached = useCallback(
    (scroller: HTMLElement, resourceKey?: string) => {
      const retainedHost = scroller.closest<HTMLElement>('.workbench-retained-surface');
      if (!retainedHost) return;
      if (resourceKey && retainedHost.dataset.resourceKey !== resourceKey) return;
      if (scroller.closest(HIDDEN_ANCESTOR_SELECTOR)) return;

      const attached = syncObservedAndPin(scroller);
      if (attached || !atLiveEdgeRef.current) return;
      if (hasActiveSelectionIn(scroller, pointerSelectingRef.current)) {
        if (hasActiveSelectionIn(scroller, false)) {
          hadSelectionInScrollerRef.current = true;
        }
        return;
      }
      if (scroller.scrollHeight <= scroller.clientHeight) {
        isAdjustingScrollRef.current = true;
        expectedScrollTopRef.current = scroller.scrollTop;
        clearProgrammaticFlag();
        return;
      }
      writeScrollBottom(scroller);
      schedulePostPaintPin();
    },
    [
      atLiveEdgeRef,
      clearProgrammaticFlag,
      schedulePostPaintPin,
      syncObservedAndPin,
      writeScrollBottom,
    ],
  );
  const handleRetainedAttachedRef = useRef(handleRetainedAttached);
  handleRetainedAttachedRef.current = handleRetainedAttached;

  // Attach observer as soon as `transcriptRef.current` mounts (even when threadId/contentKey
  // did not change). Steady-state commits exit in O(1) via pointer equality with zero DOM reads.
  useLayoutEffect(() => {
    syncObservedAndPin(transcriptRef.current);
  });

  // Snap back to bottom when a new user/voice turn starts on the current thread
  // or when initial tail hydration finishes, and keep bottom pinned as content grows.
  useLayoutEffect(() => {
    const prev = prevFollowRef.current;
    const sameThread = prev.threadId === threadId;
    const triggerChanged =
      followTrigger !== undefined && sameThread && prev.trigger !== followTrigger;
    const hydrationFinished = sameThread && prev.hydrating && !hydrating;
    prevFollowRef.current = { threadId, trigger: followTrigger, hydrating };

    if (triggerChanged || hydrationFinished) {
      atLiveEdgeRef.current = true;
      emitPauseChange(false);
    }
    pinIfAtEdge();
    if (hydrationFinished) {
      const scroller = transcriptRef.current;
      if (scroller && scroller.scrollHeight > scroller.clientHeight) {
        schedulePostPaintPin();
      }
    }
  }, [threadId, contentKey, followTrigger, hydrating, atLiveEdgeRef, emitPauseChange, pinIfAtEdge, schedulePostPaintPin, transcriptRef]);

  const cancelProgrammaticGuardRef = useRef(cancelProgrammaticGuard);
  cancelProgrammaticGuardRef.current = cancelProgrammaticGuard;
  const cancelSettleFrameRef = useRef(cancelSettleFrame);
  cancelSettleFrameRef.current = cancelSettleFrame;
  const cancelScrollRafRef = useRef(cancelScrollRaf);
  cancelScrollRafRef.current = cancelScrollRaf;
  const attachedListenersRef = useRef<{ scroller: HTMLElement; passiveScroll: boolean; cleanup: () => void } | null>(null);

  // Attach listeners whenever the ref's element mounts/changes (e.g., draft -> active thread).
  useEffect(() => {
    const scroller = transcriptRef.current;
    const current = attachedListenersRef.current;
    const wantPassiveScroll = passiveScrollRef.current;
    if ((current?.scroller ?? null) === scroller && current?.passiveScroll === wantPassiveScroll) return;
    if (current) {
      current.cleanup();
      attachedListenersRef.current = null;
    }
    if (!scroller) return;

    const onNativeScroll = () => {
      handleScrollElementRef.current(scroller);
    };
    const onWheel = (ev: WheelEvent) => {
      if (ev.deltaY < 0) {
        cancelProgrammaticGuardRef.current();
        cancelSettleFrameRef.current();
      }
    };
    const onTouchStart = () => {
      cancelProgrammaticGuardRef.current();
      cancelSettleFrameRef.current();
    };
    const onPointerDown = (ev: PointerEvent) => {
      if (ev.button !== 0) return;
      pointerSelectingRef.current = true;
    };
    const onPointerEnd = () => {
      if (!pointerSelectingRef.current) return;
      pointerSelectingRef.current = false;
      if (hasActiveSelectionIn(scroller, false)) {
        hadSelectionInScrollerRef.current = true;
        return;
      }
      hadSelectionInScrollerRef.current = false;
      pinIfAtEdgeRef.current();
    };
    const onSelectionChange = () => {
      if (hasActiveSelectionIn(scroller, false)) {
        hadSelectionInScrollerRef.current = true;
        return;
      }
      if (!hadSelectionInScrollerRef.current) return;
      hadSelectionInScrollerRef.current = false;
      if (pointerSelectingRef.current) return;
      pinIfAtEdgeRef.current();
    };

    const onRetainedAttached = (ev: Event) => {
      const detail = (ev as CustomEvent<{ resourceKey?: string } | undefined>).detail;
      handleRetainedAttachedRef.current(scroller, detail?.resourceKey);
    };

    if (wantPassiveScroll) {
      scroller.addEventListener('scroll', onNativeScroll, { passive: true });
    }
    scroller.addEventListener('wheel', onWheel, { passive: true });
    scroller.addEventListener('touchstart', onTouchStart, { passive: true });
    scroller.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('pointerup', onPointerEnd);
    window.addEventListener('pointercancel', onPointerEnd);
    window.addEventListener('kite:retained-surface-attached', onRetainedAttached);
    document.addEventListener('selectionchange', onSelectionChange);
    attachedListenersRef.current = {
      scroller,
      passiveScroll: wantPassiveScroll,
      cleanup: () => {
        pointerSelectingRef.current = false;
        hadSelectionInScrollerRef.current = false;
        if (wantPassiveScroll) {
          scroller.removeEventListener('scroll', onNativeScroll);
        }
        scroller.removeEventListener('wheel', onWheel);
        scroller.removeEventListener('touchstart', onTouchStart);
        scroller.removeEventListener('pointerdown', onPointerDown);
        window.removeEventListener('pointerup', onPointerEnd);
        window.removeEventListener('pointercancel', onPointerEnd);
        window.removeEventListener('kite:retained-surface-attached', onRetainedAttached);
        document.removeEventListener('selectionchange', onSelectionChange);
      },
    };
  });

  useEffect(() => {
    return () => {
      attachedListenersRef.current?.cleanup();
      attachedListenersRef.current = null;
    };
  }, []);

  useLayoutEffect(
    () => () => {
      cancelProgrammaticGuardRef.current();
      cancelSettleFrameRef.current();
      cancelScrollRafRef.current();
      observedRef.current?.observer.disconnect();
      observedRef.current = null;
    },
    [],
  );

  return { handleScroll, scrollToBottom, pauseLiveEdge, syncLiveEdge: pinIfAtEdge };
}
