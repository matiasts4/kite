import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Check,
  Code2,
  Copy,
  ExternalLink,
  Image as ImageIcon,
  Monitor,
  Play,
  Send,
  Smartphone,
  Sparkles,
  Tablet,
  X,
} from 'lucide-react';
import { useMessages } from '../../../lib/i18n';
import { modsPrimaryMessages } from '../../../lib/i18n/messages/modsPrimary';
import { isTauriEnvironment, startLocalHtmlPreview } from '../../../lib/ipc';
import { readShowLocalHtml, readShowLocalImage } from '../../../lib/ipc/showCanvas';
import { preparePrototypeSrcDoc } from '../../../lib/security/htmlSandboxCsp';
import type {
  ShowAnswerRequest,
  ShowPrototypeBlock as ShowPrototypeBlockType,
  ShowPrototypeViewport,
} from '../../../lib/show/types';
import './show-prototype.css';

type PrototypeViewMode = 'live' | 'screenshot' | 'html';

const VIEWPORT_WIDTHS: Record<ShowPrototypeViewport, number> = {
  desktop: 1280,
  tablet: 768,
  mobile: 390,
};

const VIEWPORT_DEFAULT_HEIGHTS: Record<ShowPrototypeViewport, number> = {
  desktop: 760,
  tablet: 900,
  mobile: 760,
};

export interface ShowPrototypeBlockProps {
  block: ShowPrototypeBlockType;
  submitting?: boolean;
  onSubmitAnswer?: (
    request: Omit<ShowAnswerRequest, 'threadId' | 'pane' | 'blockIndex'>
  ) => Promise<void> | void;
  onOpenBrowserUrl?: (url: string, title?: string) => void;
  onExportBrowser?: () => void;
}

