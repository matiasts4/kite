import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Lock, Maximize, Unlock, ZoomIn, ZoomOut } from 'lucide-react';
import { useMessages } from '../../lib/i18n';
import { surfacesMessages } from '../../lib/i18n/messages/surfaces';
import type { Point, Rect } from '../../lib/surfaces/layoutEngine';
import { computeSurfaceDiff, HistoryStack } from '../../lib/surfaces/surfaceDiff';
import { submitSurfaceEvent } from '../../lib/surfaces/surfaceIpc';
import type {
  SurfaceColor,
  SurfaceKind,
  SurfaceSnapshot,
  SurfaceSpecByKind,
} from '../../lib/surfaces/types';
import type { SurfaceSendState } from './SurfaceCardFrame';
import { resolveTintCssVar } from './surfaceIconMap';
import './surfaces-canvas.css';

export interface InteractiveSurfaceProps<K extends SurfaceKind> {
  snapshot: SurfaceSnapshot<K>;
  workspaceId?: string | null;
  workspacePath?: string | null;
  pinned?: boolean;
  expanded?: boolean;
  presentation?: 'inline' | 'expanded' | 'pinned';
  onTogglePin?: () => void;
  onToggleExpand?: () => void;
  onSnapshotUpdated?: (next: SurfaceSnapshot<K>) => void;
}

export interface CanvasTransform {
  x: number;
  y: number;
  scale: number;
}

export interface ViewportSize {
  width: number;
  height: number;
}

export interface MinimapItem {
  id: string;
  rect: Rect;
  color?: SurfaceColor;
}

export const MIN_CANVAS_SCALE = 0.25;
export const MAX_CANVAS_SCALE = 2.5;
export const DEFAULT_READABLE_MIN_SCALE = 0.85;
export const PINNED_READABLE_MIN_SCALE = 0.58;

export interface CanvasViewportOptions {
  minReadableScale?: number;
  anchor?: 'left-top' | 'top-center' | 'center';
  presentation?: 'inline' | 'expanded' | 'pinned';
}

export function clampScale(scale: number): number {
  return Math.max(MIN_CANVAS_SCALE, Math.min(MAX_CANVAS_SCALE, Math.round(scale * 100) / 100));
}

export function snapGrid(value: number, step: number = 20): number {
  return Math.round(value / step) * step;
}

/** Builds an open chevron SVG path anchored at `tip` pointing along normalized `dir`. */
export function openChevronPath(tip: Point, dir: Point, size: number = 7): string {
  const len = Math.hypot(dir.x, dir.y) || 1;
  const ux = dir.x / len;
  const uy = dir.y / len;
  const px = -uy;
  const py = ux;
  const bx = tip.x - ux * size;
  const by = tip.y - uy * size;
  const wing = size * 0.62;
  const x1 = Math.round((bx + px * wing) * 100) / 100;
  const y1 = Math.round((by + py * wing) * 100) / 100;
  const x2 = Math.round((bx - px * wing) * 100) / 100;
  const y2 = Math.round((by - py * wing) * 100) / 100;
  return `M ${x1} ${y1} L ${Math.round(tip.x * 100) / 100} ${Math.round(tip.y * 100) / 100} L ${x2} ${y2}`;
}

export interface UseSurfaceSessionResult<K extends SurfaceKind> {
  workingSpec: SurfaceSpecByKind[K];
  canUndo: boolean;
  canRedo: boolean;
  pendingCount: number;
  sendState: SurfaceSendState;
  commit: (next: SurfaceSpecByKind[K]) => void;
  undo: () => void;
  redo: () => void;
  discard: () => void;
  send: (note?: string) => Promise<void>;
}

