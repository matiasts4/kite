import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { BrandLogo } from '../ui/BrandLogo';
import { setPointerDraggingState } from '../dock/dockTabPhysics';
import {
  beginSnapDrag,
  cancelSnapDrag,
  endSnapDrag,
  updateSnapDragPointer,
} from '../../lib/workbench/tabSnapDragStore';
import { emitCrossSurfaceTransfer } from '../app/workbenchTabTransfer';
import { calculateThreadDropSlot } from './threadOrderPrefs';

const DRAG_THRESHOLD_PX = 6;
const AUTO_SCROLL_EDGE_PX = 28;
const AUTO_SCROLL_STEP_PX = 12;
const HOLD_FOR_REORDER_MS = 180;

export interface ThreadDragMeta {
  threadId: string;
  title: string;
  provider?: string;
  workspaceId?: string | null;
  bucketKey: string;
}

export interface ThreadDragState {
  threadId: string;
  title: string;
  provider?: string;
  bucketKey: string;
  pointerX: number;
  pointerY: number;
  targetThreadId: string | null;
  dropPosition: 'before' | 'after' | null;
  targetIndex: number | null;
}

export interface UseThreadReorderDragOptions {
  enabled: boolean;
  visibleGroupIdsByBucket: ReadonlyMap<string, readonly string[]>;
  ignoreSelector?: string;
  onReorder: (
    bucketKey: string,
    draggedId: string,
    targetId: string,
    targetIndex: number,
  ) => void;
}

interface ActiveThreadDragSession {
  pointerId: number;
  threadId: string;
  bucketKey: string;
  startX: number;
  startY: number;
  lastX: number;
  lastY: number;
  startedAt: number;
  started: boolean;
  detachedToSnap: boolean;
  cleanup: () => void;
}

