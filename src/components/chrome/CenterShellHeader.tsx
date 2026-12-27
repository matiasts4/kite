import React from 'react';
import { PanelBottom, PanelRight } from 'lucide-react';
import { Icon } from '../ui/Icon';
import { useWindowDragHandlers } from './useWindowDragHandlers';
import type { ShellPlatform } from './WindowCaptionOverlay';
import './shell-chrome.css';

export interface CenterShellHeaderProps {
  /** Subtle active workspace or view title breadcrumb. */
  activeViewTitle?: string | null;
  /** Optional slot for contextual workbench tabs or controls. */
  children?: React.ReactNode;
  platform?: ShellPlatform;
  /** @deprecated Moved to the bottom-left cluster of StatusBar. */
  operatorVisible?: boolean;
  /** @deprecated Moved to the bottom-left cluster of StatusBar. */
  onToggleOperator?: () => void;
  /** @deprecated Moved to the bottom-left cluster of StatusBar. */
  unreadCount?: number;
  /** @deprecated Moved to the bottom-left cluster of StatusBar. */
  onOpenNotifications?: (anchorRect?: DOMRect) => void;
  dockVisible?: boolean;
  dockPosition?: 'right' | 'bottom';
  /** Render the RightDock / Side Panel toggle here (e.g. when RightDock is closed). */
  showDockToggle?: boolean;
  onToggleDock?: () => void;
  className?: string;
}

/**
 * 36px top alignment chrome band mounted at the top of the Center Stage column.
 * Supports native window dragging across empty space, respects collapsed-sidebar
 * and right window-caption insets, and hosts the trailing RightDock toggle.
 */
const CenterShellHeaderInner: React.FC<CenterShellHeaderProps> = ({
  activeViewTitle,
  children,
  platform = 'windows',
  dockVisible = false,
  dockPosition = 'right',
  showDockToggle = true,
  onToggleDock,
  className,
}) => {
  const dragHandlers = useWindowDragHandlers();
  const DockToggleIcon = dockPosition === 'bottom' ? PanelBottom : PanelRight;
  const dockLabel = dockPosition === 'bottom' ? 'Bottom panel' : 'Side panel';
  const dockShortcut = platform === 'macos' ? 'Cmd+Shift+B' : 'Ctrl+Shift+B';
  const dockKeyShortcut =
    platform === 'macos' ? 'Meta+Shift+B' : 'Control+Shift+B';

  return (
    <header
      className={
        className
          ? `center-shell-header center-shell-header--${platform} ${className}`
          : `center-shell-header center-shell-header--${platform}`
      }
      data-testid="center-shell-header"
      data-platform={platform}
      data-tauri-drag-region="deep"
      onMouseDown={dragHandlers.onMouseDown}
      onDoubleClick={dragHandlers.onDoubleClick}
    >
      <div className="center-shell-header__leading">
        {activeViewTitle ? (
          <span
            className="center-shell-header__breadcrumb"
            data-testid="center-shell-breadcrumb"
            title={activeViewTitle}
          >
            {activeViewTitle}
          </span>
        ) : null}

        {children ? (
          <div className="center-shell-header__slot">
            {children}
          </div>
        ) : null}
      </div>

      {/* RightDock / Side Panel Toggle (only rendered when not duplicated in RightDock) */}
      {showDockToggle && onToggleDock && (
        <div className="center-shell-header__trailing" data-no-drag data-tauri-drag-region="false">
          <button
            type="button"
            aria-label={dockLabel}
            aria-pressed={dockVisible}
            aria-keyshortcuts={dockKeyShortcut}
            className={`chrome-button${
              dockVisible ? ' chrome-button--selected' : ''
            }`}
            data-testid="side-panel-toggle"
            data-dock-position={dockPosition}
            onClick={onToggleDock}
            title={`${dockLabel} (${dockShortcut})`}
          >
            <Icon icon={DockToggleIcon} size={14} strokeWidth={1.75} />
          </button>
        </div>
      )}
    </header>
  );
};
export const CenterShellHeader = React.memo(CenterShellHeaderInner);
CenterShellHeader.displayName = 'CenterShellHeader';
