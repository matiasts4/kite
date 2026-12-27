import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Columns2,
  FileCode2,
  GitCompareArrows,
  Globe,
  LayoutGrid,
  MessageSquare,
  MoreHorizontal,
  Pin,
  Plus,
  Smartphone,
  Terminal,
  Waypoints,
  X,
} from 'lucide-react';
import { Icon } from '../ui/Icon';
import { usePointerDrag } from '../dock/dockTabPhysics';
import {
  WorkbenchMenuPopup,
  buildWorkbenchTabMenuItems,
} from './WorkbenchPaneMenus';
import type {
  WorkbenchTabKind,
  WorkbenchTabView,
  WorkbenchWindowDragProps,
} from './workbenchUiTypes';
import './workbench.css';

export interface WorkbenchTabStripProps {
  tabs: ReadonlyArray<WorkbenchTabView>;
  activeTabId: string | null;
  paneId?: string;
  onSelectTab: (tabId: string) => void;
  onCloseTab?: (tabId: string) => void;
  onCloseOtherTabs?: (tabId: string) => void;
  onCloseTabsLeft?: (tabId: string) => void;
  onCloseTabsRight?: (tabId: string) => void;
  onCloseAllTabs?: () => void;
  onTogglePin?: (tabId: string) => void;
  onPromotePreview?: (tabId: string) => void;
  onOpenCreateMenu?: (anchorRect?: DOMRect) => void;
  onSplitRight?: () => void;
  onSplitDown?: () => void;
  isMaximized?: boolean;
  canClosePane?: boolean;
  onToggleMaximizePane?: () => void;
  onClosePane?: () => void;
  onTabDragStart?: (
    tab: WorkbenchTabView,
    event: React.DragEvent<HTMLElement>,
  ) => void;
  onTabDragEnd?: (
    tab: WorkbenchTabView,
    event: React.DragEvent<HTMLElement>,
  ) => void;
  onTabPointerDragStart?: (
    tab: WorkbenchTabView,
    pos: { clientX: number; clientY: number },
  ) => void;
  onTabPointerDragMove?: (
    tab: WorkbenchTabView,
    pos: { clientX: number; clientY: number },
  ) => void;
  onTabPointerDragEnd?: (
    tab: WorkbenchTabView,
    pos: { clientX: number; clientY: number },
  ) => void;
  onTabPointerDragCancel?: () => void;
  draggingTabId?: string | null;
  /** Compatible with `useWindowDragHandlers()` for the empty drag region. */
  dragRegionHandlers?: WorkbenchWindowDragProps;
  /** Optional anchored menu slot (e.g., `<WorkbenchCreateMenu />`). */
  createMenuContent?: React.ReactNode;
  /** Marks this strip as occupying the top-left window chrome edge (clears collapsed sidebar toggle). */
  isTopLeftChrome?: boolean;
  /** Marks this strip as occupying the top-right window chrome edge (clears window caption buttons). */
  isTopRightChrome?: boolean;
  /** Marks this strip as flush with the top window edge (`y = 0`) so middle split panes stay draggable. */
  isTopEdge?: boolean;
  /** Optional RightDock toggle rendered at the trailing end of the strip when top-right chrome. */
  rightDockToggle?: React.ReactNode;
  ariaLabel?: string;
  className?: string;
}

const TAB_ICONS: Record<WorkbenchTabKind, typeof MessageSquare> = {
  thread: MessageSquare,
  terminal: Terminal,
  editor: FileCode2,
  diff: GitCompareArrows,
  browser: Globe,
  mobile: Smartphone,
  subagent: Waypoints,
  panel: LayoutGrid,
};