export const ShowPrototypeBlock: React.FC<ShowPrototypeBlockProps> = ({
  block,
  submitting = false,
  onSubmitAnswer,
  onOpenBrowserUrl,
  onExportBrowser,
}) => {
  const { t } = useMessages(modsPrimaryMessages);

  const screenshotSource = block.screenshotUrl?.trim() || block.screenshotPath?.trim() || '';
  const hasScreenshot = Boolean(screenshotSource);

  const [mode, setMode] = useState<PrototypeViewMode>('live');
  const [viewport, setViewport] = useState<ShowPrototypeViewport>(block.viewport ?? 'desktop');
  const [htmlContent, setHtmlContent] = useState<string>(block.html ?? '');
  const [htmlLoading, setHtmlLoading] = useState<boolean>(false);
  const [htmlError, setHtmlError] = useState<string | null>(null);

  const [screenshotResolved, setScreenshotResolved] = useState<string | null>(null);
  const [screenshotLoading, setScreenshotLoading] = useState<boolean>(false);
  const [screenshotError, setScreenshotError] = useState<string | null>(null);

  const [copiedHtml, setCopiedHtml] = useState<boolean>(false);
  const [feedbackOpen, setFeedbackOpen] = useState<boolean>(false);
  const [feedbackNote, setFeedbackNote] = useState<string>('');
  const [stageWidth, setStageWidth] = useState<number>(480);

  const stageRef = useRef<HTMLDivElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setViewport(block.viewport ?? 'desktop');
  }, [block.viewport]);

  useEffect(() => {
    let active = true;
    if (typeof block.html === 'string' && block.html.length > 0) {
      setHtmlContent(block.html);
      setHtmlError(null);
      setHtmlLoading(false);
      return () => {
        active = false;
      };
    }

    const htmlPath = block.htmlPath?.trim();
    if (!htmlPath) {
      setHtmlContent('');
      setHtmlError(null);
      setHtmlLoading(false);
      if (hasScreenshot) {
        setMode('screenshot');
      }
      return () => {
        active = false;
      };
    }

    setHtmlLoading(true);
    setHtmlError(null);
    readShowLocalHtml(htmlPath)
      .then((content) => {
        if (!active) return;
        setHtmlContent(content);
        setHtmlLoading(false);
      })
      .catch((err) => {
        if (!active) return;
        const msg = err instanceof Error ? err.message : String(err);
        console.warn('[ShowPrototypeBlock] Failed loading local prototype HTML:', err);
        setHtmlContent('');
        setHtmlError(msg);
        setHtmlLoading(false);
        if (hasScreenshot) {
          setMode('screenshot');
        }
      });

    return () => {
      active = false;
    };
  }, [block.html, block.htmlPath, hasScreenshot]);

  useEffect(() => {
    if (!hasScreenshot || mode !== 'screenshot') return undefined;
    let active = true;
    setScreenshotLoading(true);
    setScreenshotError(null);
    readShowLocalImage(screenshotSource)
      .then((resolved) => {
        if (!active) return;
        setScreenshotResolved(resolved);
        setScreenshotLoading(false);
      })
      .catch((err) => {
        if (!active) return;
        const msg = err instanceof Error ? err.message : String(err);
        console.warn('[ShowPrototypeBlock] Failed loading prototype screenshot:', err);
        setScreenshotError(msg);
        setScreenshotLoading(false);
      });
    return () => {
      active = false;
    };
  }, [hasScreenshot, mode, screenshotSource]);

  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const measure = () => {
      const w = el.clientWidth;
      if (w > 0) setStageWidth(w);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  useEffect(() => {
    return () => {
      if (copyTimerRef.current !== null) {
        window.clearTimeout(copyTimerRef.current);
      }
    };
  }, []);

  const preparedSrcDoc = useMemo(() => {
    if (!htmlContent) return '';
    return preparePrototypeSrcDoc(htmlContent, Boolean(block.allowExternalAssets));
  }, [block.allowExternalAssets, htmlContent]);

  const targetWidth =
    viewport === 'desktop' && typeof block.width === 'number' && block.width >= 320
      ? block.width
      : VIEWPORT_WIDTHS[viewport];
  const targetHeight =
    typeof block.height === 'number' && block.height >= 200
      ? block.height
      : VIEWPORT_DEFAULT_HEIGHTS[viewport];
  const scale = Math.min(1, Math.max(0.2, stageWidth / targetWidth));
  const scaledWidth = Math.round(targetWidth * scale);
  const scaledHeight = Math.round(targetHeight * scale);

  const handleCopyHtml = async () => {
    if (!htmlContent) return;
    try {
      await navigator.clipboard?.writeText(htmlContent);
      setCopiedHtml(true);
      if (copyTimerRef.current !== null) window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = window.setTimeout(() => setCopiedHtml(false), 1800);
    } catch (err) {
      console.warn('[ShowPrototypeBlock] Failed copying prototype HTML:', err);
    }
  };

  const canOpenBrowser = Boolean(
    (onOpenBrowserUrl && block.htmlPath?.trim()) || onExportBrowser
  );

  const handleOpenBrowser = async () => {
    const htmlPath = block.htmlPath?.trim();
    if (onOpenBrowserUrl && htmlPath) {
      if (!isTauriEnvironment()) {
        setHtmlError('Opening local HTML in the built-in browser requires the desktop app.');
        return;
      }
      try {
        const session = await startLocalHtmlPreview({ path: htmlPath });
        onOpenBrowserUrl(session.url, block.title);
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        setHtmlError(msg || 'Failed to start local preview server.');
      }
      return;
    }
    onExportBrowser?.();
  };

  const handleImplement = () => {
    if (!onSubmitAnswer || submitting) return;
    void onSubmitAnswer({
      kind: 'prototype',
      prototypeAction: 'implement',
      prototypeLabel:
        block.variantLabel || block.title || block.screenId || t('showPrototypeImplementBtn'),
      screenId: block.screenId,
      variantLabel: block.variantLabel,
      htmlPath: block.htmlPath,
      screenshotPath: block.screenshotPath,
    });
  };

  const handleSubmitFeedback = (event: React.FormEvent) => {
    event.preventDefault();
    const note = feedbackNote.trim();
    if (!note || !onSubmitAnswer || submitting) return;
    void onSubmitAnswer({
      kind: 'prototype',
      prototypeAction: 'feedback',
      prototypeLabel: block.variantLabel || block.title || block.screenId || note,
      note,
      screenId: block.screenId,
      variantLabel: block.variantLabel,
      htmlPath: block.htmlPath,
      screenshotPath: block.screenshotPath,
    });
    setFeedbackNote('');
    setFeedbackOpen(false);
  };

  return (
    <section className="show-block show-prototype" data-testid="show-prototype-block">
      <div className="show-prototype__toolbar">
        <div
          className="show-prototype__segmented"
          role="group"
          aria-label={t('showPrototypeModeAria')}
        >
          <button
            type="button"
            className={`show-prototype__seg-btn${mode === 'live' ? ' show-prototype__seg-btn--active' : ''}`}
            aria-pressed={mode === 'live'}
            onClick={() => setMode('live')}
            data-testid="show-prototype-mode-live"
          >
            <Play size={11} aria-hidden="true" />
            <span>{t('showPrototypeModeLive')}</span>
          </button>
          {hasScreenshot ? (
            <button
              type="button"
              className={`show-prototype__seg-btn${mode === 'screenshot' ? ' show-prototype__seg-btn--active' : ''}`}
              aria-pressed={mode === 'screenshot'}
              onClick={() => setMode('screenshot')}
              data-testid="show-prototype-mode-screenshot"
            >
              <ImageIcon size={11} aria-hidden="true" />
              <span>{t('showPrototypeModeScreenshot')}</span>
            </button>
          ) : null}
          <button
            type="button"
            className={`show-prototype__seg-btn${mode === 'html' ? ' show-prototype__seg-btn--active' : ''}`}
            aria-pressed={mode === 'html'}
            onClick={() => setMode('html')}
            data-testid="show-prototype-mode-html"
          >
            <Code2 size={11} aria-hidden="true" />
            <span>{t('showPrototypeModeHtml')}</span>
          </button>
        </div>

        {mode === 'live' ? (
          <div
            className="show-prototype__segmented"
            role="group"
            aria-label={t('showPrototypeViewportAria')}
          >
            <button
              type="button"
              className={`show-prototype__seg-btn${viewport === 'desktop' ? ' show-prototype__seg-btn--active' : ''}`}
              aria-pressed={viewport === 'desktop'}
              onClick={() => setViewport('desktop')}
              data-testid="show-prototype-vp-desktop"
            >
              <Monitor size={11} aria-hidden="true" />
              <span>{t('showPrototypeViewportDesktop')}</span>
            </button>
            <button
              type="button"
              className={`show-prototype__seg-btn${viewport === 'tablet' ? ' show-prototype__seg-btn--active' : ''}`}
              aria-pressed={viewport === 'tablet'}
              onClick={() => setViewport('tablet')}
              data-testid="show-prototype-vp-tablet"
            >
              <Tablet size={11} aria-hidden="true" />
              <span>{t('showPrototypeViewportTablet')}</span>
            </button>
            <button
              type="button"
              className={`show-prototype__seg-btn${viewport === 'mobile' ? ' show-prototype__seg-btn--active' : ''}`}
              aria-pressed={viewport === 'mobile'}
              onClick={() => setViewport('mobile')}
              data-testid="show-prototype-vp-mobile"
            >
              <Smartphone size={11} aria-hidden="true" />
              <span>{t('showPrototypeViewportMobile')}</span>
            </button>
          </div>
        ) : null}

        <div className="show-prototype__toolbar-actions">
          <button
            type="button"
            className="show-prototype__tool-btn"
            disabled={!htmlContent}
            onClick={handleCopyHtml}
            data-testid="show-prototype-copy-html"
          >
            {copiedHtml ? <Check size={11} aria-hidden="true" /> : <Copy size={11} aria-hidden="true" />}
            <span>{copiedHtml ? t('showPrototypeCopiedHtml') : t('showPrototypeCopyHtml')}</span>
          </button>
          {canOpenBrowser ? (
            <button
              type="button"
              className="show-prototype__tool-btn"
              onClick={handleOpenBrowser}
              data-testid="show-prototype-open-browser"
            >
              <ExternalLink size={11} aria-hidden="true" />
              <span>{t('showPrototypeOpenBrowser')}</span>
            </button>
          ) : null}
        </div>
      </div>

      {htmlError ? (
        <div role="alert" className="show-toast show-toast--error" data-testid="show-prototype-error">
          {t('showPrototypeLoadError', { error: htmlError })}
        </div>
      ) : null}

      <div ref={stageRef} className="show-prototype__stage">
        {mode === 'live' ? (
          htmlLoading ? (
            <p className="show-prototype__status-note">{t('showPrototypeLoadingHtml')}</p>
          ) : preparedSrcDoc ? (
            <div
              className="show-prototype__scaler"
              style={{ width: `${scaledWidth}px`, height: `${scaledHeight}px` }}
            >
              <iframe
                title={block.title || t('showPrototypeIframeTitle')}
                sandbox="allow-scripts"
                referrerPolicy="no-referrer"
                srcDoc={preparedSrcDoc}
                className="show-prototype__iframe"
                style={{
                  width: `${targetWidth}px`,
                  height: `${targetHeight}px`,
                  transform: `scale(${scale})`,
                }}
                data-testid="show-prototype-iframe"
              />
            </div>
          ) : (
            <p className="show-prototype__status-note">{t('showPrototypeEmptyHtml')}</p>
          )
        ) : null}

        {mode === 'screenshot' ? (
          <div className="show-prototype__screenshot-wrap">
            {screenshotLoading ? (
              <p className="show-prototype__status-note">{t('showImageLoading')}</p>
            ) : screenshotError ? (
              <div role="alert" className="show-toast show-toast--error">
                {t('showImageError', { error: screenshotError })}
              </div>
            ) : screenshotResolved ? (
              <img
                src={screenshotResolved}
                alt={block.title ?? block.caption ?? t('showPrototypeScreenshotAlt')}
                className="show-prototype__screenshot-img"
                data-testid="show-prototype-screenshot"
              />
            ) : null}
          </div>
        ) : null}

        {mode === 'html' ? (
          <div className="show-prototype__code-wrap" data-testid="show-prototype-html-view">
            {htmlLoading ? (
              <p className="show-prototype__status-note">{t('showPrototypeLoadingHtml')}</p>
            ) : htmlContent ? (
              <pre className="show-prototype__code">
                <code>{htmlContent}</code>
              </pre>
            ) : (
              <p className="show-prototype__status-note">{t('showPrototypeEmptyHtml')}</p>
            )}
          </div>
        ) : null}
      </div>

      {block.caption || block.source || block.variantLabel ? (
        <div className="show-prototype__meta-row">
          {block.variantLabel ? (
            <span className="show-prototype__meta-chip">
              {t('showPrototypeVariantMeta', { variant: block.variantLabel })}
            </span>
          ) : null}
          {block.source ? (
            <span className="show-prototype__meta-chip">
              {t('showPrototypeSourceMeta', { source: block.source })}
            </span>
          ) : null}
          {block.caption ? <span>{block.caption}</span> : null}
        </div>
      ) : null}

      {onSubmitAnswer ? (
        <div className="show-prototype__actions-bar">
          <div className="show-prototype__actions-row">
            <button
              type="button"
              className="primary-button show-btn"
              disabled={submitting}
              onClick={handleImplement}
              data-testid="show-prototype-implement-btn"
            >
              <Sparkles size={12} aria-hidden="true" />
              <span>
                {submitting ? t('showPrototypeImplementSending') : t('showPrototypeImplementBtn')}
              </span>
            </button>
            <button
              type="button"
              className="secondary-button show-btn"
              disabled={submitting}
              onClick={() => setFeedbackOpen((prev) => !prev)}
              data-testid="show-prototype-feedback-toggle"
            >
              <span>{t('showPrototypeFeedbackBtn')}</span>
            </button>
          </div>

          {feedbackOpen ? (
            <form className="show-prototype__feedback-row" onSubmit={handleSubmitFeedback}>
              <input
                type="text"
                className="ui-field show-input show-prototype__feedback-input"
                value={feedbackNote}
                onChange={(e) => setFeedbackNote(e.target.value)}
                placeholder={t('showPrototypeFeedbackPlaceholder')}
                disabled={submitting}
                data-testid="show-prototype-feedback-input"
              />
              <button
                type="submit"
                className="primary-button show-btn"
                disabled={submitting || !feedbackNote.trim()}
                data-testid="show-prototype-feedback-send"
              >
                <Send size={12} aria-hidden="true" />
                <span>{t('showPrototypeFeedbackSend')}</span>
              </button>
              <button
                type="button"
                className="ghost-button show-btn"
                onClick={() => setFeedbackOpen(false)}
              >
                <X size={12} aria-hidden="true" />
                <span>{t('showPrototypeFeedbackCancel')}</span>
              </button>
            </form>
          ) : null}
        </div>
      ) : null}
    </section>
  );
};
