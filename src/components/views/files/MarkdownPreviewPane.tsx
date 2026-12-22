import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ProMarkdownSurface,
  type MarkdownAddToChatPayload,
  type MarkdownViewMode,
} from '../../editor-pro/ProMarkdownSurface';
import type {
  HighlightAppearance,
  SupportedHighlightThemeName,
} from '../../editor-pro/ShikiCodeHighlighter';
import { ListTreeIcon } from './FileIcons';
import { useMessages } from '../../../lib/i18n';
import { filesDiffsMessages } from '../../../lib/i18n/messages/filesDiffs';

export type { MarkdownAddToChatPayload, MarkdownViewMode };

export function resolveMarkdownRelativeCandidate(
  currentRelativePath: string | null | undefined,
  href: string
): string {
  const trimmed = href.trim();
  if (!trimmed) return trimmed;
  if (
    /^(?:https?|mailto|file|sidecar):/i.test(trimmed) ||
    /^[a-zA-Z]:[\\/]/.test(trimmed) ||
    trimmed.startsWith('/') ||
    trimmed.startsWith('\\') ||
    trimmed.startsWith('#')
  ) {
    return trimmed;
  }

  const normalizedCurrent = (currentRelativePath || '').replace(/\\/g, '/');
  const lastSlash = normalizedCurrent.lastIndexOf('/');
  const baseSegments =
    lastSlash > 0 ? normalizedCurrent.slice(0, lastSlash).split('/').filter(Boolean) : [];

  if (baseSegments.length === 0) {
    return trimmed;
  }

  // Only rewrite explicit relative segments (./ or ../) unconditionally;
  // bare workspace-relative links like "src/App.tsx" stay intact for fallback probing.
  if (
    !trimmed.startsWith('./') &&
    !trimmed.startsWith('../') &&
    !trimmed.startsWith('.\\') &&
    !trimmed.startsWith('..\\')
  ) {
    return trimmed;
  }

  const hashIdx = trimmed.indexOf('#');
  const pathPart = hashIdx >= 0 ? trimmed.slice(0, hashIdx) : trimmed;
  const hashSuffix = hashIdx >= 0 ? trimmed.slice(hashIdx) : '';

  const resolved = [...baseSegments];
  for (const seg of pathPart.replace(/\\/g, '/').split('/')) {
    if (!seg || seg === '.') continue;
    if (seg === '..') {
      if (resolved.length > 0) resolved.pop();
    } else {
      resolved.push(seg);
    }
  }
  const trailingSlash = /[\\/]$/.test(pathPart) && resolved.length > 0 ? '/' : '';
  return `${resolved.join('/')}${trailingSlash}${hashSuffix}`;
}

export interface MarkdownPreviewPaneProps {
  text: string;
  relativePath: string;
  workspaceId?: string | null;
  onNavigateInternalFile?: (path: string) => void;
  showOutline?: boolean;
  onToggleOutline?: () => void;
  onChange?: (nextValue: string) => void;
  onAddToChat?: (payload: MarkdownAddToChatPayload) => void;
  resolveImageSrc?: (rawSrc: string, sourcePath?: string) => string | undefined | null;
  mode?: MarkdownViewMode;
  defaultMode?: MarkdownViewMode;
  onModeChange?: (mode: MarkdownViewMode) => void;
  appearance?: HighlightAppearance;
  themeName?: SupportedHighlightThemeName;
  readOnly?: boolean;
}

interface MarkdownHeading {
  id: string;
  level: number;
  text: string;
}

function readDocumentAppearance(): HighlightAppearance {
  if (typeof document === 'undefined') return 'dark';
  const raw =
    document.documentElement.dataset?.theme ?? document.documentElement.getAttribute('data-theme');
  return raw === 'light' ? 'light' : 'dark';
}

