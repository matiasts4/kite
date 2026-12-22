import React, { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import {
  detectHighlightLanguage,
  highlightCode,
  highlightCodeSync,
  type HighlightAppearance,
  type HighlightToken,
  type SupportedHighlightThemeName,
} from '../../editor-pro/ShikiCodeHighlighter';
import '../files.css';

export const VIRTUALIZE_LINE_THRESHOLD = 150;
export const DEFAULT_CODE_ROW_HEIGHT_PX = 16;
const DEFAULT_VIEWPORT_HEIGHT_PX = 640;
const OVERSCAN_LINES = 48;
const WINDOW_STEP_LINES = 16;
const MAX_RESERVED_LINE_CH = 2000;
const FULL_HIGHLIGHT_MAX_CHARS = 150_000;
const OVERSIZED_HIGHLIGHT_DEBOUNCE_MS = 80;

export interface VirtualizedCodeViewerProps {
  text: string;
  targetLine?: number | null;
  filePath?: string | null;
  lang?: string | null;
  appearance?: HighlightAppearance;
  themeName?: SupportedHighlightThemeName;
}

interface LineWindow {
  start: number;
  end: number;
}

interface AsyncHighlightState {
  code: string;
  lang: string;
  appearance: HighlightAppearance;
  themeName?: SupportedHighlightThemeName;
  lines: HighlightToken[][];
}

function readDocumentAppearance(): HighlightAppearance {
  if (typeof document === 'undefined') return 'dark';
  const raw =
    document.documentElement.dataset?.theme ?? document.documentElement.getAttribute('data-theme');
  return raw === 'light' ? 'light' : 'dark';
}

function useHighlightAppearance(override?: HighlightAppearance): HighlightAppearance {
  const [docAppearance, setDocAppearance] = useState<HighlightAppearance>(() =>
    override ?? readDocumentAppearance()
  );

  useEffect(() => {
    if (override) return;
    if (typeof document === 'undefined') return;
    setDocAppearance(readDocumentAppearance());
    if (typeof MutationObserver === 'undefined') return;
    const observer = new MutationObserver(() => {
      setDocAppearance((prev) => {
        const next = readDocumentAppearance();
        return prev === next ? prev : next;
      });
    });
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-theme'],
    });
    return () => observer.disconnect();
  }, [override]);

  return override ?? docAppearance;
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
  const quantizedFirst = Math.floor(firstVisible / WINDOW_STEP_LINES) * WINDOW_STEP_LINES;
  const visibleCount = Math.ceil(safeViewportHeight / safeRowHeight);
  const start = Math.max(0, quantizedFirst - OVERSCAN_LINES);
  const end = Math.min(totalLines, quantizedFirst + visibleCount + OVERSCAN_LINES + WINDOW_STEP_LINES);
  return { start, end };
}

const tokenStyleCache = new Map<string, React.CSSProperties>();

function getTokenStyle(token: HighlightToken): React.CSSProperties | undefined {
  const fontStyle = token.fontStyle ?? 0;
  const color = token.color ?? '';
  if (!color && fontStyle === 0) {
    return undefined;
  }
  const key = `${color}|${fontStyle}`;
  const cached = tokenStyleCache.get(key);
  if (cached) return cached;
  const isItalic = Boolean(fontStyle & 1);
  const isBold = Boolean(fontStyle & 2);
  const isUnderline = Boolean(fontStyle & 4);
  if (!color && !isItalic && !isBold && !isUnderline) {
    return undefined;
  }
  const style: React.CSSProperties = {
    ...(color ? { color } : {}),
    ...(isItalic ? { fontStyle: 'italic' } : {}),
    ...(isBold ? { fontWeight: 600 } : {}),
    ...(isUnderline ? { textDecoration: 'underline' } : {}),
  };
  if (tokenStyleCache.size < 512) {
    tokenStyleCache.set(key, style);
  }
  return style;
}

interface CodeLineRowProps {
  lineIdx: number;
  tokens: HighlightToken[] | undefined;
  isTarget: boolean;
  activeLineRef?: React.RefObject<HTMLDivElement>;
}

