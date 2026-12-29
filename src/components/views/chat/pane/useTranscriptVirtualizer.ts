import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react';
import type { groupTranscriptRows } from '../ChatItemRow';

export const VIRTUALIZE_ROW_THRESHOLD = 40;
export const VIRTUALIZE_OVERSCAN_PX = 1200;
const VIRTUALIZE_RETAIN_BUFFER_PX = 450;
const MAX_CACHED_THREADS = 8;

type GroupedRow = ReturnType<typeof groupTranscriptRows>[number];

const measuredHeightsByThread = new Map<string, Map<string, number>>();

function getThreadHeightCache(threadId: string): Map<string, number> {
  const key = threadId || '__default__';
  let cache = measuredHeightsByThread.get(key);
  if (cache) {
    measuredHeightsByThread.delete(key);
    measuredHeightsByThread.set(key, cache);
    return cache;
  }
  if (measuredHeightsByThread.size >= MAX_CACHED_THREADS) {
    const oldest = measuredHeightsByThread.keys().next().value;
    if (oldest !== undefined) {
      measuredHeightsByThread.delete(oldest);
    }
  }
  cache = new Map<string, number>();
  measuredHeightsByThread.set(key, cache);
  return cache;
}

export function resetTranscriptVirtualizerCacheForTest(): void {
  measuredHeightsByThread.clear();
}

export function getTranscriptRowKey(row: GroupedRow): string {
  if (row.kind === 'work' || row.kind === 'subagentGroup') return row.id;
  return row.taskLifecycleId ? `task:${row.taskLifecycleId}` : row.item.id;
}

export function estimateTranscriptRowHeight(row: GroupedRow): number {
  if (row.kind === 'work') {
    return 44;
  }
  if (row.kind === 'subagentGroup') {
    return Math.min(320, 64 + row.items.length * 40);
  }
  const item = row.item;
  const textLen = item.text?.length ?? 0;
  if (item.kind === 'user') {
    return 76 + Math.min(240, Math.floor(textLen / 80) * 20);
  }
  if (item.kind === 'assistant') {
    return 96 + Math.min(720, Math.floor(textLen / 110) * 22);
  }
  if (item.kind === 'reasoning') {
    return 40;
  }
  return 72;
}

function lowerBoundBottom(tops: number[], heights: number[], targetY: number): number {
  let lo = 0;
  let hi = tops.length - 1;
  let ans = tops.length;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (tops[mid]! + heights[mid]! >= targetY) {
      ans = mid;
      hi = mid - 1;
    } else {
      lo = mid + 1;
    }
  }
  return Math.min(ans, Math.max(0, tops.length - 1));
}