function useDocumentAppearance(override?: HighlightAppearance): HighlightAppearance {
  const [docAppearance, setDocAppearance] = useState<HighlightAppearance>(() =>
    override ?? readDocumentAppearance()
  );

  useEffect(() => {
    if (override || typeof document === 'undefined') return;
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

function extractMarkdownHeadings(text: string): MarkdownHeading[] {
  const lines = text.split(/\r?\n/);
  const headings: MarkdownHeading[] = [];
  const counts: Record<string, number> = {};
  let activeFence: string | null = null;

  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    const fenceMatch = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (!activeFence) {
        activeFence = marker;
      } else if (activeFence === marker) {
        activeFence = null;
      }
      continue;
    }
    if (activeFence) continue;

    const headerMatch = /^(#{1,6})\s+(.*)$/.exec(line);
    if (!headerMatch) continue;
    const level = headerMatch[1].length;
    const headerText = headerMatch[2].replace(/\s+#+\s*$/, '').trim();
    if (!headerText) continue;
    const baseSlug =
      headerText
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, '-')
        .replace(/^-|-$/g, '') || `section-${i}`;
    const count = (counts[baseSlug] || 0) + 1;
    counts[baseSlug] = count;
    headings.push({
      id: count > 1 ? `${baseSlug}-${count}` : baseSlug,
      level,
      text: headerText,
    });
  }

  return headings;
}

const MarkdownPreviewPaneInner: React.FC<MarkdownPreviewPaneProps> = ({
  text,
  relativePath,
  onNavigateInternalFile,
  showOutline = false,
  onToggleOutline,
  onChange,
  onAddToChat,
  resolveImageSrc,
  mode,
  defaultMode = 'preview',
  onModeChange,
  appearance,
  themeName,
  readOnly,
}) => {
  const { t } = useMessages(filesDiffsMessages);
  const activeAppearance = useDocumentAppearance(appearance);
  const [activeHeadingId, setActiveHeadingId] = useState<string | null>(null);
  const [scrollProgress, setScrollProgress] = useState<number>(0);
  const [isNarrow, setIsNarrow] = useState<boolean>(false);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const scrollRafRef = useRef<number | null>(null);
  const onNavigateInternalFileRef = useRef(onNavigateInternalFile);
  onNavigateInternalFileRef.current = onNavigateInternalFile;

  const headings = useMemo(() => extractMarkdownHeadings(text), [text]);

  const effectiveResolveImageSrc = useCallback(
    (rawSrc: string, sourcePath?: string): string | undefined | null => {
      if (resolveImageSrc) {
        return resolveImageSrc(rawSrc, sourcePath ?? relativePath);
      }
      return resolveMarkdownRelativeCandidate(sourcePath ?? relativePath, rawSrc);
    },
    [resolveImageSrc, relativePath]
  );

  // Handle responsive layout detection only while outline drawer is visible.
  useEffect(() => {
    if (!showOutline || !scrollContainerRef.current) return;
    const container = scrollContainerRef.current;

    const checkWidth = () => {
      setIsNarrow(container.clientWidth < 680);
    };

    checkWidth();

    if (typeof ResizeObserver !== 'undefined') {
      const observer = new ResizeObserver((entries) => {
        for (const entry of entries) {
          setIsNarrow(entry.contentRect.width < 680);
        }
      });
      observer.observe(container);
      return () => observer.disconnect();
    }
    window.addEventListener('resize', checkWidth);
    return () => window.removeEventListener('resize', checkWidth);
  }, [showOutline]);

  useEffect(() => {
    return () => {
      if (scrollRafRef.current !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(scrollRafRef.current);
      }
    };
  }, []);

  const handleScrollCapture = useCallback(
    (event: React.UIEvent<HTMLDivElement>) => {
      const eventTarget = event.target;
      const updateScrollState = () => {
        scrollRafRef.current = null;
        const container = scrollContainerRef.current;
        if (!container) return;
        const scroller =
          eventTarget instanceof HTMLElement &&
          eventTarget.scrollHeight > eventTarget.clientHeight
            ? eventTarget
            : container;
        const { scrollTop, scrollHeight, clientHeight } = scroller;
        const max = scrollHeight - clientHeight;
        const nextProgress =
          max > 0 ? Math.round(Math.min(100, Math.max(0, (scrollTop / max) * 100)) * 2) / 2 : 0;
        setScrollProgress((prev) => (prev === nextProgress ? prev : nextProgress));

        if (headings.length === 0) return;
        const headingEls = container.querySelectorAll('h1, h2, h3, h4, h5, h6');
        const containerRect = container.getBoundingClientRect();
        let current = headings[0].id;
        for (let i = 0; i < Math.min(headings.length, headingEls.length); i += 1) {
          const rect = headingEls[i].getBoundingClientRect();
          if (rect.top - containerRect.top <= 100) {
            current = headings[i].id;
          }
        }
        setActiveHeadingId((prev) => (prev === current ? prev : current));
      };

      if (typeof requestAnimationFrame === 'function') {
        if (scrollRafRef.current !== null) return;
        scrollRafRef.current = requestAnimationFrame(updateScrollState);
      } else {
        updateScrollState();
      }
    },
    [headings]
  );

  const handleContentClick = useCallback((event: React.MouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement | null;
    const img = target?.closest?.('img');
    if (img && onNavigateInternalFileRef.current) {
      const rawSrc = (img.getAttribute('data-raw-src') || img.getAttribute('src') || '').trim();
      if (rawSrc && !/^(?:https?:\/\/|data:|blob:)/i.test(rawSrc)) {
        event.preventDefault();
        onNavigateInternalFileRef.current(rawSrc);
        return;
      }
    }
    const anchor = target?.closest?.('a');
    if (!anchor) return;
    const href = anchor.getAttribute('href')?.trim();
    if (!href) return;
    const isExternal = /^(?:https?:\/\/|mailto:)/i.test(href);
    if (isExternal) {
      anchor.setAttribute('target', '_blank');
      anchor.setAttribute('rel', 'noopener noreferrer');
      return;
    }
    if (onNavigateInternalFileRef.current) {
      event.preventDefault();
      onNavigateInternalFileRef.current(href);
    }
  }, []);

  const scrollToHeading = useCallback(
    (headingId: string, index: number) => {
      const container = scrollContainerRef.current;
      if (!container) return;
      const byId = typeof document !== 'undefined' ? document.getElementById(headingId) : null;
      const target =
        byId && container.contains(byId)
          ? byId
          : container.querySelectorAll('h1, h2, h3, h4, h5, h6')[index] ?? null;
      if (target) {
        target.scrollIntoView({ behavior: 'smooth', block: 'start' });
        setActiveHeadingId(headingId);
      }
    },
    []
  );

  const effectiveReadOnly = readOnly ?? onChange === undefined;

  return (
    <div
      className="markdown-rendered-view"
      style={{
        display: 'flex',
        flexDirection: 'row',
        width: '100%',
        height: '100%',
        minWidth: 0,
        minHeight: 0,
        overflow: 'hidden',
        position: 'relative',
        userSelect: 'text',
        WebkitUserSelect: 'text',
      }}
    >
      <div
        ref={scrollContainerRef}
        onScrollCapture={handleScrollCapture}
        onClick={handleContentClick}
        className="markdown-preview-scroll-container scroll-quiet"
        style={{
          flex: 1,
          display: 'flex',
          flexDirection: 'column',
          height: '100%',
          minWidth: 0,
          minHeight: 0,
          overflow: 'hidden',
          position: 'relative',
          boxSizing: 'border-box',
          userSelect: 'text',
          WebkitUserSelect: 'text',
        }}
      >
        <div
          aria-hidden="true"
          style={{
            position: 'absolute',
            top: 0,
            left: 0,
            width: `${scrollProgress}%`,
            height: '2px',
            backgroundColor: 'var(--accent)',
            transition: 'width 60ms linear',
            zIndex: 20,
            opacity: scrollProgress > 1 ? 0.9 : 0,
            pointerEvents: 'none',
          }}
        />

        <div
          className="markdown-preview-content"
          style={{
            flex: 1,
            width: '100%',
            height: '100%',
            minWidth: 0,
            minHeight: 0,
            boxSizing: 'border-box',
          }}
        >
          <ProMarkdownSurface
            value={text}
            onChange={onChange}
            sourcePath={relativePath}
            mode={mode}
            defaultMode={defaultMode}
            onModeChange={onModeChange}
            appearance={activeAppearance}
            themeName={themeName}
            resolveImageSrc={effectiveResolveImageSrc}
            onAddToChat={onAddToChat}
            readOnly={effectiveReadOnly}
          />
        </div>
      </div>

      {showOutline && (
        <>
          {isNarrow && (
            <div
              onClick={onToggleOutline}
              style={{
                position: 'absolute',
                inset: 0,
                background: 'var(--glass-backdrop-scrim)',
                zIndex: 35,
              }}
            />
          )}
          <aside
            className="markdown-outline-sidebar scroll-quiet"
            aria-label={t('tableOfContentsAria')}
            style={{
              ...(isNarrow
                ? {
                    position: 'absolute',
                    top: 0,
                    right: 0,
                    bottom: 0,
                    width: '250px',
                    boxShadow: 'var(--glass-shadow)',
                    zIndex: 40,
                  }
                : {
                    width: '230px',
                    flexShrink: 0,
                    zIndex: 10,
                  }),
              display: 'flex',
              flexDirection: 'column',
              height: '100%',
              background: isNarrow
                ? 'var(--glass-overlay-bg, var(--pane))'
                : 'var(--glass-nested-bg, var(--pane))',
              borderLeft: '1px solid var(--glass-border, var(--separator))',
              overflow: 'hidden',
              boxSizing: 'border-box',
            }}
          >
            <div
              style={{
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                padding: '8px 12px',
                borderBottom: '1px solid var(--separator)',
                fontSize: 'var(--text-meta)',
                fontWeight: 600,
                color: 'var(--text-secondary)',
                textTransform: 'uppercase',
                letterSpacing: '0.5px',
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: '6px' }}>
                <ListTreeIcon size={12} />
                <span>{t('outlineLabel')}</span>
                {headings.length > 0 && (
                  <span
                    style={{
                      fontSize: 'var(--text-badge)',
                      padding: '1px 5px',
                      borderRadius: 'var(--pill-radius)',
                      background: 'var(--chip-fill)',
                      color: 'var(--text-primary)',
                    }}
                  >
                    {headings.length}
                  </span>
                )}
              </div>
              {onToggleOutline && (
                <button
                  type="button"
                  onClick={onToggleOutline}
                  title={t('closeOutline')}
                  aria-label={t('closeOutline')}
                  style={{
                    background: 'none',
                    border: 'none',
                    color: 'var(--text-secondary)',
                    cursor: 'pointer',
                    padding: '2px 4px',
                    fontSize: '14px',
                    lineHeight: 1,
                    borderRadius: 'var(--vl-radius-xs)',
                  }}
                >
                  ×
                </button>
              )}
            </div>

            <div
              className="scroll-quiet"
              style={{
                flex: 1,
                overflowY: 'auto',
                padding: '8px 6px',
                display: 'flex',
                flexDirection: 'column',
                gap: '2px',
              }}
            >
              {headings.length === 0 ? (
                <div
                  style={{
                    padding: '16px 12px',
                    color: 'var(--text-tertiary)',
                    fontSize: 'var(--text-meta)',
                    textAlign: 'center',
                  }}
                >
                  {t('noHeadingsInDoc')}
                </div>
              ) : (
                headings.map((h, idx) => {
                  const isActive = activeHeadingId === h.id;
                  const indent = h.level === 1 ? 6 : h.level === 2 ? 14 : 22;
                  return (
                    <button
                      key={h.id}
                      type="button"
                      onClick={() => scrollToHeading(h.id, idx)}
                      title={h.text}
                      style={{
                        textAlign: 'left',
                        border: 'none',
                        background: isActive ? 'var(--hover-fill)' : 'transparent',
                        color: isActive ? 'var(--accent)' : 'var(--text-secondary)',
                        fontWeight: isActive ? 600 : h.level === 1 ? 500 : 400,
                        fontSize: 'var(--text-meta)',
                        padding: `5px 8px 5px ${indent}px`,
                        borderRadius: 'var(--vl-radius-xs)',
                        cursor: 'pointer',
                        whiteSpace: 'nowrap',
                        overflow: 'hidden',
                        textOverflow: 'ellipsis',
                        display: 'block',
                        width: '100%',
                        transition: 'all 120ms ease',
                      }}
                    >
                      {h.text}
                    </button>
                  );
                })
              )}
            </div>
          </aside>
        </>
      )}
    </div>
  );
};

export const MarkdownPreviewPane = React.memo(MarkdownPreviewPaneInner);
