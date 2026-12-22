import React, { useRef, useCallback, useEffect } from 'react';
import { invokeCommand } from '../../../../lib/ipc';
import type { TerminalAppearancePrefs } from '../../../../lib/terminalAppearancePrefs';
import {
  isTerminalDividerDragging,
  onTerminalDividerDragEnd,
  onTerminalDividerDragStart,
} from '../../../../lib/terminalViewport';
import { resolveTerminalCanvasDpr } from './canvasGridRenderer';
import { finishPtyResize, planStartupNudge, requestPtyResize } from './ptyResizeGate';
import { measureTerminalCanvasGrid } from './terminalCanvasTypes';

export interface UseTerminalPtyResizeOptions {
  sessionId?: string;
  containerRef: React.RefObject<HTMLDivElement | null>;
  canvasRef?: React.RefObject<HTMLCanvasElement | null>;
  cachedRectRef: React.MutableRefObject<DOMRect | null>;
  cellWidthRef: React.MutableRefObject<number>;
  cellHeightRef: React.MutableRefObject<number>;
  baselineOffsetRef: React.MutableRefObject<number>;
  gridColsRef: React.MutableRefObject<number>;
  gridRowsRef: React.MutableRefObject<number>;
  prefs: TerminalAppearancePrefs;
  scheduleRender: (rows?: number[]) => void;
  armFastPoll: (ms: number) => void;
  resumePoll: () => void;
  appliedPtyColsRef: React.MutableRefObject<number>;
  appliedPtyRowsRef: React.MutableRefObject<number>;
  resizeInFlightRef: React.MutableRefObject<boolean>;
  queuedPtyRef: React.MutableRefObject<{ cols: number; rows: number } | null>;
  reconcilePtySizeRef?: React.MutableRefObject<(() => void) | null>;
  enabled?: boolean;
}

