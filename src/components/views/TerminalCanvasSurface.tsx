import React, { forwardRef, useRef, useEffect, useState, useCallback, useImperativeHandle } from 'react';
import { markTerminalInputSubmitted } from '../../lib/terminalRegistry';
import { invokeCommand } from '../../lib/ipc';
import {
  type TerminalAppearancePrefs,
  getTerminalAppearancePrefs,
  TERMINAL_APPEARANCE_CHANGED_EVENT,
} from '../../lib/terminalAppearancePrefs';
import {
  type SelectionPoint,
  selectionRows,
  type HoveredLinkSpan,
  type TerminalMouseMode,
  type CellSnapshot,
  type CursorSnapshot,
  type RenderSnapshot,
  measureTerminalCanvasGrid,
  resolveTerminalCanvasTheme,
  type TerminalCanvasThemeColors,
  type TerminalCanvasSurfaceProps,
  type TerminalSurfaceHandle,
} from './terminal/canvas/terminalCanvasTypes';
import type { KiteThemeCustomizations } from '../../lib/themeCustomizations';
import { renderCanvasGrid, releaseCanvasBackingStore } from './terminal/canvas/canvasGridRenderer';
import { cursorPaintPhase } from './terminal/canvas/cursorPaintPhase';
import { type GridFindHit } from './terminal/canvas/terminalGridText';
import { normalizePasteText } from './terminal/canvas/terminalInputKeyEncoder';
import './terminal/canvas/terminalCanvasChrome.css';
import { useTerminalMouseTracking } from './terminal/canvas/useTerminalMouseTracking';
import { useTerminalSnapshotPoller } from './terminal/canvas/useTerminalSnapshotPoller';
import { useTerminalKeyInput } from './terminal/canvas/useTerminalKeyInput';
import { useTerminalFindController } from './terminal/canvas/useTerminalFindController';
import { useTerminalPtyResize } from './terminal/canvas/useTerminalPtyResize';
import { TerminalFindBar } from './terminal/canvas/TerminalFindBar';
import { TerminalCanvasScrollbar } from './terminal/canvas/TerminalCanvasScrollbar';
import { TerminalContextMenu } from '../terminal-ux/TerminalContextMenu';
import { useTerminalUxOverlay } from '../terminal-ux/useTerminalUxOverlay';
import { classifyBinaryPollPayload, decodeBinarySnapshot } from './terminal/canvas/binarySnapshotDecoder';
import {
  acquireTerminalPresentation,
  finalizeTerminalPresentationUnmount,
  observeAncestorsForVisibility,
} from './terminal/terminalSessionRegistry';
import { type OutputPace } from './terminal/canvas/outputClock';
import { isTerminalDividerDragging } from '../../lib/terminalViewport';

const HIDDEN_CANVAS_RELEASE_GRACE_MS = 5000;

export { measureTerminalCanvasGrid };
export type { TerminalCanvasSurfaceProps };