/** Shared immutable Undo/Redo, diffing, discard, and send/retry session hook for canvas surfaces. */
export function useSurfaceSession<K extends SurfaceKind>(
  snapshot: SurfaceSnapshot<K>,
  onSnapshotUpdated?: (next: SurfaceSnapshot<K>) => void
): UseSurfaceSessionResult<K> {
  const [history, setHistory] = useState<HistoryStack<SurfaceSpecByKind[K]>>(() =>
    HistoryStack.create(snapshot.spec)
  );
  const [sendState, setSendState] = useState<SurfaceSendState>({ status: 'idle' });
  const versionKeyRef = useRef(`${snapshot.id}:${snapshot.version}`);

  useEffect(() => {
    const nextKey = `${snapshot.id}:${snapshot.version}`;
    if (versionKeyRef.current !== nextKey) {
      versionKeyRef.current = nextKey;
      setHistory(HistoryStack.create(snapshot.spec));
      setSendState({ status: 'idle' });
    }
  }, [snapshot.id, snapshot.version, snapshot.spec]);

  const workingSpec = history.present;
  const diff = useMemo(
    () => computeSurfaceDiff(snapshot.kind, snapshot.spec, workingSpec),
    [snapshot.kind, snapshot.spec, workingSpec]
  );

  const commit = useCallback((next: SurfaceSpecByKind[K]) => {
    setHistory((prev) => prev.push(next));
    setSendState((prev) => (prev.status === 'idle' ? prev : { status: 'idle' }));
  }, []);

  const undo = useCallback(() => {
    setHistory((prev) => prev.undo());
  }, []);

  const redo = useCallback(() => {
    setHistory((prev) => prev.redo());
  }, []);

  const discard = useCallback(() => {
    setHistory(HistoryStack.create(snapshot.spec));
    setSendState({ status: 'idle' });
  }, [snapshot.spec]);

  const send = useCallback(
    async (note?: string) => {
      if (diff.count === 0) return;
      setSendState({ status: 'sending' });
      try {
        const res = await submitSurfaceEvent(
          {
            threadId: snapshot.threadId,
            id: snapshot.id,
            baseVersion: snapshot.version,
            kind: 'edit',
            spec: workingSpec,
            changes: diff.changes,
            summary: diff.summary,
            ...(note ? { note } : {}),
          },
          snapshot.kind
        );
        if (res.conflict) {
          setSendState({
            status: 'error',
            message: res.conflictMessage || 'Surface updated elsewhere. Retry to send.',
          });
          return;
        }
        setSendState({ status: 'sent' });
        if (onSnapshotUpdated && res.snapshot) {
          onSnapshotUpdated(res.snapshot as SurfaceSnapshot<K>);
        }
      } catch (err) {
        const message = err instanceof Error ? err.message : 'Failed to send edits';
        setSendState({ status: 'error', message });
      }
    },
    [diff, onSnapshotUpdated, snapshot.id, snapshot.kind, snapshot.threadId, snapshot.version, workingSpec]
  );

  return {
    workingSpec,
    canUndo: history.canUndo(),
    canRedo: history.canRedo(),
    pendingCount: diff.count,
    sendState,
    commit,
    undo,
    redo,
    discard,
    send,
  };
}

