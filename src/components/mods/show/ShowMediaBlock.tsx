import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  Check,
  ChevronLeft,
  ChevronRight,
  Copy,
  Maximize2,
  MoveHorizontal,
  RotateCcw,
  X,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useBrowserOverlayOcclusion } from '../../../lib/browserOcclusion';
import { useMessages } from '../../../lib/i18n';
import { modsPrimaryMessages } from '../../../lib/i18n/messages/modsPrimary';
import { readShowLocalImage } from '../../../lib/ipc/showCanvas';
import type {
  ShowCompareBlock as ShowCompareBlockType,
  ShowImageBlock as ShowImageBlockType,
  ShowMarkdownBlock as ShowMarkdownBlockType,
} from '../../../lib/show/types';
import './show-blocks-data.css';
import './show-panel.css';

export const LIGHTBOX_MIN_ZOOM = 1;
export const LIGHTBOX_MAX_ZOOM = 5;
export const LIGHTBOX_DOUBLE_CLICK_ZOOM = 2.5;
const LIGHTBOX_ZOOM_STEPS = [1, 1.5, 2, 3, 4, 5] as const;

export function clampLightboxZoom(value: number): number {
  return Math.max(
    LIGHTBOX_MIN_ZOOM,
    Math.min(LIGHTBOX_MAX_ZOOM, Math.round(value * 100) / 100)
  );
}

export function stepLightboxZoom(current: number, direction: 1 | -1): number {
  if (direction > 0) {
    const next = LIGHTBOX_ZOOM_STEPS.find((step) => step > current + 0.01);
    return next ?? LIGHTBOX_MAX_ZOOM;
  }
  for (let i = LIGHTBOX_ZOOM_STEPS.length - 1; i >= 0; i -= 1) {
    if (LIGHTBOX_ZOOM_STEPS[i] < current - 0.01) {
      return LIGHTBOX_ZOOM_STEPS[i];
    }
  }
  return LIGHTBOX_MIN_ZOOM;
}

export interface ShowLightboxImageItem {
  src: string;
  title?: string;
  alt?: string;
  caption?: string;
  blockIndex?: number;
}

export interface ShowImageLightboxProps {
  open: boolean;
  items: readonly ShowLightboxImageItem[];
  activeIndex: number;
  onClose: () => void;
  onSelectIndex?: (nextIndex: number) => void;
}

