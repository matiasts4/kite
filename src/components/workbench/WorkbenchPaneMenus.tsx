import React, { useEffect, useRef } from 'react';
import {
  ArrowLeftToLine,
  ArrowRightToLine,
  Columns2,
  Maximize2,
  Minimize2,
  Pin,
  PinOff,
  Rows2,
  Trash2,
  X,
} from 'lucide-react';
import type { WorkbenchTabView } from './workbenchUiTypes';

export interface WorkbenchMenuActionItem {
  id: string;
  label: string;
  icon: React.ReactNode;
  disabled?: boolean;
  danger?: boolean;
  separatorBefore?: boolean;
  onSelect: () => void;
}

export interface WorkbenchMenuPopupProps {
  ariaLabel: string;
  items: ReadonlyArray<WorkbenchMenuActionItem>;
  onClose: () => void;
  /** Fixed viewport coordinates for right-click context menus; omit to anchor below-right of trigger. */
  position?: { x: number; y: number } | null;
  testId?: string;
}

export const WorkbenchMenuPopup: React.FC<WorkbenchMenuPopupProps> = ({
  ariaLabel,
  items,
  onClose,
  position,
  testId = 'workbench-context-menu',
}) => {
  const menuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const firstEnabled = menuRef.current?.querySelector<HTMLButtonElement>(
      'button[role="menuitem"]:not(:disabled)'
    );
    firstEnabled?.focus();

    const handlePointerDown = (event: PointerEvent) => {
      if (menuRef.current && !menuRef.current.contains(event.target as Node)) {
        onClose();
      }
    };
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose();
      } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        const buttons = Array.from(
          menuRef.current?.querySelectorAll<HTMLButtonElement>(
            'button[role="menuitem"]:not(:disabled)'
          ) ?? []
        );
        if (buttons.length === 0) return;
        event.preventDefault();
        const currentIdx = buttons.indexOf(document.activeElement as HTMLButtonElement);
        const delta = event.key === 'ArrowDown' ? 1 : -1;
        const nextIdx =
          currentIdx === -1
            ? delta > 0
              ? 0
              : buttons.length - 1
            : (currentIdx + delta + buttons.length) % buttons.length;
        buttons[nextIdx]?.focus();
      }
    };
    window.addEventListener('pointerdown', handlePointerDown);
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      window.removeEventListener('pointerdown', handlePointerDown);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [onClose]);

  const clampedStyle: React.CSSProperties | undefined = position
    ? {
        position: 'fixed',
        left: `${Math.max(8, Math.min(position.x, (typeof window !== 'undefined' ? window.innerWidth : 1280) - 210))}px`,
        top: `${Math.max(8, Math.min(position.y, (typeof window !== 'undefined' ? window.innerHeight : 800) - 260))}px`,
        zIndex: 80,
      }
    : undefined;

  return (
    <div
      ref={menuRef}
      role="menu"
      aria-label={ariaLabel}
      data-testid={testId}
      data-no-drag
      className={`workbench-context-menu${position ? ' workbench-context-menu--floating' : ''}`}
      style={clampedStyle}
      onMouseDown={(event) => event.stopPropagation()}
      onContextMenu={(event) => event.preventDefault()}
    >
      {items.map((item) => (
        <React.Fragment key={item.id}>
          {item.separatorBefore ? (
            <div className="workbench-context-menu__separator" role="separator" />
          ) : null}
          <button
            type="button"
            role="menuitem"
            data-testid={`workbench-menu-${item.id}`}
            disabled={item.disabled}
            className={`workbench-context-menu__item${item.danger ? ' workbench-context-menu__item--danger' : ''}`}
            onClick={(event) => {
              event.stopPropagation();
              if (item.disabled) return;
              item.onSelect();
              onClose();
            }}
          >
            <span className="workbench-context-menu__icon" aria-hidden="true">
              {item.icon}
            </span>
            <span className="workbench-context-menu__label">{item.label}</span>
          </button>
        </React.Fragment>
      ))}
    </div>
  );
};

export interface BuildTabMenuItemsParams {
  targetTab: WorkbenchTabView;
  orderedTabs: ReadonlyArray<WorkbenchTabView>;
  includePin?: boolean;
  isMaximized?: boolean;
  canClosePane?: boolean;
  onTogglePin?: (tabId: string) => void;
  onCloseTab?: (tabId: string) => void;
  onCloseOthers?: (tabId: string) => void;
  onCloseLeft?: (tabId: string) => void;
  onCloseRight?: (tabId: string) => void;
  onCloseAll?: () => void;
  onSplitRight?: () => void;
  onSplitDown?: () => void;
  onToggleMaximizePane?: () => void;
  onClosePane?: () => void;
}

