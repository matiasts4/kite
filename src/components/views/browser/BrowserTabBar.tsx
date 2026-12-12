import React, { useEffect, useRef, useState } from 'react';
import type { BrowserSurfaceView } from '../../../types';
import { useMessages } from '../../../lib/i18n';
import { browserMarketplacePanelsMessages } from '../../../lib/i18n/messages/browserMarketplacePanels';
import { useBrowserOverlayOcclusion } from '../../../lib/browserOcclusion';
import { browserAddressLabel } from './browserAddress';
import { BotIcon, EarthIcon, PlusIcon, ShieldAlertIcon, XIcon } from './browserIcons';

export interface BrowserTabBarProps {
  surfaces: BrowserSurfaceView[];
  activeSurfaceId: string | null;
  onSelectTab: (surface: BrowserSurfaceView) => void;
  onCloseTab: (surface: BrowserSurfaceView) => void;
  onNewTab: () => void;
  onReloadTab?: (surface: BrowserSurfaceView) => void;
  onDuplicateTab?: (surface: BrowserSurfaceView) => void;
  onCloseOtherTabs?: (surface: BrowserSurfaceView) => void;
  onCopyTabUrl?: (surface: BrowserSurfaceView) => void;
}

type SurfaceWithFavicon = BrowserSurfaceView & { faviconUrl?: string | null };

interface TabContextMenuState {
  surface: BrowserSurfaceView;
  x: number;
  y: number;
}

function tabDisplayLabel(
  surface: BrowserSurfaceView,
  agentTabFallback: string,
  newTabFallback: string,
): string {
  const title = surface.title?.trim();
  if (title && title.length > 0 && title !== 'about:blank') {
    return title;
  }
  if (surface.displayUrl) {
    return browserAddressLabel(surface.displayUrl);
  }
  return surface.ownerKind === 'agent' ? agentTabFallback : newTabFallback;
}

