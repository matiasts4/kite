import React, { useEffect, useRef, useState } from 'react';

export const AGENTS_SPLIT_HEIGHT_STORAGE_KEY = 'kite.sidebar.agentsSplitHeight';
export const AGENTS_SPLIT_DEFAULT_HEIGHT = 172;
export const AGENTS_SPLIT_MIN_HEIGHT = 76;
export const AGENTS_SPLIT_MAX_HEIGHT = 360;
const AGENTS_SPLIT_STEP_PX = 16;

export function clampAgentsSplitHeight(height: number): number {
  const safe = Number.isFinite(height) ? height : AGENTS_SPLIT_DEFAULT_HEIGHT;
  return Math.max(
    AGENTS_SPLIT_MIN_HEIGHT,
    Math.min(AGENTS_SPLIT_MAX_HEIGHT, Math.round(safe)),
  );
}

function loadInitialAgentsSplitHeight(): number {
  if (typeof window === 'undefined') return AGENTS_SPLIT_DEFAULT_HEIGHT;
  try {
    const raw = window.localStorage.getItem(AGENTS_SPLIT_HEIGHT_STORAGE_KEY);
    if (!raw) return AGENTS_SPLIT_DEFAULT_HEIGHT;
    const parsed = Number(raw);
    if (!Number.isFinite(parsed)) return AGENTS_SPLIT_DEFAULT_HEIGHT;
    return clampAgentsSplitHeight(parsed);
  } catch {
    return AGENTS_SPLIT_DEFAULT_HEIGHT;
  }
}

function persistAgentsSplitHeight(height: number): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(AGENTS_SPLIT_HEIGHT_STORAGE_KEY, String(height));
  } catch {
    // ignore storage errors in restricted environments
  }
}

export interface SidebarAgentsSplitProps {
  children: React.ReactNode;
  label?: string;
}

/**
 * Resizable scrollable container for the sidebar Agents list with a persisted
 * vertical drag separator and keyboard accessibility.
 */
export const SidebarAgentsSplit = React.forwardRef<HTMLDivElement, SidebarAgentsSplitProps>(
  ({ children, label = 'Resize agents list' }, ref) => {
    const [splitHeight, setSplitHeight] = useState<number>(loadInitialAgentsSplitHeight);
    const [isDragging, setIsDragging] = useState(false);
    const heightRef = useRef(splitHeight);
    heightRef.current = splitHeight;
    const dragCleanupRef = useRef<(() => void) | null>(null);

    useEffect(() => {
      return () => {
        dragCleanupRef.current?.();
      };
    }, []);

    const commitHeight = (nextHeight: number) => {
      const clamped = clampAgentsSplitHeight(nextHeight);
      setSplitHeight(clamped);
      heightRef.current = clamped;
      persistAgentsSplitHeight(clamped);
    };

    const handlePointerDown = (e: React.PointerEvent<HTMLHRElement>) => {
      if (e.button !== 0) return;
      e.preventDefault();
      dragCleanupRef.current?.();

      const startY = e.clientY;
      const startHeight = heightRef.current;
      setIsDragging(true);

      const handlePointerMove = (moveEvent: PointerEvent) => {
        const delta = moveEvent.clientY - startY;
        const next = clampAgentsSplitHeight(startHeight + delta);
        setSplitHeight(next);
        heightRef.current = next;
      };

      const stopDragging = () => {
        window.removeEventListener('pointermove', handlePointerMove);
        window.removeEventListener('pointerup', stopDragging);
        window.removeEventListener('pointercancel', stopDragging);
        dragCleanupRef.current = null;
        setIsDragging(false);
        persistAgentsSplitHeight(heightRef.current);
      };

      dragCleanupRef.current = stopDragging;
      window.addEventListener('pointermove', handlePointerMove);
      window.addEventListener('pointerup', stopDragging);
      window.addEventListener('pointercancel', stopDragging);
    };

    const handleKeyDown = (e: React.KeyboardEvent<HTMLHRElement>) => {
      if (e.key === 'ArrowUp') {
        e.preventDefault();
        commitHeight(heightRef.current - AGENTS_SPLIT_STEP_PX);
      } else if (e.key === 'ArrowDown') {
        e.preventDefault();
        commitHeight(heightRef.current + AGENTS_SPLIT_STEP_PX);
      } else if (e.key === 'Home') {
        e.preventDefault();
        commitHeight(AGENTS_SPLIT_MIN_HEIGHT);
      } else if (e.key === 'End') {
        e.preventDefault();
        commitHeight(AGENTS_SPLIT_MAX_HEIGHT);
      }
    };

    const handleDoubleClick = () => {
      commitHeight(AGENTS_SPLIT_DEFAULT_HEIGHT);
    };

    return (
      <div
        ref={ref}
        className="sidebar-agents-split"
        data-testid="sidebar-agents-split"
      >
        <div
          className="sidebar-agents-split__scroll"
          data-testid="sidebar-agents-split-scroll"
          style={{ maxHeight: `${splitHeight}px` }}
        >
          {children}
        </div>
        <hr
          role="separator"
          className="sidebar-agents-split__grip"
          data-testid="sidebar-agents-split-grip"
          aria-label={label}
          aria-orientation="horizontal"
          aria-valuemin={AGENTS_SPLIT_MIN_HEIGHT}
          aria-valuemax={AGENTS_SPLIT_MAX_HEIGHT}
          aria-valuenow={splitHeight}
          data-dragging={isDragging ? 'true' : undefined}
          tabIndex={0}
          onPointerDown={handlePointerDown}
          onKeyDown={handleKeyDown}
          onDoubleClick={handleDoubleClick}
        />
      </div>
    );
  },
);

SidebarAgentsSplit.displayName = 'SidebarAgentsSplit';