export function buildWorkbenchTabMenuItems({
  targetTab,
  orderedTabs,
  includePin = false,
  isMaximized = false,
  canClosePane = false,
  onTogglePin,
  onCloseTab,
  onCloseOthers,
  onCloseLeft,
  onCloseRight,
  onCloseAll,
  onSplitRight,
  onSplitDown,
  onToggleMaximizePane,
  onClosePane,
}: BuildTabMenuItemsParams): WorkbenchMenuActionItem[] {
  const index = orderedTabs.findIndex((t) => t.id === targetTab.id);
  const canCloseSelf = targetTab.closable !== false && !targetTab.pinned && Boolean(onCloseTab);
  const hasClosableLeft =
    index > 0 && orderedTabs.slice(0, index).some((t) => t.closable !== false && !t.pinned);
  const hasClosableRight =
    index !== -1 && orderedTabs.slice(index + 1).some((t) => t.closable !== false && !t.pinned);
  const hasClosableOthers = orderedTabs.some(
    (t) => t.id !== targetTab.id && t.closable !== false && !t.pinned
  );
  const hasAnyClosable = orderedTabs.some((t) => t.closable !== false && !t.pinned);

  const items: WorkbenchMenuActionItem[] = [];

  if (includePin && onTogglePin) {
    items.push({
      id: targetTab.pinned ? 'unpin' : 'pin',
      label: targetTab.pinned ? 'Unpin tab' : 'Pin tab',
      icon: targetTab.pinned ? <PinOff size={13} /> : <Pin size={13} />,
      onSelect: () => onTogglePin(targetTab.id),
    });
  }

  if (onCloseTab) {
    items.push({
      id: 'close',
      label: 'Close',
      icon: <X size={13} />,
      disabled: !canCloseSelf,
      separatorBefore: includePin && Boolean(onTogglePin),
      onSelect: () => onCloseTab(targetTab.id),
    });
  }

  if (onCloseOthers) {
    items.push({
      id: 'close-others',
      label: 'Close others',
      icon: <X size={13} />,
      disabled: !hasClosableOthers,
      onSelect: () => onCloseOthers(targetTab.id),
    });
  }

  if (onCloseLeft) {
    items.push({
      id: 'close-left',
      label: 'Close to the left',
      icon: <ArrowLeftToLine size={13} />,
      disabled: !hasClosableLeft,
      onSelect: () => onCloseLeft(targetTab.id),
    });
  }

  if (onCloseRight) {
    items.push({
      id: 'close-right',
      label: 'Close to the right',
      icon: <ArrowRightToLine size={13} />,
      disabled: !hasClosableRight,
      onSelect: () => onCloseRight(targetTab.id),
    });
  }

  if (onCloseAll) {
    items.push({
      id: 'close-all',
      label: 'Close all in pane',
      icon: <Trash2 size={13} />,
      disabled: !hasAnyClosable,
      separatorBefore: true,
      onSelect: onCloseAll,
    });
  }

  if (onSplitRight) {
    items.push({
      id: 'split-right',
      label: 'Split right',
      icon: <Columns2 size={13} />,
      separatorBefore: items.length > 0,
      onSelect: onSplitRight,
    });
  }

  if (onSplitDown) {
    items.push({
      id: 'split-down',
      label: 'Split down',
      icon: <Rows2 size={13} />,
      separatorBefore: !onSplitRight && items.length > 0,
      onSelect: onSplitDown,
    });
  }

  if (onToggleMaximizePane) {
    items.push({
      id: isMaximized ? 'restore-pane' : 'maximize-pane',
      label: isMaximized ? 'Restore pane' : 'Maximize pane',
      icon: isMaximized ? <Minimize2 size={13} /> : <Maximize2 size={13} />,
      separatorBefore: items.length > 0 && !onCloseAll && !onSplitRight && !onSplitDown,
      onSelect: onToggleMaximizePane,
    });
  }

  if (canClosePane && onClosePane) {
    items.push({
      id: 'close-pane',
      label: 'Close pane',
      icon: <X size={13} />,
      danger: true,
      separatorBefore: !onToggleMaximizePane && items.length > 0,
      onSelect: onClosePane,
    });
  }

  return items;
}