export const BrowserTabBar: React.FC<BrowserTabBarProps> = ({
  surfaces,
  activeSurfaceId,
  onSelectTab,
  onCloseTab,
  onNewTab,
  onReloadTab,
  onDuplicateTab,
  onCloseOtherTabs,
  onCopyTabUrl,
}) => {
  const { t } = useMessages(browserMarketplacePanelsMessages);
  const [failedFavicons, setFailedFavicons] = useState<Record<string, boolean>>({});
  const [contextMenu, setContextMenu] = useState<TabContextMenuState | null>(null);
  const menuRef = useRef<HTMLDivElement | null>(null);

  useBrowserOverlayOcclusion(Boolean(contextMenu), 'browser-tab-context', {
    elementRef: menuRef,
    radius: 12,
  });

  useEffect(() => {
    if (!contextMenu) return undefined;
    const onPointerDown = (event: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        setContextMenu(null);
      }
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        setContextMenu(null);
      }
    };
    window.addEventListener('pointerdown', onPointerDown);
    window.addEventListener('keydown', onKeyDown);
    return () => {
      window.removeEventListener('pointerdown', onPointerDown);
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [contextMenu]);

  if (surfaces.length === 0) return null;

  const handleCopyUrl = (surface: BrowserSurfaceView) => {
    if (onCopyTabUrl) {
      onCopyTabUrl(surface);
      return;
    }
    if (surface.displayUrl && typeof navigator !== 'undefined' && navigator.clipboard) {
      navigator.clipboard.writeText(surface.displayUrl).catch((err) => {
        console.warn('[BrowserTabBar] Failed to copy tab URL:', err);
      });
    }
  };

  return (
    <div
      className="browser-tabbar"
      role="tablist"
      aria-label={t('browserTabsAria')}
      data-testid="browser-tabbar"
    >
      <div className="browser-tabbar__list">
        {surfaces.map((surface) => {
          const isActive = surface.surfaceId === activeSurfaceId;
          const isPaused = Boolean(surface.pausedForAuth);
          const isAgentControlled =
            surface.ownerKind === 'agent' && !surface.takeoverRequested && !isPaused;
          const isAgent = surface.ownerKind === 'agent' || Boolean(surface.agentActive) || isPaused;
          const showBadge = isPaused || isAgentControlled || Boolean(surface.takeoverRequested);
          const label = tabDisplayLabel(
            surface,
            t('browserTabAgentDefault'),
            t('browserTabNewDefault'),
          );
          const faviconUrl = (surface as SurfaceWithFavicon).faviconUrl?.trim() || '';
          const showFavicon = Boolean(faviconUrl) && !failedFavicons[faviconUrl] && !isPaused;

          return (
            <div
              key={surface.surfaceId}
              className={`browser-tabbar__item${isActive ? ' browser-tabbar__item--active' : ''}${isAgent ? ' browser-tabbar__item--agent' : ''}${isPaused ? ' browser-tabbar__item--paused' : ''}`}
              role="presentation"
            >
              <button
                type="button"
                role="tab"
                aria-selected={isActive}
                className="browser-tabbar__trigger"
                data-testid={`browser-tab-${surface.surfaceId}`}
                onClick={() => onSelectTab(surface)}
                onAuxClick={(event) => {
                  if (event.button === 1) {
                    event.preventDefault();
                    event.stopPropagation();
                    onCloseTab(surface);
                  }
                }}
                onContextMenu={(event) => {
                  event.preventDefault();
                  event.stopPropagation();
                  setContextMenu({
                    surface,
                    x: Math.max(8, event.clientX),
                    y: Math.max(8, event.clientY),
                  });
                }}
                title={
                  surface.statusPill
                    ? `${label} — ${surface.statusPill}`
                    : surface.displayUrl || label
                }
              >
                <span className="browser-tabbar__icon" aria-hidden="true">
                  {surface.loading ? (
                    <span className="browser-tabbar__loading-dot" />
                  ) : showFavicon ? (
                    <img
                      src={faviconUrl}
                      alt=""
                      width={14}
                      height={14}
                      className="browser-tabbar__favicon"
                      onError={() =>
                        setFailedFavicons((prev) => ({ ...prev, [faviconUrl]: true }))
                      }
                    />
                  ) : isPaused ? (
                    <ShieldAlertIcon size={11} />
                  ) : isAgentControlled || isAgent ? (
                    <BotIcon size={11} />
                  ) : (
                    <EarthIcon size={11} />
                  )}
                </span>
                <span className="browser-tabbar__label">{label}</span>
                {showBadge && (
                  <span
                    className={`browser-tabbar__badge${isAgentControlled ? ' browser-tabbar__badge--live' : ''}${isPaused ? ' browser-tabbar__badge--paused' : ''}`}
                  >
                    {isPaused
                      ? t('browserTabBadgeAuth')
                      : isAgentControlled
                        ? t('browserTabBadgeAgent')
                        : t('browserTabBadgeManual')}
                  </span>
                )}
              </button>
              <button
                type="button"
                className="browser-tabbar__close"
                aria-label={t('browserTabCloseAria', { label })}
                onClick={(event) => {
                  event.stopPropagation();
                  onCloseTab(surface);
                }}
              >
                <XIcon size={10} />
              </button>
            </div>
          );
        })}
      </div>
      <button
        type="button"
        className="browser-tabbar__new"
        aria-label={t('browserNewTabLabel')}
        title={t('browserNewTabLabel')}
        data-testid="browser-new-tab-btn"
        onClick={onNewTab}
      >
        <PlusIcon size={12} />
      </button>

      {contextMenu && (
        <div
          ref={menuRef}
          className="browser-tab-context-menu"
          role="menu"
          data-testid="browser-tab-context-menu"
          style={
            {
              '--menu-x': `${contextMenu.x}px`,
              '--menu-y': `${contextMenu.y}px`,
            } as React.CSSProperties
          }
        >
          {onReloadTab && (
            <button
              type="button"
              role="menuitem"
              className="browser-tab-context-menu__item"
              onClick={() => {
                onReloadTab(contextMenu.surface);
                setContextMenu(null);
              }}
            >
              {t('browserTabContextReload')}
            </button>
          )}
          {onDuplicateTab && (
            <button
              type="button"
              role="menuitem"
              className="browser-tab-context-menu__item"
              onClick={() => {
                onDuplicateTab(contextMenu.surface);
                setContextMenu(null);
              }}
            >
              {t('browserTabContextDuplicate')}
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            className="browser-tab-context-menu__item"
            disabled={!contextMenu.surface.displayUrl}
            onClick={() => {
              handleCopyUrl(contextMenu.surface);
              setContextMenu(null);
            }}
          >
            {t('browserTabContextCopyUrl')}
          </button>
          {onCloseOtherTabs && surfaces.length > 1 && (
            <button
              type="button"
              role="menuitem"
              className="browser-tab-context-menu__item"
              onClick={() => {
                onCloseOtherTabs(contextMenu.surface);
                setContextMenu(null);
              }}
            >
              {t('browserTabContextCloseOthers')}
            </button>
          )}
          <button
            type="button"
            role="menuitem"
            className="browser-tab-context-menu__item browser-tab-context-menu__item--danger"
            onClick={() => {
              onCloseTab(contextMenu.surface);
              setContextMenu(null);
            }}
          >
            {t('browserTabContextClose')}
          </button>
        </div>
      )}
    </div>
  );
};
