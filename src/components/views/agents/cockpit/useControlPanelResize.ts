import React, { useCallback, useEffect, useRef, useState } from 'react';

export const PANEL_WIDTH_STORAGE_KEY = 'kite:agent-inspector-width';
export const MIN_PANEL_WIDTH = 280;
export const DEFAULT_PANEL_WIDTH = 360;

export function getMaxPanelWidth(viewportWidth: number): number {
  return Math.max(320, Math.min(680, Math.floor(viewportWidth * 0.56)));
}

export function clampPanelWidth(width: number, viewportWidth: number): number {
  return Math.min(getMaxPanelWidth(viewportWidth), Math.max(MIN_PANEL_WIDTH, Math.round(width)));
}

function readStoredPanelWidth(viewportWidth: number): number {
  if (typeof window === 'undefined') return DEFAULT_PANEL_WIDTH;
  try {
    const raw = window.localStorage.getItem(PANEL_WIDTH_STORAGE_KEY);
    if (raw) {
      const parsed = Number(raw);
      if (Number.isFinite(parsed) && parsed > 0) {
        return clampPanelWidth(parsed, viewportWidth);
      }
    }
  } catch (err) {
    console.warn('[AgentControlPanel] Failed to read panel width from localStorage:', err);
  }
  return clampPanelWidth(DEFAULT_PANEL_WIDTH, viewportWidth);
}

function persistPanelWidth(width: number): void {
  if (typeof window === 'undefined') return;
  try {
    window.localStorage.setItem(PANEL_WIDTH_STORAGE_KEY, String(Math.round(width)));
  } catch (err) {
    console.warn('[AgentControlPanel] Failed to persist panel width to localStorage:', err);
  }
}

export function useControlPanelResize() {
  const [viewportWidth, setViewportWidth] = useState<number>(() =>
    typeof window !== 'undefined' ? window.innerWidth : 1366,
  );
  const [panelWidth, setPanelWidth] = useState<number>(() =>
    readStoredPanelWidth(typeof window !== 'undefined' ? window.innerWidth : 1366),
  );
  const [isResizing, setIsResizing] = useState(false);
  const panelWidthRef = useRef(panelWidth);
  panelWidthRef.current = panelWidth;

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const onResize = () => {
      const nextViewport = window.innerWidth;
      setViewportWidth(nextViewport);
      setPanelWidth((prev) => clampPanelWidth(prev, nextViewport));
    };
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);

  const maxWidth = getMaxPanelWidth(viewportWidth);
  const resizeCleanupRef = useRef<(() => void) | null>(null);

  useEffect(() => {
    return () => {
      resizeCleanupRef.current?.();
      resizeCleanupRef.current = null;
    };
  }, []);

  const handleResizePointerDown = useCallback(
    (ev: React.PointerEvent<HTMLDivElement>) => {
      ev.preventDefault();
      resizeCleanupRef.current?.();
      const startX = ev.clientX;
      const startWidth = panelWidthRef.current;
      let latestWidth = startWidth;
      setIsResizing(true);

      const onPointerMove = (moveEv: PointerEvent) => {
        const currentViewport = typeof window !== 'undefined' ? window.innerWidth : viewportWidth;
        latestWidth = clampPanelWidth(startWidth + (startX - moveEv.clientX), currentViewport);
        setPanelWidth(latestWidth);
      };

      const cleanupListeners = () => {
        window.removeEventListener('pointermove', onPointerMove);
        window.removeEventListener('pointerup', finishResize);
        window.removeEventListener('pointercancel', finishResize);
        if (resizeCleanupRef.current === cleanupListeners) {
          resizeCleanupRef.current = null;
        }
      };

      const finishResize = () => {
        setIsResizing(false);
        persistPanelWidth(latestWidth);
        cleanupListeners();
      };

      resizeCleanupRef.current = cleanupListeners;
      window.addEventListener('pointermove', onPointerMove);
      window.addEventListener('pointerup', finishResize);
      window.addEventListener('pointercancel', finishResize);
    },
    [viewportWidth],
  );

  const handleResizeKeyDown = useCallback(
    (ev: React.KeyboardEvent<HTMLDivElement>) => {
      if (ev.key !== 'ArrowLeft' && ev.key !== 'ArrowRight') return;
      ev.preventDefault();
      const delta = ev.key === 'ArrowLeft' ? 24 : -24;
      const nextWidth = clampPanelWidth(panelWidthRef.current + delta, viewportWidth);
      setPanelWidth(nextWidth);
      persistPanelWidth(nextWidth);
    },
    [viewportWidth],
  );

  const handleResizeDoubleClick = useCallback(() => {
    const nextWidth = clampPanelWidth(DEFAULT_PANEL_WIDTH, viewportWidth);
    setPanelWidth(nextWidth);
    persistPanelWidth(nextWidth);
  }, [viewportWidth]);

  return {
    panelWidth,
    maxWidth,
    isResizing,
    handleResizePointerDown,
    handleResizeKeyDown,
    handleResizeDoubleClick,
  };
}
