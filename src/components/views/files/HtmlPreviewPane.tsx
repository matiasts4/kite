import React, { useEffect, useMemo, useRef, useState } from 'react';
import { ExternalLink, Globe, Monitor, ShieldCheck, Smartphone, Tablet } from 'lucide-react';
import { getAppLocale } from '../../../lib/i18n/core';
import { isTauriEnvironment, startLocalHtmlPreview } from '../../../lib/ipc';
import { isAbsoluteFilePath } from '../../../lib/fileTarget';
import {
  inspectHtmlExternalAssets,
  preparePrototypeSrcDoc,
} from '../../../lib/security/htmlSandboxCsp';
import { openBrowserInRightDock } from '../../../lib/terminalLinkNav';
import './html-preview-pane.css';

export type HtmlPreviewViewport = 'desktop' | 'tablet' | 'mobile';

const VIEWPORT_WIDTHS: Record<HtmlPreviewViewport, number> = {
  desktop: 1280,
  tablet: 768,
  mobile: 390,
};

const VIEWPORT_HEIGHTS: Record<HtmlPreviewViewport, number> = {
  desktop: 760,
  tablet: 960,
  mobile: 780,
};

export interface HtmlPreviewPaneProps {
  html: string;
  title: string;
  relativePath: string;
  workspaceId?: string | null;
}