export const TerminalCanvasSurface = forwardRef<TerminalSurfaceHandle, TerminalCanvasSurfaceProps>(function TerminalCanvasSurface({
  sessionId,
  workspaceId,
  engine,
  isFallbackShell = false,
  sessionReady = true,
  sessionReadySeq = 0,
  isFocused,
  className = '',
  onTitleChange,
  onProcessExit,
  onAccountRotated,
  onStageClipboardBlob,
}, ref) {
  const [prefs, setPrefs] = useState<TerminalAppearancePrefs>(() =>
    getTerminalAppearancePrefs()
  );
  const [terminalTheme, setTerminalTheme] = useState<TerminalCanvasThemeColors>(() =>
    resolveTerminalCanvasTheme()
  );
  const terminalThemeRef = useRef<TerminalCanvasThemeColors>(terminalTheme);
  terminalThemeRef.current = terminalTheme;
  const [viewport, setViewport] = useState({ offset: 0, depth: 0, alt: false });

  const containerRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const liveRegionRef = useRef<HTMLDivElement>(null);

  const isFocusedRef = useRef<boolean>(Boolean(isFocused));
  // Focus is owned by the hidden textarea focus/blur events; the prop only seeds it.
  const rafIdRef = useRef<number | null>(null);

  const cellWidthRef = useRef<number>(9), cellHeightRef = useRef<number>(18), baselineOffsetRef = useRef<number>(14);
  const gridColsRef = useRef<number>(80), gridRowsRef = useRef<number>(24), spareYRef = useRef<number>(0);
  const cachedRectRef = useRef<DOMRect | null>(null);

  const alternateScreenRef = useRef(false), applicationCursorRef = useRef(false), bracketedPasteRef = useRef(false);
  const mouseModeRef = useRef<TerminalMouseMode>('none'), sgrMouseRef = useRef(false), sgrPixelsMouseRef = useRef(false);
  const focusReportingRef = useRef(false), win32InputModeRef = useRef(false), kittyKeyboardFlagsRef = useRef(0);
  const scrollbackOffsetRef = useRef(0), rowWrappedRef = useRef<boolean[]>([]), findHitsRef = useRef<GridFindHit[]>([]);
  const findIndexRef = useRef(0), findOpenRef = useRef(false), viewportDepthRef = useRef(0), buttonsDownRef = useRef(0);
  const onViewportMetricsFindRef = useRef<((depth: number) => void) | null>(null);
  const onStageClipboardBlobRef = useRef(onStageClipboardBlob);
  onStageClipboardBlobRef.current = onStageClipboardBlob;
  const scrollbarTrackRef = useRef<HTMLDivElement>(null), jumpInFlightRef = useRef(false), pendingJumpRef = useRef<number | null>(null);
  const liveTimerRef = useRef<number | null>(null), pendingLiveRef = useRef(''), lastLiveTextRef = useRef('');
  const lastMouseReportRef = useRef<{ col: number; row: number; buttons: number } | null>(null);
  const lastSeqRef = useRef(0), hasNotifiedExitRef = useRef(false);

  const appliedPtyColsRef = useRef(0), appliedPtyRowsRef = useRef(0), resizeInFlightRef = useRef(false);
  const queuedPtyRef = useRef<{ cols: number; rows: number } | null>(null);
  const reconcilePtySizeRef = useRef<(() => void) | null>(null);
  const syncGridAndResizePtyRef = useRef<((forceImmediate?: boolean) => void) | null>(null);
  const paintRetryRef = useRef(0), startupRepaintArmedRef = useRef(false), hasFullPaintRef = useRef(false), needsPaintRef = useRef(false);
  const startupNudgeArmedRef = useRef(false), startupNudgeTimerRef = useRef<number | null>(null);
  const scrollInFlightRef = useRef(false), pendingScrollLinesRef = useRef(0), scrollFlushTimerRef = useRef<number | null>(null);

  const selectionAnchorRef = useRef<SelectionPoint | null>(null), selectionStartRef = useRef<SelectionPoint | null>(null), selectionEndRef = useRef<SelectionPoint | null>(null);
  const hoveredLinkRef = useRef<HoveredLinkSpan | null>(null), rowCacheRef = useRef<Map<number, CellSnapshot[]>>(new Map());
  const syncSelectionOnScrollRef = useRef<(() => void) | null>(null), openContextMenuRef = useRef<((pos: { x: number; y: number }) => void) | null>(null);

  const matrixRef = useRef<CellSnapshot[][]>([]);
  const cursorRef = useRef<CursorSnapshot>({
    col: 0,
    row: 0,
    visible: true,
    shape: 'block',
    blink: false,
  });

  // Reset tracking when sessionId changes
  useEffect(() => {
    lastSeqRef.current = 0;
    matrixRef.current = [];
    rowCacheRef.current.clear();
    appliedPtyColsRef.current = 0;
    appliedPtyRowsRef.current = 0;
    scrollbackOffsetRef.current = 0;
    mouseModeRef.current = 'none';
    sgrMouseRef.current = false;
    sgrPixelsMouseRef.current = false;
    focusReportingRef.current = false;
    win32InputModeRef.current = false;
    kittyKeyboardFlagsRef.current = 0;
    buttonsDownRef.current = 0;
    lastMouseReportRef.current = null;
    hasNotifiedExitRef.current = false; queuedPtyRef.current = null;
    paintRetryRef.current = 0; startupRepaintArmedRef.current = false; hasFullPaintRef.current = false; needsPaintRef.current = false; startupNudgeArmedRef.current = false;
    if (startupNudgeTimerRef.current !== null) {
      window.clearTimeout(startupNudgeTimerRef.current);
      startupNudgeTimerRef.current = null;
    }
    if (liveTimerRef.current !== null) {
      window.clearTimeout(liveTimerRef.current);
      liveTimerRef.current = null;
    }
    pendingLiveRef.current = '';
    lastLiveTextRef.current = '';
    if (liveRegionRef.current) {
      liveRegionRef.current.textContent = '';
    }
    cursorBlinkOnRef.current = true;
    paintRowsRef.current = null;
    cursorRef.current = {
      col: 0,
      row: 0,
      visible: true,
      shape: 'block',
      blink: false,
    };
    selectionAnchorRef.current = null;
    selectionStartRef.current = null;
    selectionEndRef.current = null;
    hoveredLinkRef.current = null;
    rowWrappedRef.current = [];
    setViewport({ offset: 0, depth: 0, alt: false });
  }, [sessionId]);

  // Unmount cleanup
  useEffect(() => {
    return () => {
      if (rafIdRef.current !== null) {
        window.cancelAnimationFrame(rafIdRef.current);
        rafIdRef.current = null;
      }
      if (scrollFlushTimerRef.current !== null) {
        window.clearTimeout(scrollFlushTimerRef.current);
        scrollFlushTimerRef.current = null;
      }
      if (startupNudgeTimerRef.current !== null) {
        window.clearTimeout(startupNudgeTimerRef.current);
        startupNudgeTimerRef.current = null;
      }
      if (liveTimerRef.current !== null) {
        window.clearTimeout(liveTimerRef.current);
        liveTimerRef.current = null;
      }
    };
  }, []);

  const renderCanvas = useCallback(() => {
    if (!surfaceLiveRef.current || isTerminalDividerDragging()) return;
    const canvas = canvasRef.current;
    if (!canvas) return;

    const rect = canvas.getBoundingClientRect();
    if (rect.width < 4 || rect.height < 4) {
      // Retain pending paint across >8 empty frames until ResizeObserver/publish sees layout commit.
      if (paintRetryRef.current < 8) {
        paintRetryRef.current += 1;
        rafIdRef.current = window.requestAnimationFrame(() => {
          rafIdRef.current = null;
          renderCanvas();
        });
      } else {
        needsPaintRef.current = true;
      }
      return;
    }
    paintRetryRef.current = 0;
    needsPaintRef.current = false;

    const dirtyRows = hasFullPaintRef.current ? paintRowsRef.current : null;
    paintRowsRef.current = [];
    spareYRef.current = renderCanvasGrid({
      canvas, prefs, matrix: matrixRef.current, cursor: cursorRef.current, dirtyRows,
      cursorBlinkOn: cursorPaintPhase(prefs.cursorBlink, cursorBlinkOnRef.current),
      selection: { start: selectionStartRef.current, end: selectionEndRef.current },
      hoveredLink: hoveredLinkRef.current, findHits: findHitsRef.current, activeFind: findIndexRef.current,
      isFocused: isFocusedRef.current, scrollbackOffset: scrollbackOffsetRef.current,
      cellW: cellWidthRef.current, cellH: cellHeightRef.current, baseline: baselineOffsetRef.current,
      gridRows: gridRowsRef.current, gridCols: gridColsRef.current, theme: terminalThemeRef.current,
    });
    hasFullPaintRef.current = true;

    // One extra full frame after real content paints so late pane geometry settles cleanly.
    if (!startupRepaintArmedRef.current && matrixRef.current.length > 0) {
      startupRepaintArmedRef.current = true;
      rafIdRef.current = window.requestAnimationFrame(() => {
        rafIdRef.current = null;
        paintRowsRef.current = null;
        renderCanvas();
      });
    }
  }, [prefs]);

  const paintRowsRef = useRef<number[] | null>([]);
  const cursorBlinkOnRef = useRef(true);
  const surfaceLiveRef = useRef(true);

  const scheduleRender = useCallback((rows?: number[]) => {
    paintRetryRef.current = 0;
    if (!rows || rows.length === 0) {
      paintRowsRef.current = null;
    } else if (paintRowsRef.current) {
      for (const row of rows) {
        if (!paintRowsRef.current.includes(row)) paintRowsRef.current.push(row);
      }
    }
    if (!surfaceLiveRef.current) return;
    if (rafIdRef.current !== null) return;
    rafIdRef.current = window.requestAnimationFrame(() => {
      rafIdRef.current = null;
      renderCanvas();
    });
  }, [renderCanvas]);

  const onViewportMetrics = useCallback((metrics: { offset: number; depth: number }) => {
    viewportDepthRef.current = metrics.depth;
    const alt = alternateScreenRef.current;
    setViewport((prev) => {
      if (prev.offset === metrics.offset && prev.depth === metrics.depth && prev.alt === alt) return prev;
      return { offset: metrics.offset, depth: metrics.depth, alt };
    });
    onViewportMetricsFindRef.current?.(metrics.depth);
  }, []);

  const onScreenText = useCallback((text: string) => {
    pendingLiveRef.current = text;
    if (liveTimerRef.current !== null) return;
    liveTimerRef.current = window.setTimeout(() => {
      liveTimerRef.current = null;
      const next = pendingLiveRef.current;
      if (lastLiveTextRef.current === next) return;
      lastLiveTextRef.current = next;
      if (liveRegionRef.current) {
        liveRegionRef.current.textContent = next;
      }
    }, 250);
  }, []);

  const { immediatePoll, resumePoll, armFastPoll, applySnapshot, setSurfaceLive, setOutputPace } = useTerminalSnapshotPoller({
    sessionId,
    workspaceId,
    engine,
    isFallbackShell,
    matrixRef,
    cursorRef,
    alternateScreenRef,
    applicationCursorRef,
    bracketedPasteRef,
    mouseModeRef,
    sgrMouseRef,
    sgrPixelsMouseRef,
    focusReportingRef,
    win32InputModeRef,
    kittyKeyboardFlagsRef,
    scrollbackOffsetRef,
    rowWrappedRef,
    rowCacheRef,
    onScrollbackChange: () => syncSelectionOnScrollRef.current?.(),
    onViewportMetrics,
    onScreenText,
    appliedPtyColsRef,
    appliedPtyRowsRef,
    isFocusedRef,
    onTitleChange,
    onProcessExit,
    onAccountRotated,
    scheduleRender,
    resizeInFlightRef,
    reconcilePtySizeRef,
    lastSeqRef,
    hasNotifiedExitRef,
    enabled: sessionReady,
  });

  useEffect(() => {
    if (!sessionReady) {
      surfaceLiveRef.current = false;
      setSurfaceLive(false);
      return;
    }
    const el = containerRef.current;
    let seenLayout = false;
    let hadRealBox = false;
    let published: boolean | null = null;
    let releaseTimer: number | null = null;
    let blankCheckTimer: number | null = null;
    const cancelReleaseTimer = () => {
      if (releaseTimer !== null) {
        window.clearTimeout(releaseTimer);
        releaseTimer = null;
      }
    };
    const compute = () => {
      if (!el || !el.isConnected) return true;
      if (el.closest('[aria-hidden="true"], [hidden], .mode-layer:not(.mode-layer--visible)')) return false;
      if (document.visibilityState === 'hidden') return false;
      const rect = el.getBoundingClientRect();
      if (rect.width >= 2 && rect.height >= 2) {
        seenLayout = true;
        return true;
      }
      return !seenLayout;
    };
    const publish = () => {
      const hidden = document.visibilityState === 'hidden';
      const live = compute();
      const pace: OutputPace = hidden ? 'hidden' : isFocusedRef.current ? 'focused' : 'visible';
      setOutputPace(pace);
      if (live) {
        cancelReleaseTimer();
      } else if (releaseTimer === null) {
        releaseTimer = window.setTimeout(() => {
          releaseTimer = null;
          if (surfaceLiveRef.current) return;
          if (rafIdRef.current !== null) {
            window.cancelAnimationFrame(rafIdRef.current);
            rafIdRef.current = null;
          }
          hasFullPaintRef.current = false;
          paintRowsRef.current = null;
          releaseCanvasBackingStore(canvasRef.current);
        }, HIDDEN_CANVAS_RELEASE_GRACE_MS);
      }
      if (published === live) {
        if (live && el) {
          const rect = el.getBoundingClientRect();
          if (rect.width >= 4 && rect.height >= 4) {
            const firstRealBox = !hadRealBox;
            hadRealBox = true;
            if (firstRealBox || !hasFullPaintRef.current || needsPaintRef.current) {
              needsPaintRef.current = false;
              if (firstRealBox) cachedRectRef.current = null;
              if ((appliedPtyColsRef.current === 0 || firstRealBox) && rect.width >= 120 && rect.height >= 60) {
                syncGridAndResizePtyRef.current?.(false);
              }
              if (firstRealBox && matrixRef.current.length === 0) {
                void invokeCommand('set_terminal_presentation', { sessionId, live: true }).catch(() => {});
                void invokeCommand('replenish_terminal_credit', { sessionId, amount: 1 }).catch(() => {});
                resumePoll();
              }
              scheduleRender();
            }
          }
        }
        return;
      }
      const wasHidden = published === false;
      published = live;
      surfaceLiveRef.current = live;
      setSurfaceLive(live);
      if (live) {
        if (el) {
          const initialRect = el.getBoundingClientRect();
          if (initialRect.width >= 4 && initialRect.height >= 4) hadRealBox = true;
        }
        if (wasHidden) {
          const prevRect = cachedRectRef.current;
          const nextRect = el && el.isConnected ? el.getBoundingClientRect() : null;
          const dimensionsUnchanged = Boolean(
            prevRect &&
            nextRect &&
            Math.abs(prevRect.width - nextRect.width) < 0.5 &&
            Math.abs(prevRect.height - nextRect.height) < 0.5 &&
            appliedPtyColsRef.current > 0 &&
            appliedPtyRowsRef.current > 0
          );
          hasFullPaintRef.current = false;
          paintRowsRef.current = null;
          if (dimensionsUnchanged) {
            cachedRectRef.current = nextRect;
          } else {
            cachedRectRef.current = null;
            syncGridAndResizePtyRef.current?.(false);
          }
          void invokeCommand('replenish_terminal_credit', { sessionId, amount: 1 }).catch((err) => {
            console.warn('[TerminalCanvasSurface] Failed to replenish credit on resume:', err);
          });
        }
        scheduleRender();
      }
      void invokeCommand('set_terminal_presentation', { sessionId, live }).catch((err) => {
        console.warn('[TerminalCanvasSurface] Failed to update terminal presentation:', err);
      });
    };
    if (acquireTerminalPresentation(sessionId) > 1) {
      void invokeCommand('set_terminal_presentation', { sessionId, live: true }).catch(() => {});
      void invokeCommand('replenish_terminal_credit', { sessionId, amount: 2 }).catch(() => {});
    }
    publish();
    document.addEventListener('visibilitychange', publish);
    window.addEventListener('resize', publish);
    const observer = typeof IntersectionObserver !== 'undefined' && el ? new IntersectionObserver(() => publish()) : null;
    if (observer && el) observer.observe(el);
    const sizeObserver = typeof ResizeObserver !== 'undefined' && el ? new ResizeObserver(() => { if (!isTerminalDividerDragging()) publish(); }) : null;
    if (sizeObserver && el) sizeObserver.observe(el);
    const modeLayerVisibleState = new WeakMap<Element, boolean>();
    const seedModeLayerVisibility = () => {
      let ancestor: HTMLElement | null = el?.parentElement ?? null;
      while (ancestor && ancestor !== document.documentElement) {
        if (ancestor.classList.contains('mode-layer')) {
          modeLayerVisibleState.set(ancestor, ancestor.classList.contains('mode-layer--visible'));
        }
        ancestor = ancestor.parentElement;
      }
    };
    const mutObserver =
      typeof MutationObserver !== 'undefined' && el
        ? new MutationObserver((mutations) => {
            let relevant = false;
            for (let i = 0; i < mutations.length; i += 1) {
              const m = mutations[i];
              if (m.type !== 'attributes') continue;
              const attr = m.attributeName;
              if (attr === 'aria-hidden' || attr === 'hidden' || attr === 'data-retained-active') {
                relevant = true;
                break;
              }
              if (attr === 'class' && m.target instanceof Element && m.target.classList.contains('mode-layer')) {
                const isVisible = m.target.classList.contains('mode-layer--visible');
                const prevVisible = modeLayerVisibleState.get(m.target);
                modeLayerVisibleState.set(m.target, isVisible);
                if (prevVisible !== isVisible) {
                  relevant = true;
                  break;
                }
              }
            }
            if (relevant) publish();
          })
        : null;
    observeAncestorsForVisibility(mutObserver, el);
    seedModeLayerVisibility();
    const onRetainedAttached = (event: Event) => {
      const detailKey = (event as CustomEvent<{ resourceKey?: string }>).detail?.resourceKey;
      const retainedOwnerKey = el?.closest('.workbench-retained-surface')?.getAttribute('data-resource-key');
      if (detailKey && retainedOwnerKey !== detailKey) return;
      observeAncestorsForVisibility(mutObserver, el);
      seedModeLayerVisibility();
      published = null;
      cachedRectRef.current = null;
      hasFullPaintRef.current = false;
      needsPaintRef.current = false;
      paintRowsRef.current = null;
      publish();
      if (surfaceLiveRef.current) {
        syncGridAndResizePtyRef.current?.(false);
        void invokeCommand('replenish_terminal_credit', { sessionId, amount: 1 }).catch(() => {});
        resumePoll();
      }
    };
    window.addEventListener('kite:retained-surface-attached', onRetainedAttached);
    if (sessionReadySeq > 0) {
      blankCheckTimer = window.setTimeout(() => {
        blankCheckTimer = null;
        if (!surfaceLiveRef.current || matrixRef.current.length > 0) return;
        void invokeCommand('set_terminal_presentation', { sessionId, live: true }).catch(() => {});
        void invokeCommand('replenish_terminal_credit', { sessionId, amount: 1 }).catch(() => {});
        resumePoll();
      }, 350);
    }
    return () => {
      cancelReleaseTimer();
      if (blankCheckTimer !== null) window.clearTimeout(blankCheckTimer);
      document.removeEventListener('visibilitychange', publish);
      window.removeEventListener('resize', publish);
      window.removeEventListener('kite:retained-surface-attached', onRetainedAttached);
      observer?.disconnect();
      sizeObserver?.disconnect();
      mutObserver?.disconnect();
      surfaceLiveRef.current = false;
      setSurfaceLive(false);
      finalizeTerminalPresentationUnmount(sessionId);
    };
  }, [resumePoll, scheduleRender, sessionId, sessionReady, sessionReadySeq, setOutputPace, setSurfaceLive]);

  useEffect(() => {
    if (!prefs.cursorBlink) {
      if (!cursorBlinkOnRef.current) {
        cursorBlinkOnRef.current = true;
        scheduleRender([cursorRef.current.row]);
      }
      return;
    }
    const id = window.setInterval(() => {
      const cursor = cursorRef.current;
      if (!surfaceLiveRef.current) return;
      if (!cursor.visible) return;
      if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return;
      cursorBlinkOnRef.current = !cursorBlinkOnRef.current;
      scheduleRender([cursor.row]);
    }, 530);
    return () => window.clearInterval(id);
  }, [prefs.cursorBlink, scheduleRender]);

  const sendInput = useCallback(
    (data: string, clearSelection = true) => {
      if (!data) return;
      armFastPoll(1000);
      if (!isFallbackShell && clearSelection && (data.includes('\r') || data.includes('\n'))) {
        markTerminalInputSubmitted(sessionId, { engine, workspaceId });
      }
      void invokeCommand('write_terminal', {
        sessionId,
        input: data,
      }).then(() => {
        immediatePoll();
      });
      if (clearSelection && (selectionStartRef.current || selectionEndRef.current)) {
        const start = selectionStartRef.current;
        const end = selectionEndRef.current;
        selectionStartRef.current = null;
        selectionEndRef.current = null;
        scheduleRender(
          selectionRows(start, end, scrollbackOffsetRef.current, gridRowsRef.current),
        );
      }
    },
    [armFastPoll, engine, immediatePoll, isFallbackShell, scheduleRender, sessionId, workspaceId]
  );

  const pasteTextToTerminal = useCallback(
    (raw: string) => {
      sendInput(normalizePasteText(raw, bracketedPasteRef.current));
    },
    [sendInput]
  );

  const pullViewport = useCallback(
    async (args: { deltaLines?: number; absoluteOffset?: number }) => {
      try {
        const bin = await invokeCommand<unknown>('scroll_terminal_viewport_bin', {
          sessionId,
          ...args,
        });
        const payload = classifyBinaryPollPayload(bin);
        if (payload.kind === 'data') {
          const decoded = decodeBinarySnapshot(payload.bytes);
          if (decoded.snapshot && typeof decoded.snapshot.seq === 'number') {
            applySnapshot(decoded.snapshot);
          }
          scheduleRender();
          void invokeCommand('replenish_terminal_credit', { sessionId, amount: 1 }).catch(() => {});
          return;
        }
        // Empty means the viewport did not move. A second JSON scroll would move it twice.
        if (payload.kind === 'empty') {
          scheduleRender();
          return;
        }
      } catch (err) {
        console.warn('[TerminalCanvasSurface] Binary scroll unavailable, falling back to JSON scroll:', err);
      }
      const snapshot = await invokeCommand<RenderSnapshot>('scroll_terminal_viewport', {
        sessionId,
        ...args,
      });
      if (snapshot && typeof snapshot.seq === 'number') applySnapshot(snapshot);
      scheduleRender();
    },
    [applySnapshot, scheduleRender, sessionId],
  );

  const requestScrollLines = useCallback(
    (lines: number) => {
      if (!lines) return;
      pendingScrollLinesRef.current += lines;
      const flush = () => {
        const delta = pendingScrollLinesRef.current;
        if (!delta) {
          scrollInFlightRef.current = false;
          return;
        }
        pendingScrollLinesRef.current = 0;
        scrollInFlightRef.current = true;
        void pullViewport({ deltaLines: delta })
          .catch(() => {})
          .finally(() => {
            if (pendingScrollLinesRef.current !== 0) flush();
            else scrollInFlightRef.current = false;
          });
      };
      if (scrollInFlightRef.current) return;
      flush();
    },
    [pullViewport]
  );

  const setPointerCursor = useCallback((pointer: boolean) => {
    if (canvasRef.current) {
      canvasRef.current.style.cursor = pointer ? 'pointer' : 'default';
    }
  }, []);

  const scrollPaceTimerRef = useRef<number | null>(null);
  const noteWheelPace = useCallback(() => {
    setOutputPace('focused');
    if (scrollPaceTimerRef.current !== null) window.clearTimeout(scrollPaceTimerRef.current);
    scrollPaceTimerRef.current = window.setTimeout(() => {
      scrollPaceTimerRef.current = null;
      if (document.visibilityState === 'hidden') setOutputPace('hidden');
      else if (!isFocusedRef.current) setOutputPace('visible');
    }, 220);
  }, [setOutputPace]);

  const {
    handleMouseDown,
    handleMouseMove,
    handleMouseUp,
    handleMouseLeave,
    handleContextMenu,
    handleWheel,
    copySelectionToClipboard,
    syncSelectionOnScroll,
  } = useTerminalMouseTracking({
    canvasRef,
    cachedRectRef,
    gridColsRef,
    gridRowsRef,
    cellWidthRef,
    cellHeightRef,
    spareYRef,
    matrixRef,
    rowWrappedRef,
    rowCacheRef,
    scrollbackOffsetRef,
    sessionId,
    alternateScreenRef,
    applicationCursorRef,
    mouseModeRef,
    sgrMouseRef,
    sgrPixelsMouseRef,
    buttonsDownRef,
    lastMouseReportRef,
    selectionStartRef,
    selectionEndRef,
    selectionAnchorRef,
    hoveredLinkRef,
    workspaceId,
    sendInput,
    pasteTextToTerminal,
    onOpenContextMenu: (pos) => openContextMenuRef.current?.(pos),
    scheduleRender,
    requestScrollLines,
    onWheelActivity: noteWheelPace,
    setPointerCursor,
    onFocusInput: () => inputRef.current?.focus(),
    armFastPoll,
  });
  syncSelectionOnScrollRef.current = syncSelectionOnScroll;

  const ux = useTerminalUxOverlay({
    sessionId, workspaceId, matrixRef, rowCacheRef, scrollbackOffsetRef,
    selectionAnchorRef, selectionStartRef, selectionEndRef, hoveredLinkRef,
    mouseModeRef, sgrMouseRef, sgrPixelsMouseRef, focusReportingRef,
    win32InputModeRef, kittyKeyboardFlagsRef, buttonsDownRef, lastMouseReportRef,
    copySelectionToClipboard, pasteTextToTerminal, sendInput, scheduleRender,
    onFocusInput: () => inputRef.current?.focus(),
  });
  openContextMenuRef.current = ux.openContextMenu;

  const {
    findOpen,
    setFindOpen,
    findQuery,
    findIndex,
    findCount,
    findInputRef,
    applyFindQuery,
    stepFind,
    closeFind,
    onViewportMetricsFind,
  } = useTerminalFindController({
    sessionId,
    matrixRef,
    rowWrappedRef,
    pullViewport,
    scheduleRender,
    inputRef,
    findHitsRef,
    findIndexRef,
    findOpenRef,
    caseSensitive: ux.caseSensitive, useRegex: ux.useRegex,
  });
  onViewportMetricsFindRef.current = onViewportMetricsFind;

  const { syncGridAndResizePty } = useTerminalPtyResize({
    sessionId, containerRef, canvasRef, cachedRectRef, cellWidthRef, cellHeightRef,
    baselineOffsetRef, gridColsRef, gridRowsRef, prefs, scheduleRender, armFastPoll,
    resumePoll, appliedPtyColsRef, appliedPtyRowsRef, resizeInFlightRef, queuedPtyRef, reconcilePtySizeRef,
    enabled: sessionReady,
  });
  syncGridAndResizePtyRef.current = syncGridAndResizePty;

  const jumpToOffset = useCallback(
    (offset: number) => {
      const next = Math.max(0, Math.round(offset));
      pendingJumpRef.current = next;
      const flush = () => {
        const target = pendingJumpRef.current;
        if (target === null) {
          jumpInFlightRef.current = false;
          return;
        }
        pendingJumpRef.current = null;
        jumpInFlightRef.current = true;
        armFastPoll(250);
        void pullViewport({ absoluteOffset: target })
          .catch(() => {})
          .finally(() => {
            if (pendingJumpRef.current !== null) flush();
            else jumpInFlightRef.current = false;
          });
      };
      if (!jumpInFlightRef.current) flush();
    },
    [armFastPoll, pullViewport]
  );

  useImperativeHandle(
    ref,
    () => ({
      clear: () => {
        void invokeCommand('clear_terminal_vt', { sessionId }).finally(() => {
          immediatePoll();
          inputRef.current?.focus();
        });
      },
      focus: () => {
        inputRef.current?.focus();
      },
      fit: () => {
        syncGridAndResizePty(true);
      },
      resync: () => {
        cachedRectRef.current = null;
        hasFullPaintRef.current = false;
        needsPaintRef.current = false;
        paintRowsRef.current = null;
        if (surfaceLiveRef.current) {
          void invokeCommand('set_terminal_presentation', { sessionId, live: true }).catch((err) => {
            console.warn('[TerminalCanvasSurface] Failed to set live presentation on resync:', err);
          });
          void invokeCommand('replenish_terminal_credit', { sessionId, amount: 1 }).catch((err) => {
            console.warn('[TerminalCanvasSurface] Failed to replenish credit on resync:', err);
          });
        }
        syncGridAndResizePty(true);
        resumePoll();
        scheduleRender();
      },
    }),
    [immediatePoll, resumePoll, scheduleRender, sessionId, syncGridAndResizePty]
  );

  // Appearance change subscription
  useEffect(() => {
    const onAppearanceChange = (e: Event) => {
      const customEvent = e as CustomEvent<TerminalAppearancePrefs>;
      if (customEvent.detail) {
        setPrefs(customEvent.detail);
      } else {
        setPrefs(getTerminalAppearancePrefs());
      }
      cachedRectRef.current = null;
    };

    window.addEventListener(TERMINAL_APPEARANCE_CHANGED_EVENT, onAppearanceChange);
    return () => window.removeEventListener(TERMINAL_APPEARANCE_CHANGED_EVENT, onAppearanceChange);
  }, []);

  // Theme pack & customization change subscription
  useEffect(() => {
    const onThemeChange = (e: Event) => {
      const detail = (e as CustomEvent<{ customizations?: KiteThemeCustomizations }>).detail;
      const nextTheme = resolveTerminalCanvasTheme(detail?.customizations);
      terminalThemeRef.current = nextTheme;
      setTerminalTheme(nextTheme);
      scheduleRender();
    };

    window.addEventListener('kite:theme-changed', onThemeChange);
    return () => window.removeEventListener('kite:theme-changed', onThemeChange);
  }, [scheduleRender]);

  // Sync isFocused prop to native input focus and internal tracking
  useEffect(() => {
    if (isFocused) {
      inputRef.current?.focus();
    }
  }, [isFocused]);

  useEffect(() => {
    if (isFocused !== undefined) {
      isFocusedRef.current = Boolean(isFocused);
      if (document.visibilityState !== 'hidden') {
        setOutputPace(isFocused ? 'focused' : 'visible');
      }
      scheduleRender([cursorRef.current.row]);
    }
  }, [isFocused, scheduleRender, setOutputPace]);

  // Auto-focus on mount or session change only when surface is allowed to take focus
  useEffect(() => {
    if (sessionId && isFocused !== false) {
      inputRef.current?.focus();
    }
  }, [sessionId]);

  const {
    handleKeyDown,
    handleInput,
    handleCompositionStart,
    handleCompositionEnd,
    handlePaste,
  } = useTerminalKeyInput({
    sessionId,
    sendInput,
    pasteTextToTerminal,
    armFastPoll,
    copySelectionToClipboard,
    selectionStartRef,
    selectionEndRef,
    scrollbackOffsetRef,
    gridRowsRef,
    scheduleRender,
    findOpenRef,
    setFindOpen,
    onStageClipboardBlobRef,
    kittyKeyboardFlagsRef,
    win32InputModeRef,
    applicationCursorRef,
    alternateScreenRef,
    requestScrollLines,
  });

  const onScrollbarPointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (viewport.depth <= 0) return;
    const track = scrollbarTrackRef.current;
    if (!track) return;
    event.preventDefault();
    event.stopPropagation();
    const rect = track.getBoundingClientRect();
    const thumb = track.querySelector('.terminal-canvas-scrollbar__thumb') as HTMLElement | null;
    const thumbH = thumb?.offsetHeight ?? 18;
    const travel = Math.max(1, rect.height - thumbH);
    const fromThumb = (event.target as HTMLElement).classList.contains('terminal-canvas-scrollbar__thumb');
    const originY = event.clientY;
    const originTop = fromThumb
      ? Math.min(travel, Math.max(0, originY - rect.top - thumbH / 2))
      : Math.min(travel, Math.max(0, originY - rect.top - thumbH / 2));
    const offsetForTop = (top: number) => {
      const ratio = Math.min(1, Math.max(0, top / travel));
      return Math.round((1 - ratio) * viewportDepthRef.current);
    };
    jumpToOffset(offsetForTop(originTop));
    const move = (ev: PointerEvent) => {
      const top = Math.min(travel, Math.max(0, originTop + (ev.clientY - originY)));
      jumpToOffset(offsetForTop(top));
    };
    const up = () => {
      window.removeEventListener('pointermove', move);
      window.removeEventListener('pointerup', up);
    };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
  };

  const rowsForThumb = Math.max(1, gridRowsRef.current);
  const thumbRatio = viewport.depth > 0 ? rowsForThumb / (rowsForThumb + viewport.depth) : 1;
  const showScrollbar = viewport.depth > 0 && !viewport.alt;

  // A click anywhere on the surface (including the canvas, whose default mousedown action moves focus
  // to <body> when it is not preventDefault-ed) must hand focus back to the hidden input so typing keeps working.
  const handleContainerClick = () => {
    inputRef.current?.focus();
  };

  return (
    <div
      ref={containerRef}
      className={`terminal-canvas-surface-container ${className}`}
      data-transparent-bg={terminalTheme.transparentBg ? 'true' : 'false'}
      data-terminal-bg={terminalTheme.bg}
      onClick={handleContainerClick}
      style={{
        position: 'relative',
        width: '100%',
        height: '100%',
        backgroundColor: terminalTheme.transparentBg ? 'transparent' : terminalTheme.bg,
        overflow: 'hidden',
        outline: 'none',
      }}
    >
      <canvas
        ref={canvasRef}
        className="terminal-canvas-surface"
        onMouseDown={handleMouseDown}
        onMouseMove={handleMouseMove}
        onMouseUp={handleMouseUp}
        onMouseLeave={handleMouseLeave}
        onContextMenu={handleContextMenu}
        onWheel={handleWheel}
        style={{
          display: 'block',
          width: '100%',
          height: '100%',
          cursor: 'default',
        }}
      />
      <TerminalCanvasScrollbar
        show={showScrollbar}
        scrollbarTrackRef={scrollbarTrackRef}
        onPointerDown={onScrollbarPointerDown}
        thumbRatio={thumbRatio}
        depth={viewport.depth}
        offset={viewport.offset}
      />
      <TerminalFindBar
        isOpen={findOpen}
        query={findQuery}
        count={findCount}
        index={findIndex}
        findInputRef={findInputRef}
        caseSensitive={ux.caseSensitive} useRegex={ux.useRegex}
        onToggleCaseSensitive={ux.toggleCaseSensitive} onToggleRegex={ux.toggleUseRegex}
        onChangeQuery={applyFindQuery}
        onStepFind={stepFind}
        onClose={closeFind}
      />
      <TerminalContextMenu {...ux.contextMenuProps} />
      <div
        ref={liveRegionRef}
        className="terminal-canvas-live"
        aria-live="polite"
        aria-atomic="true"
      />
      <textarea
        ref={inputRef}
        className="terminal-canvas-surface__input"
        autoCapitalize="off"
        autoComplete="off"
        autoCorrect="off"
        spellCheck="false"
        tabIndex={0}
        onKeyDown={handleKeyDown}
        onInput={handleInput}
        onCompositionStart={handleCompositionStart}
        onCompositionEnd={handleCompositionEnd}
        onPaste={handlePaste}
        onFocus={() => {
          isFocusedRef.current = true;
          scheduleRender([cursorRef.current.row]);
          if (focusReportingRef.current) {
            sendInput('\x1b[I', false);
          }
        }}
        onBlur={() => {
          isFocusedRef.current = false;
          scheduleRender([cursorRef.current.row]);
          if (focusReportingRef.current) {
            sendInput('\x1b[O', false);
          }
        }}
        style={{
          position: 'absolute', top: 0, left: 0, width: '1px', height: '1px', opacity: 0,
          pointerEvents: 'none', padding: 0, margin: 0, border: 'none', outline: 'none', resize: 'none', overflow: 'hidden', zIndex: -1,
        }}
      />
    </div>
  );
});

TerminalCanvasSurface.displayName = 'TerminalCanvasSurface';
