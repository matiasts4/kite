import React from 'react';
import type { BrowserSurfaceView } from '../../../types';
import { useMessages } from '../../../lib/i18n';
import { browserMarketplacePanelsMessages } from '../../../lib/i18n/messages/browserMarketplacePanels';
import { browserAddressLabel } from './browserAddress';
import { BotIcon, EarthIcon, PlusIcon, ShieldAlertIcon, XIcon } from './browserIcons';

export interface BrowserTabBarProps {
  surfaces: BrowserSurfaceView[];
  activeSurfaceId: string | null;
  onSelectTab: (surface: BrowserSurfaceView) => void;
  onCloseTab: (surface: BrowserSurfaceView) => void;
  onNewTab: () => void;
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
}) => {
  const { t } = useMessages(browserMarketplacePanelsMessages);
  if (surfaces.length === 0) return null;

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
                title={
                  surface.statusPill
                    ? `${label} — ${surface.statusPill}`
                    : surface.displayUrl || label
                }
              >
                <span className="browser-tabbar__icon" aria-hidden="true">
                  {isPaused ? (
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
    </div>
  );
};