function upperBoundTop(tops: number[], targetY: number): number {
  let lo = 0;
  let hi = tops.length - 1;
  let ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    if (tops[mid]! <= targetY) {
      ans = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return ans;
}

interface LayoutSnapshot {
  keys: string[];
  heights: number[];
  tops: number[];
  totalHeight: number;
  keyToIndex: Map<string, number>;
  itemToRowIndex: Map<string, number>;
  turnOffsets: Map<string, number>;
}

interface WindowRangeState {
  active: boolean;
  startIndex: number;
  endIndex: number;
}

function computeRangeForViewport(
  layout: LayoutSnapshot,
  scrollTop: number,
  clientHeight: number,
  overscanPx: number,
  running: boolean,
): { startIndex: number; endIndex: number; firstVisibleIndex: number } {
  const count = layout.keys.length;
  if (count === 0) {
    return { startIndex: 0, endIndex: 0, firstVisibleIndex: 0 };
  }
  const viewTop = Math.max(0, scrollTop);
  const viewBottom = viewTop + clientHeight;
  const firstVisibleIndex = lowerBoundBottom(layout.tops, layout.heights, viewTop);
  const startIndex = lowerBoundBottom(
    layout.tops,
    layout.heights,
    Math.max(0, viewTop - overscanPx),
  );
  let endIndex = upperBoundTop(layout.tops, viewBottom + overscanPx);
  if (running && viewBottom >= layout.totalHeight - overscanPx * 1.5) {
    endIndex = count - 1;
  }
  return { startIndex, endIndex, firstVisibleIndex };
}

export interface UseTranscriptVirtualizerOptions {
  threadId: string;
  rows: readonly GroupedRow[];
  transcriptRef: RefObject<HTMLDivElement | null>;
  running?: boolean;
  pinnedItemId?: string | null;
  threshold?: number;
  overscanPx?: number;
}

export interface TranscriptVirtualizerResult {
  virtualized: boolean;
  startIndex: number;
  endIndex: number;
  topSpacerPx: number;
  bottomSpacerPx: number;
  totalHeightPx: number;
  /** Stable per-rowKey ResizeObserver ref callback for mounted virtualized rows. */
  measureRowRef: (rowKey: string) => (node: HTMLDivElement | null) => void;
  /** Exact/estimated vertical offsets for every user turn in `rows` (only set when virtualized). */
  virtualTurnOffsets: ReadonlyMap<string, number> | null;
  /** Scrolls the container directly to the estimated/measured offset of an item id and pins it. */
  scrollToItemId: (itemId: string, align?: 'start' | 'center') => boolean;
}

export function useTranscriptVirtualizer({
  threadId,
  rows,
  transcriptRef,
  running = false,
  pinnedItemId = null,
  threshold = VIRTUALIZE_ROW_THRESHOLD,
  overscanPx = VIRTUALIZE_OVERSCAN_PX,
}: UseTranscriptVirtualizerOptions): TranscriptVirtualizerResult {
  const heightCache = useMemo(() => getThreadHeightCache(threadId), [threadId]);
  const [measureVersion, setMeasureVersion] = useState(0);
  // Store ONLY the discrete mounted window range (never raw scrollTop) so scrolling inside the
  // overscan buffer triggers ZERO React re-renders and ZERO layout recalculations.
  const [windowRange, setWindowRange] = useState<WindowRangeState>({
    active: false,
    startIndex: 0,
    endIndex: 0,
  });
  const [forcedPinnedKey, setForcedPinnedKey] = useState<string | null>(null);
  const forcedPinnedKeyRef = useRef<string | null>(null);
  forcedPinnedKeyRef.current = forcedPinnedKey;
  const [selectionPinnedKey, setSelectionPinnedKey] = useState<string | null>(null);

  const viewportRef = useRef<{ scrollTop: number; clientHeight: number }>({
    scrollTop: 0,
    clientHeight: 0,
  });
  const windowRangeRef = useRef<WindowRangeState>(windowRange);
  windowRangeRef.current = windowRange;
  const runningRef = useRef(running);
  runningRef.current = running;
  const overscanRef = useRef(overscanPx);
  overscanRef.current = overscanPx;

  const rowNodesRef = useRef<Map<string, HTMLDivElement>>(new Map());
  const refCallbacksRef = useRef<Map<string, (node: HTMLDivElement | null) => void>>(new Map());
  const nodeToKeyRef = useRef<WeakMap<Element, string>>(new WeakMap());
  const rowIndexByKeyRef = useRef<Map<string, number>>(new Map());
  const firstVisibleIndexRef = useRef(0);
  const measureRafRef = useRef<number | null>(null);
  const scrollRafRef = useRef<number | null>(null);
  const pinnedClearTimerRef = useRef<number | null>(null);
  const prevRowsMetaRef = useRef<{ threadId: string; count: number; firstKey: string | null }>({
    threadId,
    count: rows.length,
    firstKey: rows.length > 0 ? getTranscriptRowKey(rows[0]!) : null,
  });

  // Compute row keys, heights, prefix-sum offsets, and itemId -> rowIndex map in one O(N) pass.
  const layout = useMemo<LayoutSnapshot>(() => {
    void measureVersion;
    const count = rows.length;
    const keys = new Array<string>(count);
    const heights = new Array<number>(count);
    const tops = new Array<number>(count);
    const keyToIndex = new Map<string, number>();
    const itemToRowIndex = new Map<string, number>();
    const turnOffsets = new Map<string, number>();

    let offset = 0;
    for (let i = 0; i < count; i += 1) {
      const row = rows[i]!;
      const key = getTranscriptRowKey(row);
      const cached = heightCache.get(key);
      const height = cached !== undefined && cached > 0 ? cached : estimateTranscriptRowHeight(row);
      keys[i] = key;
      heights[i] = height;
      tops[i] = offset;
      keyToIndex.set(key, i);

      if (row.kind === 'item') {
        itemToRowIndex.set(row.item.id, i);
        if (row.item.kind === 'user' && !row.item.internalDispatch) {
          turnOffsets.set(row.item.id, offset);
        }
      } else {
        itemToRowIndex.set(row.id, i);
        for (let j = 0; j < row.items.length; j += 1) {
          const sub = row.items[j];
          if (sub) itemToRowIndex.set(sub.id, i);
        }
      }
      offset += height;
    }

    return {
      keys,
      heights,
      tops,
      totalHeight: offset,
      keyToIndex,
      itemToRowIndex,
      turnOffsets,
    };
  }, [rows, heightCache, measureVersion]);

  rowIndexByKeyRef.current = layout.keyToIndex;
  const layoutRef = useRef(layout);
  layoutRef.current = layout;

  const shouldConsiderVirtualizing = rows.length > threshold;

  const syncWindowFromViewport = useCallback(
    (forceRecompute = false) => {
      const scroller = transcriptRef.current;
      const curLayout = layoutRef.current;
      if (!scroller || curLayout.keys.length <= threshold) {
        if (windowRangeRef.current.active) {
          const next = { active: false, startIndex: 0, endIndex: Math.max(0, curLayout.keys.length - 1) };
          windowRangeRef.current = next;
          setWindowRange(next);
        }
        return;
      }

      const clientHeight = scroller.clientHeight;
      const scrollTop = scroller.scrollTop;
      viewportRef.current = { scrollTop, clientHeight };

      if (clientHeight <= 0) {
        if (windowRangeRef.current.active) {
          const next = { active: false, startIndex: 0, endIndex: Math.max(0, curLayout.keys.length - 1) };
          windowRangeRef.current = next;
          setWindowRange(next);
        }
        return;
      }

      const prev = windowRangeRef.current;
      const viewTop = Math.max(0, scrollTop);
      const viewBottom = viewTop + clientHeight;
      firstVisibleIndexRef.current = lowerBoundBottom(curLayout.tops, curLayout.heights, viewTop);

      // Hysteresis check: if the currently mounted window already covers the viewport plus a
      // comfortable safety margin on both ends, skip React setState completely (0 re-renders!).
      if (!forceRecompute && prev.active && prev.endIndex < curLayout.keys.length) {
        const mountedTop = curLayout.tops[prev.startIndex] ?? 0;
        const mountedBottom =
          (curLayout.tops[prev.endIndex] ?? 0) + (curLayout.heights[prev.endIndex] ?? 0);
        const topSafe = prev.startIndex === 0 || mountedTop <= viewTop - VIRTUALIZE_RETAIN_BUFFER_PX;
        const bottomSafe =
          prev.endIndex >= curLayout.keys.length - 1 ||
          mountedBottom >= viewBottom + VIRTUALIZE_RETAIN_BUFFER_PX;
        if (topSafe && bottomSafe) {
          return;
        }
      }

      const computed = computeRangeForViewport(
        curLayout,
        scrollTop,
        clientHeight,
        overscanRef.current,
        runningRef.current,
      );
      firstVisibleIndexRef.current = computed.firstVisibleIndex;
      if (
        prev.active &&
        prev.startIndex === computed.startIndex &&
        prev.endIndex === computed.endIndex
      ) {
        return;
      }
      const next: WindowRangeState = {
        active: true,
        startIndex: computed.startIndex,
        endIndex: computed.endIndex,
      };
      windowRangeRef.current = next;
      setWindowRange(next);
    },
    [transcriptRef, threshold],
  );

  // Reset transient pins and ref callback cache only when switching to a different thread
  const prevResetThreadIdRef = useRef(threadId);
  useEffect(() => {
    if (prevResetThreadIdRef.current === threadId) return;
    prevResetThreadIdRef.current = threadId;
    setForcedPinnedKey(null);
    setSelectionPinnedKey(null);
    refCallbacksRef.current.clear();
    if (pinnedClearTimerRef.current !== null) {
      window.clearTimeout(pinnedClearTimerRef.current);
      pinnedClearTimerRef.current = null;
    }
  }, [threadId]);

  // Prepend anticipation & row-count reconciliation
  useLayoutEffect(() => {
    const prev = prevRowsMetaRef.current;
    const firstKey = rows.length > 0 ? layout.keys[0]! : null;
    const scroller = transcriptRef.current;

    if (
      scroller &&
      shouldConsiderVirtualizing &&
      prev.threadId === threadId &&
      prev.firstKey !== null &&
      firstKey !== prev.firstKey &&
      rows.length > prev.count
    ) {
      const shiftedIdx = layout.keyToIndex.get(prev.firstKey);
      if (shiftedIdx !== undefined && shiftedIdx > 0 && scroller.clientHeight > 0) {
        const projectedTop = scroller.scrollTop + (layout.tops[shiftedIdx] ?? 0);
        const computed = computeRangeForViewport(
          layout,
          projectedTop,
          scroller.clientHeight,
          overscanRef.current,
          runningRef.current,
        );
        const next: WindowRangeState = {
          active: true,
          startIndex: computed.startIndex,
          endIndex: computed.endIndex,
        };
        windowRangeRef.current = next;
        setWindowRange(next);
        prevRowsMetaRef.current = { threadId, count: rows.length, firstKey };
        return;
      }
    }

    prevRowsMetaRef.current = { threadId, count: rows.length, firstKey };
    syncWindowFromViewport(true);
  }, [threadId, rows.length, layout, shouldConsiderVirtualizing, syncWindowFromViewport, transcriptRef]);

  // Observe passive scroll + scroller resize when above threshold.
  useLayoutEffect(() => {
    const scroller = transcriptRef.current;
    if (!scroller || !shouldConsiderVirtualizing) return;

    syncWindowFromViewport(true);

    const onScroll = () => {
      if (forcedPinnedKeyRef.current !== null) {
        forcedPinnedKeyRef.current = null;
        setForcedPinnedKey(null);
      }
      if (typeof requestAnimationFrame !== 'function') {
        syncWindowFromViewport(false);
        return;
      }
      if (scrollRafRef.current !== null) return;
      scrollRafRef.current = requestAnimationFrame(() => {
        scrollRafRef.current = null;
        syncWindowFromViewport(false);
      });
    };

    scroller.addEventListener('scroll', onScroll, { passive: true });
    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        syncWindowFromViewport(false);
      });
      resizeObserver.observe(scroller);
    }

    return () => {
      scroller.removeEventListener('scroll', onScroll);
      resizeObserver?.disconnect();
      if (scrollRafRef.current !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = null;
      }
    };
  }, [transcriptRef, shouldConsiderVirtualizing, threadId, syncWindowFromViewport]);

  // Keep the row containing active text selection mounted during drag-selection.
  useEffect(() => {
    if (!shouldConsiderVirtualizing || typeof document === 'undefined') return;
    const onSelectionChange = () => {
      const scroller = transcriptRef.current;
      const sel = window.getSelection?.();
      if (!scroller || !sel || sel.isCollapsed || sel.rangeCount === 0) {
        setSelectionPinnedKey((prev) => (prev === null ? prev : null));
        return;
      }
      const anchor = sel.anchorNode;
      if (!anchor || !scroller.contains(anchor)) {
        setSelectionPinnedKey((prev) => (prev === null ? prev : null));
        return;
      }
      const anchorEl = anchor instanceof HTMLElement ? anchor : anchor.parentElement;
      const vrow = anchorEl?.closest<HTMLElement>('.chat-transcript__vrow[data-row-key]');
      const key = vrow?.dataset.rowKey ?? null;
      setSelectionPinnedKey((prev) => (prev === key ? prev : key));
    };
    document.addEventListener('selectionchange', onSelectionChange);
    return () => document.removeEventListener('selectionchange', onSelectionChange);
  }, [shouldConsiderVirtualizing, transcriptRef]);

  // Single shared ResizeObserver measuring mounted virtual rows + upward scroll-anchor compensation.
  const rowResizeObserverRef = useRef<ResizeObserver | null>(null);
  useEffect(() => {
    if (!shouldConsiderVirtualizing || typeof ResizeObserver === 'undefined') {
      rowResizeObserverRef.current?.disconnect();
      rowResizeObserverRef.current = null;
      return;
    }

    const observer = new ResizeObserver((entries) => {
      let changed = false;
      let aboveViewportDelta = 0;
      const scroller = transcriptRef.current;
      const isPinnedBottom =
        scroller !== null &&
        scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight <= 48;

      for (let i = 0; i < entries.length; i += 1) {
        const entry = entries[i]!;
        const key = nodeToKeyRef.current.get(entry.target);
        if (!key) continue;
        const borderSize = entry.borderBoxSize?.[0]?.blockSize;
        const measured =
          typeof borderSize === 'number' && borderSize > 0
            ? Math.round(borderSize)
            : Math.round(entry.target.getBoundingClientRect().height);
        if (measured <= 0) continue;
        const prev = heightCache.get(key);
        const idx = rowIndexByKeyRef.current.get(key);
        const baseline =
          prev ?? (idx !== undefined ? layoutRef.current.heights[idx] : undefined) ?? measured;
        if (Math.abs(measured - baseline) >= 2) {
          heightCache.set(key, measured);
          changed = true;
          if (!isPinnedBottom && idx !== undefined && idx < firstVisibleIndexRef.current) {
            aboveViewportDelta += measured - baseline;
          }
        }
      }

      if (aboveViewportDelta !== 0 && scroller) {
        scroller.scrollTop = Math.max(0, scroller.scrollTop + aboveViewportDelta);
      }

      if (changed) {
        if (typeof requestAnimationFrame !== 'function') {
          setMeasureVersion((v) => v + 1);
        } else if (measureRafRef.current === null) {
          measureRafRef.current = requestAnimationFrame(() => {
            measureRafRef.current = null;
            setMeasureVersion((v) => v + 1);
          });
        }
      }
    });

    rowResizeObserverRef.current = observer;
    for (const node of rowNodesRef.current.values()) {
      observer.observe(node);
    }

    return () => {
      observer.disconnect();
      if (rowResizeObserverRef.current === observer) {
        rowResizeObserverRef.current = null;
      }
      if (measureRafRef.current !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(measureRafRef.current);
        measureRafRef.current = null;
      }
    };
  }, [shouldConsiderVirtualizing, heightCache, transcriptRef]);

  // Cached per-rowKey ref callback so React NEVER detaches/reattaches ResizeObserver on re-renders.
  const measureRowRef = useCallback((rowKey: string) => {
    let cb = refCallbacksRef.current.get(rowKey);
    if (!cb) {
      cb = (node: HTMLDivElement | null) => {
        const prevNode = rowNodesRef.current.get(rowKey);
        if (prevNode === node) return;
        if (prevNode) {
          rowResizeObserverRef.current?.unobserve(prevNode);
          rowNodesRef.current.delete(rowKey);
        }
        if (node) {
          nodeToKeyRef.current.set(node, rowKey);
          rowNodesRef.current.set(rowKey, node);
          rowResizeObserverRef.current?.observe(node);
        }
      };
      refCallbacksRef.current.set(rowKey, cb);
    }
    return cb;
  }, []);

  const virtualized = shouldConsiderVirtualizing && windowRange.active;

  let startIndex = 0;
  let endIndex = Math.max(0, rows.length - 1);
  let topSpacerPx = 0;
  let bottomSpacerPx = 0;

  if (virtualized && rows.length > 0) {
    startIndex = Math.max(0, Math.min(windowRange.startIndex, rows.length - 1));
    endIndex = Math.max(startIndex, Math.min(windowRange.endIndex, rows.length - 1));

    const pinIndices: number[] = [];
    if (pinnedItemId) {
      const idx = layout.itemToRowIndex.get(pinnedItemId);
      if (idx !== undefined) pinIndices.push(idx);
    }
    if (forcedPinnedKey) {
      const idx = layout.keyToIndex.get(forcedPinnedKey);
      if (idx !== undefined) pinIndices.push(idx);
    }
    if (selectionPinnedKey) {
      const idx = layout.keyToIndex.get(selectionPinnedKey);
      if (idx !== undefined) pinIndices.push(idx);
    }
    for (let i = 0; i < pinIndices.length; i += 1) {
      const idx = pinIndices[i]!;
      if (idx < startIndex) startIndex = idx;
      if (idx > endIndex) endIndex = idx;
    }

    topSpacerPx = layout.tops[startIndex] ?? 0;
    const endBottom = (layout.tops[endIndex] ?? 0) + (layout.heights[endIndex] ?? 0);
    bottomSpacerPx = Math.max(0, layout.totalHeight - endBottom);
  }

  const scrollToItemId = useCallback(
    (itemId: string, align: 'start' | 'center' = 'start'): boolean => {
      const scroller = transcriptRef.current;
      const curLayout = layoutRef.current;
      const rowIdx = curLayout.itemToRowIndex.get(itemId);
      if (!scroller || rowIdx === undefined) return false;
      const rowTop = curLayout.tops[rowIdx] ?? 0;
      const rowHeight = curLayout.heights[rowIdx] ?? 0;
      const targetScrollTop =
        align === 'center'
          ? Math.max(0, rowTop - Math.max(0, (scroller.clientHeight - rowHeight) / 2))
          : Math.max(0, rowTop - 12);

      const rowKey = curLayout.keys[rowIdx] ?? null;
      if (rowKey) {
        setForcedPinnedKey(rowKey);
        if (pinnedClearTimerRef.current !== null) {
          window.clearTimeout(pinnedClearTimerRef.current);
        }
        pinnedClearTimerRef.current = window.setTimeout(() => {
          pinnedClearTimerRef.current = null;
          setForcedPinnedKey(null);
        }, 1500);
      }

      scroller.scrollTop = targetScrollTop;
      syncWindowFromViewport(true);
      return true;
    },
    [transcriptRef, syncWindowFromViewport],
  );

  useEffect(() => {
    return () => {
      if (pinnedClearTimerRef.current !== null) {
        window.clearTimeout(pinnedClearTimerRef.current);
        pinnedClearTimerRef.current = null;
      }
    };
  }, []);

  return {
    virtualized,
    startIndex,
    endIndex,
    topSpacerPx,
    bottomSpacerPx,
    totalHeightPx: layout.totalHeight,
    measureRowRef,
    virtualTurnOffsets: virtualized ? layout.turnOffsets : null,
    scrollToItemId,
  };
}