export const HtmlPreviewPane: React.FC<HtmlPreviewPaneProps> = ({
  html,
  title,
  relativePath,
  workspaceId = null,
}) => {
  const isEs = getAppLocale() === 'es';
  const [viewport, setViewport] = useState<HtmlPreviewViewport>('desktop');
  const [externalOverride, setExternalOverride] = useState<{ path: string; allow: boolean } | null>(
    null
  );
  const [openingBrowser, setOpeningBrowser] = useState<boolean>(false);
  const [browserError, setBrowserError] = useState<string | null>(null);
  const [stageWidth, setStageWidth] = useState<number>(960);
  const stageRef = useRef<HTMLDivElement | null>(null);

  const assetReport = useMemo(() => inspectHtmlExternalAssets(html), [html]);
  const hasCuratedAssets = assetReport.curatedOrigins.length > 0;
  const allowExternalAssets =
    externalOverride && externalOverride.path === relativePath
      ? externalOverride.allow
      : hasCuratedAssets;
  const hasBlockedCuratedAssets = !allowExternalAssets && hasCuratedAssets;
  const hasUnresolvedSandboxAssets =
    assetReport.hasRelativeAssets || assetReport.blockedExternalOrigins.length > 0;

  useEffect(() => {
    const el = stageRef.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const measure = () => {
      const next = Math.max(0, el.clientWidth - 20);
      if (next > 0) setStageWidth(next);
    };
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const preparedSrcDoc = useMemo(
    () => preparePrototypeSrcDoc(html, allowExternalAssets),
    [html, allowExternalAssets]
  );

  const isDesktop = viewport === 'desktop';
  const targetWidth = VIEWPORT_WIDTHS[viewport];
  const targetHeight = VIEWPORT_HEIGHTS[viewport];
  const scale = isDesktop ? 1 : Math.min(1, Math.max(0.25, stageWidth / targetWidth));
  const scaledWidth = Math.round(targetWidth * scale);
  const scaledHeight = Math.round(targetHeight * scale);

  const handleOpenInBrowser = async () => {
    if (openingBrowser) return;
    setBrowserError(null);
    if (!isTauriEnvironment()) {
      setBrowserError(
        isEs
          ? 'Abrir HTML local en el navegador requiere la app de escritorio.'
          : 'Opening local HTML in the built-in browser requires the desktop app.'
      );
      return;
    }
    setOpeningBrowser(true);
    try {
      const params = isAbsoluteFilePath(relativePath)
        ? { workspaceId, path: relativePath }
        : { workspaceId, relativePath };
      const session = await startLocalHtmlPreview(params);
      openBrowserInRightDock({
        url: session.url,
        workspaceId,
      });
    } catch (err) {
      const msg =
        err instanceof Error && err.message.trim()
          ? err.message.trim()
          : typeof err === 'string' && err.trim()
            ? err.trim()
            : isEs
              ? 'No se pudo iniciar la vista previa local.'
              : 'Could not start local preview server.';
      setBrowserError(msg);
    } finally {
      setOpeningBrowser(false);
    }
  };

  return (
    <div className="html-preview-pane" data-testid="html-preview-pane">
      <div className="html-preview-pane__toolbar">
        <div
          className="html-preview-pane__segmented"
          role="group"
          aria-label={isEs ? 'Tamaño de vista previa' : 'Preview viewport'}
        >
          <button
            type="button"
            className={`html-preview-pane__seg-btn${viewport === 'desktop' ? ' html-preview-pane__seg-btn--active' : ''}`}
            aria-pressed={viewport === 'desktop'}
            data-testid="html-preview-vp-desktop"
            onClick={() => setViewport('desktop')}
          >
            <Monitor size={12} aria-hidden="true" />
            <span>{isEs ? 'Escritorio' : 'Desktop'}</span>
          </button>
          <button
            type="button"
            className={`html-preview-pane__seg-btn${viewport === 'tablet' ? ' html-preview-pane__seg-btn--active' : ''}`}
            aria-pressed={viewport === 'tablet'}
            data-testid="html-preview-vp-tablet"
            onClick={() => setViewport('tablet')}
          >
            <Tablet size={12} aria-hidden="true" />
            <span>Tablet</span>
          </button>
          <button
            type="button"
            className={`html-preview-pane__seg-btn${viewport === 'mobile' ? ' html-preview-pane__seg-btn--active' : ''}`}
            aria-pressed={viewport === 'mobile'}
            data-testid="html-preview-vp-mobile"
            onClick={() => setViewport('mobile')}
          >
            <Smartphone size={12} aria-hidden="true" />
            <span>{isEs ? 'Móvil' : 'Mobile'}</span>
          </button>
        </div>

        <div className="html-preview-pane__group">
          <button
            type="button"
            className={`html-preview-pane__tool-btn${allowExternalAssets ? ' html-preview-pane__tool-btn--active' : ''}`}
            aria-pressed={allowExternalAssets}
            data-testid="html-preview-external-cdn-toggle"
            title={
              isEs
                ? 'Permite Tailwind CDN, Google Fonts e imágenes HTTPS permitidas'
                : 'Allow curated Tailwind CDN, Google Fonts, and HTTPS images'
            }
            onClick={() =>
              setExternalOverride({ path: relativePath, allow: !allowExternalAssets })
            }
          >
            {allowExternalAssets ? (
              <Globe size={12} aria-hidden="true" />
            ) : (
              <ShieldCheck size={12} aria-hidden="true" />
            )}
            <span>
              {allowExternalAssets
                ? isEs
                  ? 'CDN externos: ON'
                  : 'External CDN: ON'
                : isEs
                  ? 'Sandbox estricto'
                  : 'Strict sandbox'}
            </span>
          </button>

          <button
            type="button"
            className="html-preview-pane__tool-btn"
            disabled={openingBrowser}
            data-testid="html-preview-open-browser"
            onClick={() => void handleOpenInBrowser()}
          >
            <ExternalLink size={12} aria-hidden="true" />
            <span>
              {openingBrowser
                ? isEs
                  ? 'Abriendo…'
                  : 'Opening…'
                : isEs
                  ? 'Abrir en Browser de Kite'
                  : 'Open in Kite Browser'}
            </span>
          </button>
        </div>
      </div>

      {browserError ? (
        <p className="html-preview-pane__error" role="alert" data-testid="html-preview-error">
          {browserError}
        </p>
      ) : null}

      {hasBlockedCuratedAssets || hasUnresolvedSandboxAssets ? (
        <div
          className="html-preview-pane__notice"
          role="status"
          data-testid="html-preview-notice"
        >
          <span>
            {hasBlockedCuratedAssets
              ? isEs
                ? 'Estilos o fuentes externas están bloqueados en modo estricto.'
                : 'External styles or fonts are blocked in strict sandbox mode.'
              : isEs
                ? 'Este HTML usa recursos locales o dominios externos bloqueados en la vista aislada.'
                : 'This HTML references local assets or external domains blocked in isolated preview.'}
          </span>
          <button
            type="button"
            className="html-preview-pane__notice-btn"
            data-testid="html-preview-notice-action"
            disabled={!hasBlockedCuratedAssets && openingBrowser}
            onClick={() => {
              if (hasBlockedCuratedAssets) {
                setExternalOverride({ path: relativePath, allow: true });
              } else {
                void handleOpenInBrowser();
              }
            }}
          >
            {hasBlockedCuratedAssets
              ? isEs
                ? 'Activar CDN externos'
                : 'Enable external CDN'
              : isEs
                ? 'Abrir en Browser de Kite'
                : 'Open in Kite Browser'}
          </button>
        </div>
      ) : null}

      <div ref={stageRef} className="html-preview-pane__stage">
        <div
          className={`html-preview-pane__scaler${isDesktop ? ' html-preview-pane__scaler--desktop' : ''}`}
          style={isDesktop ? undefined : { width: `${scaledWidth}px`, height: `${scaledHeight}px` }}
        >
          <iframe
            title={title}
            sandbox="allow-scripts"
            referrerPolicy="no-referrer"
            srcDoc={preparedSrcDoc}
            className="html-preview-pane__iframe"
            data-testid="html-preview-iframe"
            style={
              isDesktop
                ? undefined
                : {
                    width: `${targetWidth}px`,
                    height: `${targetHeight}px`,
                    transform: `scale(${scale})`,
                  }
            }
          />
        </div>
      </div>
    </div>
  );
};