export function useThreadReorderDrag({
  enabled,
  visibleGroupIdsByBucket,
  ignoreSelector,
  onReorder,
}: UseThreadReorderDragOptions) {
  const [dragState, setDragState] = useState<ThreadDragState | null>(null);
  const rowRefs = useRef<Map<string, HTMLElement>>(new Map());
  const optionsRef = useRef({
    enabled,
    visibleGroupIdsByBucket,
    ignoreSelector,
    onReorder,
  });
  optionsRef.current = {
    enabled,
    visibleGroupIdsByBucket,
    ignoreSelector,
    onReorder,
  };

  const activeSessionRef = useRef<ActiveThreadDragSession | null>(null);
  const clickSuppressCleanupRef = useRef<(() => void) | null>(null);

  const clearClickSuppressor = useCallback(() => {
    clickSuppressCleanupRef.current?.();
    clickSuppressCleanupRef.current = null;
  }, []);

  const installPostDragClickSuppressor = useCallback(() => {
    clearClickSuppressor();
    const suppressClick = (event: MouseEvent) => {
      event.preventDefault();
      event.stopPropagation();
      clearClickSuppressor();
    };
    const timer = window.setTimeout(() => {
      clearClickSuppressor();
    }, 0);
    window.addEventListener('click', suppressClick, true);
    clickSuppressCleanupRef.current = () => {
      window.clearTimeout(timer);
      window.removeEventListener('click', suppressClick, true);
    };
  }, [clearClickSuppressor]);

  const cancelActiveDrag = useCallback(() => {
    const active = activeSessionRef.current;
    if (!active) return;
    activeSessionRef.current = null;
    active.cleanup();
    if (active.detachedToSnap) {
      cancelSnapDrag();
    }
    if (active.started) {
      setPointerDraggingState(false);
    }
    setDragState(null);
  }, []);

  useEffect(() => {
    if (!enabled) {
      cancelActiveDrag();
    }
  }, [enabled, cancelActiveDrag]);

  useEffect(() => {
    return () => {
      cancelActiveDrag();
      clearClickSuppressor();
    };
  }, [cancelActiveDrag, clearClickSuppressor]);

  const registerRowRef = useCallback((threadId: string, element: HTMLElement | null) => {
    if (element) {
      rowRefs.current.set(threadId, element);
    } else {
      rowRefs.current.delete(threadId);
    }
  }, []);

  const isThreadReorderable = useCallback(
    (bucketKey: string): boolean => {
      if (!enabled) return false;
      const group = visibleGroupIdsByBucket.get(bucketKey);
      return Boolean(group && group.length >= 2);
    },
    [enabled, visibleGroupIdsByBucket],
  );

  const handleRowPointerDown = useCallback(
    (meta: ThreadDragMeta, event: React.PointerEvent) => {
      const opts = optionsRef.current;
      if (!opts.enabled || event.button !== 0 || !event.isPrimary) return;
      if (activeSessionRef.current !== null) return;

      const group = opts.visibleGroupIdsByBucket.get(meta.bucketKey);
      if (!group || group.length < 1) return;

      const target = event.target;
      if (
        opts.ignoreSelector &&
        target instanceof Element &&
        target.closest(opts.ignoreSelector) !== null
      ) {
        return;
      }

      const pointerId = event.pointerId;
      const startX = event.clientX;
      const startY = event.clientY;
      const startedAt = Date.now();
      const scrollContainer =
        target instanceof Element
          ? ((target.closest('.chat-rail__body') || target.closest('.sidebar__list')) as HTMLElement | null)
          : null;
      const sidebarContainer =
        target instanceof Element
          ? ((target.closest('.sidebar') || target.closest('.chat-rail')) as HTMLElement | null)
          : null;

      let latestState: ThreadDragState | null = null;

      const computeDragState = (clientX: number, clientY: number): ThreadDragState => {
        const currentGroup = optionsRef.current.visibleGroupIdsByBucket.get(meta.bucketKey) ?? [];
        const fromIndex = currentGroup.indexOf(meta.threadId);

        const rowMids = new Map<string, number>();
        for (const id of currentGroup) {
          const el = rowRefs.current.get(id);
          if (!el) continue;
          const rect = el.getBoundingClientRect();
          if (rect.height > 0 || rect.top !== 0 || rect.bottom !== 0) {
            rowMids.set(id, rect.top + rect.height / 2);
          }
        }

        const slot = calculateThreadDropSlot(currentGroup, rowMids, meta.threadId, clientY);
        let targetThreadId: string | null = null;
        let dropPosition: 'before' | 'after' | null = null;
        let targetIndex: number | null = null;

        if (slot !== null && fromIndex >= 0 && slot !== fromIndex) {
          targetThreadId = currentGroup[slot] ?? null;
          dropPosition = slot < fromIndex ? 'before' : 'after';
          targetIndex = slot;
        }

        return {
          threadId: meta.threadId,
          title: meta.title,
          provider: meta.provider,
          bucketKey: meta.bucketKey,
          pointerX: clientX,
          pointerY: clientY,
          targetThreadId,
          dropPosition,
          targetIndex,
        };
      };

      const finishSession = () => {
        const active = activeSessionRef.current;
        if (!active) return false;
        activeSessionRef.current = null;
        active.cleanup();
        if (active.started) {
          setPointerDraggingState(false);
        }
        setDragState(null);
        return active.started;
      };

      const handlePointerMove = (moveEvent: PointerEvent) => {
        if (moveEvent.pointerId !== pointerId) return;
        const active = activeSessionRef.current;
        if (!active) return;

        active.lastX = moveEvent.clientX;
        active.lastY = moveEvent.clientY;

        if (!active.started) {
          if (Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) < DRAG_THRESHOLD_PX) {
            return;
          }
          active.started = true;
          setPointerDraggingState(true);
        }

        const sidebarRect = sidebarContainer?.getBoundingClientRect();
        const isOutsideSidebarRight =
          Boolean(sidebarRect && sidebarRect.width > 0 && moveEvent.clientX > sidebarRect.right - 10);

        if (isOutsideSidebarRight) {
          if (!active.detachedToSnap) {
            active.detachedToSnap = true;
            setDragState(null);
            beginSnapDrag(
              {
                kind: 'thread',
                sourceSurface: 'sidebar',
                title: meta.title || 'Thread',
                threadId: meta.threadId,
                workspaceId: meta.workspaceId ?? null,
              },
              moveEvent.clientX,
              moveEvent.clientY,
            );
          } else {
            updateSnapDragPointer(moveEvent.clientX, moveEvent.clientY);
          }
          return;
        }

        if (active.detachedToSnap) {
          active.detachedToSnap = false;
          cancelSnapDrag();
        }

        const currentGroup = optionsRef.current.visibleGroupIdsByBucket.get(meta.bucketKey) ?? [];
        if (currentGroup.length < 2) {
          setDragState(null);
          return;
        }

        if (scrollContainer) {
          const bounds = scrollContainer.getBoundingClientRect();
          if (bounds.height > 0) {
            if (moveEvent.clientY < bounds.top + AUTO_SCROLL_EDGE_PX) {
              scrollContainer.scrollTop -= AUTO_SCROLL_STEP_PX;
            } else if (moveEvent.clientY > bounds.bottom - AUTO_SCROLL_EDGE_PX) {
              scrollContainer.scrollTop += AUTO_SCROLL_STEP_PX;
            }
          }
        }

        latestState = computeDragState(moveEvent.clientX, moveEvent.clientY);
        setDragState(latestState);
      };

      const handlePointerUp = (upEvent: PointerEvent) => {
        if (upEvent.pointerId !== pointerId) return;
        const wasDetached = Boolean(activeSessionRef.current?.detachedToSnap);
        const started = finishSession();
        if (!started) return;

        installPostDragClickSuppressor();

        if (wasDetached) {
          updateSnapDragPointer(upEvent.clientX, upEvent.clientY);
          const { payload, target } = endSnapDrag();
          if (payload && target && target.allowed && target.surface === 'center' && target.groupId) {
            emitCrossSurfaceTransfer({ direction: 'to-center', payload, target });
          }
          return;
        }

        const hasUpCoords = upEvent.clientX !== 0 || upEvent.clientY !== 0;
        const resolved = hasUpCoords
          ? computeDragState(upEvent.clientX, upEvent.clientY)
          : latestState;

        if (resolved?.targetThreadId && resolved.targetIndex !== null) {
          optionsRef.current.onReorder(
            meta.bucketKey,
            meta.threadId,
            resolved.targetThreadId,
            resolved.targetIndex,
          );
        }
      };

      const handleCancel = () => {
        const wasDetached = Boolean(activeSessionRef.current?.detachedToSnap);
        const started = finishSession();
        if (wasDetached) cancelSnapDrag();
        if (started) {
          installPostDragClickSuppressor();
        }
      };

      const handlePointerCancel = (cancelEvent: PointerEvent) => {
        if (cancelEvent.pointerId === pointerId) {
          handleCancel();
        }
      };

      const handleKeyDown = (keyEvent: KeyboardEvent) => {
        if (keyEvent.key === 'Escape') {
          keyEvent.preventDefault();
          handleCancel();
        }
      };

      window.addEventListener('pointermove', handlePointerMove);
      window.addEventListener('pointerup', handlePointerUp);
      window.addEventListener('pointercancel', handlePointerCancel);
      window.addEventListener('blur', handleCancel);
      window.addEventListener('keydown', handleKeyDown);

      activeSessionRef.current = {
        pointerId,
        threadId: meta.threadId,
        bucketKey: meta.bucketKey,
        startX,
        startY,
        lastX: startX,
        lastY: startY,
        startedAt,
        started: false,
        detachedToSnap: false,
        cleanup: () => {
          window.removeEventListener('pointermove', handlePointerMove);
          window.removeEventListener('pointerup', handlePointerUp);
          window.removeEventListener('pointercancel', handlePointerCancel);
          window.removeEventListener('blur', handleCancel);
          window.removeEventListener('keydown', handleKeyDown);
        },
      };
    },
    [installPostDragClickSuppressor],
  );

  /**
   * Coordinates native HTML5 drag (used for dragging a thread horizontally into
   * Split View or the composer) with pointer-based vertical reordering inside the sidebar.
   * Returns `true` when pointer reorder claimed the gesture and prevented HTML5 drag.
   */
  const shouldClaimDragStart = useCallback(
    (threadId: string, event: React.DragEvent): boolean => {
      const active = activeSessionRef.current;
      if (!active || active.threadId !== threadId) return false;
      const evHasCoords =
        typeof event.clientX === 'number' &&
        typeof event.clientY === 'number' &&
        Number.isFinite(event.clientX) &&
        Number.isFinite(event.clientY) &&
        (event.clientX !== 0 || event.clientY !== 0);
      const pointerMoved = active.lastX !== active.startX || active.lastY !== active.startY;
      const curX = pointerMoved ? active.lastX : evHasCoords ? event.clientX : active.startX;
      const curY = pointerMoved ? active.lastY : evHasCoords ? event.clientY : active.startY;
      const dx = curX - active.startX;
      const dy = curY - active.startY;
      const heldMs = Date.now() - active.startedAt;
      const isHorizontalRightEscape =
        heldMs < HOLD_FOR_REORDER_MS &&
        dx >= 4 &&
        dx > Math.abs(dy) * 1.6;
      if (isHorizontalRightEscape) {
        cancelActiveDrag();
        return false;
      }
      event.preventDefault();
      return true;
    },
    [cancelActiveDrag],
  );

  return {
    dragState,
    registerRowRef,
    isThreadReorderable,
    handleRowPointerDown,
    shouldClaimDragStart,
  };
}

export const ThreadDragGhost: React.FC<{ dragState: ThreadDragState | null }> = ({
  dragState,
}) => {
  if (!dragState || typeof document === 'undefined') return null;
  const x = Math.round(dragState.pointerX + 12);
  const y = Math.round(dragState.pointerY - 14);
  return createPortal(
    <div
      className="thread-drag-ghost"
      data-testid="thread-drag-ghost"
      aria-hidden="true"
      style={{ transform: `translate3d(${x}px, ${y}px, 0)` }}
    >
      <BrandLogo
        engine={dragState.provider || 'antigravity'}
        size={13}
        className="thread-drag-ghost__icon"
      />
      <span className="thread-drag-ghost__label">{dragState.title}</span>
    </div>,
    document.body,
  );
};
