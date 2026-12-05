import React, { useCallback, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { Folder } from 'lucide-react';
import type { Workspace } from '../../types';
import { setPointerDraggingState } from '../dock/dockTabPhysics';
import {
  calculateWorkspaceDropSlot,
  resolveWorkspaceDropTargetIndex,
} from './workspaceMenuHelpers';

const DRAG_THRESHOLD_PX = 6;
const AUTO_SCROLL_EDGE_PX = 28;
const AUTO_SCROLL_STEP_PX = 12;

export interface WorkspaceDragState {
  workspaceId: string;
  displayName: string;
  pinned: boolean;
  pointerX: number;
  pointerY: number;
  targetWorkspaceId: string | null;
  dropPosition: 'before' | 'after' | null;
  targetGroupIndex: number | null;
}

export interface UseWorkspaceReorderDragOptions {
  enabled: boolean;
  rawWorkspaces: readonly Workspace[];
  pinnedWorkspaces: readonly Workspace[];
  unpinnedWorkspaces: readonly Workspace[];
  ignoreSelector?: string;
  onReorder: (draggedId: string, targetId: string, toRawIndex: number) => void;
}

export function useWorkspaceReorderDrag({
  enabled,
  rawWorkspaces,
  pinnedWorkspaces,
  unpinnedWorkspaces,
  ignoreSelector,
  onReorder,
}: UseWorkspaceReorderDragOptions) {
  const [dragState, setDragState] = useState<WorkspaceDragState | null>(null);
  const headerRefs = useRef<Map<string, HTMLElement>>(new Map());
  const optionsRef = useRef({
    enabled,
    rawWorkspaces,
    pinnedWorkspaces,
    unpinnedWorkspaces,
    ignoreSelector,
    onReorder,
  });
  optionsRef.current = {
    enabled,
    rawWorkspaces,
    pinnedWorkspaces,
    unpinnedWorkspaces,
    ignoreSelector,
    onReorder,
  };

  const activeSessionRef = useRef<{
    cleanup: () => void;
    started: boolean;
  } | null>(null);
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

  const registerHeaderRef = useCallback((workspaceId: string, element: HTMLElement | null) => {
    if (element) {
      headerRefs.current.set(workspaceId, element);
    } else {
      headerRefs.current.delete(workspaceId);
    }
  }, []);

  const isWorkspaceDraggable = useCallback(
    (ws: Workspace): boolean => {
      if (!enabled) return false;
      const group = ws.pinned ? pinnedWorkspaces : unpinnedWorkspaces;
      return group.length >= 2;
    },
    [enabled, pinnedWorkspaces, unpinnedWorkspaces],
  );

  const handleHeaderPointerDown = useCallback(
    (ws: Workspace, event: React.PointerEvent) => {
      const opts = optionsRef.current;
      if (!opts.enabled || event.button !== 0 || !event.isPrimary) return;
      if (activeSessionRef.current !== null) return;

      const group = ws.pinned ? opts.pinnedWorkspaces : opts.unpinnedWorkspaces;
      if (group.length < 2) return;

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
      const scrollContainer =
        target instanceof Element ? (target.closest('.sidebar__list') as HTMLElement | null) : null;

      let latestState: WorkspaceDragState | null = null;

      const computeDragState = (clientX: number, clientY: number): WorkspaceDragState => {
        const currentOpts = optionsRef.current;
        const currentGroup = ws.pinned
          ? currentOpts.pinnedWorkspaces
          : currentOpts.unpinnedWorkspaces;
        const groupIds = currentGroup.map((item) => item.id);
        const fromIndex = groupIds.indexOf(ws.id);

        const headerMids = new Map<string, number>();
        for (const id of groupIds) {
          const el = headerRefs.current.get(id);
          if (!el) continue;
          const rect = el.getBoundingClientRect();
          if (rect.height > 0 || rect.top !== 0 || rect.bottom !== 0) {
            headerMids.set(id, rect.top + rect.height / 2);
          }
        }

        const slot = calculateWorkspaceDropSlot(groupIds, headerMids, ws.id, clientY);
        let targetWorkspaceId: string | null = null;
        let dropPosition: 'before' | 'after' | null = null;
        let targetGroupIndex: number | null = null;

        if (slot !== null && fromIndex >= 0 && slot !== fromIndex) {
          targetWorkspaceId = groupIds[slot] ?? null;
          dropPosition = slot < fromIndex ? 'before' : 'after';
          targetGroupIndex = slot;
        }

        return {
          workspaceId: ws.id,
          displayName: ws.displayName,
          pinned: Boolean(ws.pinned),
          pointerX: clientX,
          pointerY: clientY,
          targetWorkspaceId,
          dropPosition,
          targetGroupIndex,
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

        if (!active.started) {
          if (Math.hypot(moveEvent.clientX - startX, moveEvent.clientY - startY) < DRAG_THRESHOLD_PX) {
            return;
          }
          active.started = true;
          setPointerDraggingState(true);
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
        const started = finishSession();
        if (!started) return;

        installPostDragClickSuppressor();

        const hasUpCoords = upEvent.clientX !== 0 || upEvent.clientY !== 0;
        const resolved = hasUpCoords
          ? computeDragState(upEvent.clientX, upEvent.clientY)
          : latestState;
        if (resolved?.targetWorkspaceId && resolved.targetGroupIndex !== null) {
          const currentOpts = optionsRef.current;
          const currentGroup = ws.pinned
            ? currentOpts.pinnedWorkspaces
            : currentOpts.unpinnedWorkspaces;
          const toRawIndex = resolveWorkspaceDropTargetIndex(
            currentOpts.rawWorkspaces,
            currentGroup,
            ws.id,
            resolved.targetGroupIndex,
          );
          if (toRawIndex !== null) {
            currentOpts.onReorder(ws.id, resolved.targetWorkspaceId, toRawIndex);
          }
        }
      };

      const handleCancel = () => {
        const started = finishSession();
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
        started: false,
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

  return {
    dragState,
    registerHeaderRef,
    isWorkspaceDraggable,
    handleHeaderPointerDown,
  };
}

export const WorkspaceDragGhost: React.FC<{ dragState: WorkspaceDragState | null }> = ({
  dragState,
}) => {
  if (!dragState || typeof document === 'undefined') return null;
  const x = Math.round(dragState.pointerX + 12);
  const y = Math.round(dragState.pointerY - 14);
  return createPortal(
    <div
      className="workspace-drag-ghost"
      data-testid="workspace-drag-ghost"
      aria-hidden="true"
      style={{ transform: `translate3d(${x}px, ${y}px, 0)` }}
    >
      <Folder size={13} aria-hidden="true" className="workspace-drag-ghost__icon" />
      <span className="workspace-drag-ghost__label">{dragState.displayName}</span>
    </div>,
    document.body,
  );
};
