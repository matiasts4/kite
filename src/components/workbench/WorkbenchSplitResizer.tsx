import React, { useCallback, useEffect, useRef, useState } from 'react';
import { setBrowserDragPassthrough } from '../../lib/ipc';
import { setTerminalDividerDragging } from '../../lib/terminalViewport';
import {
  BROWSER_DRAG_BOUNDS_EVENT,
  BROWSER_DRAG_STATE_EVENT,
  setBrowserDragChromeCacheActive,
} from '../views/browser/browserGeometry';
import type { WorkbenchSplitDirection } from './workbenchUiTypes';
import './workbench.css';

export interface WorkbenchSplitResizerProps {
  /** Split layout axis: `horizontal` splits left/right; `vertical` splits top/bottom. */
  direction: WorkbenchSplitDirection;
  /** Current normalized ratio in `(0, 1)`. */
  ratio: number;
  minRatio?: number;
  maxRatio?: number;
  step?: number;
  onResize: (nextRatio: number) => void;
  onEqualize?: () => void;
  label?: string;
  className?: string;
}

function clampRatio(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, Math.round(value * 1000) / 1000));
}

export const WorkbenchSplitResizer: React.FC<WorkbenchSplitResizerProps> = ({
  direction,
  ratio,
  minRatio = 0.15,
  maxRatio = 0.85,
  step = 0.05,
  onResize,
  onEqualize,
  label,
  className,
}) => {
  const barRef = useRef<HTMLDivElement | null>(null);
  const onResizeRef = useRef(onResize);
  onResizeRef.current = onResize;
  const dragStateRef = useRef<{
    startPos: number;
    startRatio: number;
    containerSize: number;
  } | null>(null);
  const activeDragCleanupRef = useRef<(() => void) | null>(null);
  const [dragging, setDragging] = useState(false);

  const isHorizontalSplit = direction === 'horizontal';
  const ariaOrientation = isHorizontalSplit ? 'vertical' : 'horizontal';
  const resolvedLabel =
    label ??
    (isHorizontalSplit ? 'Resize side-by-side panes' : 'Resize stacked panes');

  const scheduleSettleFlush = useCallback(() => {
    if (typeof window === 'undefined') return;
    const flush = () => {
      window.dispatchEvent(
        new CustomEvent(BROWSER_DRAG_BOUNDS_EVENT, { detail: { forceFullPresent: true } }),
      );
    };
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => requestAnimationFrame(flush));
    } else {
      flush();
    }
  }, []);

  const handleEqualize = useCallback(() => {
    if (onEqualize) {
      onEqualize();
    } else {
      onResize(0.5);
    }
    scheduleSettleFlush();
  }, [onEqualize, onResize, scheduleSettleFlush]);

  useEffect(() => {
    return () => {
      activeDragCleanupRef.current?.();
    };
  }, []);

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>) => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    activeDragCleanupRef.current?.();

    const barEl = barRef.current;
    const splitEl = barEl?.parentElement ?? null;
    const firstPane = (barEl?.previousElementSibling as HTMLElement | null) ?? null;
    const secondPane = (barEl?.nextElementSibling as HTMLElement | null) ?? null;
    const canMutateDom = Boolean(firstPane && secondPane);
    const rect = splitEl?.getBoundingClientRect();
    const containerSize = rect
      ? isHorizontalSplit
        ? rect.width
        : rect.height
      : 0;
    dragStateRef.current = {
      startPos: isHorizontalSplit ? event.clientX : event.clientY,
      startRatio: ratio,
      containerSize,
    };

    const targetEl = event.currentTarget;
    if (typeof targetEl.setPointerCapture === 'function') {
      try {
        targetEl.setPointerCapture(event.pointerId);
      } catch {
        // Synthetic pointer events in tests may not register an active pointerId.
      }
    }

    let dragRafId: number | null = null;
    let pendingRatio: number | null = null;
    let committedRatio: number | null = null;
    let finished = false;

    if (splitEl) {
      splitEl.dataset.resizing = 'true';
    }

    const applyDomRatio = (next: number) => {
      if (canMutateDom && firstPane && secondPane) {
        firstPane.style.flexGrow = String(next);
        secondPane.style.flexGrow = String(1 - next);
      } else {
        onResizeRef.current(next);
      }
      barEl?.setAttribute('aria-valuenow', String(Math.round(next * 100)));
      committedRatio = next;
      window.dispatchEvent(new Event(BROWSER_DRAG_BOUNDS_EVENT));
    };

    const handlePointerMove = (ev: PointerEvent) => {
      const state = dragStateRef.current;
      if (!state || state.containerSize <= 0) return;
      const currentPos = isHorizontalSplit ? ev.clientX : ev.clientY;
      const delta = currentPos - state.startPos;
      const next = clampRatio(
        state.startRatio + delta / state.containerSize,
        minRatio,
        maxRatio,
      );
      if (next === pendingRatio) return;
      pendingRatio = next;
      if (typeof requestAnimationFrame === 'function') {
        if (dragRafId === null) {
          dragRafId = requestAnimationFrame(() => {
            dragRafId = null;
            if (pendingRatio !== null) {
              applyDomRatio(pendingRatio);
            }
          });
        }
      } else {
        applyDomRatio(next);
      }
    };

    const finishDrag = () => {
      if (finished) return;
      finished = true;
      if (activeDragCleanupRef.current === finishDrag) {
        activeDragCleanupRef.current = null;
      }
      if (dragRafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(dragRafId);
        dragRafId = null;
      }
      if (pendingRatio !== null) {
        applyDomRatio(pendingRatio);
        pendingRatio = null;
      }
      if (splitEl) {
        delete splitEl.dataset.resizing;
      }
      if (canMutateDom && committedRatio !== null) {
        onResizeRef.current(committedRatio);
      }
      dragStateRef.current = null;
      setDragging(false);
      setTerminalDividerDragging(false);
      setBrowserDragChromeCacheActive(false);
      window.dispatchEvent(
        new CustomEvent(BROWSER_DRAG_STATE_EVENT, { detail: { dragging: false } }),
      );
      if (typeof requestAnimationFrame === 'function') {
        requestAnimationFrame(() => {
          window.dispatchEvent(
            new CustomEvent(BROWSER_DRAG_BOUNDS_EVENT, { detail: { forceFullPresent: true } }),
          );
        });
      }
      void setBrowserDragPassthrough(false)
        .catch((err) => {
          console.warn('[WorkbenchSplitResizer] Failed to disable browser drag passthrough:', err);
        })
        .finally(() => {
          window.dispatchEvent(
            new CustomEvent(BROWSER_DRAG_BOUNDS_EVENT, { detail: { forceFullPresent: true } }),
          );
        });
      if (
        typeof targetEl.hasPointerCapture === 'function' &&
        targetEl.hasPointerCapture(event.pointerId)
      ) {
        try {
          targetEl.releasePointerCapture(event.pointerId);
        } catch {
          // Ignore synthetic release failures.
        }
      }
      window.removeEventListener('pointermove', handlePointerMove);
      window.removeEventListener('pointerup', finishDrag);
      window.removeEventListener('pointercancel', finishDrag);
      window.removeEventListener('blur', finishDrag);
    };

    activeDragCleanupRef.current = finishDrag;
    setTerminalDividerDragging(true);
    setBrowserDragChromeCacheActive(true);
    window.dispatchEvent(
      new CustomEvent(BROWSER_DRAG_STATE_EVENT, { detail: { dragging: true } }),
    );
    void setBrowserDragPassthrough(true).catch((err) => {
      console.warn('[WorkbenchSplitResizer] Failed to enable browser drag passthrough:', err);
    });
    setDragging(true);
    window.addEventListener('pointermove', handlePointerMove);
    window.addEventListener('pointerup', finishDrag);
    window.addEventListener('pointercancel', finishDrag);
    window.addEventListener('blur', finishDrag);
  };

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    const decKey = isHorizontalSplit ? 'ArrowLeft' : 'ArrowUp';
    const incKey = isHorizontalSplit ? 'ArrowRight' : 'ArrowDown';

    if (event.key === decKey) {
      event.preventDefault();
      onResize(clampRatio(ratio - step, minRatio, maxRatio));
      scheduleSettleFlush();
      return;
    }
    if (event.key === incKey) {
      event.preventDefault();
      onResize(clampRatio(ratio + step, minRatio, maxRatio));
      scheduleSettleFlush();
      return;
    }
    if (event.key === 'Home') {
      event.preventDefault();
      onResize(minRatio);
      scheduleSettleFlush();
      return;
    }
    if (event.key === 'End') {
      event.preventDefault();
      onResize(maxRatio);
      scheduleSettleFlush();
      return;
    }
    if (event.key === 'Enter') {
      event.preventDefault();
      handleEqualize();
    }
  };

  const rootClassName = [
    'workbench-resizer',
    `workbench-resizer--${direction}`,
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <>
      {dragging && (
        <div
          aria-hidden="true"
          className={`workbench-resizer__drag-overlay workbench-resizer__drag-overlay--${direction}`}
        />
      )}
      <div
        ref={barRef}
        role="separator"
        tabIndex={0}
        aria-orientation={ariaOrientation}
        aria-label={resolvedLabel}
        aria-valuemin={Math.round(minRatio * 100)}
        aria-valuemax={Math.round(maxRatio * 100)}
        aria-valuenow={Math.round(ratio * 100)}
        data-testid={`workbench-resizer-${direction}`}
        data-dragging={dragging ? 'true' : 'false'}
        className={rootClassName}
        onPointerDown={handlePointerDown}
        onDoubleClick={handleEqualize}
        onKeyDown={handleKeyDown}
      >
        <span className="workbench-resizer__line" aria-hidden="true" />
      </div>
    </>
  );
};