/** Shared pan/zoom/fit/lock viewport controller for canvas surfaces. */
export function useCanvasViewport(bounds: Rect, options?: CanvasViewportOptions) {
  const viewportRef = useRef<HTMLDivElement | null>(null);
  const [viewportSize, setViewportSize] = useState<ViewportSize>({ width: 680, height: 420 });
  const [hasMeasured, setHasMeasured] = useState(false);
  const [transform, setTransform] = useState<CanvasTransform>({ x: 16, y: 16, scale: 1 });
  const [locked, setLocked] = useState(false);
  const [panning, setPanning] = useState(false);
  const userInteractedRef = useRef(false);

  const minReadableScale =
    options?.minReadableScale ??
    (options?.presentation === 'pinned' ? PINNED_READABLE_MIN_SCALE : DEFAULT_READABLE_MIN_SCALE);
  const anchorMode = options?.anchor ?? 'left-top';

  useEffect(() => {
    const el = viewportRef.current;
    if (!el) return undefined;
    const measure = () => {
      const rect = el.getBoundingClientRect();
      if (rect.width > 0 && rect.height > 0) {
        const w = Math.round(rect.width);
        const h = Math.round(rect.height);
        setViewportSize((prev) =>
          Math.abs(prev.width - w) > 1 || Math.abs(prev.height - h) > 1
            ? { width: w, height: h }
            : prev
        );
        setHasMeasured(true);
      }
    };
    measure();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const frameAtScale = useCallback(
    (targetBounds: Rect, rawScale: number): CanvasTransform => {
      const pad = 28;
      const availW = Math.max(120, viewportSize.width - pad * 2);
      const availH = Math.max(120, viewportSize.height - pad * 2);
      const scale = clampScale(rawScale);
      const scaledW = targetBounds.w * scale;
      const scaledH = targetBounds.h * scale;
      const x =
        scaledW <= availW || anchorMode === 'center' || anchorMode === 'top-center'
          ? Math.round((viewportSize.width - scaledW) / 2 - targetBounds.x * scale)
          : Math.round(pad - targetBounds.x * scale);
      const y =
        scaledH <= availH || anchorMode === 'center'
          ? Math.round((viewportSize.height - scaledH) / 2 - targetBounds.y * scale)
          : Math.round(pad - targetBounds.y * scale);
      return { x, y, scale };
    },
    [anchorMode, viewportSize.height, viewportSize.width]
  );

  /** Readable initial framing: centers small graphs and anchors large graphs at a readable scale instead of shrinking them to tiny thumbnails. */
  const fitReadableView = useCallback(
    (targetBounds: Rect = bounds) => {
      userInteractedRef.current = false;
      const pad = 28;
      const availW = Math.max(120, viewportSize.width - pad * 2);
      const availH = Math.max(120, viewportSize.height - pad * 2);
      const overviewScale = Math.min(
        1.08,
        availW / Math.max(1, targetBounds.w),
        availH / Math.max(1, targetBounds.h)
      );

      if (overviewScale >= minReadableScale) {
        const scale = clampScale(overviewScale);
        const x = Math.round((viewportSize.width - targetBounds.w * scale) / 2 - targetBounds.x * scale);
        const y = Math.round((viewportSize.height - targetBounds.h * scale) / 2 - targetBounds.y * scale);
        setTransform({ x, y, scale });
        return;
      }

      setTransform(frameAtScale(targetBounds, minReadableScale));
    },
    [bounds, frameAtScale, minReadableScale, viewportSize.height, viewportSize.width]
  );

  /** Full-canvas overview framing (triggered explicitly via the Fit button). */
  const fitToBounds = useCallback(
    (targetBounds: Rect = bounds) => {
      userInteractedRef.current = true;
      const pad = 28;
      const availW = Math.max(120, viewportSize.width - pad * 2);
      const availH = Math.max(120, viewportSize.height - pad * 2);
      const scale = clampScale(
        Math.min(1.12, availW / Math.max(1, targetBounds.w), availH / Math.max(1, targetBounds.h))
      );
      const x = Math.round((viewportSize.width - targetBounds.w * scale) / 2 - targetBounds.x * scale);
      const y = Math.round((viewportSize.height - targetBounds.h * scale) / 2 - targetBounds.y * scale);
      setTransform({ x, y, scale });
    },
    [bounds, viewportSize.height, viewportSize.width]
  );

  const resetZoom = useCallback(() => {
    userInteractedRef.current = true;
    setTransform(frameAtScale(bounds, 1));
  }, [bounds, frameAtScale]);

  useEffect(() => {
    if (hasMeasured && !userInteractedRef.current && bounds.w > 0 && bounds.h > 0) {
      fitReadableView(bounds);
    }
  }, [bounds, fitReadableView, hasMeasured]);

  const zoomBy = useCallback(
    (factor: number, anchor?: Point) => {
      userInteractedRef.current = true;
      setTransform((prev) => {
        const nextScale = clampScale(prev.scale * factor);
        if (nextScale === prev.scale) return prev;
        const cx = anchor ? anchor.x : viewportSize.width / 2;
        const cy = anchor ? anchor.y : viewportSize.height / 2;
        const wx = (cx - prev.x) / prev.scale;
        const wy = (cy - prev.y) / prev.scale;
        return {
          scale: nextScale,
          x: Math.round(cx - wx * nextScale),
          y: Math.round(cy - wy * nextScale),
        };
      });
    },
    [viewportSize.height, viewportSize.width]
  );

  const panToWorldPoint = useCallback(
    (wx: number, wy: number) => {
      userInteractedRef.current = true;
      setTransform((prev) => ({
        ...prev,
        x: Math.round(viewportSize.width / 2 - wx * prev.scale),
        y: Math.round(viewportSize.height / 2 - wy * prev.scale),
      }));
    },
    [viewportSize.height, viewportSize.width]
  );

  const handleWheel = useCallback(
    (ev: React.WheelEvent<HTMLDivElement>) => {
      ev.preventDefault();
      userInteractedRef.current = true;
      if (ev.ctrlKey || ev.metaKey) {
        const rect = viewportRef.current?.getBoundingClientRect();
        const anchor = rect ? { x: ev.clientX - rect.left, y: ev.clientY - rect.top } : undefined;
        zoomBy(ev.deltaY < 0 ? 1.12 : 1 / 1.12, anchor);
      } else {
        setTransform((prev) => ({
          ...prev,
          x: Math.round(prev.x - ev.deltaX),
          y: Math.round(prev.y - ev.deltaY),
        }));
      }
    },
    [zoomBy]
  );

  const startBackgroundPan = useCallback((ev: React.MouseEvent) => {
    userInteractedRef.current = true;
    const startX = ev.clientX;
    const startY = ev.clientY;
    let initX = 0;
    let initY = 0;
    setTransform((prev) => {
      initX = prev.x;
      initY = prev.y;
      return prev;
    });
    setPanning(true);

    const onMove = (moveEv: MouseEvent) => {
      setTransform((prev) => ({
        ...prev,
        x: Math.round(initX + (moveEv.clientX - startX)),
        y: Math.round(initY + (moveEv.clientY - startY)),
      }));
    };
    const onUp = () => {
      setPanning(false);
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  }, []);

  return {
    viewportRef,
    viewportSize,
    transform,
    setTransform,
    locked,
    setLocked,
    panning,
    fitReadableView,
    fitToBounds,
    resetZoom,
    zoomBy,
    panToWorldPoint,
    handleWheel,
    startBackgroundPan,
  };
}

export interface CanvasControlsBarProps {
  scale: number;
  locked: boolean;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onResetZoom?: () => void;
  onFit: () => void;
  onToggleLock: () => void;
}

export const CanvasControlsBar: React.FC<CanvasControlsBarProps> = ({
  scale,
  locked,
  onZoomIn,
  onZoomOut,
  onResetZoom,
  onFit,
  onToggleLock,
}) => {
  const { t } = useMessages(surfacesMessages);
  return (
    <div className="ksc-controls" data-testid="canvas-controls">
      <button
        type="button"
        className="ks-icon-btn"
        title={t('zoomOut')}
        aria-label={t('zoomOut')}
        data-testid="canvas-zoom-out"
        onClick={onZoomOut}
      >
        <ZoomOut size={13} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="ksc-controls__zoom"
        title={t('resetZoom')}
        aria-label={t('resetZoom')}
        data-testid="canvas-zoom-label"
        onClick={onResetZoom ?? onFit}
      >
        {Math.round(scale * 100)}%
      </button>
      <button
        type="button"
        className="ks-icon-btn"
        title={t('zoomIn')}
        aria-label={t('zoomIn')}
        data-testid="canvas-zoom-in"
        onClick={onZoomIn}
      >
        <ZoomIn size={13} aria-hidden="true" />
      </button>
      <button
        type="button"
        className="ks-icon-btn"
        title={t('fitView')}
        aria-label={t('fitView')}
        data-testid="canvas-fit"
        onClick={onFit}
      >
        <Maximize size={13} aria-hidden="true" />
      </button>
      <button
        type="button"
        className={`ks-icon-btn${locked ? ' ks-icon-btn--active' : ''}`}
        title={locked ? t('unlockCanvas') : t('lockCanvas')}
        aria-label={locked ? t('unlockCanvas') : t('lockCanvas')}
        data-testid="canvas-lock"
        onClick={onToggleLock}
      >
        {locked ? <Lock size={13} aria-hidden="true" /> : <Unlock size={13} aria-hidden="true" />}
      </button>
    </div>
  );
};

export interface CanvasMinimapProps {
  bounds: Rect;
  items: MinimapItem[];
  transform: CanvasTransform;
  viewportSize: ViewportSize;
  onPanTo: (worldX: number, worldY: number) => void;
}

export const CanvasMinimap: React.FC<CanvasMinimapProps> = ({
  bounds,
  items,
  transform,
  viewportSize,
  onPanTo,
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);

  const safeW = Math.max(1, bounds.w);
  const safeH = Math.max(1, bounds.h);

  const viewRect = useMemo(() => {
    const vx = -transform.x / transform.scale;
    const vy = -transform.y / transform.scale;
    const vw = viewportSize.width / transform.scale;
    const vh = viewportSize.height / transform.scale;
    return { x: vx, y: vy, w: vw, h: vh };
  }, [transform.scale, transform.x, transform.y, viewportSize.height, viewportSize.width]);

  const mapClientToWorld = useCallback(
    (clientX: number, clientY: number) => {
      const el = containerRef.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return;
      const nx = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
      const ny = Math.max(0, Math.min(1, (clientY - rect.top) / rect.height));
      onPanTo(bounds.x + nx * safeW, bounds.y + ny * safeH);
    },
    [bounds.x, bounds.y, onPanTo, safeH, safeW]
  );

  const handleMouseDown = (ev: React.MouseEvent<HTMLDivElement>) => {
    ev.stopPropagation();
    draggingRef.current = true;
    mapClientToWorld(ev.clientX, ev.clientY);

    const onMove = (moveEv: MouseEvent) => {
      if (!draggingRef.current) return;
      mapClientToWorld(moveEv.clientX, moveEv.clientY);
    };
    const onUp = () => {
      draggingRef.current = false;
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
    };
    window.addEventListener('mousemove', onMove);
    window.addEventListener('mouseup', onUp);
  };

  return (
    <div
      ref={containerRef}
      className="ksc-minimap"
      data-testid="canvas-minimap"
      role="presentation"
      onMouseDown={handleMouseDown}
    >
      <svg
        className="ksc-minimap__svg"
        viewBox={`${bounds.x} ${bounds.y} ${safeW} ${safeH}`}
        preserveAspectRatio="xMidYMid meet"
      >
        {items.map((item) => (
          <rect
            key={item.id}
            x={item.rect.x}
            y={item.rect.y}
            width={Math.max(4, item.rect.w)}
            height={Math.max(4, item.rect.h)}
            rx={4}
            fill={resolveTintCssVar(item.color, 'blue')}
            fillOpacity={0.72}
          />
        ))}
        <rect
          className="ksc-minimap__viewport"
          x={Math.max(bounds.x, Math.min(bounds.x + safeW - 12, viewRect.x))}
          y={Math.max(bounds.y, Math.min(bounds.y + safeH - 12, viewRect.y))}
          width={Math.max(12, Math.min(safeW, viewRect.w))}
          height={Math.max(12, Math.min(safeH, viewRect.h))}
          rx={4}
        />
      </svg>
    </div>
  );
};
