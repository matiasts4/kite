import { useCallback, useEffect, useRef, type PointerEvent as ReactPointerEvent } from 'react';

export interface UseFilesSplitterResizeOptions {
  treeWidth: number;
  setTreeWidth: (nextWidth: number) => void;
  minWidth?: number;
  maxWidth?: number;
}

export function useFilesSplitterResize({
  treeWidth,
  setTreeWidth,
  minWidth = 150,
  maxWidth = 460,
}: UseFilesSplitterResizeOptions) {
  const isResizingRef = useRef<boolean>(false);
  const treePanelRef = useRef<HTMLElement | null>(null);
  const workspaceContainerRef = useRef<HTMLDivElement | null>(null);
  const treeWidthRef = useRef<number>(treeWidth);
  if (!isResizingRef.current) {
    treeWidthRef.current = treeWidth;
  }
  const activeCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => () => activeCleanupRef.current?.(), []);

  const handleSplitterPointerDown = useCallback(
    (e: ReactPointerEvent) => {
      if (e.button !== 0) return;
      e.preventDefault();
      activeCleanupRef.current?.();
      isResizingRef.current = true;
      const startX = e.clientX;
      const startWidth = treeWidthRef.current;
      let rafId: number | null = null;
      let finished = false;

      const applyDomTreeWidth = (px: number) => {
        if (treePanelRef.current) {
          treePanelRef.current.style.width = `${px}px`;
        }
      };

      workspaceContainerRef.current?.classList.add('files-workspace--resizing');

      const handlePointerMove = (moveEvt: PointerEvent) => {
        if (!isResizingRef.current) return;
        const next = Math.max(
          minWidth,
          Math.min(maxWidth, Math.round(startWidth + (moveEvt.clientX - startX)))
        );
        if (next === treeWidthRef.current) return;
        treeWidthRef.current = next;
        if (typeof requestAnimationFrame === 'function') {
          if (rafId === null) {
            rafId = requestAnimationFrame(() => {
              rafId = null;
              applyDomTreeWidth(treeWidthRef.current);
            });
          }
        } else {
          applyDomTreeWidth(next);
        }
      };

      const handlePointerUp = () => {
        if (finished) return;
        finished = true;
        if (activeCleanupRef.current === handlePointerUp) {
          activeCleanupRef.current = null;
        }
        if (rafId !== null && typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(rafId);
        }
        applyDomTreeWidth(treeWidthRef.current);
        workspaceContainerRef.current?.classList.remove('files-workspace--resizing');
        isResizingRef.current = false;
        setTreeWidth(treeWidthRef.current);
        window.removeEventListener('pointermove', handlePointerMove);
        window.removeEventListener('pointerup', handlePointerUp);
        window.removeEventListener('pointercancel', handlePointerUp);
        window.removeEventListener('blur', handlePointerUp);
      };

      activeCleanupRef.current = handlePointerUp;
      window.addEventListener('pointermove', handlePointerMove);
      window.addEventListener('pointerup', handlePointerUp);
      window.addEventListener('pointercancel', handlePointerUp);
      window.addEventListener('blur', handlePointerUp);
    },
    [minWidth, maxWidth, setTreeWidth]
  );

  return {
    treePanelRef,
    workspaceContainerRef,
    handleSplitterPointerDown,
  };
}
