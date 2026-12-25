import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  ChevronDown,
  Download,
  ExternalLink,
  Monitor,
  MoreHorizontal,
  RotateCw,
  Search,
  Smartphone,
  Tablet,
  Trash2,
  ZoomIn,
  ZoomOut,
} from 'lucide-react';
import { useMessages } from '../../../lib/i18n';
import { browserMarketplacePanelsMessages } from '../../../lib/i18n/messages/browserMarketplacePanels';
import { useBrowserOverlayOcclusion } from '../../../lib/browserOcclusion';
import type { BrowserViewport } from './browserGeometry';

export interface BrowserViewportPreset {
  id: 'desktop' | 'iphone15' | 'pixel8' | 'ipadAir';
  mode: BrowserViewport['mode'];
  width?: number;
  height?: number;
  mobile?: boolean;
}

export interface BrowserViewportMenuProps {
  viewport: BrowserViewport;
  customDimensions?: { width: number; height: number } | null;
  onSelectViewport: (viewport: BrowserViewport) => void;
  onSelectCustomSize?: (width: number, height: number, mobile: boolean) => void;
  onResetEmulatedViewport?: () => void;
}

export const BrowserViewportMenu: React.FC<BrowserViewportMenuProps> = ({
  viewport,
  customDimensions,
  onSelectViewport,
  onSelectCustomSize,
  onResetEmulatedViewport,
}) => {
  const { t } = useMessages(browserMarketplacePanelsMessages);
  const [open, setOpen] = useState(false);
  const [widthInput, setWidthInput] = useState(String(customDimensions?.width ?? 393));
  const [heightInput, setHeightInput] = useState(String(customDimensions?.height ?? 852));
  const rootRef = useRef<HTMLDivElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  useBrowserOverlayOcclusion(open, 'browser-viewport-menu', {
    elementRef: popoverRef,
    radius: 12,
  });

  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    const onWindowBlur = () => setOpen(false);
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('blur', onWindowBlur);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('blur', onWindowBlur);
    };
  }, [open]);

  const shortLabel = customDimensions
    ? `${customDimensions.width}×${customDimensions.height}`
    : viewport.mode === 'phone'
      ? t('browserPhoneLabel')
      : viewport.mode === 'tablet'
        ? t('browserTabletLabel')
        : t('browserDesktopLabel');

  const TriggerIcon =
    viewport.mode === 'phone' || (customDimensions && customDimensions.width < 600)
      ? Smartphone
      : viewport.mode === 'tablet' ||
          (customDimensions && customDimensions.width >= 600 && customDimensions.width < 1024)
        ? Tablet
        : Monitor;

  const applyCustom = (e: React.FormEvent) => {
    e.preventDefault();
    const w = Math.max(240, Math.min(3840, Number(widthInput) || 393));
    const h = Math.max(240, Math.min(2160, Number(heightInput) || 852));
    onSelectCustomSize?.(w, h, w < 768);
    setOpen(false);
  };

  return (
    <div ref={rootRef} className="browser-menu-anchor">
      <button
        type="button"
        className={`browser-menu-trigger${viewport.mode !== 'desktop' || customDimensions ? ' browser-menu-trigger--active' : ''}`}
        data-testid="browser-viewport-menu-btn"
        aria-label={t('browserViewportMenuAria')}
        title={`${t('browserViewportMenuAria')}: ${shortLabel}`}
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        <TriggerIcon size={12} aria-hidden="true" />
        <span className="browser-menu-trigger__label">{shortLabel}</span>
        <ChevronDown size={10} aria-hidden="true" />
      </button>

      {open && (
        <div
          ref={popoverRef}
          className="browser-popover-menu"
          role="dialog"
          aria-label={t('browserViewportMenuAria')}
          data-testid="browser-viewport-popover"
        >
          <button
            type="button"
            className={`browser-popover-menu__item${viewport.mode === 'desktop' && !customDimensions ? ' browser-popover-menu__item--active' : ''}`}
            onClick={() => {
              onSelectViewport({ mode: 'desktop', landscape: false });
              onResetEmulatedViewport?.();
              setOpen(false);
            }}
          >
            <Monitor size={12} aria-hidden="true" />
            <span>{t('browserDesktopLabel')}</span>
          </button>

          <button
            type="button"
            className={`browser-popover-menu__item${viewport.mode === 'phone' && !customDimensions ? ' browser-popover-menu__item--active' : ''}`}
            onClick={() => {
              onSelectViewport({ mode: 'phone', landscape: viewport.landscape });
              setOpen(false);
            }}
          >
            <Smartphone size={12} aria-hidden="true" />
            <span>{t('browserViewportPresetIphone')}</span>
            <span className="browser-popover-menu__meta">393×852</span>
          </button>

          <button
            type="button"
            className={`browser-popover-menu__item${customDimensions?.width === 412 && customDimensions?.height === 915 ? ' browser-popover-menu__item--active' : ''}`}
            onClick={() => {
              onSelectCustomSize?.(412, 915, true);
              setOpen(false);
            }}
          >
            <Smartphone size={12} aria-hidden="true" />
            <span>{t('browserViewportPresetPixel')}</span>
            <span className="browser-popover-menu__meta">412×915</span>
          </button>

          <button
            type="button"
            className={`browser-popover-menu__item${viewport.mode === 'tablet' && !customDimensions ? ' browser-popover-menu__item--active' : ''}`}
            onClick={() => {
              onSelectViewport({ mode: 'tablet', landscape: viewport.landscape });
              setOpen(false);
            }}
          >
            <Tablet size={12} aria-hidden="true" />
            <span>{t('browserViewportPresetIpad')}</span>
            <span className="browser-popover-menu__meta">820×1180</span>
          </button>

          <button
            type="button"
            className={`browser-popover-menu__item${customDimensions?.width === 1280 && customDimensions?.height === 800 ? ' browser-popover-menu__item--active' : ''}`}
            onClick={() => {
              onSelectCustomSize?.(1280, 800, false);
              setOpen(false);
            }}
          >
            <Monitor size={12} aria-hidden="true" />
            <span>{t('browserViewportPresetLaptop')}</span>
            <span className="browser-popover-menu__meta">1280×800</span>
          </button>

          <button
            type="button"
            className={`browser-popover-menu__item${customDimensions?.width === 1440 && customDimensions?.height === 900 ? ' browser-popover-menu__item--active' : ''}`}
            onClick={() => {
              onSelectCustomSize?.(1440, 900, false);
              setOpen(false);
            }}
          >
            <Monitor size={12} aria-hidden="true" />
            <span>{t('browserViewportPresetDesktopHd')}</span>
            <span className="browser-popover-menu__meta">1440×900</span>
          </button>

          <button
            type="button"
            className="browser-popover-menu__item"
            disabled={viewport.mode === 'desktop' && !customDimensions}
            onClick={() => {
              onSelectViewport({
                mode: viewport.mode,
                landscape: !viewport.landscape,
                ...(viewport.customWidth !== undefined ? { customWidth: viewport.customWidth } : {}),
                ...(viewport.customHeight !== undefined ? { customHeight: viewport.customHeight } : {}),
              });
              setOpen(false);
            }}
          >
            <RotateCw size={12} aria-hidden="true" />
            <span>
              {viewport.landscape ? t('browserRotateToPortrait') : t('browserRotateToLandscape')}
            </span>
          </button>

          {onSelectCustomSize && (
            <form className="browser-popover-menu__custom" onSubmit={applyCustom}>
              <span className="browser-popover-menu__custom-label">{t('browserViewportCustom')}</span>
              <div className="browser-popover-menu__custom-row">
                <input
                  type="number"
                  min={240}
                  max={3840}
                  aria-label={t('browserViewportWidth')}
                  className="browser-popover-menu__num"
                  value={widthInput}
                  onChange={(e) => setWidthInput(e.target.value)}
                />
                <span>×</span>
                <input
                  type="number"
                  min={240}
                  max={2160}
                  aria-label={t('browserViewportHeight')}
                  className="browser-popover-menu__num"
                  value={heightInput}
                  onChange={(e) => setHeightInput(e.target.value)}
                />
                <button type="submit" className="browser-popover-menu__apply">
                  {t('browserViewportApply')}
                </button>
              </div>
            </form>
          )}
        </div>
      )}
    </div>
  );
};