export const WorkbenchTabStrip: React.FC<WorkbenchTabStripProps> = ({
  tabs,
  activeTabId,
  paneId,
  onSelectTab,
  onCloseTab,
  onCloseOtherTabs,
  onCloseTabsLeft,
  onCloseTabsRight,
  onCloseAllTabs,
  onTogglePin,
  onPromotePreview,
  onOpenCreateMenu,
  onSplitRight,
  onSplitDown,
  isMaximized = false,
  canClosePane = false,
  onToggleMaximizePane,
  onClosePane,
  onTabDragStart,
  onTabDragEnd,
  onTabPointerDragStart,
  onTabPointerDragMove,
  onTabPointerDragEnd,
  onTabPointerDragCancel,
  draggingTabId = null,
  dragRegionHandlers,
  createMenuContent,
  isTopLeftChrome,
  isTopRightChrome,
  isTopEdge,
  rightDockToggle,
  ariaLabel = 'Workbench tabs',
  className,
}) => {
  const isTopChrome = isTopEdge ?? (isTopLeftChrome !== false || isTopRightChrome !== false);
  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const pointerDownTabRef = useRef<WorkbenchTabView | null>(null);
  const didPointerDragRef = useRef(false);
  const [paneMenuOpen, setPaneMenuOpen] = useState(false);

  const tabPointerDrag = usePointerDrag({
    enabled: Boolean(onTabPointerDragStart),
    threshold: 6,
    ignoreSelector: '.workbench-tab__action-btn',
    onStart: (pos) => {
      const tab = pointerDownTabRef.current;
      if (!tab) return;
      didPointerDragRef.current = true;
      onTabPointerDragStart?.(tab, pos);
    },
    onMove: (pos) => {
      const tab = pointerDownTabRef.current;
      if (!tab) return;
      onTabPointerDragMove?.(tab, pos);
    },
    onEnd: (pos) => {
      const tab = pointerDownTabRef.current;
      pointerDownTabRef.current = null;
      if (tab) onTabPointerDragEnd?.(tab, pos);
      window.setTimeout(() => {
        didPointerDragRef.current = false;
      }, 0);
    },
    onCancel: () => {
      pointerDownTabRef.current = null;
      onTabPointerDragCancel?.();
      window.setTimeout(() => {
        didPointerDragRef.current = false;
      }, 0);
    },
  });
  const [tabContextMenu, setTabContextMenu] = useState<{
    tabId: string;
    x: number;
    y: number;
  } | null>(null);

  useEffect(() => {
    const container = scrollContainerRef.current;
    if (!container || !activeTabId) return undefined;
    const ensureActiveVisible = () => {
      const activeEl = Array.from(container.querySelectorAll<HTMLElement>('[data-tab-id]')).find(
        (el) => el.dataset.tabId === activeTabId,
      );
      activeEl?.scrollIntoView?.({ block: 'nearest', inline: 'nearest', behavior: 'instant' as ScrollBehavior });
    };
    ensureActiveVisible();
    if (typeof ResizeObserver === 'undefined') return undefined;
    const observer = new ResizeObserver(ensureActiveVisible);
    observer.observe(container);
    return () => observer.disconnect();
  }, [activeTabId, tabs.length]);

  const stopDragPropagation = (event: React.MouseEvent<HTMLElement>) => {
    event.stopPropagation();
  };

  const handleStripMouseDown = (event: React.MouseEvent<HTMLElement>) => {
    if (!dragRegionHandlers?.onMouseDown) return;
    if ((event.target as HTMLElement | null)?.closest?.('[data-no-drag]')) return;
    dragRegionHandlers.onMouseDown(event);
  };

  const handleStripDoubleClick = (event: React.MouseEvent<HTMLElement>) => {
    if (!dragRegionHandlers?.onDoubleClick) return;
    if ((event.target as HTMLElement | null)?.closest?.('[data-no-drag]')) return;
    dragRegionHandlers.onDoubleClick(event);
  };
  const { pinnedTabs, unpinnedTabs, orderedTabs } = useMemo(() => {
    const pinned: WorkbenchTabView[] = [];
    const unpinned: WorkbenchTabView[] = [];
    for (const tab of tabs) {
      if (tab.pinned) {
        pinned.push(tab);
      } else {
        unpinned.push(tab);
      }
    }
    return {
      pinnedTabs: pinned,
      unpinnedTabs: unpinned,
      orderedTabs: [...pinned, ...unpinned],
    };
  }, [tabs]);

  const handleTabKeyDown = (
    event: React.KeyboardEvent<HTMLButtonElement>,
    tab: WorkbenchTabView,
  ) => {
    const currentIndex = orderedTabs.findIndex((item) => item.id === tab.id);
    if (currentIndex === -1) return;

    if (event.key === 'ArrowRight') {
      event.preventDefault();
      const next = orderedTabs[(currentIndex + 1) % orderedTabs.length];
      if (next) onSelectTab(next.id);
      return;
    }
    if (event.key === 'ArrowLeft') {
      event.preventDefault();
      const prev =
        orderedTabs[(currentIndex - 1 + orderedTabs.length) % orderedTabs.length];
      if (prev) onSelectTab(prev.id);
      return;
    }
    if (event.key === 'Home') {
      event.preventDefault();
      const first = orderedTabs[0];
      if (first) onSelectTab(first.id);
      return;
    }
    if (event.key === 'End') {
      event.preventDefault();
      const last = orderedTabs[orderedTabs.length - 1];
      if (last) onSelectTab(last.id);
      return;
    }
    if (event.key === 'Delete' && tab.closable !== false && onCloseTab) {
      event.preventDefault();
      onCloseTab(tab.id);
    }
  };

  const renderTab = (tab: WorkbenchTabView) => {
    const isActive = tab.id === activeTabId;
    const isPinned = Boolean(tab.pinned);
    const isPreview = Boolean(tab.preview);
    const isDirty = Boolean(tab.dirty);
    const isClosable = tab.closable !== false;
    const TabIcon = TAB_ICONS[tab.kind];

    const wrapperClasses = [
      'workbench-tab',
      isActive ? 'workbench-tab--active' : '',
      isPinned ? 'workbench-tab--pinned' : '',
      isPreview ? 'workbench-tab--preview' : '',
      isDirty ? 'workbench-tab--dirty' : '',
      draggingTabId === tab.id ? 'workbench-tab--dragging' : '',
    ]
      .filter(Boolean)
      .join(' ');

    return (
      <div
        key={tab.id}
        className={wrapperClasses}
        role="presentation"
        draggable={!onTabPointerDragStart}
        data-testid={`workbench-tab-${tab.id}`}
        data-tab-id={tab.id}
        data-tab-kind={tab.kind}
        data-pane-id={paneId}
        data-pinned={isPinned ? 'true' : 'false'}
        data-preview={isPreview ? 'true' : 'false'}
        data-dirty={isDirty ? 'true' : 'false'}
        data-dragging={draggingTabId === tab.id ? 'true' : undefined}
        data-workbench-drag-source="tab"
        data-no-drag
        data-tauri-drag-region="false"
        onMouseDown={stopDragPropagation}
        onPointerDown={(event) => {
          event.stopPropagation();
          if (event.button === 0 && event.isPrimary) {
            pointerDownTabRef.current = tab;
            tabPointerDrag.onPointerDown(event);
          }
        }}
        onDragStart={(event) => onTabDragStart?.(tab, event)}
        onDragEnd={(event) => onTabDragEnd?.(tab, event)}
        onAuxClick={(event) => {
          if (event.button === 1 && isClosable && !isPinned && onCloseTab) {
            event.preventDefault();
            onCloseTab(tab.id);
          }
        }}
        onContextMenu={(event) => {
          event.preventDefault();
          event.stopPropagation();
          setPaneMenuOpen(false);
          setTabContextMenu({ tabId: tab.id, x: event.clientX, y: event.clientY });
        }}
      >
        <button
          type="button"
          role="tab"
          aria-selected={isActive}
          aria-label={tab.ariaLabel ?? tab.title}
          className="workbench-tab__trigger"
          data-no-drag
          title={tab.path ?? tab.url ?? tab.subtitle ?? tab.title}
          onClick={() => {
            if (didPointerDragRef.current) return;
            onSelectTab(tab.id);
          }}
          onDoubleClick={() => {
            if (isPreview) {
              onPromotePreview?.(tab.id);
            }
          }}
          onKeyDown={(event) => handleTabKeyDown(event, tab)}
        >
          <span className="workbench-tab__icon" aria-hidden="true">
            <Icon icon={TabIcon} size="xs" />
          </span>
          <span className="workbench-tab__label">{tab.title}</span>
          {isDirty ? (
            <span
              className="workbench-tab__dirty-dot"
              data-testid={`tab-dirty-dot-${tab.id}`}
              aria-label="Unsaved changes"
            />
          ) : null}
        </button>

        {onTogglePin || (isClosable && onCloseTab) ? (
          <div className="workbench-tab__actions" data-no-drag>
            {onTogglePin ? (
              <button
                type="button"
                className={
                  isPinned
                    ? 'workbench-tab__action-btn workbench-tab__action-btn--pinned'
                    : 'workbench-tab__action-btn'
                }
                data-testid={`tab-pin-${tab.id}`}
                aria-label={isPinned ? `Unpin ${tab.title}` : `Pin ${tab.title}`}
                aria-pressed={isPinned}
                title={isPinned ? 'Unpin tab' : 'Pin tab'}
                onClick={() => onTogglePin(tab.id)}
              >
                <Icon icon={Pin} size="xs" />
              </button>
            ) : null}
            {isClosable && onCloseTab ? (
              <button
                type="button"
                className="workbench-tab__action-btn"
                data-testid={`tab-close-${tab.id}`}
                aria-label={`Close ${tab.title}`}
                title="Close tab"
                onClick={() => onCloseTab(tab.id)}
              >
                <Icon icon={X} size="xs" />
              </button>
            ) : null}
          </div>
        ) : null}
      </div>
    );
  };

  const rootClassName = className
    ? `workbench-tab-strip ${className}`
    : 'workbench-tab-strip';

  return (
    <div
      className={rootClassName}
      data-testid="workbench-tab-strip"
      data-pane-id={paneId}
      data-top-left-chrome={isTopLeftChrome ? 'true' : undefined}
      data-top-right-chrome={isTopRightChrome ? 'true' : undefined}
      data-tauri-drag-region={isTopChrome ? 'deep' : undefined}
      onMouseDown={isTopChrome ? handleStripMouseDown : undefined}
      onDoubleClick={isTopChrome ? handleStripDoubleClick : undefined}
    >
      <div ref={scrollContainerRef} className="workbench-tab-strip__scroll" role="tablist" aria-label={ariaLabel}>
        {pinnedTabs.length > 0 ? (
          <div
            className="workbench-tab-strip__group"
            data-testid="workbench-pinned-partition"
            role="presentation"
          >
            {pinnedTabs.map(renderTab)}
          </div>
        ) : null}

        {pinnedTabs.length > 0 && unpinnedTabs.length > 0 ? (
          <span
            className="workbench-tab-strip__divider"
            data-testid="workbench-pin-divider"
            aria-hidden="true"
          />
        ) : null}

        {unpinnedTabs.length > 0 ? (
          <div
            className="workbench-tab-strip__group"
            data-testid="workbench-unpinned-partition"
            role="presentation"
          >
            {unpinnedTabs.map(renderTab)}
          </div>
        ) : null}
      </div>

      <div
        className="workbench-tab-strip__drag-space"
        data-testid="workbench-tab-strip-drag-space"
        data-tauri-drag-region={isTopChrome ? 'deep' : undefined}
      />

      <div
        className="workbench-tab-strip__trailing"
        data-no-drag
        data-tauri-drag-region="false"
        onMouseDown={stopDragPropagation}
      >
        {onOpenCreateMenu ? (
          <button
            type="button"
            className="workbench-icon-button"
            data-testid="workbench-create-menu-trigger"
            data-no-drag
            aria-label="New tab or command"
            title="New tab or command"
            onMouseDown={stopDragPropagation}
            onClick={(event) => {
              onOpenCreateMenu(event.currentTarget.getBoundingClientRect());
            }}
          >
            <Icon icon={Plus} size="sm" />
          </button>
        ) : null}

        {onSplitRight ? (
          <button
            type="button"
            className="workbench-icon-button workbench-icon-button--split"
            data-testid="workbench-split-right"
            data-no-drag
            aria-label="Split right"
            title="Split right"
            onMouseDown={stopDragPropagation}
            onClick={onSplitRight}
          >
            <Icon icon={Columns2} size="sm" />
          </button>
        ) : null}

        {onClosePane && tabs.length === 0 ? (
          <button
            type="button"
            className="workbench-icon-button workbench-icon-button--close"
            data-testid="workbench-close-pane"
            data-no-drag
            aria-label="Close pane"
            title="Close pane"
            onMouseDown={stopDragPropagation}
            onClick={onClosePane}
          >
            <Icon icon={X} size="sm" strokeWidth={2} />
          </button>
        ) : null}

        {(() => {
          const activeTarget = orderedTabs.find((t) => t.id === activeTabId) ?? orderedTabs[0] ?? null;
          const paneItems = activeTarget
            ? buildWorkbenchTabMenuItems({
                targetTab: activeTarget,
                orderedTabs,
                includePin: false,
                isMaximized,
                canClosePane,
                onCloseTab,
                onCloseOthers: onCloseOtherTabs,
                onCloseLeft: onCloseTabsLeft,
                onCloseRight: onCloseTabsRight,
                onCloseAll: onCloseAllTabs,
                onSplitRight,
                onSplitDown,
                onToggleMaximizePane,
                onClosePane,
              })
            : buildWorkbenchTabMenuItems({
                targetTab: { id: '__empty__', kind: 'thread', title: '' },
                orderedTabs: [],
                isMaximized,
                canClosePane,
                onSplitRight,
                onSplitDown,
                onToggleMaximizePane,
                onClosePane,
              });
          if (paneItems.length === 0) return null;
          return (
            <div className="workbench-tab-strip__pane-menu-wrap" data-no-drag>
              <button
                type="button"
                className={`workbench-icon-button${paneMenuOpen ? ' workbench-icon-button--active' : ''}`}
                data-testid="workbench-pane-menu-trigger"
                data-no-drag
                aria-label="Pane actions"
                aria-haspopup="menu"
                aria-expanded={paneMenuOpen}
                title="Pane actions"
                onMouseDown={stopDragPropagation}
                onClick={() => {
                  setTabContextMenu(null);
                  setPaneMenuOpen((prev) => !prev);
                }}
              >
                <Icon icon={MoreHorizontal} size="sm" />
              </button>
              {paneMenuOpen ? (
                <WorkbenchMenuPopup
                  ariaLabel="Pane actions"
                  items={paneItems}
                  testId="workbench-pane-menu"
                  onClose={() => setPaneMenuOpen(false)}
                />
              ) : null}
            </div>
          );
        })()}

        {tabContextMenu ? (() => {
          const targetTab = orderedTabs.find((t) => t.id === tabContextMenu.tabId);
          if (!targetTab) return null;
          const items = buildWorkbenchTabMenuItems({
            targetTab,
            orderedTabs,
            includePin: true,
            onTogglePin,
            onCloseTab,
            onCloseOthers: onCloseOtherTabs,
            onCloseLeft: onCloseTabsLeft,
            onCloseRight: onCloseTabsRight,
            onCloseAll: onCloseAllTabs,
          });
          return (
            <WorkbenchMenuPopup
              ariaLabel={`Actions for ${targetTab.title}`}
              items={items}
              position={{ x: tabContextMenu.x, y: tabContextMenu.y }}
              testId="workbench-tab-context-menu"
              onClose={() => setTabContextMenu(null)}
            />
          );
        })() : null}

        {rightDockToggle ? (
          <div
            className="workbench-tab-strip__dock-toggle"
            data-no-drag
            onMouseDown={stopDragPropagation}
          >
            {rightDockToggle}
          </div>
        ) : null}

        {createMenuContent ? (
          <div
            className="workbench-tab-strip__menu-anchor"
            data-no-drag
            onMouseDown={stopDragPropagation}
          >
            {createMenuContent}
          </div>
        ) : null}
      </div>
    </div>
  );
};