export function useTerminalPtyResize({
  sessionId,
  containerRef,
  canvasRef,
  cachedRectRef,
  cellWidthRef,
  cellHeightRef,
  baselineOffsetRef,
  gridColsRef,
  gridRowsRef,
  prefs,
  scheduleRender,
  armFastPoll,
  resumePoll,
  appliedPtyColsRef,
  appliedPtyRowsRef,
  resizeInFlightRef,
  queuedPtyRef,
  reconcilePtySizeRef,
  enabled = true,
}: UseTerminalPtyResizeOptions) {
  const startupNudgeArmedRef = useRef(false);
  const startupNudgeTimerRef = useRef<number | null>(null);
  const postResizeResyncTimerRef = useRef<number | null>(null);
  const queuedForceRef = useRef(false);
  const canvasFrozenRef = useRef(false);

  const freezeCanvasForDrag = useCallback(() => {
    const canvas = canvasRef?.current;
    if (!canvas || canvasFrozenRef.current) return;
    if (canvas.width <= 0 || canvas.height <= 0) return;
    const dpr = resolveTerminalCanvasDpr();
    canvas.style.width = `${canvas.width / dpr}px`;
    canvas.style.height = `${canvas.height / dpr}px`;
    canvasFrozenRef.current = true;
  }, [canvasRef]);

  const unfreezeCanvasAfterDrag = useCallback(() => {
    const canvas = canvasRef?.current;
    if (canvas && canvasFrozenRef.current) {
      canvas.style.width = '100%';
      canvas.style.height = '100%';
    }
    canvasFrozenRef.current = false;
  }, [canvasRef]);

  useEffect(() => {
    startupNudgeArmedRef.current = false;
  }, [sessionId]);

  const flushPtyResizeRef = useRef<() => void>(() => {});
  const sendPtyResizeRef = useRef<(cols: number, rows: number, force?: boolean) => void>(() => {});

  const schedulePostResizeSettle = useCallback(() => {
    if (postResizeResyncTimerRef.current !== null) {
      window.clearTimeout(postResizeResyncTimerRef.current);
    }
    // External daemon resizes travel as async frames; confirm a fresh snapshot
    // once the daemon PTY resize has landed so the resized grid never stays stale.
    postResizeResyncTimerRef.current = window.setTimeout(() => {
      postResizeResyncTimerRef.current = null;
      if (isTerminalDividerDragging() || resizeInFlightRef.current) return;
      scheduleRender();
      resumePoll();
    }, 90);
  }, [resizeInFlightRef, resumePoll, scheduleRender]);

  flushPtyResizeRef.current = () => {
    const decision = finishPtyResize({
      inFlight: resizeInFlightRef.current,
      appliedCols: appliedPtyColsRef.current,
      appliedRows: appliedPtyRowsRef.current,
      queued: queuedPtyRef.current,
    });
    const sendForce = queuedForceRef.current;
    queuedForceRef.current = false;
    queuedPtyRef.current = decision.gate.queued;
    appliedPtyColsRef.current = decision.gate.appliedCols;
    appliedPtyRowsRef.current = decision.gate.appliedRows;
    resizeInFlightRef.current = decision.gate.inFlight;
    if (!decision.send) {
      resizeInFlightRef.current = false;
      schedulePostResizeSettle();
      return;
    }
    resizeInFlightRef.current = true;
    armFastPoll(350);
    void invokeCommand('resize_terminal', {
      sessionId,
      columns: decision.send.cols,
      rows: decision.send.rows,
      ...(sendForce ? { force: true } : {}),
    })
      .catch((err) => {
        console.warn('[useTerminalPtyResize] Queued resize_terminal failed:', err);
      })
      .finally(() => {
        flushPtyResizeRef.current();
      });
  };

    if (reconcilePtySizeRef) {
      reconcilePtySizeRef.current = () => {
        if (appliedPtyColsRef.current <= 0 || appliedPtyRowsRef.current <= 0) return;
        sendPtyResizeRef.current(
          appliedPtyColsRef.current,
          appliedPtyRowsRef.current,
          true,
        );
      };
    }

  sendPtyResizeRef.current = (cols: number, rows: number, force = false) => {
    const decision = requestPtyResize(
      {
        inFlight: resizeInFlightRef.current,
        appliedCols: appliedPtyColsRef.current,
        appliedRows: appliedPtyRowsRef.current,
        queued: queuedPtyRef.current,
      },
      cols,
      rows,
      force,
    );
    if (decision.gate.queued && force) {
      queuedForceRef.current = true;
    }
    queuedPtyRef.current = decision.gate.queued;
    appliedPtyColsRef.current = decision.gate.appliedCols;
    appliedPtyRowsRef.current = decision.gate.appliedRows;
    resizeInFlightRef.current = decision.gate.inFlight;
    if (!decision.send) return;
    armFastPoll(350);
    void invokeCommand('resize_terminal', {
      sessionId,
      columns: decision.send.cols,
      rows: decision.send.rows,
      ...(force ? { force: true } : {}),
    })
      .catch((err) => {
        console.warn('[useTerminalPtyResize] resize_terminal failed:', err);
      })
      .finally(() => {
        flushPtyResizeRef.current();
      });
  };

  const armStartupNudge = (cols: number, rows: number) => {
    if (startupNudgeArmedRef.current || isTerminalDividerDragging()) return;
    const planned = planStartupNudge(cols, rows);
    if (!planned) return;
    startupNudgeArmedRef.current = true;
    if (startupNudgeTimerRef.current !== null) {
      window.clearTimeout(startupNudgeTimerRef.current);
    }
    const fire = () => {
      startupNudgeTimerRef.current = null;
      if (!containerRef.current) return;
      if (isTerminalDividerDragging()) return;
      if (resizeInFlightRef.current) {
        startupNudgeTimerRef.current = window.setTimeout(fire, 50);
        return;
      }
      const latest = measureTerminalCanvasGrid(containerRef.current, prefs);
      const again = planStartupNudge(latest.cols, latest.rows);
      if (!again) return;
      sendPtyResizeRef.current(again.nudge.cols, again.nudge.rows, true);
      sendPtyResizeRef.current(again.restore.cols, again.restore.rows, true);
    };
    startupNudgeTimerRef.current = window.setTimeout(fire, 350);
  };

  const syncGridAndResizePty = useCallback(
    (forceImmediate = false) => {
      const container = containerRef.current;
      if (!container) return;

      const rect = container.getBoundingClientRect();
      cachedRectRef.current = rect;
      if (rect.width < 120 || rect.height < 60) return;

      const metrics = measureTerminalCanvasGrid(container, prefs);

      cellWidthRef.current = metrics.cellW;
      cellHeightRef.current = metrics.cellH;
      baselineOffsetRef.current = metrics.baselineOffset;
      gridColsRef.current = metrics.cols;
      gridRowsRef.current = metrics.rows;
      scheduleRender();

      if (isTerminalDividerDragging() && !forceImmediate) {
        return;
      }
      if (!enabled) {
        return;
      }

      sendPtyResizeRef.current(metrics.cols, metrics.rows, forceImmediate);
      armStartupNudge(metrics.cols, metrics.rows);
    },
    [enabled, prefs, scheduleRender, sessionId, containerRef, cachedRectRef, cellWidthRef, cellHeightRef, baselineOffsetRef, gridColsRef, gridRowsRef]
  );

  // Sync PTY whenever prefs change
  useEffect(() => {
    syncGridAndResizePty(false);
  }, [syncGridAndResizePty]);

  // ResizeObserver and layout resize listener
  useEffect(() => {
    const container = containerRef.current;
    if (!container) return;

    let resizeTimer: number | null = null;
    const onContainerResize = () => {
      if (isTerminalDividerDragging()) {
        freezeCanvasForDrag();
        return;
      }
      const rect = container.getBoundingClientRect();
      cachedRectRef.current = rect;
      if (rect.width < 120 || rect.height < 60) return;

      const metrics = measureTerminalCanvasGrid(container, prefs);
      cellWidthRef.current = metrics.cellW;
      cellHeightRef.current = metrics.cellH;
      baselineOffsetRef.current = metrics.baselineOffset;
      gridColsRef.current = metrics.cols;
      gridRowsRef.current = metrics.rows;
      scheduleRender();

      if (
        metrics.cols === appliedPtyColsRef.current &&
        metrics.rows === appliedPtyRowsRef.current
      ) {
        if (resizeTimer !== null) {
          window.clearTimeout(resizeTimer);
          resizeTimer = null;
        }
        return;
      }

      if (resizeTimer !== null) {
        window.clearTimeout(resizeTimer);
      }

      resizeTimer = window.setTimeout(() => {
        resizeTimer = null;
        if (!enabled || isTerminalDividerDragging()) return;
        const latestRect = container.getBoundingClientRect();
        cachedRectRef.current = latestRect;
        if (latestRect.width < 120 || latestRect.height < 60) return;
        const latest = measureTerminalCanvasGrid(container, prefs);
        gridColsRef.current = latest.cols;
        gridRowsRef.current = latest.rows;
        sendPtyResizeRef.current(latest.cols, latest.rows, false);
      }, 32);
    };

    let ro: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => onContainerResize());
      ro.observe(container);
    }

    const unbindDragStart = onTerminalDividerDragStart(() => {
      if (resizeTimer !== null) {
        window.clearTimeout(resizeTimer);
        resizeTimer = null;
      }
      freezeCanvasForDrag();
    });

    const unbindDragEnd = onTerminalDividerDragEnd(() => {
      if (resizeTimer !== null) {
        window.clearTimeout(resizeTimer);
        resizeTimer = null;
      }
      unfreezeCanvasAfterDrag();
      syncGridAndResizePty(true);
    });

    const handleWindowResize = () => onContainerResize();
    const handleLayoutResize = () => {
      cachedRectRef.current = null;
      syncGridAndResizePty(true);
    };

    window.addEventListener('resize', handleWindowResize);
    window.addEventListener('kite:layout-resized', handleLayoutResize);

    return () => {
      ro?.disconnect();
      unbindDragStart();
      unbindDragEnd();
      unfreezeCanvasAfterDrag();
      window.removeEventListener('resize', handleWindowResize);
      window.removeEventListener('kite:layout-resized', handleLayoutResize);
      if (resizeTimer !== null) window.clearTimeout(resizeTimer);
      if (startupNudgeTimerRef.current !== null) {
        window.clearTimeout(startupNudgeTimerRef.current);
        startupNudgeTimerRef.current = null;
      }
      if (postResizeResyncTimerRef.current !== null) {
        window.clearTimeout(postResizeResyncTimerRef.current);
        postResizeResyncTimerRef.current = null;
      }
    };
  }, [prefs, scheduleRender, syncGridAndResizePty, containerRef, cachedRectRef, cellWidthRef, cellHeightRef, baselineOffsetRef, gridColsRef, gridRowsRef, freezeCanvasForDrag, unfreezeCanvasAfterDrag]);

  // Fonts ready listener
  useEffect(() => {
    const fonts = typeof document !== 'undefined' ? document.fonts : undefined;
    if (!fonts?.ready) return;
    let cancelled = false;
    void fonts.ready.then(() => {
      if (cancelled) return;
      syncGridAndResizePty(false);
    });
    return () => {
      cancelled = true;
    };
  }, [syncGridAndResizePty]);

  return {
    resizeInFlightRef,
    queuedPtyRef,
    appliedPtyColsRef,
    appliedPtyRowsRef,
    flushPtyResizeRef,
    sendPtyResizeRef,
    reconcilePtySizeRef,
    syncGridAndResizePty,
  };
}