export interface BrowserDownloadItem {
  id: string;
  filename: string;
  url: string;
  status: 'started' | 'blocked' | 'approval_required' | string;
  reason?: string;
}

export interface BrowserDownloadsMenuProps {
  downloads: readonly BrowserDownloadItem[];
  onClearDownloads: () => void;
}

export const BrowserDownloadsMenu: React.FC<BrowserDownloadsMenuProps> = ({
  downloads,
  onClearDownloads,
}) => {
  const { t } = useMessages(browserMarketplacePanelsMessages);
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  useBrowserOverlayOcclusion(open, 'browser-downloads-menu', {
    elementRef: popoverRef,
    radius: 12,
  });

  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    const onWindowBlur = () => setOpen(false);
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('blur', onWindowBlur);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('blur', onWindowBlur);
    };
  }, [open]);

  if (downloads.length === 0) return null;

  const statusLabel = (status: string): string => {
    if (status === 'blocked') return t('browserDownloadStatusBlocked');
    if (status === 'approval_required') return t('browserDownloadStatusApproval');
    return t('browserDownloadStatusStarted');
  };

  return (
    <div ref={rootRef} className="browser-menu-anchor">
      <button
        type="button"
        className="browser-menu-trigger"
        data-testid="browser-downloads-btn"
        aria-label={t('browserDownloadsAria')}
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        <Download size={12} aria-hidden="true" />
        <span>{downloads.length}</span>
      </button>

      {open && (
        <div
          ref={popoverRef}
          className="browser-popover-menu browser-popover-menu--wide"
          role="dialog"
          aria-label={t('browserDownloadsAria')}
          data-testid="browser-downloads-popover"
        >
          <div className="browser-popover-menu__header">
            <span>{t('browserDownloadsAria')}</span>
            <button
              type="button"
              className="browser-popover-menu__clear"
              onClick={() => {
                onClearDownloads();
                setOpen(false);
              }}
            >
              {t('browserDownloadsClear')}
            </button>
          </div>
          <ul className="browser-popover-menu__list">
            {downloads.map((item) => (
              <li key={item.id} className="browser-popover-menu__download-row">
                <span className="browser-popover-menu__download-name" title={item.url}>
                  {item.filename}
                </span>
                <span
                  className={`browser-popover-menu__download-status browser-popover-menu__download-status--${item.status}`}
                >
                  {statusLabel(item.status)}
                </span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
};

export interface BrowserOverflowMenuProps {
  zoomPct?: number;
  inspectorOpen?: boolean;
  canOpenExternal?: boolean;
  onOpenFind: () => void;
  onToggleInspector: () => void;
  onZoomIn: () => void;
  onZoomOut: () => void;
  onZoomReset: () => void;
  onOpenExternal?: () => void;
  onClearSession?: () => void;
}

export const BrowserOverflowMenu: React.FC<BrowserOverflowMenuProps> = ({
  zoomPct = 100,
  inspectorOpen = false,
  canOpenExternal = false,
  onOpenFind,
  onToggleInspector,
  onZoomIn,
  onZoomOut,
  onZoomReset,
  onOpenExternal,
  onClearSession,
}) => {
  const { t } = useMessages(browserMarketplacePanelsMessages);
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);

  useBrowserOverlayOcclusion(open, 'browser-overflow-menu', {
    elementRef: popoverRef,
    radius: 12,
  });

  useEffect(() => {
    if (!open) return undefined;
    const onPointerDown = (e: PointerEvent) => {
      if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
        setOpen(false);
      }
    };
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setOpen(false);
    };
    const onWindowBlur = () => setOpen(false);
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('blur', onWindowBlur);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('blur', onWindowBlur);
    };
  }, [open]);

  return (
    <div ref={rootRef} className="browser-menu-anchor">
      <button
        type="button"
        className="browser-menu-trigger browser-menu-trigger--icon"
        data-testid="browser-overflow-btn"
        aria-label={t('browserOverflowAria')}
        title={t('browserOverflowAria')}
        aria-expanded={open}
        onClick={() => setOpen((prev) => !prev)}
      >
        <MoreHorizontal size={13} aria-hidden="true" />
      </button>

      {open && (
        <div
          ref={popoverRef}
          className="browser-popover-menu"
          role="menu"
          aria-label={t('browserOverflowAria')}
          data-testid="browser-overflow-popover"
        >
          <button
            type="button"
            role="menuitem"
            className="browser-popover-menu__item"
            onClick={() => {
              onOpenFind();
              setOpen(false);
            }}
          >
            <Search size={12} aria-hidden="true" />
            <span>{t('browserOverflowFind')}</span>
          </button>

          <button
            type="button"
            role="menuitem"
            className={`browser-popover-menu__item${inspectorOpen ? ' browser-popover-menu__item--active' : ''}`}
            onClick={() => {
              onToggleInspector();
              setOpen(false);
            }}
          >
            <Activity size={12} aria-hidden="true" />
            <span>{t('browserOverflowInspector')}</span>
          </button>

          <div className="browser-popover-menu__zoom-row">
            <button
              type="button"
              className="browser-popover-menu__zoom-btn"
              aria-label={t('browserOverflowZoomOut')}
              title={t('browserOverflowZoomOut')}
              onClick={onZoomOut}
            >
              <ZoomOut size={12} />
            </button>
            <button
              type="button"
              className="browser-popover-menu__zoom-reset"
              title={t('browserOverflowZoomReset')}
              onClick={onZoomReset}
            >
              {zoomPct}%
            </button>
            <button
              type="button"
              className="browser-popover-menu__zoom-btn"
              aria-label={t('browserOverflowZoomIn')}
              title={t('browserOverflowZoomIn')}
              onClick={onZoomIn}
            >
              <ZoomIn size={12} />
            </button>
          </div>

          {onOpenExternal && (
            <button
              type="button"
              role="menuitem"
              className="browser-popover-menu__item"
              disabled={!canOpenExternal}
              onClick={() => {
                onOpenExternal();
                setOpen(false);
              }}
            >
              <ExternalLink size={12} aria-hidden="true" />
              <span>{t('browserOverflowOpenExternal')}</span>
            </button>
          )}

          {onClearSession && (
            <button
              type="button"
              role="menuitem"
              className="browser-popover-menu__item browser-popover-menu__item--danger"
              onClick={() => {
                onClearSession();
                setOpen(false);
              }}
            >
              <Trash2 size={12} aria-hidden="true" />
              <span>{t('browserOverflowClearSession')}</span>
            </button>
          )}
        </div>
      )}
    </div>
  );
};
