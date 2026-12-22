import React, { useEffect, useRef, useState, useId } from 'react';
import DOMPurify from 'dompurify';
import type mermaidType from 'mermaid';
import { Maximize2, Minimize2 } from 'lucide-react';
import { translate, useMessages } from '../../lib/i18n';
import { modsSecondaryAndArgosUiMessages } from '../../lib/i18n/messages/modsSecondaryAndArgosUi';
import { CopyIcon, CheckIcon } from '../views/chat/ChatIcons';

let mermaidModulePromise: Promise<typeof mermaidType> | null = null;
function loadMermaid(): Promise<typeof mermaidType> {
  if (!mermaidModulePromise) {
    mermaidModulePromise = import('mermaid').then((m) => m.default);
  }
  return mermaidModulePromise;
}

function readCssToken(name: string, fallback: string): string {
  if (typeof document === 'undefined') return fallback;
  const value = getComputedStyle(document.documentElement).getPropertyValue(name).trim();
  return value || fallback;
}

// Initialize mermaid with active theme tokens
function initMermaid(mermaid: typeof mermaidType, isLight: boolean) {
  const background = readCssToken('--pane', isLight ? '#ffffff' : '#141414');
  const secondaryColor = readCssToken('--composer', isLight ? '#f3f4f6' : '#1c1c1c');
  const tertiaryColor = readCssToken('--menu-plate', isLight ? '#ffffff' : '#22242a');
  const primaryColor = readCssToken('--accent', isLight ? '#3b82f6' : '#5c8fff');
  const primaryTextColor = readCssToken('--text-primary', isLight ? '#1f2937' : '#f8fafc');
  const lineColor = readCssToken('--text-secondary', isLight ? '#6b7280' : '#94a3b8');

  mermaid.initialize({
    startOnLoad: false,
    securityLevel: 'strict',
    theme: isLight ? 'default' : 'dark',
    themeVariables: isLight
      ? {
          fontFamily: 'var(--font-sans, system-ui, -apple-system, sans-serif)',
          fontSize: '13px',
          background,
          primaryColor,
          primaryTextColor,
          primaryBorderColor: primaryColor,
          lineColor,
          secondaryColor,
          tertiaryColor,
        }
      : {
          fontFamily: 'var(--font-sans, system-ui, -apple-system, sans-serif)',
          fontSize: '13px',
          darkMode: true,
          background,
          primaryColor: secondaryColor,
          primaryTextColor,
          primaryBorderColor: primaryColor,
          lineColor,
          secondaryColor: background,
          tertiaryColor,
        },
    flowchart: {
      useMaxWidth: true,
      htmlLabels: false,
      curve: 'basis',
    },
    sequence: {
      useMaxWidth: true,
    },
    gantt: {
      useMaxWidth: true,
    },
  });
}

const MERMAID_FORBIDDEN_TAGS = new Set(['script', 'iframe', 'object', 'embed']);
const MERMAID_UNSAFE_URI_RE = /^(?:javascript|vbscript|data\s*:\s*text\/html):/i;

/**
 * Sanitizes Mermaid-rendered SVG output to prevent XSS via embedded HTML/script payloads.
 */