const CodeLineRow = React.memo<CodeLineRowProps>(
  ({ lineIdx, tokens, isTarget, activeLineRef }) => (
    <div
      ref={isTarget ? activeLineRef : undefined}
      className={`files-code-line${isTarget ? ' files-code-line--active' : ''}`}
      data-line-index={lineIdx}
    >
      {!tokens || tokens.length === 0
        ? ' '
        : tokens.map((tok, tIdx) => (
            <span key={tIdx} style={getTokenStyle(tok)}>
              {tok.content}
            </span>
          ))}
    </div>
  ),
);
CodeLineRow.displayName = 'CodeLineRow';

interface GutterLineRowProps {
  lineNum: number;
  isTarget: boolean;
}

const GutterLineRow = React.memo<GutterLineRowProps>(({ lineNum, isTarget }) => (
  <span className={`files-gutter-line${isTarget ? ' files-gutter-line--active' : ''}`}>
    {lineNum}
  </span>
));
GutterLineRow.displayName = 'GutterLineRow';

const VirtualizedCodeViewerInner: React.FC<VirtualizedCodeViewerProps> = ({
  text,
  targetLine = null,
  filePath = null,
  lang = null,
  appearance,
  themeName,
}) => {
  const scrollRef = useRef<HTMLDivElement | null>(null);
  const activeLineRef = useRef<HTMLDivElement | null>(null);
  const rowHeightRef = useRef<number>(DEFAULT_CODE_ROW_HEIGHT_PX);
  const viewportHeightRef = useRef<number>(DEFAULT_VIEWPORT_HEIGHT_PX);
  const scrollTopRef = useRef<number>(0);
  const renderedScrollTopRef = useRef<number>(0);
  const scrollRafRef = useRef<number | null>(null);
  const pendingScrollRef = useRef<{ scrollTop: number; vh: number; totalLines: number } | null>(null);

  const activeAppearance = useHighlightAppearance(appearance);
  const lines = useMemo(() => text.split(/\r?\n/), [text]);
  const totalLines = lines.length;
  const isVirtualized = totalLines > VIRTUALIZE_LINE_THRESHOLD;
  const isOversized = text.length > FULL_HIGHLIGHT_MAX_CHARS;

  const detectedLang = useMemo(
    () => detectHighlightLanguage(filePath, lang),
    [filePath, lang]
  );

  const maxLineChars = useMemo(() => {
    let max = 0;
    for (let i = 0; i < lines.length; i += 1) {
      const len = lines[i].length;
      if (len > max) max = len;
    }
    return Math.min(MAX_RESERVED_LINE_CH, Math.max(40, max));
  }, [lines]);

  const [windowRange, setWindowRange] = useState<LineWindow>(() =>
    computeLineWindow(0, DEFAULT_VIEWPORT_HEIGHT_PX, DEFAULT_CODE_ROW_HEIGHT_PX, totalLines)
  );

  const syncWindow = useCallback(
    (nextScrollTop: number, nextViewportHeight: number, nextTotalLines: number) => {
      scrollTopRef.current = nextScrollTop;
      renderedScrollTopRef.current = nextScrollTop;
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

  useEffect(
    () => () => {
      if (scrollRafRef.current !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(scrollRafRef.current);
        scrollRafRef.current = null;
      }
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
      const nextScrollTop = el.scrollTop;
      const vh = el.clientHeight > 0 ? el.clientHeight : viewportHeightRef.current;
      scrollTopRef.current = nextScrollTop;
      viewportHeightRef.current = vh;
      const jumpDistance = Math.abs(nextScrollTop - renderedScrollTopRef.current);
      if (jumpDistance > vh * 0.5 || typeof requestAnimationFrame !== 'function') {
        if (scrollRafRef.current !== null && typeof cancelAnimationFrame === 'function') {
          cancelAnimationFrame(scrollRafRef.current);
          scrollRafRef.current = null;
        }
        pendingScrollRef.current = null;
        syncWindow(nextScrollTop, vh, totalLines);
        return;
      }
      pendingScrollRef.current = { scrollTop: nextScrollTop, vh, totalLines };
      if (scrollRafRef.current !== null) return;
      scrollRafRef.current = requestAnimationFrame(() => {
        scrollRafRef.current = null;
        const pending = pendingScrollRef.current;
        pendingScrollRef.current = null;
        if (pending) {
          syncWindow(pending.scrollTop, pending.vh, pending.totalLines);
        }
      });
    },
    [isVirtualized, totalLines, syncWindow]
  );

  const clampedStart = isVirtualized ? Math.max(0, Math.min(windowRange.start, totalLines)) : 0;
  const clampedEnd = isVirtualized
    ? Math.max(clampedStart, Math.min(windowRange.end, totalLines))
    : totalLines;

  // For normal files, highlight the full buffer once for accurate multi-line grammars and cache reuse.
  // For oversized files (> 150k chars), highlight only the visible window so rendering stays responsive.
  const sliceOffset = isOversized ? clampedStart : 0;
  const highlightTargetCode = useMemo(
    () => (isOversized ? lines.slice(clampedStart, clampedEnd).join('\n') : text),
    [isOversized, lines, clampedStart, clampedEnd, text]
  );

  const syncHighlight = useMemo(
    () =>
      highlightCodeSync(highlightTargetCode, {
        filePath,
        lang: detectedLang,
        appearance: activeAppearance,
        themeName,
      }),
    [highlightTargetCode, filePath, detectedLang, activeAppearance, themeName]
  );

  const [asyncHighlight, setAsyncHighlight] = useState<AsyncHighlightState | null>(null);

  useEffect(() => {
    if (
      syncHighlight.engine === 'highlights' ||
      detectedLang === 'plaintext' ||
      highlightTargetCode.length === 0
    ) {
      return;
    }
    let cancelled = false;
    const run = () => {
      void highlightCode(highlightTargetCode, {
        filePath,
        lang: detectedLang,
        appearance: activeAppearance,
        themeName,
      }).then((result) => {
        if (cancelled || result.engine !== 'highlights') return;
        setAsyncHighlight({
          code: highlightTargetCode,
          lang: result.lang,
          appearance: activeAppearance,
          themeName,
          lines: result.lines,
        });
      });
    };
    const timer = isOversized ? window.setTimeout(run, OVERSIZED_HIGHLIGHT_DEBOUNCE_MS) : null;
    if (timer === null) {
      run();
    }
    return () => {
      cancelled = true;
      if (timer !== null) {
        window.clearTimeout(timer);
      }
    };
  }, [syncHighlight.engine, highlightTargetCode, filePath, detectedLang, activeAppearance, themeName, isOversized]);

  const asyncMatches =
    asyncHighlight !== null &&
    asyncHighlight.code === highlightTargetCode &&
    asyncHighlight.lang === detectedLang &&
    asyncHighlight.appearance === activeAppearance &&
    asyncHighlight.themeName === themeName;

  const activeTokenLines =
    syncHighlight.engine === 'highlights'
      ? syncHighlight.lines
      : asyncMatches
      ? asyncHighlight.lines
      : syncHighlight.lines;

  const activeEngine =
    syncHighlight.engine === 'highlights' || asyncMatches ? 'highlights' : 'fallback';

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
        '--files-gutter-ch': `${gutterDigits + 2}ch`,
        '--files-code-min-ch': `${maxLineChars + 2}ch`,
      }) as React.CSSProperties,
    [isVirtualized, totalHeightPx, gutterDigits, maxLineChars]
  );

  // Apply transform directly on the translated window elements so scroll updates
  // never invalidate inherited custom properties across all child token spans.
  const windowTransformStyle = useMemo(
    () => ({ transform: `translate3d(0, ${offsetYPx}px, 0)` }) as React.CSSProperties,
    [offsetYPx]
  );

  return (
    <div
      ref={scrollRef}
      className="files-code-scroll"
      data-highlight-engine={activeEngine}
      data-lang={detectedLang}
      onScroll={isVirtualized ? handleScroll : undefined}
    >
      <div
        className={`files-code${isVirtualized ? ' files-code--virtualized' : ''}`}
        style={codeContainerStyle}
      >
        <div aria-hidden="true" className="files-gutter">
          <div className="files-gutter-window" style={windowTransformStyle}>
            {visibleIndices.map((idx) => (
              <GutterLineRow key={idx} lineNum={idx + 1} isTarget={targetLine === idx + 1} />
            ))}
          </div>
        </div>
        <pre className="files-code-text">
          <div className="files-code-window" style={windowTransformStyle}>
            {visibleIndices.map((lIdx) => (
              <CodeLineRow
                key={lIdx}
                lineIdx={lIdx}
                tokens={activeTokenLines[lIdx - sliceOffset]}
                isTarget={targetLine === lIdx + 1}
                activeLineRef={activeLineRef}
              />
            ))}
          </div>
        </pre>
      </div>
    </div>
  );
};

export const VirtualizedCodeViewer = React.memo(VirtualizedCodeViewerInner);
