import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { tokenizeLine, type Token } from './syntax';

export const VIRTUALIZE_LINE_THRESHOLD = 150;
export const DEFAULT_CODE_ROW_HEIGHT_PX = 16;
const DEFAULT_VIEWPORT_HEIGHT_PX = 640;
const OVERSCAN_LINES = 30;
const MAX_RESERVED_LINE_CH = 2000;

export interface VirtualizedCodeViewerProps {
  text: string;
  targetLine?: number | null;
}

interface LineWindow {
  start: number;
  end: number;
}

function computeLineWindow(
  scrollTop: number,
  viewportHeight: number,
  rowHeight: number,
  totalLines: number
): LineWindow {
  if (totalLines <= VIRTUALIZE_LINE_THRESHOLD) {
    return { start: 0, end: totalLines };
  }
  const safeRowHeight = rowHeight > 0 ? rowHeight : DEFAULT_CODE_ROW_HEIGHT_PX;
  const safeViewportHeight =
    viewportHeight > 0 ? viewportHeight : DEFAULT_VIEWPORT_HEIGHT_PX;
  const firstVisible = Math.floor(Math.max(0, scrollTop) / safeRowHeight);
  const visibleCount = Math.ceil(safeViewportHeight / safeRowHeight);
  const start = Math.max(0, firstVisible - OVERSCAN_LINES);
  const end = Math.min(totalLines, firstVisible + visibleCount + OVERSCAN_LINES);
  return { start, end };
}

