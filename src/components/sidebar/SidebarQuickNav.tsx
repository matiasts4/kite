import React from 'react';
import {
  AlertCircle,
  Clock,
  Compass,
  LayoutTemplate,
  MessagesSquare,
  Search,
} from 'lucide-react';
import { useMessages } from '../../lib/i18n/react';
import { sidebarNavigationMessages } from '../../lib/i18n/messages/sidebarNavigation';
import type { WorkMode } from './types';
import './sidebar-pro.css';

export type ThreadStatusFilter = 'all' | 'active' | 'needsYou';

export interface SidebarQuickNavProps {
  mode: WorkMode;
  needsYouCount?: number;
  routinesOpen?: boolean;
  campaignsOpen?: boolean;
  campaignsReadyCount?: number;
  groupRoomsCount?: number;
  activeWorkspaceChangedCount?: number;
  activeAgentNav?: 'needsYou' | 'routines' | 'campaigns' | 'templates' | 'rooms' | 'hub' | null;
  activeCodeNav?: 'diffs' | 'files' | 'tasks' | null;
  threadFilter?: ThreadStatusFilter;
  onOpenCommandPalette?: () => void;
  onOpenNeedsYou?: () => void;
  onOpenRoutines?: () => void;
  onOpenCampaigns?: () => void;
  onOpenTemplates?: () => void;
  onOpenRooms?: () => void;
  onOpenDiffs?: () => void;
  onOpenFiles?: () => void;
  onOpenTasks?: () => void;
  onThreadFilterChange?: (filter: ThreadStatusFilter) => void;
}

function getCommandShortcutLabel(): string {
  if (typeof navigator !== 'undefined' && /Mac OS X|Macintosh/i.test(navigator.userAgent)) {
    return '⌘K';
  }
  return 'Ctrl+K';
}

export const SidebarQuickNav: React.FC<SidebarQuickNavProps> = ({
  mode,
  needsYouCount = 0,
  routinesOpen = false,
  campaignsOpen = false,
  campaignsReadyCount = 0,
  groupRoomsCount = 0,
  activeAgentNav = null,
  onOpenCommandPalette,
  onOpenNeedsYou,
  onOpenRoutines,
  onOpenCampaigns,
  onOpenTemplates,
  onOpenRooms,
}) => {
  const { t } = useMessages(sidebarNavigationMessages);

  // Only Agent mode renders left quick-nav shortcuts; Thread owns its toolbar and Code tools live in Right Dock.
  if (mode !== 'agent') return null;

  const shortcutLabel = getCommandShortcutLabel();
  const routinesActive = routinesOpen || activeAgentNav === 'routines';
  const campaignsActive = campaignsOpen || activeAgentNav === 'campaigns';

  return (
    <div className="sidebar-quick-nav" data-testid="sidebar-quick-nav">
      <button
        type="button"
        data-testid="sidebar-command-search"
        className="sidebar-quick-nav__search"
        onClick={() => onOpenCommandPalette?.()}
        title={t('searchCommandsTitle', { shortcut: shortcutLabel })}
      >
        <Search size={13} aria-hidden="true" className="sidebar-quick-nav__search-icon" />
        <span className="sidebar-quick-nav__search-label">{t('searchEllipsis')}</span>
        <kbd aria-hidden="true" className="sidebar-quick-nav__kbd">
          {shortcutLabel}
        </kbd>
      </button>

      <nav aria-label={t('agentQuickNavAria')} className="sidebar-quick-nav__rows">
        <button
          type="button"
          className={`sidebar-quick-nav__item${
            activeAgentNav === 'needsYou' ? ' sidebar-quick-nav__item--active' : ''
          }${needsYouCount > 0 ? ' sidebar-quick-nav__item--attention' : ''}`}
          onClick={() => onOpenNeedsYou?.()}
        >
          <AlertCircle size={14} aria-hidden="true" className="sidebar-quick-nav__item-icon" />
          <span className="sidebar-quick-nav__item-label">{t('needsYou')}</span>
          {needsYouCount > 0 && (
            <span
              className="sidebar-quick-nav__badge sidebar-quick-nav__badge--amber"
              data-testid="quick-nav-needs-you-badge"
            >
              {needsYouCount}
            </span>
          )}
        </button>

        <button
          type="button"
          aria-label={t('routines')}
          aria-pressed={routinesActive}
          className={`sidebar-quick-nav__item sidebar__routines-button${
            routinesActive ? ' sidebar-quick-nav__item--active sidebar__routines-button--active' : ''
          }`}
          onClick={() => onOpenRoutines?.()}
        >
          <Clock size={14} aria-hidden="true" className="sidebar-quick-nav__item-icon" />
          <span className="sidebar-quick-nav__item-label">{t('routines')}</span>
        </button>

        <button
          type="button"
          aria-label={t('campaigns')}
          aria-pressed={campaignsActive}
          className={`sidebar-quick-nav__item${
            campaignsActive ? ' sidebar-quick-nav__item--active' : ''
          }`}
          onClick={() => onOpenCampaigns?.()}
        >
          <Compass size={14} aria-hidden="true" className="sidebar-quick-nav__item-icon" />
          <span className="sidebar-quick-nav__item-label">{t('campaigns')}</span>
          {campaignsReadyCount > 0 && (
            <span
              className="sidebar-quick-nav__badge"
              data-testid="quick-nav-campaigns-badge"
            >
              {campaignsReadyCount}
            </span>
          )}
        </button>

        <button
          type="button"
          className={`sidebar-quick-nav__item${
            activeAgentNav === 'templates' ? ' sidebar-quick-nav__item--active' : ''
          }`}
          onClick={() => onOpenTemplates?.()}
        >
          <LayoutTemplate size={14} aria-hidden="true" className="sidebar-quick-nav__item-icon" />
          <span className="sidebar-quick-nav__item-label">{t('templates')}</span>
        </button>

        <button
          type="button"
          className={`sidebar-quick-nav__item${
            activeAgentNav === 'rooms' ? ' sidebar-quick-nav__item--active' : ''
          }`}
          onClick={() => onOpenRooms?.()}
        >
          <MessagesSquare size={14} aria-hidden="true" className="sidebar-quick-nav__item-icon" />
          <span className="sidebar-quick-nav__item-label">{t('groupRooms')}</span>
          {groupRoomsCount > 0 && (
            <span
              className="sidebar-quick-nav__badge"
              data-testid="quick-nav-rooms-badge"
            >
              {groupRoomsCount}
            </span>
          )}
        </button>
      </nav>
    </div>
  );
};

export default SidebarQuickNav;