function useResolvedImageSrc(src: string | null): {
  resolvedUrl: string | null;
  loading: boolean;
  error: string | null;
} {
  const [resolvedUrl, setResolvedUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(Boolean(src));
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!src) {
      setResolvedUrl(null);
      setLoading(false);
      setError(null);
      return undefined;
    }
    let active = true;
    setLoading(true);
    setError(null);
    readShowLocalImage(src)
      .then((url) => {
        if (!active) return;
        setResolvedUrl(url);
        setLoading(false);
      })
      .catch((err) => {
        if (!active) return;
        const msg = err instanceof Error ? err.message : String(err);
        console.warn('[ShowMediaBlock] Failed resolving image source:', err);
        setError(msg);
        setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [src]);

  return { resolvedUrl, loading, error };
}

export const ShowImageLightbox: React.FC<ShowImageLightboxProps> = ({
  open,
  items,
  activeIndex,
  onClose,
  onSelectIndex,
}) => {
  const { t } = useMessages(modsPrimaryMessages);
  const safeIndex =
    items.length > 0 ? Math.max(0, Math.min(activeIndex, items.length - 1)) : 0;
  const currentItem = open && items.length > 0 ? items[safeIndex] : null;
  const hasPrev = safeIndex > 0;
  const hasNext = safeIndex < items.length - 1;

  const { resolvedUrl, loading, error } = useResolvedImageSrc(currentItem?.src ?? null);
  const [zoom, setZoom] = useState<number>(LIGHTBOX_MIN_ZOOM);
  const [pan, setPan] = useState<{ x: number; y: number }>({ x: 0, y: 0 });
  const [panning, setPanning] = useState<boolean>(false);

  const viewportRef = useRef<HTMLDivElement | null>(null);
  const dragOriginRef = useRef<{
    clientX: number;
    clientY: number;
    panX: number;
    panY: number;
  } | null>(null);

  useBrowserOverlayOcclusion(open && Boolean(currentItem), 'show-lightbox');

  useEffect(() => {
    if (!open) return;
    setZoom(LIGHTBOX_MIN_ZOOM);
    setPan({ x: 0, y: 0 });
    setPanning(false);
    dragOriginRef.current = null;
  }, [open, safeIndex, currentItem?.src]);

  useEffect(() => {
    if (zoom <= LIGHTBOX_MIN_ZOOM) {
      setPan({ x: 0, y: 0 });
      setPanning(false);
      dragOriginRef.current = null;
    }
  }, [zoom]);

  const handleZoomIn = useCallback(() => {
    setZoom((prev) => stepLightboxZoom(prev, 1));
  }, []);

  const handleZoomOut = useCallback(() => {
    setZoom((prev) => stepLightboxZoom(prev, -1));
  }, []);

  const handleZoomReset = useCallback(() => {
    setZoom(LIGHTBOX_MIN_ZOOM);
    setPan({ x: 0, y: 0 });
  }, []);

  const handleToggleDoubleClickZoom = useCallback(() => {
    setZoom((prev) => {
      if (prev > LIGHTBOX_MIN_ZOOM + 0.05) {
        setPan({ x: 0, y: 0 });
        return LIGHTBOX_MIN_ZOOM;
      }
      return LIGHTBOX_DOUBLE_CLICK_ZOOM;
    });
  }, []);

  useEffect(() => {
    if (!open || !currentItem) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        event.stopImmediatePropagation();
        onClose();
        return;
      }
      if (event.key === '+' || event.key === '=') {
        event.preventDefault();
        event.stopPropagation();
        handleZoomIn();
        return;
      }
      if (event.key === '-' || event.key === '_') {
        event.preventDefault();
        event.stopPropagation();
        handleZoomOut();
        return;
      }
      if (event.key === '0') {
        event.preventDefault();
        event.stopPropagation();
        handleZoomReset();
        return;
      }
      if (event.key === 'ArrowLeft' && hasPrev && onSelectIndex) {
        event.preventDefault();
        event.stopPropagation();
        onSelectIndex(safeIndex - 1);
      } else if (event.key === 'ArrowRight' && hasNext && onSelectIndex) {
        event.preventDefault();
        event.stopPropagation();
        onSelectIndex(safeIndex + 1);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [
    open,
    currentItem,
    hasPrev,
    hasNext,
    safeIndex,
    onClose,
    onSelectIndex,
    handleZoomIn,
    handleZoomOut,
    handleZoomReset,
  ]);

  useEffect(() => {
    if (!open || !currentItem) return undefined;
    const el = viewportRef.current;
    if (!el) return undefined;
    const onWheel = (event: WheelEvent) => {
      event.preventDefault();
      const delta = event.deltaY < 0 ? 0.25 : -0.25;
      setZoom((prev) => clampLightboxZoom(prev + delta));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [open, currentItem]);

  if (!open || !currentItem || typeof document === 'undefined') {
    return null;
  }

  const isZoomed = zoom > LIGHTBOX_MIN_ZOOM + 0.01;
  const isAtDefault = !isZoomed && pan.x === 0 && pan.y === 0;
  const titleLabel =
    currentItem.title ?? currentItem.caption ?? currentItem.alt ?? t('showBlockTypeImage');
  const transformStyle = {
    '--lightbox-zoom': String(zoom),
    '--lightbox-pan-x': `${Math.round(pan.x)}px`,
    '--lightbox-pan-y': `${Math.round(pan.y)}px`,
  } as React.CSSProperties;

  return createPortal(
    <div
      className="show-lightbox"
      data-testid="show-image-lightbox"
      data-escape-layer="nested"
      role="dialog"
      aria-modal="true"
      aria-label={currentItem.alt ?? currentItem.title ?? t('showImageLightboxAria')}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          onClose();
        }
      }}
    >
      <div className="show-lightbox__card" onClick={(e) => e.stopPropagation()}>
        <header className="show-lightbox__header">
          <div className="show-lightbox__title-group">
            <span className="show-lightbox__title" title={titleLabel}>
              {titleLabel}
            </span>
          </div>

          <div className="show-lightbox__controls">
            {items.length > 1 && onSelectIndex ? (
              <div className="show-lightbox__stepper" role="group" aria-label={t('showFocusSwitcherAria')}>
                <button
                  type="button"
                  className="show-btn show-btn--icon show-lightbox__ctrl-btn"
                  aria-label={t('showImagePrevAria')}
                  disabled={!hasPrev}
                  onClick={() => onSelectIndex(safeIndex - 1)}
                  data-testid="show-lightbox-prev"
                >
                  <ChevronLeft size={13} aria-hidden="true" />
                </button>
                <span className="show-lightbox__counter" data-testid="show-lightbox-counter">
                  {`${safeIndex + 1} / ${items.length}`}
                </span>
                <button
                  type="button"
                  className="show-btn show-btn--icon show-lightbox__ctrl-btn"
                  aria-label={t('showImageNextAria')}
                  disabled={!hasNext}
                  onClick={() => onSelectIndex(safeIndex + 1)}
                  data-testid="show-lightbox-next"
                >
                  <ChevronRight size={13} aria-hidden="true" />
                </button>
              </div>
            ) : null}

            <div className="show-lightbox__zoom-bar">
              <button
                type="button"
                className="show-btn show-btn--icon show-lightbox__ctrl-btn"
                aria-label={t('showImageZoomOutAria')}
                disabled={zoom <= LIGHTBOX_MIN_ZOOM}
                onClick={handleZoomOut}
                data-testid="show-lightbox-zoom-out"
              >
                <ZoomOut size={13} aria-hidden="true" />
              </button>
              <span className="show-lightbox__zoom-pct" data-testid="show-lightbox-zoom-pct">
                {`${Math.round(zoom * 100)}%`}
              </span>
              <button
                type="button"
                className="show-btn show-btn--icon show-lightbox__ctrl-btn"
                aria-label={t('showImageZoomInAria')}
                disabled={zoom >= LIGHTBOX_MAX_ZOOM}
                onClick={handleZoomIn}
                data-testid="show-lightbox-zoom-in"
              >
                <ZoomIn size={13} aria-hidden="true" />
              </button>
              <button
                type="button"
                className="show-btn show-lightbox__ctrl-btn"
                aria-label={t('showImageZoomResetAria')}
                disabled={isAtDefault}
                onClick={handleZoomReset}
                data-testid="show-lightbox-zoom-reset"
              >
                <RotateCcw size={11} aria-hidden="true" />
                <span>{t('showImageZoomResetLabel')}</span>
              </button>
            </div>

            <button
              type="button"
              className="show-btn show-btn--icon"
              aria-label={t('showImageCloseLightboxAria')}
              onClick={onClose}
              data-testid="show-lightbox-close"
            >
              <X size={13} aria-hidden="true" />
            </button>
          </div>
        </header>

        <div
          ref={viewportRef}
          className={`show-lightbox__viewport${isZoomed ? ' show-lightbox__viewport--zoomed' : ''}${
            panning ? ' show-lightbox__viewport--panning' : ''
          }`}
          data-testid="show-lightbox-viewport"
          onPointerDown={(event) => {
            if (!isZoomed || event.button !== 0) return;
            event.preventDefault();
            dragOriginRef.current = {
              clientX: event.clientX,
              clientY: event.clientY,
              panX: pan.x,
              panY: pan.y,
            };
            setPanning(true);
            if (typeof event.currentTarget.setPointerCapture === 'function') {
              try {
                event.currentTarget.setPointerCapture(event.pointerId);
              } catch {
                // Synthetic test PointerEvents may not register an active pointer id.
              }
            }
          }}
          onPointerMove={(event) => {
            if (!dragOriginRef.current) return;
            const dx = event.clientX - dragOriginRef.current.clientX;
            const dy = event.clientY - dragOriginRef.current.clientY;
            setPan({
              x: dragOriginRef.current.panX + dx,
              y: dragOriginRef.current.panY + dy,
            });
          }}
          onPointerUp={() => {
            dragOriginRef.current = null;
            setPanning(false);
          }}
          onPointerCancel={() => {
            dragOriginRef.current = null;
            setPanning(false);
          }}
        >
          {loading ? <p className="show-muted-note">{t('showImageLoading')}</p> : null}
          {error ? (
            <div className="show-toast show-toast--error" role="alert">
              {t('showImageError', { error })}
            </div>
          ) : null}
          {resolvedUrl ? (
            <img
              src={resolvedUrl}
              alt={currentItem.alt ?? currentItem.title ?? t('showImageEnlargedAlt')}
              className="show-lightbox__img"
              style={transformStyle}
              draggable={false}
              onDoubleClick={handleToggleDoubleClickZoom}
              data-testid="show-lightbox-img"
            />
          ) : null}
        </div>

        <footer className="show-lightbox__footer">
          <span className="show-lightbox__caption">
            {currentItem.caption && currentItem.caption !== titleLabel ? currentItem.caption : ''}
          </span>
          <span className="show-lightbox__hint">{t('showImageZoomHint')}</span>
        </footer>
      </div>
    </div>,
    document.body
  );
};

export const ShowImageBlockView: React.FC<{
  block: ShowImageBlockType;
  onOpenLightbox?: () => void;
}> = ({ block, onOpenLightbox }) => {
  const { t } = useMessages(modsPrimaryMessages);
  const { resolvedUrl, loading, error } = useResolvedImageSrc(block.src);
  const [lightboxOpen, setLightboxOpen] = useState(false);

  const handleOpenLightbox = () => {
    if (onOpenLightbox) {
      onOpenLightbox();
      return;
    }
    setLightboxOpen(true);
  };

  const singleItem = useMemo<ShowLightboxImageItem[]>(
    () => [
      {
        src: block.src,
        title: block.title,
        alt: block.alt,
        caption: block.caption,
      },
    ],
    [block.src, block.title, block.alt, block.caption]
  );

  return (
    <section className="show-block show-media__frame" data-testid="show-image-block">
      {loading ? <p className="show-muted-note">{t('showImageLoading')}</p> : null}
      {error ? (
        <div className="show-toast show-toast--error">
          {t('showImageError', { error })}
        </div>
      ) : null}
      {resolvedUrl ? (
        <div className="show-media__img-wrap">
          <img
            src={resolvedUrl}
            alt={block.alt ?? block.title ?? block.caption ?? t('showImageGeneratedAlt')}
            className="show-media__img"
            loading="lazy"
            onClick={handleOpenLightbox}
          />
          <button
            type="button"
            className="show-btn show-btn--icon show-media__zoom-btn"
            aria-label={t('showImageZoomAria')}
            onClick={handleOpenLightbox}
          >
            <Maximize2 size={12} aria-hidden="true" />
          </button>
        </div>
      ) : null}
      {block.caption ? <p className="show-media__caption">{block.caption}</p> : null}

      {!onOpenLightbox ? (
        <ShowImageLightbox
          open={lightboxOpen && Boolean(resolvedUrl)}
          items={singleItem}
          activeIndex={0}
          onClose={() => setLightboxOpen(false)}
        />
      ) : null}
    </section>
  );
};

export const ShowCompareBlockView: React.FC<{ block: ShowCompareBlockType }> = ({ block }) => {
  const { t } = useMessages(modsPrimaryMessages);
  const beforeRes = useResolvedImageSrc(block.before.src);
  const afterRes = useResolvedImageSrc(block.after.src);
  const [splitPct, setSplitPct] = useState(50);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const draggingRef = useRef(false);

  const updateFromClientX = (clientX: number) => {
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    if (rect.width <= 0) return;
    const pct = Math.max(0, Math.min(100, Math.round(((clientX - rect.left) / rect.width) * 100)));
    setSplitPct(pct);
  };

  const splitStyle = { '--compare-split': `${splitPct}%` } as React.CSSProperties;

  return (
    <section className="show-block show-media__frame" data-testid="show-compare-block">
      {beforeRes.error || afterRes.error ? (
        <div className="show-toast show-toast--error">
          {t('showCompareError', { error: beforeRes.error ?? afterRes.error ?? '' })}
        </div>
      ) : null}

      <div
        ref={containerRef}
        className="show-compare"
        style={splitStyle}
        onPointerDown={(e) => {
          draggingRef.current = true;
          updateFromClientX(e.clientX);
        }}
        onPointerMove={(e) => {
          if (draggingRef.current) updateFromClientX(e.clientX);
        }}
        onPointerUp={() => {
          draggingRef.current = false;
        }}
        onPointerCancel={() => {
          draggingRef.current = false;
        }}
      >
        {afterRes.resolvedUrl ? (
          <img
            src={afterRes.resolvedUrl}
            alt={block.after.alt ?? block.after.label ?? t('showCompareAfter')}
            className="show-compare__img"
          />
        ) : null}

        <div className="show-compare__before">
          {beforeRes.resolvedUrl ? (
            <img
              src={beforeRes.resolvedUrl}
              alt={block.before.alt ?? block.before.label ?? t('showCompareBefore')}
              className="show-compare__img"
            />
          ) : null}
        </div>

        <span className="show-compare__badge show-compare__badge--left">
          {block.before.label ?? t('showCompareBefore')}
        </span>
        <span className="show-compare__badge show-compare__badge--right">
          {block.after.label ?? t('showCompareAfter')}
        </span>

        <div className="show-compare__handle" aria-hidden="true">
          <span className="show-compare__knob">
            <MoveHorizontal size={13} />
          </span>
        </div>

        <input
          type="range"
          min={0}
          max={100}
          value={splitPct}
          aria-label={t('showCompareSliderAria')}
          className="show-compare__range"
          onChange={(e) => setSplitPct(Number(e.target.value))}
          onKeyDown={(e) => {
            const step = e.shiftKey ? 10 : 2;
            if (e.key === 'ArrowLeft') {
              e.preventDefault();
              setSplitPct((p) => Math.max(0, p - step));
            } else if (e.key === 'ArrowRight') {
              e.preventDefault();
              setSplitPct((p) => Math.min(100, p + step));
            }
          }}
        />
      </div>

      {block.caption ? <p className="show-media__caption">{block.caption}</p> : null}
    </section>
  );
};

function sanitizeHref(raw: string): string | null {
  try {
    const parsed = new URL(raw.trim());
    if (parsed.protocol === 'http:' || parsed.protocol === 'https:' || parsed.protocol === 'mailto:') {
      return parsed.toString();
    }
    return null;
  } catch {
    return null;
  }
}

function renderInlineMarkdown(text: string, keyPrefix: string): React.ReactNode[] {
  const tokenRe = /(`[^`]+`|\*\*[^*]+\*\*|\*[^*]+\*|\[[^\]]+\]\([^)]+\))/g;
  const parts = text.split(tokenRe);
  return parts.map((part, idx) => {
    const key = `${keyPrefix}-${idx}`;
    if (part.startsWith('`') && part.endsWith('`') && part.length >= 2) {
      return (
        <code key={key} className="show-markdown__inline-code">
          {part.slice(1, -1)}
        </code>
      );
    }
    if (part.startsWith('**') && part.endsWith('**') && part.length >= 4) {
      return <strong key={key}>{part.slice(2, -2)}</strong>;
    }
    if (part.startsWith('*') && part.endsWith('*') && part.length >= 2) {
      return <em key={key}>{part.slice(1, -1)}</em>;
    }
    const linkMatch = part.match(/^\[([^\]]+)\]\(([^)]+)\)$/);
    if (linkMatch) {
      const safeUrl = sanitizeHref(linkMatch[2]);
      if (safeUrl) {
        return (
          <a key={key} href={safeUrl} target="_blank" rel="noopener noreferrer">
            {linkMatch[1]}
          </a>
        );
      }
      return <span key={key}>{linkMatch[1]}</span>;
    }
    return <React.Fragment key={key}>{part}</React.Fragment>;
  });
}

type MdAstNode =
  | { kind: 'heading'; level: number; text: string }
  | { kind: 'code'; lang: string; code: string }
  | { kind: 'quote'; lines: string[] }
  | { kind: 'ul'; items: string[] }
  | { kind: 'ol'; items: string[] }
  | { kind: 'hr' }
  | { kind: 'p'; text: string };

function parseMarkdownBlocks(body: string): MdAstNode[] {
  const lines = body.replace(/\r\n/g, '\n').split('\n');
  const nodes: MdAstNode[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i += 1;
      continue;
    }

    const fenceMatch = line.match(/^```(.*)$/);
    if (fenceMatch) {
      const lang = fenceMatch[1].trim() || 'text';
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !lines[i].startsWith('```')) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      nodes.push({ kind: 'code', lang, code: codeLines.join('\n') });
      continue;
    }

    const headingMatch = line.match(/^(#{1,4})\s+(.+)$/);
    if (headingMatch) {
      nodes.push({ kind: 'heading', level: headingMatch[1].length, text: headingMatch[2] });
      i += 1;
      continue;
    }

    if (/^[-*_]{3,}$/.test(line.trim())) {
      nodes.push({ kind: 'hr' });
      i += 1;
      continue;
    }

    if (line.startsWith('>')) {
      const quoteLines: string[] = [];
      while (i < lines.length && lines[i].startsWith('>')) {
        quoteLines.push(lines[i].replace(/^>\s?/, ''));
        i += 1;
      }
      nodes.push({ kind: 'quote', lines: quoteLines });
      continue;
    }

    if (/^\s*[-*]\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*[-*]\s+/, ''));
        i += 1;
      }
      nodes.push({ kind: 'ul', items });
      continue;
    }

    if (/^\s*\d+\.\s+/.test(line)) {
      const items: string[] = [];
      while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
        items.push(lines[i].replace(/^\s*\d+\.\s+/, ''));
        i += 1;
      }
      nodes.push({ kind: 'ol', items });
      continue;
    }

    const paraLines: string[] = [];
    while (
      i < lines.length &&
      lines[i].trim() &&
      !lines[i].startsWith('```') &&
      !/^(#{1,4})\s+/.test(lines[i]) &&
      !lines[i].startsWith('>') &&
      !/^\s*[-*]\s+/.test(lines[i]) &&
      !/^\s*\d+\.\s+/.test(lines[i])
    ) {
      paraLines.push(lines[i]);
      i += 1;
    }
    nodes.push({ kind: 'p', text: paraLines.join(' ') });
  }

  return nodes;
}