const VirtualizedCodeViewerInner: React.FC<VirtualizedCodeViewerProps> = ({
  text,
  targetLine = null,
}) => {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const activeLineRef = useRef<HTMLDivElement | null>(null);
  const rowHeightRef = useRef<number>(DEFAULT_CODE_ROW_HEIGHT_PX);
  const viewportHeightRef = useRef<number>(DEFAULT_VIEWPORT_HEIGHT_PX);
  const scrollTopRef = useRef<number>(0);

  const lines = useMemo(() => text.split(/\r?\n/), [text]);
  const totalLines = lines.length;
  const isVirtualized = totalLines > VIRTUALIZE_LINE_THRESHOLD;

  const maxLineChars = useMemo(() => {
    let max = 0;
    for (let i = 0; i < lines.length; i += 1) {
      const len = lines[i].length;
      if (len > max) max = len;
    }
    return Math.min(MAX_RESERVED_LINE_CH, Math.max(40, max));
  }, [lines]);

  // Lazily cache syntax tokens per line index, scoped to the current text buffer.
  const tokenCache = useMemo(() => new Map<number, Token[]>(), [text]);
  const getLineTokens = useCallback(
    (lineIndex: number): Token[] => {
      const cached = tokenCache.get(lineIndex);
      if (cached) return cached;
      const tokens = tokenizeLine(lines[lineIndex] ?? '');
      tokenCache.set(lineIndex, tokens);
      return tokens;
    },
    [lines, tokenCache]
  );

  const [windowRange, setWindowRange] = useState<LineWindow>(() =>
    computeLineWindow(0, DEFAULT_VIEWPORT_HEIGHT_PX, DEFAULT_CODE_ROW_HEIGHT_PX, totalLines)
  );

  const syncWindow = useCallback(
    (nextScrollTop: number, nextViewportHeight: number, nextTotalLines: number) => {
      scrollTopRef.current = nextScrollTop;
      viewportHeightRef.current = nextViewportHeight;
      const next = computeLineWindow(
        nextScrollTop,
        nextViewportHeight,
        rowHeightRef.current,
        nextTotalLines
      );
      setWindowRange((prev) =>
        prev.start === next.start && prev.end === next.end ? prev : next
      );
    },
    []
  );

  // Recompute bounds when switching files or line count changes.
  useLayoutEffect(() => {
    const scrollEl = scrollRef.current;
    if (scrollEl && typeof window !== 'undefined' && typeof window.getComputedStyle === 'function') {
      const rawRowHeight = parseFloat(
        window.getComputedStyle(scrollEl).getPropertyValue('--files-code-row-height')
      );
      if (Number.isFinite(rawRowHeight) && rawRowHeight >= 10 && rawRowHeight <= 48) {
        rowHeightRef.current = rawRowHeight;
      }
    }
    const measuredHeight =
      scrollEl && scrollEl.clientHeight > 0 ? scrollEl.clientHeight : DEFAULT_VIEWPORT_HEIGHT_PX;
    const currentScrollTop = scrollEl ? scrollEl.scrollTop : 0;
    syncWindow(currentScrollTop, measuredHeight, totalLines);
  }, [text, totalLines, syncWindow]);

  // Track vertical viewport height changes only — horizontal dock resizes trigger zero React updates.
  useEffect(() => {
    if (!isVirtualized) return;
    const scrollEl = scrollRef.current;
    if (!scrollEl || typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver((entries) => {
      const entry = entries[0];
      if (!entry) return;
      const nextHeight = Math.round(entry.contentRect.height);
      if (nextHeight <= 0 || Math.abs(nextHeight - viewportHeightRef.current) < 4) {
        return;
      }
      syncWindow(scrollEl.scrollTop, nextHeight, totalLines);
    });
    observer.observe(scrollEl);
    return () => observer.disconnect();
  }, [isVirtualized, totalLines, syncWindow]);

  // Jump cleanly to targetLine when requested (both virtualized and direct modes).
  useLayoutEffect(() => {
    if (!targetLine || targetLine <= 0 || targetLine > totalLines) return;
    const scrollEl = scrollRef.current;
    if (!isVirtualized) {
      activeLineRef.current?.scrollIntoView?.({ block: 'center', behavior: 'smooth' });
      return;
    }
    const vh =
      scrollEl && scrollEl.clientHeight > 0 ? scrollEl.clientHeight : viewportHeightRef.current;
    const targetScrollTop = Math.max(
      0,
      Math.round((targetLine - 1) * rowHeightRef.current - vh / 2)
    );
    if (scrollEl) {
      scrollEl.scrollTop = targetScrollTop;
    }
    syncWindow(targetScrollTop, vh, totalLines);
  }, [targetLine, totalLines, isVirtualized, syncWindow]);

  const handleScroll = useCallback(
    (event: React.UIEvent<HTMLDivElement>) => {
      if (!isVirtualized) return;
      const el = event.currentTarget;
      const vh = el.clientHeight > 0 ? el.clientHeight : viewportHeightRef.current;
      syncWindow(el.scrollTop, vh, totalLines);
    },
    [isVirtualized, totalLines, syncWindow]
  );

  const clampedStart = isVirtualized ? Math.max(0, Math.min(windowRange.start, totalLines)) : 0;
  const clampedEnd = isVirtualized
    ? Math.max(clampedStart, Math.min(windowRange.end, totalLines))
    : totalLines;

  const visibleIndices = useMemo(() => {
    const out: number[] = [];
    for (let i = clampedStart; i < clampedEnd; i += 1) {
      out.push(i);
    }
    return out;
  }, [clampedStart, clampedEnd]);

  const rowHeight = rowHeightRef.current;
  const totalHeightPx = totalLines * rowHeight + 16;
  const offsetYPx = clampedStart * rowHeight;
  const gutterDigits = Math.max(3, String(totalLines).length);

  const codeContainerStyle = useMemo(
    () =>
      ({
        ...(isVirtualized ? { '--files-code-total-height': `${totalHeightPx}px` } : {}),
        '--files-code-offset-y': `${offsetYPx}px`,
        '--files-gutter-ch': `${gutterDigits + 2}ch`,
        '--files-code-min-ch': `${maxLineChars + 2}ch`,
      }) as React.CSSProperties,
    [isVirtualized, totalHeightPx, offsetYPx, gutterDigits, maxLineChars]
  );

  return (
    <div
      ref={scrollRef}
      className="files-code-scroll"
      onScroll={isVirtualized ? handleScroll : undefined}
    >
      <div
        className={`files-code${isVirtualized ? ' files-code--virtualized' : ''}`}
        style={codeContainerStyle}
      >
        <div aria-hidden="true" className="files-gutter">
          <div className="files-gutter-window">
            {visibleIndices.map((idx) => (
              <span
                key={idx}
                className={`files-gutter-line${
                  targetLine === idx + 1 ? ' files-gutter-line--active' : ''
                }`}
              >
                {idx + 1}
              </span>
            ))}
          </div>
        </div>
        <pre className="files-code-text">
          <div className="files-code-window">
            {visibleIndices.map((lIdx) => {
              const lineNum = lIdx + 1;
              const isTarget = targetLine === lineNum;
              const tokens = getLineTokens(lIdx);
              return (
                <div
                  key={lIdx}
                  ref={isTarget ? activeLineRef : undefined}
                  className={`files-code-line${isTarget ? ' files-code-line--active' : ''}`}
                >
                  {tokens.map((tok, tIdx) => (
                    <span key={tIdx} className={tok.className}>
                      {tok.text}
                    </span>
                  ))}
                </div>
              );
            })}
          </div>
        </pre>
      </div>
    </div>
  );
};

export const VirtualizedCodeViewer = React.memo(VirtualizedCodeViewerInner);