export function sanitizeMermaidSvg(svg: string): string {
  if (!svg) return '';
  let purified = svg;
  if (DOMPurify && typeof DOMPurify.sanitize === 'function') {
    purified = DOMPurify.sanitize(svg, {
      USE_PROFILES: { svg: true, svgFilters: true },
      ADD_TAGS: ['foreignObject'],
      FORBID_TAGS: ['script', 'iframe', 'object', 'embed'],
      FORBID_ATTR: ['onerror', 'onload', 'onclick', 'onmouseover', 'onfocus'],
    });
  }

  if (typeof DOMParser !== 'undefined') {
    try {
      const doc = new DOMParser().parseFromString(purified, 'image/svg+xml');
      const parseError = doc.querySelector('parsererror');
      if (!parseError && doc.documentElement) {
        for (const tag of MERMAID_FORBIDDEN_TAGS) {
          doc.documentElement.querySelectorAll(tag).forEach((el) => el.remove());
        }
        const allElements = [doc.documentElement, ...Array.from(doc.documentElement.querySelectorAll('*'))];
        for (const el of allElements) {
          for (const attr of Array.from(el.attributes)) {
            const name = attr.name.toLowerCase();
            const val = attr.value.replace(/[\u0000-\u001F\u007F\s]/g, '').toLowerCase();
            if (name.startsWith('on')) {
              el.removeAttribute(attr.name);
            } else if ((name === 'href' || name === 'xlink:href') && MERMAID_UNSAFE_URI_RE.test(val)) {
              el.removeAttribute(attr.name);
            }
          }
        }
        return new XMLSerializer().serializeToString(doc.documentElement);
      }
    } catch {
      // Fall through to regex sanitization if DOMParser fails
    }
  }

  return purified
    .replace(/<(script|iframe|object|embed)\b[^>]*>[\s\S]*?<\/\1>/gi, '')
    .replace(/<(script|iframe|object|embed)\b[^>]*\/?>/gi, '')
    .replace(/\son[a-z]+\s*=\s*(?:"[^"]*"|'[^']*'|[^\s>]+)/gi, '')
    .replace(/\s(?:xlink:)?href\s*=\s*(?:"\s*javascript:[^"]*"|'\s*javascript:[^']*')/gi, '');
}

export interface MermaidDiagramProps {
  code: string;
  className?: string;
}

export const MermaidDiagram: React.FC<MermaidDiagramProps> = ({ code, className = '' }) => {
  const { t } = useMessages(modsSecondaryAndArgosUiMessages);
  const [svgHtml, setSvgHtml] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<'diagram' | 'code'>('diagram');
  const [copied, setCopied] = useState(false);
  const [copiedSvg, setCopiedSvg] = useState(false);
  const [zoomPct, setZoomPct] = useState(100);
  const [expanded, setExpanded] = useState(false);
  const [themeTick, setThemeTick] = useState(0);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const rawId = useId().replace(/[:]/g, '_');
  const diagramId = `mermaid_${rawId}`;

  const cleanCode = code.trim();

  useEffect(() => {
    if (!expanded) return undefined;
    const onKeyDown = (ev: KeyboardEvent) => {
      if (ev.key === 'Escape') setExpanded(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [expanded]);

  useEffect(() => {
    const handleThemeChange = () => setThemeTick((t) => t + 1);
    window.addEventListener('kite:theme-changed', handleThemeChange);
    return () => window.removeEventListener('kite:theme-changed', handleThemeChange);
  }, []);

  useEffect(() => {
    if (!cleanCode) {
      setSvgHtml(null);
      setError(null);
      return;
    }

    let isMounted = true;
    const isLight = typeof document !== 'undefined' && document.documentElement.getAttribute('data-theme') === 'light';

    const renderDiagram = async () => {
      try {
        const mermaid = await loadMermaid();
        if (!isMounted) return;
        initMermaid(mermaid, isLight);

        // Clear any old error elements mermaid might have appended to document.body
        const oldErr = document.getElementById(`d${diagramId}`);
        if (oldErr) oldErr.remove();

        // Render to SVG and sanitize before injecting into DOM
        const { svg } = await mermaid.render(diagramId, cleanCode);
        const safeSvg = sanitizeMermaidSvg(svg);
        if (isMounted) {
          setSvgHtml(safeSvg);
          setError(null);
        }
      } catch (err: any) {
        // Clean up error element injected by mermaid
        const errEl = document.getElementById(`d${diagramId}`);
        if (errEl) errEl.remove();

        if (isMounted) {
          setError(
            err?.message || translate(modsSecondaryAndArgosUiMessages, 'mermaidRenderFailed')
          );
          setSvgHtml(null);
        }
      }
    };

    void renderDiagram();

    return () => {
      isMounted = false;
      const errEl = document.getElementById(`d${diagramId}`);
      if (errEl) errEl.remove();
    };
  }, [cleanCode, diagramId, themeTick]);

  const handleCopy = () => {
    void navigator.clipboard.writeText(cleanCode);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const handleCopySvg = () => {
    if (!svgHtml) return;
    void navigator.clipboard.writeText(svgHtml);
    setCopiedSvg(true);
    setTimeout(() => setCopiedSvg(false), 2000);
  };

  const adjustZoom = (delta: number) => {
    setZoomPct((prev) => Math.max(50, Math.min(200, prev + delta)));
  };

  const toolbarBtnStyle: React.CSSProperties = {
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    gap: '4px',
    minWidth: '22px',
    height: '22px',
    padding: '0 6px',
    borderRadius: 'var(--vl-radius-xs, 4px)',
    border: '1px solid var(--glass-border, var(--block-stroke))',
    background: 'transparent',
    color: 'inherit',
    cursor: 'pointer',
    fontSize: '10.5px',
  };

  const diagramBody = (
    <div style={{ padding: '16px', overflow: 'auto', textAlign: 'center', flex: expanded ? '1 1 auto' : undefined }}>
      {error ? (
        <div>
          <div
            style={{
              color: 'var(--status-failed)',
              fontSize: '11.5px',
              marginBottom: '8px',
              textAlign: 'left',
            }}
          >
            ⚠️ {t('mermaidRenderErrorFallback', { error })}
          </div>
          <pre
            style={{
              textAlign: 'left',
              margin: 0,
              padding: '10px',
              background: 'var(--glass-code-bg, var(--terminal-canvas))',
              border: '1px solid var(--glass-border, var(--block-stroke))',
              borderRadius: 'var(--control-radius, 8px)',
              fontFamily: 'var(--font-mono, monospace)',
              fontSize: '11.5px',
              overflowX: 'auto',
              color: 'var(--text-secondary)',
            }}
          >
            <code>{cleanCode}</code>
          </pre>
        </div>
      ) : viewMode === 'code' ? (
        <pre
          style={{
            textAlign: 'left',
            margin: 0,
            padding: '10px',
            background: 'var(--glass-code-bg, var(--terminal-canvas))',
            border: '1px solid var(--glass-border, var(--block-stroke))',
            borderRadius: 'var(--control-radius, 8px)',
            fontFamily: 'var(--font-mono, monospace)',
            fontSize: '11.5px',
            overflowX: 'auto',
            color: 'var(--text-secondary)',
          }}
        >
          <code>{cleanCode}</code>
        </pre>
      ) : svgHtml ? (
        <div
          ref={containerRef}
          className="mermaid-svg-wrapper"
          dangerouslySetInnerHTML={{ __html: svgHtml }}
          style={{
            display: 'inline-flex',
            justifyContent: 'center',
            minWidth: '100%',
            minHeight: '80px',
            transform: zoomPct === 100 ? undefined : `scale(${zoomPct / 100})`,
            transformOrigin: 'top center',
            transition: 'transform 120ms ease',
          }}
        />
      ) : (
        <div
          style={{
            color: 'var(--text-secondary)',
            fontSize: '12px',
            padding: '20px',
          }}
        >
          {t('mermaidGenerating')}
        </div>
      )}
    </div>
  );

  const cardNode = (
    <div
      className={`mermaid-container ${className}`}
      style={{
        margin: expanded ? 0 : '14px 0',
        borderRadius: 'var(--card-radius, 12px)',
        border: '1px solid var(--glass-border, var(--block-stroke))',
        background: 'var(--glass-elevated-bg, var(--block-fill, var(--pane)))',
        overflow: 'hidden',
        maxWidth: '100%',
        width: expanded ? '100%' : undefined,
        height: expanded ? '100%' : undefined,
        display: expanded ? 'flex' : undefined,
        flexDirection: expanded ? 'column' : undefined,
        boxSizing: 'border-box',
      }}
    >
      <div
        className="mermaid-toolbar"
        style={{
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'space-between',
          flexWrap: 'wrap',
          gap: '8px',
          padding: '6px 12px',
          background: 'var(--block-fill, var(--chip-fill))',
          borderBottom: '1px solid var(--glass-border, var(--block-stroke))',
          fontSize: '11px',
          color: 'var(--text-secondary)',
          userSelect: 'none',
          WebkitUserSelect: 'none',
        }}
      >
        <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
          <span style={{ fontWeight: 600, color: 'var(--text-primary)' }}>
            {t('mermaidDiagramTitle')}
          </span>
          {!error && (
            <div
              style={{
                display: 'inline-flex',
                background: 'var(--glass-nested-bg, var(--chip-fill))',
                border: '1px solid var(--glass-border, var(--block-stroke))',
                borderRadius: 'var(--vl-radius-sm, 6px)',
                padding: '2px',
                gap: '2px',
              }}
            >
              <button
                type="button"
                onClick={() => setViewMode('diagram')}
                style={{
                  padding: '2px 8px',
                  borderRadius: 'var(--vl-radius-xs, 4px)',
                  border: 'none',
                  fontSize: '10.5px',
                  cursor: 'pointer',
                  background: viewMode === 'diagram' ? 'var(--accent-fill, var(--accent))' : 'transparent',
                  color: viewMode === 'diagram' ? 'var(--accent-on-fill, var(--pane))' : 'inherit',
                  fontWeight: viewMode === 'diagram' ? 600 : 400,
                  transition: 'all 0.15s ease',
                }}
              >
                {t('mermaidViewDiagram')}
              </button>
              <button
                type="button"
                onClick={() => setViewMode('code')}
                style={{
                  padding: '2px 8px',
                  borderRadius: 'var(--vl-radius-xs, 4px)',
                  border: 'none',
                  fontSize: '10.5px',
                  cursor: 'pointer',
                  background: viewMode === 'code' ? 'var(--accent-fill, var(--accent))' : 'transparent',
                  color: viewMode === 'code' ? 'var(--accent-on-fill, var(--pane))' : 'inherit',
                  fontWeight: viewMode === 'code' ? 600 : 400,
                  transition: 'all 0.15s ease',
                }}
              >
                {t('mermaidViewCode')}
              </button>
            </div>
          )}
        </div>

        <div style={{ display: 'inline-flex', alignItems: 'center', gap: '4px' }}>
          {!error && viewMode === 'diagram' && svgHtml ? (
            <>
              <button
                type="button"
                onClick={() => adjustZoom(-25)}
                disabled={zoomPct <= 50}
                style={toolbarBtnStyle}
                aria-label="Zoom out"
                title="Zoom out"
                data-testid="mermaid-zoom-out"
              >
                -
              </button>
              <span
                style={{
                  minWidth: '34px',
                  textAlign: 'center',
                  fontFamily: 'var(--font-mono, monospace)',
                  fontSize: '10.5px',
                }}
                data-testid="mermaid-zoom-label"
              >
                {zoomPct}%
              </span>
              <button
                type="button"
                onClick={() => adjustZoom(25)}
                disabled={zoomPct >= 200}
                style={toolbarBtnStyle}
                aria-label="Zoom in"
                title="Zoom in"
                data-testid="mermaid-zoom-in"
              >
                +
              </button>
              <button
                type="button"
                onClick={() => setZoomPct(100)}
                style={toolbarBtnStyle}
                aria-label="Fit diagram"
                title="Fit diagram"
                data-testid="mermaid-zoom-fit"
              >
                Fit
              </button>
              <button
                type="button"
                onClick={handleCopySvg}
                style={toolbarBtnStyle}
                title="Copy SVG"
                data-testid="mermaid-copy-svg"
              >
                {copiedSvg ? (
                  <CheckIcon size={11} style={{ color: 'var(--status-running)' }} />
                ) : (
                  <CopyIcon size={11} />
                )}
                <span>{copiedSvg ? t('copied') : 'SVG'}</span>
              </button>
              <button
                type="button"
                onClick={() => setExpanded((prev) => !prev)}
                style={toolbarBtnStyle}
                aria-label={expanded ? 'Close fullscreen' : 'Expand diagram'}
                title={expanded ? 'Close fullscreen' : 'Expand diagram'}
                data-testid="mermaid-expand-btn"
              >
                {expanded ? (
                  <Minimize2 size={11} aria-hidden="true" />
                ) : (
                  <Maximize2 size={11} aria-hidden="true" />
                )}
              </button>
            </>
          ) : null}

          <button
            type="button"
            onClick={handleCopy}
            style={{
              display: 'inline-flex',
              alignItems: 'center',
              gap: '4px',
              background: 'none',
              border: 'none',
              color: 'inherit',
              cursor: 'pointer',
              fontSize: 'inherit',
              padding: '0 4px',
            }}
            title={t('mermaidCopySourceTitle')}
          >
            {copied ? (
              <CheckIcon size={12} style={{ color: 'var(--status-running)' }} />
            ) : (
              <CopyIcon size={12} />
            )}
            <span>{copied ? t('copied') : t('copy')}</span>
          </button>
        </div>
      </div>

      {diagramBody}
    </div>
  );

  if (expanded) {
    return (
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t('mermaidDiagramTitle')}
        data-testid="mermaid-expanded-modal"
        style={{
          position: 'fixed',
          inset: 0,
          zIndex: 60,
          padding: '16px',
          background: 'var(--glass-modal-scrim, var(--bg))',
          backdropFilter: 'blur(6px)',
          display: 'flex',
          flexDirection: 'column',
          boxSizing: 'border-box',
        }}
      >
        {cardNode}
      </div>
    );
  }

  return cardNode;
};