const MarkdownCodeBlock: React.FC<{ lang: string; code: string }> = ({ lang, code }) => {
  const { t } = useMessages(modsPrimaryMessages);
  const [copied, setCopied] = useState(false);

  const handleCopy = async () => {
    try {
      await navigator.clipboard?.writeText(code);
      setCopied(true);
    } catch (err) {
      console.warn('[ShowMarkdownBlock] Failed copying code block:', err);
      setCopied(true);
    }
    window.setTimeout(() => setCopied(false), 1600);
  };

  return (
    <div className="show-markdown__codeblock">
      <div className="show-markdown__codebar">
        <span>{lang}</span>
        <button
          type="button"
          className="show-btn"
          aria-label={t('showMarkdownCopyCodeAria')}
          onClick={() => void handleCopy()}
        >
          {copied ? <Check size={12} aria-hidden="true" /> : <Copy size={12} aria-hidden="true" />}
          <span>{copied ? t('copied') : t('copy')}</span>
        </button>
      </div>
      <pre className="show-markdown__pre">
        <code>{code}</code>
      </pre>
    </div>
  );
};

export const ShowMarkdownBlockView: React.FC<{ block: ShowMarkdownBlockType }> = ({ block }) => {
  const ast = useMemo(() => parseMarkdownBlocks(block.body || ''), [block.body]);

  return (
    <section className="show-block show-markdown" data-testid="show-markdown-block">
      {ast.map((node, idx) => {
        const key = `md-${idx}`;
        if (node.kind === 'heading') {
          if (node.level === 1) return <h1 key={key}>{renderInlineMarkdown(node.text, key)}</h1>;
          if (node.level === 2) return <h2 key={key}>{renderInlineMarkdown(node.text, key)}</h2>;
          if (node.level === 3) return <h3 key={key}>{renderInlineMarkdown(node.text, key)}</h3>;
          return <h4 key={key}>{renderInlineMarkdown(node.text, key)}</h4>;
        }
        if (node.kind === 'code') {
          return <MarkdownCodeBlock key={key} lang={node.lang} code={node.code} />;
        }
        if (node.kind === 'quote') {
          return (
            <blockquote key={key}>
              {node.lines.map((l, li) => (
                <p key={`${key}-q-${li}`}>{renderInlineMarkdown(l, `${key}-q-${li}`)}</p>
              ))}
            </blockquote>
          );
        }
        if (node.kind === 'ul') {
          return (
            <ul key={key}>
              {node.items.map((item, li) => (
                <li key={`${key}-u-${li}`}>{renderInlineMarkdown(item, `${key}-u-${li}`)}</li>
              ))}
            </ul>
          );
        }
        if (node.kind === 'ol') {
          return (
            <ol key={key}>
              {node.items.map((item, li) => (
                <li key={`${key}-o-${li}`}>{renderInlineMarkdown(item, `${key}-o-${li}`)}</li>
              ))}
            </ol>
          );
        }
        if (node.kind === 'hr') {
          return <hr key={key} />;
        }
        return <p key={key}>{renderInlineMarkdown(node.text, key)}</p>;
      })}
    </section>
  );
};
