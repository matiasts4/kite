import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy, Maximize2, MoveHorizontal, X } from 'lucide-react';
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

function useResolvedImageSrc(src: string): {
  resolvedUrl: string | null;
  loading: boolean;
  error: string | null;
} {
  const [resolvedUrl, setResolvedUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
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

export const ShowImageBlockView: React.FC<{ block: ShowImageBlockType }> = ({ block }) => {
  const { t } = useMessages(modsPrimaryMessages);
  const { resolvedUrl, loading, error } = useResolvedImageSrc(block.src);
  const [lightboxOpen, setLightboxOpen] = useState(false);

  useEffect(() => {
    if (!lightboxOpen) return undefined;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setLightboxOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [lightboxOpen]);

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
            onClick={() => setLightboxOpen(true)}
          />
          <button
            type="button"
            className="show-btn show-btn--icon show-media__zoom-btn"
            aria-label={t('showImageZoomAria')}
            onClick={() => setLightboxOpen(true)}
          >
            <Maximize2 size={12} aria-hidden="true" />
          </button>
        </div>
      ) : null}
      {block.caption ? <p className="show-media__caption">{block.caption}</p> : null}

      {lightboxOpen && resolvedUrl ? (
        <div
          className="show-lightbox"
          role="dialog"
          aria-modal="true"
          aria-label={block.alt ?? block.title ?? t('showImageLightboxAria')}
          onClick={() => setLightboxOpen(false)}
        >
          <div className="show-lightbox__card" onClick={(e) => e.stopPropagation()}>
            <div className="show-row--between">
              <span className="show-card-frame__title">
                {block.title ?? block.caption ?? block.alt ?? t('showBlockTypeImage')}
              </span>
              <button
                type="button"
                className="show-btn show-btn--icon"
                aria-label={t('showImageCloseLightboxAria')}
                onClick={() => setLightboxOpen(false)}
              >
                <X size={13} aria-hidden="true" />
              </button>
            </div>
            <img
              src={resolvedUrl}
              alt={block.alt ?? block.title ?? t('showImageEnlargedAlt')}
              className="show-lightbox__img"
            />
          </div>
        </div>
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
