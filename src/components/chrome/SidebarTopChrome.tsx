import React from 'react';
import { PanelLeft, PanelRight } from 'lucide-react';
import { Icon } from '../ui/Icon';
import { useWindowDragHandlers } from './useWindowDragHandlers';
import type { ShellPlatform } from './WindowCaptionOverlay';
import './shell-chrome.css';

export interface SidebarTopChromeProps {
  title?: string;
  platform?: ShellPlatform;
  sidebarVisible?: boolean;
  sidebarPosition?: 'left' | 'right';
  onToggleSidebar?: () => void;
  className?: string;
}

/**
 * 36px top alignment drag header mounted flush at the top of the Left Sidebar.
 * Houses the Kite brand mark + title and the sidebar collapse toggle.
 * Reserves an 80px leading spacer on macOS for native traffic lights.
 */
export const SidebarTopChrome: React.FC<SidebarTopChromeProps> = ({
  title = 'Kite',
  platform = 'windows',
  sidebarVisible = true,
  sidebarPosition = 'left',
  onToggleSidebar,
  className,
}) => {
  const dragHandlers = useWindowDragHandlers();
  const SidebarToggleIcon =
    sidebarPosition === 'right' ? PanelRight : PanelLeft;

  return (
    <div
      className={
        className
          ? `sidebar-top-chrome sidebar-top-chrome--${platform} ${className}`
          : `sidebar-top-chrome sidebar-top-chrome--${platform}`
      }
      data-testid="sidebar-top-chrome"
      data-platform={platform}
      data-tauri-drag-region="deep"
      onMouseDown={dragHandlers.onMouseDown}
      onDoubleClick={dragHandlers.onDoubleClick}
    >
      {platform === 'macos' && sidebarPosition === 'left' && (
        <span
          className="sidebar-top-chrome__macos-spacer"
          data-testid="macos-traffic-light-spacer"
          aria-hidden="true"
        />
      )}

      <div className="sidebar-top-chrome__brand brand-lockup">
        <img
          className="brand-lockup__mark sidebar-top-chrome__mark"
          src="/assets/kite-symbol.svg"
          alt=""
          aria-hidden="true"
          width={18}
          height={18}
        />
        <span className="sidebar-top-chrome__title">
          {title}
        </span>
      </div>

      <span className="sidebar-top-chrome__spacer" aria-hidden="true" />

      {onToggleSidebar && (
        <button
          type="button"
          aria-pressed={sidebarVisible}
          data-rail-toggle
          data-sidebar-position={sidebarPosition}
          className={`chrome-button sidebar-top-chrome__toggle${
            sidebarVisible ? ' chrome-button--selected' : ''
          }`}
          onClick={onToggleSidebar}
          title={sidebarVisible ? 'Hide sidebar' : 'Show sidebar'}
          aria-label={sidebarVisible ? 'Hide sidebar' : 'Show sidebar'}
        >
          <Icon icon={SidebarToggleIcon} size={14} strokeWidth={1.75} />
        </button>
      )}
    </div>
  );
};

export interface CollapsedSidebarChromeProps {
  platform?: ShellPlatform;
  sidebarPosition?: 'left' | 'right';
  onToggleSidebar: () => void;
  className?: string;
}

/**
 * Compact floating 36px chrome bar pinned at top-left when the Left Sidebar is
 * hidden, keeping the Kite mark and Show Sidebar toggle reachable without
 * overlapping center workspace content.
 */
export const CollapsedSidebarChrome: React.FC<CollapsedSidebarChromeProps> = ({
  platform = 'windows',
  sidebarPosition = 'left',
  onToggleSidebar,
  className,
}) => {
  const dragHandlers = useWindowDragHandlers();
  const SidebarToggleIcon =
    sidebarPosition === 'right' ? PanelRight : PanelLeft;

  return (
    <div
      className={
        className
          ? `collapsed-sidebar-chrome collapsed-sidebar-chrome--${platform} ${className}`
          : `collapsed-sidebar-chrome collapsed-sidebar-chrome--${platform}`
      }
      data-testid="collapsed-sidebar-chrome"
      data-platform={platform}
      data-tauri-drag-region="deep"
      onMouseDown={dragHandlers.onMouseDown}
      onDoubleClick={dragHandlers.onDoubleClick}
    >
      {platform === 'macos' && (
        <span
          className="sidebar-top-chrome__macos-spacer"
          data-testid="macos-traffic-light-spacer"
          aria-hidden="true"
        />
      )}

      <span className="collapsed-sidebar-chrome__mark-wrap">
        <img
          className="brand-lockup__mark sidebar-top-chrome__mark"
          src="/assets/kite-symbol.svg"
          alt=""
          aria-hidden="true"
          width={18}
          height={18}
        />
      </span>

      <button
        type="button"
        aria-pressed={false}
        data-rail-toggle
        data-sidebar-position={sidebarPosition}
        className="chrome-button collapsed-sidebar-chrome__toggle"
        onClick={onToggleSidebar}
        title="Show sidebar"
        aria-label="Show sidebar"
      >
        <Icon icon={SidebarToggleIcon} size={14} strokeWidth={1.75} />
      </button>
    </div>
  );
};
